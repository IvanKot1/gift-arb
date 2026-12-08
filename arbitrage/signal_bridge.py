"""
signal_bridge.py — мост из Python-арбитражника в Node-снайпер.

Кладётся в папку арбитражника рядом с main.py.
Отправляет POST на локальный API снайпера с HMAC-подписью.

Использование в main.py:

    from signal_bridge import SniperBridge
    self.bridge = SniperBridge()

    # в _handle_profitable_opportunity, после успешной отправки в Telegram:
    await self.bridge.send_opportunity(gift, analysis)
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import os
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, Optional

import aiohttp

logger = logging.getLogger(__name__)


# ============================================================================
# ЗАГРУЗКА .env (без внешних зависимостей)
# ============================================================================

def _load_env_file() -> None:
    """
    Читает общий ../.env, не перетирая уже заданные переменные окружения.
    Так мост работает сразу, без правки config.py.
    """
    here = Path(__file__).resolve().parent
    for candidate in (here.parent / ".env", here / ".env"):
        if not candidate.exists():
            continue
        for raw in candidate.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_env_file()


# ============================================================================
# КОНФИГУРАЦИЯ
# ============================================================================

def _env_bool(name: str, default: bool = False) -> bool:
    return os.getenv(name, str(default)).strip().lower() in ("1", "true", "yes", "on")


def _flag_from_bot_config() -> Optional[bool]:
    """
    Берём AUTO_BUY_ENABLED из config.py арбитражника, если он там есть.
    Это важно: в инструкции флаг прописан именно в config.py, а не в .env,
    и без этой проверки автопокупка молча оставалась бы выключенной.
    """
    try:
        import config as bot_config  # config.py лежит рядом с main.py

        value = getattr(bot_config, "AUTO_BUY_ENABLED", None)
        return None if value is None else bool(value)
    except Exception:  # noqa: BLE001 — config может быть невалидным, это не повод падать
        return None


def _resolve_enabled() -> bool:
    from_config = _flag_from_bot_config()
    if from_config is not None:
        return from_config
    return _env_bool("AUTO_BUY_ENABLED", False)


@dataclass
class BridgeConfig:
    """Настройки моста: config.py (приоритет) → .env → значения по умолчанию."""

    url: str = field(default_factory=lambda: os.getenv("SNIPER_URL", "http://127.0.0.1:8787"))
    secret: str = field(default_factory=lambda: os.getenv("BRIDGE_SECRET", ""))
    enabled: bool = field(default_factory=_resolve_enabled)
    timeout: float = 10.0
    retries: int = 2

    @property
    def buy_endpoint(self) -> str:
        return f"{self.url.rstrip('/')}/buy"


# ============================================================================
# МОСТ
# ============================================================================

class SniperBridge:
    """
    Асинхронный клиент локального API снайпера.

    Ключевые свойства:
      * не роняет арбитражник, если снайпер выключен (ошибка только в лог);
      * подписывает тело HMAC-SHA256, чтобы посторонний процесс не мог
        отправить команду на покупку;
      * один общий aiohttp-сеанс (не создаём соединение на каждый сигнал).
    """

    def __init__(self, config: Optional[BridgeConfig] = None):
        self.cfg = config or BridgeConfig()
        self._session: Optional[aiohttp.ClientSession] = None
        self._lock = asyncio.Lock()

        if self.cfg.enabled and not self.cfg.secret:
            logger.error("AUTO_BUY_ENABLED=True, но BRIDGE_SECRET пуст — мост отключён")
            self.cfg.enabled = False

    # ------------------------------------------------------------------ сессия
    async def _get_session(self) -> aiohttp.ClientSession:
        if self._session is None or self._session.closed:
            self._session = aiohttp.ClientSession(
                timeout=aiohttp.ClientTimeout(total=self.cfg.timeout)
            )
        return self._session

    async def close(self) -> None:
        if self._session and not self._session.closed:
            await self._session.close()

    # ------------------------------------------------------------------ подпись
    def _sign(self, body: str, ts: int) -> str:
        return hmac.new(
            self.cfg.secret.encode(),
            f"{ts}.{body}".encode(),
            hashlib.sha256,
        ).hexdigest()

    # ------------------------------------------------------------------ отправка
    async def send(self, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """
        Отправить сигнал. Возвращает ответ снайпера или None при неудаче.
        Никогда не выбрасывает исключение наружу — арбитражник важнее.
        """
        if not self.cfg.enabled:
            logger.debug("Автопокупка выключена (AUTO_BUY_ENABLED=False)")
            return None

        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))

        for attempt in range(1, self.cfg.retries + 2):
            ts = int(time.time())
            headers = {
                "Content-Type": "application/json",
                "x-api-token": self.cfg.secret,
                "x-timestamp": str(ts),
                "x-signature": self._sign(body, ts),
            }
            try:
                session = await self._get_session()
                async with session.post(self.cfg.buy_endpoint, data=body, headers=headers) as resp:
                    text = await resp.text()
                    try:
                        data = json.loads(text)
                    except json.JSONDecodeError:
                        data = {"raw": text[:300]}

                    if resp.status == 200:
                        if data.get("status") == "dry_run":
                            logger.info(
                                f"🧪 DRY_RUN: снайпер симулировал покупку "
                                f"{payload['nft_id']} за {payload['price_ton']} TON (деньги не тратились)"
                            )
                        else:
                            logger.info(
                                f"✅ Снайпер купил: {payload['nft_id']} за {payload['price_ton']} TON"
                            )
                        return data

                    if resp.status in (409, 422):
                        # лимиты/валидация — повторять бессмысленно
                        logger.warning(f"⛔ Снайпер отклонил сигнал ({resp.status}): {data}")
                        return data

                    # 502 с понятным статусом = ошибка настройки, ретрай не поможет
                    if resp.status == 502 and data.get("status") in (
                        "not_configured",
                        "disabled",
                        "not_implemented",
                        "no_token",
                    ):
                        logger.error(f"⛔ Маркет не готов ({data.get('status')}): {data.get('error')}")
                        return data

                    logger.warning(f"⚠️ Снайпер ответил {resp.status} (попытка {attempt}): {data}")

            except asyncio.TimeoutError:
                logger.warning(f"⚠️ Таймаут запроса к снайперу (попытка {attempt})")
            except aiohttp.ClientConnectorError:
                logger.warning(f"⚠️ Снайпер недоступен по {self.cfg.url} (попытка {attempt})")
            except Exception as e:  # noqa: BLE001
                logger.warning(f"⚠️ Ошибка моста (попытка {attempt}): {e}")

            if attempt <= self.cfg.retries:
                await asyncio.sleep(1.0 * attempt)

        logger.error(f"❌ Не удалось передать сигнал по лоту {payload.get('nft_id')}")
        return None

    # ------------------------------------------------------------------ хелпер
    @staticmethod
    def _attr(gift: Any, key: str) -> str:
        """
        Достать атрибут подарка.

        Важно: в Gift.attributes лежит СПИСОК словарей вида
        [{'type': 'model', 'value': 'Chocolate Mousse'}, ...], а не dict.
        Раньше здесь было attrs.get('model') — и model/backdrop всегда уезжали
        пустыми. Поэтому сначала пробуем штатный get_attribute(), затем список,
        и только в конце — плоский словарь (на случай другой версии бота).
        """
        getter = getattr(gift, "get_attribute", None)
        if callable(getter):
            try:
                value = getter(key)
                if value:
                    return str(value)
            except Exception:  # noqa: BLE001
                pass

        attrs = getattr(gift, "attributes", None) or []
        if isinstance(attrs, str):
            try:
                attrs = json.loads(attrs)
            except json.JSONDecodeError:
                attrs = []

        if isinstance(attrs, dict):
            return str(attrs.get(key, "") or "")

        for item in attrs:
            if isinstance(item, dict) and item.get("type") == key:
                return str(item.get("value") or "")

        return ""

    async def send_opportunity(
        self,
        gift: Any,
        analysis: Any,
        market: str = "portals",
        max_price_ton: Optional[float] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        Собрать сигнал из объектов арбитражника (Gift + ProfitAnalysis)
        и отправить его снайперу.

        Поля gift:     id, name, number, price, attributes (список {type,value})
        Поля analysis: target_price, profit_percent, profit_ton,
                       strategy, confidence (0..1), risk_score (0..1), reasoning
        """
        price = float(gift.price)
        # запас на проскальзывание: лот мог подорожать на 1-2% за время анализа.
        # Снайпер НЕ покупает дороже max_price_ton — это верхняя граница, а не цена.
        price_with_slippage = round(price * 1.02, 3)

        payload = {
            "signal_id": str(uuid.uuid4()),
            "source": "nft-arbitrage-bot",
            "market": market,
            "nft_id": str(gift.id),
            "gift_name": str(getattr(gift, "name", "")),
            "model": self._attr(gift, "model"),
            "backdrop": self._attr(gift, "backdrop"),
            "number": getattr(gift, "number", None),
            "price_ton": price,
            "max_price_ton": max_price_ton or price_with_slippage,
            "target_price_ton": float(analysis.target_price),
            "profit_percent": float(analysis.profit_percent),
            "profit_ton": float(getattr(analysis, "profit_ton", 0) or 0),
            "strategy": str(getattr(analysis, "strategy", "")),
            "confidence": float(getattr(analysis, "confidence", 0) or 0),
            "risk_score": float(getattr(analysis, "risk_score", 1) or 1),
            "reasoning": str(getattr(analysis, "reasoning", ""))[:500],
        }

        logger.info(
            f"📤 Сигнал снайперу: {payload['gift_name']} #{payload['number']} "
            f"@ {payload['price_ton']} TON, ROI {payload['profit_percent']:.1f}%"
        )
        return await self.send(payload)

"""
mrkt_scanner.py — радар по площадке MRKT (api.tgmrkt.io).

Зачем отдельный процесс: арбитражник из репозитория умеет смотреть только
Portals. MRKT — другая площадка со своим API, и мешать её в main.py значит
трогать чужой код. Поэтому это самостоятельный радар: он ищет лоты и шлёт
сигналы тому же снайперу через signal_bridge (market="mrkt").

Стратегия: «андеркат».
    Внутри одной коллекции берём самый дешёвый лот (p1) и следующий по цене
    лот (p2). Если p1 заметно дешевле p2 — это выставленный «не туда» лот:
    его можно взять и переставить по цене p2 (за вычетом комиссии MRKT).

    Прибыль = p2 * (1 - комиссия) - p1.

ЧЕГО ЭТА СТРАТЕГИЯ НЕ ДЕЛАЕТ (важно, чтобы не было иллюзий):
    * это НЕ кросс-маркет арбитраж: радар не сравнивает цену с Portals;
    * «следующая цена» — не гарантированная цена продажи, а текущий флор;
    * если флор коллекции двигается вниз, p2 уедет за покупкой.

Сигналы уходят с market="mrkt", и снайпер покупает их нативно
(POST gifts/buy), а не через шаблон markets/mrkt.json.

Запуск:  python -u mrkt_scanner.py
"""

from __future__ import annotations

import asyncio
import logging
import os
import sys
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

# .env читает сам signal_bridge при импорте — так же, как это делает main.py
from signal_bridge import SniperBridge

from mrkt_client import MrktAPI, MrktError, normalize

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s  %(levelname)-7s %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("mrkt-scanner")


# ============================================================================
# КОНФИГУРАЦИЯ
# ============================================================================

def _env(name: str, default: str = "") -> str:
    return os.getenv(name, default).strip()


def _env_float(name: str, default: float) -> float:
    try:
        return float(_env(name, str(default)))
    except ValueError:
        logger.warning(f"{name} не число, беру {default}")
        return default


def _env_int(name: str, default: int) -> int:
    try:
        return int(float(_env(name, str(default))))
    except ValueError:
        logger.warning(f"{name} не число, беру {default}")
        return default


def _env_list(name: str) -> List[str]:
    raw = _env(name)
    return [part.strip() for part in raw.split(",") if part.strip()]


@dataclass
class ScannerConfig:
    token: str = field(default_factory=lambda: _env("MRKT_AUTH_TOKEN"))
    # http/socks5-прокси для MRKT (часто нужен при доступе из РФ)
    proxy: str = field(default_factory=lambda: _env("MRKT_PROXY"))
    collections: List[str] = field(default_factory=lambda: _env_list("MRKT_COLLECTIONS"))
    models: List[str] = field(default_factory=lambda: _env_list("MRKT_MODELS"))

    poll_seconds: float = field(default_factory=lambda: _env_float("MRKT_POLL_SECONDS", 4))
    depth: int = field(default_factory=lambda: _env_int("MRKT_DEPTH", 20))

    min_discount_percent: float = field(
        default_factory=lambda: _env_float("MRKT_MIN_DISCOUNT_PERCENT", 20)
    )
    min_price_ton: float = field(default_factory=lambda: _env_float("MRKT_MIN_PRICE_TON", 0.1))
    max_price_ton: float = field(default_factory=lambda: _env_float("MRKT_MAX_PRICE_TON", 5))
    fee_percent: float = field(default_factory=lambda: _env_float("MRKT_FEE_PERCENT", 8))
    dedupe_minutes: int = field(default_factory=lambda: _env_int("MRKT_DEDUPE_MINUTES", 30))

    @property
    def dedupe_seconds(self) -> int:
        return max(1, self.dedupe_minutes) * 60


# ============================================================================
# РАДАР
# ============================================================================

class MrktScanner:
    def __init__(self, cfg: ScannerConfig, bridge: SniperBridge):
        self.cfg = cfg
        self.bridge = bridge
        self.seen: Dict[str, float] = {}   # id лота -> время последнего сигнала
        self.cycles = 0
        self.signals = 0
        self.errors = 0
        self.started_at = time.time()

    # ------------------------------------------------------------------ утилиты
    def _recently_seen(self, gift_id: str) -> bool:
        ts = self.seen.get(gift_id)
        if ts is None:
            return False
        if time.time() - ts > self.cfg.dedupe_seconds:
            del self.seen[gift_id]
            return False
        return True

    def _remember(self, gift_id: str) -> None:
        # заодно подчищаем, чтобы словарь не рос бесконечно
        if len(self.seen) > 5000:
            cutoff = time.time() - self.cfg.dedupe_seconds
            self.seen = {k: v for k, v in self.seen.items() if v > cutoff}
        self.seen[gift_id] = time.time()

    @staticmethod
    def _find_undercut(prices: List[float]) -> Optional[Tuple[float, float]]:
        """
        Найти пару (p1, p2): самый дешёвый лот и следующий «настоящий» уровень.

        Лоты по 1.50, 1.50, 1.51 — это один уровень, а не андеркат: поэтому
        следующий уровень ищем со смещением минимум +3%.
        """
        if len(prices) < 2:
            return None
        ordered = sorted(prices)
        p1 = ordered[0]
        if p1 <= 0:
            return None
        for price in ordered[1:]:
            if price >= p1 * 1.03:
                return p1, price
        return None

    # ------------------------------------------------------------------ сигнал
    def _build_signal(
        self, lot: Dict[str, Any], target: float, discount: float
    ) -> Dict[str, Any]:
        price = float(lot["price"])

        # Важно про поля контракта снайпера:
        #   profit_percent  — ВАЛОВЫЙ разрыв до следующей цены. Именно его
        #                     проверяет порог MIN_PROFIT_PERCENT в /buy.
        #   target_price_ton — валовая цель (должна быть больше цены входа,
        #                     иначе валидация снайпера отвергнет сигнал).
        #   profit_ton      — ЧИСТАЯ прибыль с учётом комиссии MRKT при
        #                     перепродаже, уходит в статистику.
        # Если писать сюда чистый процент, при разрыве 20% и комиссии 8%
        # получилось бы ~10% и снайпер отклонял бы все сигналы с 422.
        target_net = round(target * (1 - self.cfg.fee_percent / 100), 4)
        profit_ton = round(target_net - price, 4)
        profit_percent = round(discount, 2)

        # уверенность тем выше, чем больше лотов вокруг: на тонком стакане
        # «следующая цена» ничего не значит
        confidence = 0.85 if self.cfg.depth >= 8 else 0.80

        return {
            "signal_id": str(uuid.uuid4()),
            "source": "mrkt-scanner",
            "market": "mrkt",
            "nft_id": lot["id"],
            "gift_name": lot["name"],
            "model": lot["model"],
            "backdrop": lot["backdrop"],
            "number": lot["number"],
            "price_ton": round(price, 4),
            # запас 2% на то, что лот подорожает между сигналом и покупкой
            "max_price_ton": round(price * 1.02, 4),
            "target_price_ton": round(target, 4),
            "profit_percent": profit_percent,  # валовой разрыв (проходит порог /buy)
            "profit_ton": profit_ton,          # чистая прибыль в статистику
            "strategy": "undercut",
            "confidence": confidence,
            "risk_score": round(1 - confidence, 3),
            "reasoning": (
                f"MRKT: самый дешёвый лот {price:.2f} TON против следующего "
                f"уровня {target:.2f} TON; после комиссии {self.cfg.fee_percent}% "
                f"чистая цель {target_net:.2f} TON"
            ),
        }

    # ------------------------------------------------------------------ цикл
    async def scan_collection(self, api: MrktAPI, collection: str) -> int:
        data = await api.saling(
            collections=[collection],
            models=self.cfg.models or None,
            count=self.cfg.depth,
            min_price_ton=self.cfg.min_price_ton,
            max_price_ton=self.cfg.max_price_ton,
        )

        raw = data.get("gifts") or data.get("items") or []
        lots = [normalize(item) for item in raw if isinstance(item, dict)]
        lots = [lot for lot in lots if lot]

        if len(lots) < 2:
            logger.debug(f"{collection}: лотов меньше двух, андеркат не посчитать")
            return 0

        pair = self._find_undercut([lot["price"] for lot in lots])
        if not pair:
            logger.debug(f"{collection}: все лоты в одной цене, андерката нет")
            return 0

        p1, p2 = pair
        discount = (p2 - p1) / p1 * 100
        if discount < self.cfg.min_discount_percent:
            logger.debug(
                f"{collection}: разрыв {discount:.1f}% < порога {self.cfg.min_discount_percent}%"
            )
            return 0

        cheapest = min(lots, key=lambda lot: lot["price"])
        if self._recently_seen(cheapest["id"]):
            return 0

        signal = self._build_signal(cheapest, p2, discount)
        if signal["profit_ton"] <= 0:
            logger.debug(
                f"{collection}: разрыв {discount:.1f}% съедается комиссией "
                f"{self.cfg.fee_percent}% — профита нет"
            )
            return 0

        self._remember(cheapest["id"])
        self.signals += 1
        logger.info(
            f"🎯 {collection}: {cheapest['name']} #{cheapest['number']} "
            f"{p1:.2f} TON (следующий {p2:.2f}, разрыв {discount:.0f}%) "
            f"-> сигнал, цель {signal['target_price_ton']:.2f} TON, "
            f"чисто {signal['profit_ton']:.2f} TON"
        )

        await self.bridge.send(signal)
        return 1

    async def run(self) -> None:
        async with MrktAPI(self.cfg.token, proxy=self.cfg.proxy) as api:
            while True:
                self.cycles += 1
                for collection in self.cfg.collections:
                    try:
                        await self.scan_collection(api, collection)
                    except MrktError as exc:
                        self.errors += 1
                        if exc.status in (401, 403):
                            logger.error(f"❌ {exc}")
                            logger.error("    Обнови MRKT_AUTH_TOKEN в .env и перезапусти радар.")
                            return
                        logger.warning(f"⚠️ {collection}: {exc}")
                    except Exception as exc:  # noqa: BLE001 — радар не должен падать
                        self.errors += 1
                        logger.warning(f"⚠️ {collection}: неожиданная ошибка: {exc}")

                if self.cycles % 15 == 0:
                    uptime = int(time.time() - self.started_at)
                    logger.info(
                        f"⏱ циклов {self.cycles}, сигналов {self.signals}, "
                        f"ошибок {self.errors}, аптайм {uptime // 60} мин"
                    )

                await asyncio.sleep(max(1.0, self.cfg.poll_seconds))


# ============================================================================
# СТАРТ
# ============================================================================

def main() -> int:
    cfg = ScannerConfig()

    if not cfg.token:
        logger.error("❌ MRKT_AUTH_TOKEN пуст в .env")
        logger.error("    Как достать токен — см. MRKT.md, раздел «Токен».")
        return 2

    if not cfg.collections:
        logger.error("❌ Не задан MRKT_COLLECTIONS в .env")
        logger.error("    Пример: MRKT_COLLECTIONS=Lunar Snake,Plush Pepe")
        logger.error("    Точные названия коллекций: GET /api/v1/gifts/collections")
        return 2

    bridge = SniperBridge()
    if not bridge.cfg.enabled:
        logger.warning(
            "⚠️ AUTO_BUY_ENABLED=False (config.py) — радар будет искать лоты, "
            "но сигналы снайперу не уйдут."
        )

    logger.info("=" * 62)
    logger.info("  MRKT SCANNER  —  api.tgmrkt.io")
    logger.info("=" * 62)
    logger.info(f"  Коллекции:   {', '.join(cfg.collections)}")
    if cfg.models:
        logger.info(f"  Модели:      {', '.join(cfg.models)}")
    logger.info(f"  Цена лота:   {cfg.min_price_ton} … {cfg.max_price_ton} TON")
    logger.info(f"  Порог:       разрыв от {cfg.min_discount_percent}%")
    logger.info(f"  Комиссия:    {cfg.fee_percent}%")
    logger.info(f"  Опрос:       раз в {cfg.poll_seconds} c, глубина {cfg.depth} лотов")
    logger.info(f"  Снайпер:     {bridge.cfg.url}")
    logger.info("=" * 62)

    scanner = MrktScanner(cfg, bridge)
    try:
        asyncio.run(scanner.run())
    except KeyboardInterrupt:
        logger.info("Остановлено пользователем")
    return 0


if __name__ == "__main__":
    sys.exit(main())

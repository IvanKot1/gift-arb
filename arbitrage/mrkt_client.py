"""
mrkt_client.py — минимальный клиент MRKT API (api.tgmrkt.io).

Источники, по которым сверялся код (не выдумано):
  * https://github.com/boostNT/MRKT-API        — неофициальная документация
  * mrkts 0.2.3 (PyPI, github.com/aiofake/mrkts) — рабочий клиент
  * tgmrkts 0.1.0 (PyPI)                       — тот же API, более старая версия

Подтверждённые эндпоинты (база https://api.tgmrkt.io/api/v1/):

  POST auth            {"data": <tgWebAppData>}   -> {"token": "..."}
  POST gifts/saling    фильтры лотов              -> {"gifts": [...], "cursor": ...}
  POST gifts/buy       {"ids": ["<id>"]}          -> покупка по текущей цене лота
  POST gifts/sale      {"ids": [...], "price": int}
  POST gifts/models, gifts/backdrops, gifts (инвентарь), feed
  GET  gifts/collections, balance, me

Про цену: API считает в НАНОТОНАХ (1 TON = 1e9). Это видно по
orders/create (priceMinNanoTONs) и по balance (поле hard). В ответе
gifts/saling поле с ценой может называться по-разному, поэтому разбираем
несколько вариантов и приводим к TON.

Про авторизацию: токен берётся из .env (MRKT_AUTH_TOKEN). Как его достать —
см. MRKT.md. Токен живёт больше суток, обновляется вручную.
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any, Dict, List, Optional

import aiohttp

# MRKT стоит за Cloudflare и ориентируется на отпечаток TLS браузера:
# обычный aiohttp/requests получает 404 даже с правильным токеном, а браузер — 200.
# В документации boostNT/MRKT-API специально используется curl_cffi.
try:
    from curl_cffi.requests import AsyncSession as CurlAsyncSession

    HAS_CURL = True
except ImportError:  # fallback на aiohttp
    HAS_CURL = False

logger = logging.getLogger(__name__)

MRKT_API = "https://api.tgmrkt.io/api/v1"
NANO = 1_000_000_000

# Поля, в которых MRKT может отдать цену лота. Порядок — от самого вероятного.
_PRICE_KEYS = ("salePrice", "price", "priceNanoTONs", "price_nano", "nanoTONs", "priceTon")
_NAME_KEYS = ("name", "collection", "collectionName")
_MODEL_KEYS = ("model", "modelName")

# Значения выше этого порога считаем нанотонами, а не TON.
# Подарки стоят от 0.1 до ~500 TON, то есть максимум 5e11 нанотонов;
# а 1e6 TON за один подарок не бывает. Порог с огромным запасом.
_NANO_THRESHOLD = 1_000_000


def clean_token(raw: str) -> str:
    """
    Привести MRKT_AUTH_TOKEN к виду UUID.

    Частая ошибка: в DevTools копируют не значение cookie, а всю строку
    `set-cookie: access_token=<uuid>`. Тогда токен длиной 49 вместо 36,
    API считает запрос гостевым и отвечает 404 / GUEST_CAPTCHA_REQUIRED.
    Принимаем оба вида — это не ослабляет защиту, просто снимает типичную
    ошибку копирования.
    """
    value = (raw or "").strip().strip('"').strip("'")
    for prefix in ("access_token=", "Bearer ", "token="):
        if value.lower().startswith(prefix.lower()):
            value = value[len(prefix):].strip()
    return value


def _headers(token: str) -> Dict[str, str]:
    """Заголовки как у mrkts/tgmrkts: без origin/referer MRKT отвечает 403."""
    token = clean_token(token)
    return {
        "accept": "application/json, text/plain, */*",
        "accept-language": "ru,en;q=0.9,en-GB;q=0.8",
        "content-type": "application/json",
        "origin": "https://cdn.tgmrkt.io",
        "referer": "https://cdn.tgmrkt.io/",
        "user-agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36 Edg/137.0.0.0"
        ),
        "authorization": f"Bearer {token}",
        "cookie": f"access_token={token}",
    }


def price_ton(gift: Dict[str, Any]) -> Optional[float]:
    """Достать цену лота в TON из ответа MRKT (там нанотоны)."""
    for key in _PRICE_KEYS:
        value = gift.get(key)
        if value in (None, ""):
            continue
        try:
            number = float(value)
        except (TypeError, ValueError):
            continue
        if number <= 0:
            continue
        return number / NANO if number > _NANO_THRESHOLD else number
    return None


def field(gift: Dict[str, Any], keys) -> str:
    for key in keys:
        value = gift.get(key)
        if value:
            return str(value)
    return ""


def normalize(gift: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """
    Привести лот MRKT к общему виду.

    Возвращает None, если нет id или цены — такой лот бесполезен.
    """
    gift_id = gift.get("id") or gift.get("giftId") or gift.get("gift_id")
    price = price_ton(gift)
    if not gift_id or price is None:
        return None

    return {
        "id": str(gift_id),
        "name": field(gift, _NAME_KEYS),
        "model": field(gift, _MODEL_KEYS),
        "backdrop": field(gift, ("backdrop", "backdropName")),
        "number": gift.get("number"),
        "price": price,
        "raw": gift,
    }


class MrktError(Exception):
    """Ошибка MRKT API с кодом ответа, чтобы вызывающий мог решить, ретраить ли."""

    def __init__(self, message: str, status: Optional[int] = None, body: Any = None):
        super().__init__(message)
        self.status = status
        self.body = body


class MrktAPI:
    """
    Клиент MRKT с отпечатком браузера (curl_cffi) и fallback на aiohttp.

    Зачем не просто aiohttp: MRKT стоит за Cloudflare и различает TLS-отпечаток.
    В браузере /auth отдаёт 200, а обычный Python-клиент получает 404 с тем же
    токеном и теми же заголовками. В официальной документации boostNT/MRKT-API
    специально используется curl_cffi — здесь то же самое.

    Ретраи: только на 429 и 5xx. На 401/403 повторять бессмысленно —
    это протухший токен, надо обновлять вручную.
    """

    def __init__(
        self,
        token: str,
        *,
        timeout: float = 12.0,
        proxy: Optional[str] = None,
        impersonate: str = "chrome",
    ):
        self.token = clean_token(token)
        self.timeout = timeout
        self.proxy = proxy or None
        self.impersonate = impersonate
        self._session = None
        self._closed = False

    async def __aenter__(self) -> "MrktAPI":
        await self.start()
        return self

    async def __aexit__(self, *args) -> None:
        await self.close()

    async def start(self) -> None:
        if self._session is not None and not self._closed:
            return
        if HAS_CURL:
            self._session = CurlAsyncSession(
                headers=_headers(self.token),
                impersonate=self.impersonate,
                timeout=self.timeout,
                proxy=self.proxy,
            )
        else:
            logger.warning(
                "curl_cffi не установлен — fallback на aiohttp. "
                "MRKT может отвечать 404 из-за TLS-отпечатка. "
                "Установи: pip install curl_cffi"
            )
            self._session = aiohttp.ClientSession(
                timeout=aiohttp.ClientTimeout(total=self.timeout),
                headers=_headers(self.token),
            )
        self._closed = False

    async def close(self) -> None:
        if self._session is not None and not self._closed:
            await self._session.close()
            self._closed = True

    async def _call(self, method: str, url: str, payload: Optional[Dict[str, Any]]):
        extra = {"json": payload} if payload is not None else {}
        if HAS_CURL:
            res = await self._session.request(
                method,
                url,
                impersonate=self.impersonate,
                timeout=self.timeout,
                proxy=self.proxy,
                **extra,
            )
            return res.status_code, res.text, dict(res.headers)

        async with self._session.request(method, url, proxy=self.proxy, **extra) as resp:
            return resp.status, await resp.text(), dict(resp.headers)

    async def _request(self, method: str, path: str, **kwargs) -> Any:
        if self._session is None or self._closed:
            await self.start()

        url = f"{MRKT_API}/{path.lstrip('/')}"
        payload = kwargs.get("json")
        last_error: Optional[Exception] = None

        for attempt in range(1, 4):
            try:
                status, text, headers = await self._call(method, url, payload)

                if status == 429:
                    # MRKT отдаёт 429 при частых запросах — ждём и пробуем снова
                    retry = headers.get("Retry-After") or headers.get("retry-after")
                    delay = float(retry or 2 * attempt)
                    logger.warning(f"MRKT 429 на {path}, пауза {delay:.1f} c")
                    await asyncio.sleep(min(delay, 10.0))
                    last_error = MrktError("429 too many requests", 429, text[:300])
                    continue

                if status >= 500:
                    logger.warning(f"MRKT {status} на {path} (попытка {attempt})")
                    await asyncio.sleep(0.8 * attempt)
                    last_error = MrktError(f"{status}", status, text[:300])
                    continue

                try:
                    data = json.loads(text)
                except Exception:  # noqa: BLE001
                    data = {"raw": text[:500]}

                if status == 401 or status == 403:
                    raise MrktError(
                        "токен MRKT не принят (401/403) — обнови MRKT_AUTH_TOKEN в .env",
                        status,
                        data,
                    )

                if status == 404:
                    raise MrktError(
                        "MRKT API отдал 404. Если в браузере всё работает — "
                        "скорее всего блокируется IP или TLS-отпечаток; "
                        "проверь VPN/прокси и что установлен curl_cffi",
                        status,
                        data,
                    )

                if status >= 400:
                    raise MrktError(f"HTTP {status}", status, data)

                return data
            except MrktError:
                raise
            except Exception as exc:  # noqa: BLE001 — и aiohttp, и curl_cffi
                logger.warning(f"MRKT сеть на {path}: {exc} (попытка {attempt})")
                last_error = MrktError(str(exc))

            await asyncio.sleep(0.5 * attempt)

        raise last_error or MrktError(f"не удалось выполнить {path}")

    # ------------------------------------------------------------------ методы
    async def saling(
        self,
        *,
        collections: Optional[List[str]] = None,
        models: Optional[List[str]] = None,
        count: int = 20,
        cursor: str = "",
        min_price_ton: Optional[float] = None,
        max_price_ton: Optional[float] = None,
    ) -> Dict[str, Any]:
        """
        Лоты в продаже. count <= 20 — это лимит самого MRKT, больше не отдаст.
        minPrice/maxPrice передаём в нанотонах.
        """
        payload: Dict[str, Any] = {
            "count": max(1, min(int(count), 20)),
            "cursor": cursor,
            "collectionNames": collections or [],
            "modelNames": models or [],
            "backdropNames": [],
            "symbolNames": [],
            "ordering": "Price",
            "lowToHigh": True,
        }
        if min_price_ton is not None:
            payload["minPrice"] = int(round(min_price_ton * NANO))
        if max_price_ton is not None:
            payload["maxPrice"] = int(round(max_price_ton * NANO))

        data = await self._request("POST", "gifts/saling", json=payload)
        return data if isinstance(data, dict) else {"gifts": data, "cursor": None}

    async def by_ids(self, ids: List[str]) -> Any:
        """
        Текущий фронтенд MRKT сверяет цену именно этим вызовом:
        POST /api/v1/gifts/saling/by-ids  {"ids": [...]}
        """
        return await self._request(
            "POST", "gifts/saling/by-ids", json={"ids": [str(i) for i in ids]}
        )

    async def buy(self, gift_id: str, price_ton: float) -> Any:
        """
        Купить лот. В текущем API обязательны и ids, и prices —
        это видно в app-shared.js (RELEASE_VERSION 54662), а не в старых пакетах.
        """
        key = str(gift_id)
        return await self._request(
            "POST",
            "gifts/buy",
            json={"ids": [key], "prices": {key: float(price_ton)}},
        )

    async def balance(self) -> Any:
        return await self._request("GET", "balance")

    async def collections(self) -> Any:
        return await self._request("GET", "gifts/collections")

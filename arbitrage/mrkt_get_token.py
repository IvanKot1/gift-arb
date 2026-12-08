"""
mrkt_get_token.py — получить токен MRKT через Telegram-сессию, без браузера.

Зачем: если Mini App MRKT открывается с ошибкой `auth / 403 / Forbid 4`,
достать токен через DevTools веб-Telegram не получается. Здесь tgWebAppData
берётся нативно через MTProto — ровно так, как это делает пакет mrkts
(github.com/aiofake/mrkts, mrkts/utils.py::get_init_data).

Что нужно один раз:
  1. https://my.telegram.org/apps -> создать приложение, взять api_id и api_hash
  2. в .env:
       MRKT_API_ID=123456
       MRKT_API_HASH=...
       MRKT_SESSION=mrkt_token
  3. первый запуск попросит номер телефона, код из Telegram и пароль 2FA.
     Сессия сохранится в файле mrkt_token.session — больше логинить не надо.

Запуск:  python mrkt_get_token.py

Результат: токен печатается в консоль. В .env он НЕ записывается автоматически —
скопируй его сам в MRKT_AUTH_TOKEN и перезапусти «Радар MRKT».

Если ответ 403 — скрипт покажет тело ответа: это уже ответ самого MRKT,
и значит проблема на стороне аккаунта или IP, а не в нашем коде.
"""

from __future__ import annotations

import asyncio
import os
import sys
import urllib.parse
from pathlib import Path

import aiohttp
from pyrogram import Client

# --------------------------------------------------------------------------- env

def _load_env() -> None:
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


_load_env()

API_BASE = "https://api.tgmrkt.io/api/v1"
NANO_HEADERS = {
    "accept": "application/json, text/plain, */*",
    "accept-language": "ru,en;q=0.9,en-GB;q=0.8",
    "content-type": "application/json",
    "origin": "https://cdn.tgmrkt.io",
    "referer": "https://cdn.tgmrkt.io/",
    "user-agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36 Edg/137.0.0.0"
    ),
}


def _proxy_dict(raw: str):
    if not raw:
        return None
    parsed = urllib.parse.urlsplit(raw if "://" in raw else f"http://{raw}")
    if not parsed.hostname or not parsed.port:
        raise ValueError(f"MRKT_PROXY без порта: {raw}")
    result = {
        "scheme": parsed.scheme.lower(),
        "hostname": parsed.hostname,
        "port": parsed.port,
    }
    if parsed.username:
        result["username"] = urllib.parse.unquote(parsed.username)
    if parsed.password:
        result["password"] = urllib.parse.unquote(parsed.password)
    return result


async def show_exit_ip(proxy: str | None) -> None:
    """Показать, через какой IP мы вообще выходим в MRKT. Часто это и есть причина 403."""
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=6)) as http:
            res = await http.get(
                "https://ipwho.is/",
                proxy=proxy if proxy and not proxy.startswith("socks") else None,
            )
            data = await res.json(content_type=None)
    except Exception:
        return

    ip = data.get("ip") or "?"
    country = data.get("country") or data.get("country_code") or "?"
    isp = (data.get("connection") or {}).get("isp") or "?"
    conn_type = (data.get("connection") or {}).get("type") or ""
    print(f"Выходной IP: {ip} ({country}, {isp})")

    code = str(data.get("country_code") or "").upper()
    if code == "RU":
        print("⚠️ IP российский — MRKT такие часто блокирует. Нужен прокси из другой страны.")
    if "data center" in str(conn_type).lower() or (data.get("security") or {}).get("proxy"):
        print("⚠️ Это IP дата-центра/VPN — MRKT их часто отклоняет. Нужен residential-прокси.")
    print()


async def get_init_data(api_id: int, api_hash: str, session: str, workdir: str, proxy) -> str:
    async with Client(
        session,
        api_id=api_id,
        api_hash=api_hash,
        workdir=workdir,
        proxy=proxy,
    ) as cli:
        bot = await cli.resolve_peer("mrkt")
        url = await cli.get_main_web_app(bot.user_id, bot.user_id)
        values = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query).get("tgWebAppData")
        if not values or not values[0]:
            raise RuntimeError("В ссылке WebApp нет tgWebAppData")
        return values[0]


async def auth(init_data: str, proxy: str | None) -> None:
    connector = None
    kwargs = {}
    if proxy:
        # aiohttp понимает socks5:// только с aiohttp_socks; http-прокси — без зависимостей
        if proxy.startswith("socks"):
            print("⚠️ Для socks-прокси в aiohttp нужен aiohttp_socks; пока считаем, что он установлен")
            from aiohttp_socks import ProxyConnector  # type: ignore

            connector = ProxyConnector.from_url(proxy)
        else:
            kwargs["proxy"] = proxy

    try:
        from curl_cffi.requests import AsyncSession as CurlAsyncSession
    except ImportError:
        CurlAsyncSession = None

    try:
        if CurlAsyncSession:
            # MRKT за Cloudflare: без отпечатка браузера даже правильный запрос
            # получает 404. curl_cffi решает это так же, как в документации API.
            async with CurlAsyncSession(
                impersonate="chrome", timeout=12, proxy=proxy or None
            ) as http:
                res = await http.post(
                    f"{API_BASE}/auth",
                    json={"data": init_data, "appId": None},
                    headers=NANO_HEADERS,
                )
                status, text = res.status_code, res.text
        else:
            async with aiohttp.ClientSession(connector=connector) as http:
                res = await http.post(
                    f"{API_BASE}/auth",
                    json={"data": init_data, "appId": None},
                    headers=NANO_HEADERS,
                    **kwargs,
                )
                status, text = res.status, await res.text()
    except Exception as exc:
        print(f"❌ Не удалось связаться с MRKT: {exc}")
        print("   Проверь интернет и MRKT_PROXY.")
        return

    print(f"HTTP {status}")

    if status != 200:
        print("Ответ MRKT:")
        print(text[:1000])
        if status in (401, 403):
            print()
            print("Это уже ответ самого MRKT, а не нашей панели.")
            print("Проверь по порядку:")
            print("  1. Открой MRKT из обычного приложения Telegram (не web.telegram.org).")
            print("  2. Смени сеть: мобильный интернет вместо домашнего Wi-Fi, и наоборот.")
            print("  3. Если включён VPN/прокси — выключи или смени страну выхода.")
            print("  4. MRKT часто блокирует IP из РФ — попробуй MRKT_PROXY.")
        return

    import json
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        print("Ответ не JSON:", text[:300])
        return

    token = data.get("token")
    if not token:
        print("В ответе нет поля token:", text[:300])
        return

    print()
    print("✅ Токен получен. Вставь его в .env:")
    print("   MRKT_AUTH_TOKEN=" + token)
    print()
    print("Копируй только значение. Не добавляй `access_token=` или `Bearer` —")
    print("такая строка ломает авторизацию радара.")
    print("Не отправляй этот токен в чаты и не публикуй — это доступ к твоему аккаунту MRKT.")


def main() -> int:
    try:
        api_id = int(os.getenv("MRKT_API_ID", "").strip())
        api_hash = os.getenv("MRKT_API_HASH", "").strip()
    except ValueError:
        print("❌ Нет MRKT_API_ID / MRKT_API_HASH в .env")
        print("   Создай приложение на https://my.telegram.org/apps и впиши их в .env")
        return 2

    session = os.getenv("MRKT_SESSION", "mrkt_token").strip() or "mrkt_token"
    workdir = str(Path(__file__).resolve().parent)
    raw_proxy = os.getenv("MRKT_PROXY", "").strip()

    try:
        proxy = _proxy_dict(raw_proxy)
    except ValueError as exc:
        print(f"❌ {exc}")
        return 2

    print(f"Сессия: {session} (файл {workdir}\\{session}.session)")
    print("Первый запуск спросит номер телефона и код подтверждения.")

    async def run() -> None:
        await show_exit_ip(raw_proxy)
        init_data = await get_init_data(api_id, api_hash, session, workdir, proxy)
        await auth(init_data, raw_proxy)

    try:
        asyncio.run(run())
    except KeyboardInterrupt:
        print("\nОтменено")
    except Exception as exc:
        print(f"❌ Ошибка: {exc}")
        print("   Если это FloodWait — подожди указанное время и повтори.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

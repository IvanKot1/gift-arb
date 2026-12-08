"""
mrkt_check.py — проверить доступ к MRKT API прямо с твоего компьютера.

Скрипт ничего не покупает и НЕ печатает токен. Проверяет доступ к API,
показывает реальные названия коллекций и подсказывает, если в MRKT_AUTH_TOKEN
случайно попала строка `access_token=` из DevTools (частая причина 404).

Запуск из папки gift-arb:
    python arbitrage/mrkt_check.py

Что делает:
  1. читает MRKT_AUTH_TOKEN из .env;
  2. GET  /api/v1/gifts/collections  — список коллекций;
  3. POST /api/v1/gifts/saling       — 5 дешёвых лотов и их поля;
  4. GET  /api/v1/balance            — только статус, без суммы.

В конце печатает готовую строку для .env:
    MRKT_COLLECTIONS=...
Скопируй её в .env и скажи ассистенту, что готово.
"""

from __future__ import annotations

import asyncio
import json
import os
import socket
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "arbitrage"))

from mrkt_client import MrktAPI, MrktError, clean_token, normalize  # noqa: E402


def load_env() -> None:
    for raw in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def probe_local_proxies() -> None:
    """Подсказать, есть ли локальный прокси от VPN-клиента (порты по умолчанию)."""
    ports = [7890, 1080, 1087, 8080, 8888, 10809, 7897, 1081, 2080]
    opened = []
    for port in ports:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.25):
                opened.append(port)
        except OSError:
            pass

    env_proxy = bool(
        os.getenv("HTTPS_PROXY") or os.getenv("https_proxy")
        or os.getenv("HTTP_PROXY") or os.getenv("http_proxy")
    )
    print(f"Системные переменные прокси: {'есть' if env_proxy else 'нет'}")
    print(f"Открытые локальные порты прокси: {', '.join(map(str, opened)) if opened else 'не найдены'}")
    if not opened and not env_proxy:
        print(
            "⚠️ Похоже, VPN работает только внутри браузера (расширение). "
            "Python через него не ходит — нужен десктопный VPN-клиент "
            "или адрес прокси в MRKT_PROXY."
        )
    print()


async def show_exit_ip(proxy: str | None) -> bool:
    """Каким IP мы реально выходим в MRKT — через MRKT_PROXY или напрямую."""
    try:
        from curl_cffi.requests import AsyncSession

        async with AsyncSession(impersonate="chrome", timeout=6, proxy=proxy or None) as http:
            res = await http.get("https://ipwho.is/")
            data = res.json()
        isp = (data.get("connection") or {}).get("isp") or "?"
        print(f"Выходной IP: {data.get('ip')} — {data.get('country')} ({isp})")
        return True
    except Exception as exc:  # noqa: BLE001
        print(f"Выходной IP: не удалось определить ({str(exc)[:160]})")
        return False


async def main() -> int:
    load_env()
    probe_local_proxies()
    token = os.getenv("MRKT_AUTH_TOKEN", "").strip()
    proxy = os.getenv("MRKT_PROXY", "").strip()

    # Проверить произвольный прокси: python mrkt_check.py --proxy http://host:port
    if "--proxy" in sys.argv:
        at = sys.argv.index("--proxy")
        if at + 1 < len(sys.argv):
            proxy = sys.argv[at + 1].strip()
            print(f"Прокси из аргумента: {proxy}")

    if not token:
        print("❌ MRKT_AUTH_TOKEN пуст в .env")
        return 2

    cleaned = clean_token(token)
    if cleaned != token:
        print(
            "⚠️ В MRKT_AUTH_TOKEN попала обёртка из DevTools (access_token= / Bearer). "
            "Она отрезана автоматически; исправь значение в .env на чистый UUID."
        )
        token = cleaned
    print(f"Токен: есть, длина {len(token)} (значение не печатаем)")
    print(f"Прокси: {proxy if proxy else 'не задан'}")

    reachable = await show_exit_ip(proxy or None)
    if proxy and not reachable:
        print("⚠️ Указанный прокси недоступен — дальше проверяю напрямую, без него.")
        proxy = ""
        await show_exit_ip(None)
    print()

    async with MrktAPI(token, proxy=proxy or None) as api:
        # 1. Коллекции
        names: list[str] = []
        try:
            data = await api.collections()
            if isinstance(data, dict):
                raw = data.get("collections") or data.get("data") or []
            else:
                raw = data
            for item in raw if isinstance(raw, list) else []:
                if isinstance(item, dict):
                    name = (
                        item.get("name")
                        or item.get("collectionName")
                        or item.get("collection")
                    )
                else:
                    name = item
                if name:
                    names.append(str(name))
            print(f"[1/3] collections: 200 OK, всего {len(names)} названий")
            print("  первые 15:", ", ".join(names[:15]))
        except MrktError as exc:
            print(f"[1/3] collections: FAIL HTTP {exc.status} — {exc}")
        except Exception as exc:  # noqa: BLE001
            print(f"[1/3] collections: FAIL {exc}")

        print()

        # 2. Дешёвые лоты
        try:
            data = await api.saling(count=5)
            lots = data.get("gifts") or data.get("items") or []
            print(f"[2/3] gifts/saling: 200 OK, лотов в ответе {len(lots)}")
            if lots:
                first = lots[0]
                print("  поля лота:", ", ".join(sorted(first.keys())))
                print("  цена как есть:", {
                    k: first[k]
                    for k in ("salePrice", "salePriceWithoutFee", "price", "priceNanoTONs", "price_nano", "nanoTONs", "priceTon")
                    if k in first
                })
                for gift in lots[:3]:
                    print("  нормализовано:", {
                        k: v for k, v in (normalize(gift) or {}).items() if k != "raw"
                    })
        except MrktError as exc:
            print(f"[2/3] gifts/saling: FAIL HTTP {exc.status} — {exc}")
        except Exception as exc:  # noqa: BLE001
            print(f"[2/3] gifts/saling: FAIL {exc}")

        print()

        # 3. Баланс — только статус, сумму не печатаем
        try:
            await api.balance()
            print("[3/3] balance: 200 OK (сумму намеренно не печатаем)")
        except MrktError as exc:
            print(f"[3/3] balance: FAIL HTTP {exc.status} — {exc}")
        except Exception as exc:  # noqa: BLE001
            print(f"[3/3] balance: FAIL {exc}")

    print()
    if names:
        picks = names[:6]
        print("Готовая строка для .env (можно укоротить список):")
        print("MRKT_COLLECTIONS=" + ",".join(picks))
        print()
        print("Вставь её в .env и скажи ассистенту «готово».")
    else:
        print("Коллекции не получены — сначала разберись с HTTP-статусом выше.")

    print()
    print("Не присылай в чат баланс и содержимое .env — только этот вывод.")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))

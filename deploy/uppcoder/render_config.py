#!/usr/bin/env python3
"""Собрать arbitrage/config.py из config.example.py + .env без токенов в Git."""
from __future__ import annotations

import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENV_FILE = ROOT / ".env"
SRC = ROOT / "arbitrage" / "config.example.py"
DST = ROOT / "arbitrage" / "config.py"


def load_dotenv(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        values[key.strip()] = value
    return values


ENV = load_dotenv(ENV_FILE)


def get(name: str, default: str = "") -> str:
    value = os.environ.get(name)
    if value is None or value == "":
        value = ENV.get(name, default)
    return str(value).strip()


missing = [
    key
    for key in ("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "PORTALS_AUTH_TOKEN")
    if not get(key)
]
if missing:
    print("Не заполнены в .env: " + ", ".join(missing), file=sys.stderr)
    raise SystemExit(2)


def as_int(name: str, default: int, minimum: int = 1) -> int:
    raw = get(name, str(default))
    try:
        value = int(float(raw))
    except ValueError:
        raise SystemExit(f"{name} должно быть числом, получено: {raw!r}")
    if value < minimum:
        raise SystemExit(f"{name} должно быть >= {minimum}")
    return value


def as_float(name: str, default: float, minimum: float = 0.0) -> float:
    raw = get(name, str(default))
    try:
        value = float(raw)
    except ValueError:
        raise SystemExit(f"{name} должно быть числом, получено: {raw!r}")
    if value < minimum:
        raise SystemExit(f"{name} должно быть >= {minimum}")
    return value


def replace_assignment(text: str, name: str, rendered: str) -> str:
    pattern = re.compile(rf"^{re.escape(name)} = .*$", re.MULTILINE)
    if not pattern.search(text):
        raise SystemExit(f"В config.example.py нет строки '{name} = ...'")
    return pattern.sub(lambda _: f"{name} = {rendered}", text, count=1)


text = SRC.read_text(encoding="utf-8")

text = replace_assignment(text, "TELEGRAM_BOT_TOKEN", repr(get("TELEGRAM_BOT_TOKEN")))
text = replace_assignment(text, "TELEGRAM_CHAT_ID", repr(get("TELEGRAM_CHAT_ID")))
text = replace_assignment(text, "PORTALS_AUTH_TOKEN", repr(get("PORTALS_AUTH_TOKEN")))

text = replace_assignment(text, "MAX_PRICE_TON", str(as_float("PORTALS_MAX_PRICE_TON", 5, 0.1)))
text = replace_assignment(text, "SCAN_INTERVAL_SECONDS", str(as_int("PORTALS_SCAN_INTERVAL_SECONDS", 60)))
text = replace_assignment(text, "SCAN_LIMIT", str(as_int("PORTALS_SCAN_LIMIT", 25)))
text = replace_assignment(text, "MAX_PARALLEL_ANALYSES", str(as_int("PORTALS_MAX_PARALLEL_ANALYSES", 1)))
text = replace_assignment(text, "ANALYSIS_START_DELAY", str(as_float("PORTALS_ANALYSIS_START_DELAY", 2, 0)))
text = replace_assignment(text, "API_REQUEST_DELAY", str(as_float("PORTALS_API_REQUEST_DELAY", 3, 0)))

if "AUTO_BUY_ENABLED" not in text:
    marker = "\ndef validate_config():"
    if marker not in text:
        raise SystemExit("Не нашёл место для AUTO_BUY_ENABLED")
    text = text.replace(marker, "\nAUTO_BUY_ENABLED = True\n" + marker, 1)

# Логи валидации не должны печатать токен и chat id.
text = text.replace(
    'print(f"  • Telegram Bot: {TELEGRAM_BOT_TOKEN[:10]}...")',
    'print("  • Telegram Bot: configured")',
)
text = text.replace(
    'print(f"  • Chat ID: {TELEGRAM_CHAT_ID}")',
    'print("  • Chat ID: configured")',
)

DST.write_text(text, encoding="utf-8")
try:
    DST.chmod(0o600)
except OSError:
    pass

print(f"OK: создан {DST.relative_to(ROOT).as_posix()} из config.example.py + .env (значения не печатаем)")

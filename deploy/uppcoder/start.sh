#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

if [ -x "$ROOT/.runtime/node/bin/node" ]; then
  export PATH="$ROOT/.runtime/node/bin:$PATH"
fi

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
else
  echo "Файла .env нет — использую переменные окружения Uppcoder."
fi

if [ ! -x .venv/bin/python ]; then
  echo "Нет .venv. Сначала: bash deploy/uppcoder/install.sh"
  exit 1
fi
if [ ! -d sniper/node_modules ]; then
  echo "Нет sniper/node_modules. Сначала: bash deploy/uppcoder/install.sh"
  exit 1
fi

: "${TELEGRAM_BOT_TOKEN:?TELEGRAM_BOT_TOKEN пуст в окружении}"
: "${TELEGRAM_CHAT_ID:?TELEGRAM_CHAT_ID пуст в окружении}"
: "${PORTALS_AUTH_TOKEN:?PORTALS_AUTH_TOKEN пуст в окружении}"
: "${MRKT_AUTH_TOKEN:?MRKT_AUTH_TOKEN пуст в окружении}"
: "${BRIDGE_SECRET:?BRIDGE_SECRET пуст в окружении}"
: "${DASHBOARD_PASSWORD:?DASHBOARD_PASSWORD пуст в окружении}"

export SNIPER_HOST="${SNIPER_HOST:-0.0.0.0}"
export ALLOW_PUBLIC_BIND="${ALLOW_PUBLIC_BIND:-true}"
export SNIPER_PORT="${SNIPER_PORT:-${PORT:-8787}}"
export AUTOSTART_BOTS="${AUTOSTART_BOTS:-true}"
export PYTHONUNBUFFERED=1
export PYTHONIOENCODING=utf-8

# shellcheck disable=SC1091
source .venv/bin/activate
mkdir -p logs/bots

python deploy/uppcoder/render_config.py

echo "Панель: http://${SNIPER_HOST}:${SNIPER_PORT}/dashboard"
echo "Режим DRY_RUN: ${DRY_RUN:-true} (покупки выключены, если не false)"
exec node sniper/api-server.js

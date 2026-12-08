#!/usr/bin/env bash
# Смоук-тест панели на фиктивных токенах.
# Реальных покупок не будет: DRY_RUN=true, AUTOSTART_BOTS=false, боты не стартуют.
# Проверяет и прямой порт, и путь через nginx (/app/...), как видит снаружи.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

PORT="${SMOKE_PORT:-8000}"
NODE_BIN="$ROOT/.runtime/node/bin/node"
if [ ! -x "$NODE_BIN" ]; then
  NODE_BIN="$(command -v node || true)"
fi
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  echo "Node не найден: нет .runtime/node/bin/node и нет node в PATH." >&2
  exit 1
fi

if curl -sf -m 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
  echo "Порт $PORT уже занят — что-то уже слушает." >&2
  echo "Останови: pkill -f api-server.js" >&2
  exit 1
fi

export TELEGRAM_BOT_TOKEN=dummy TELEGRAM_CHAT_ID=1 PORTALS_AUTH_TOKEN=dummy \
  MRKT_AUTH_TOKEN=dummy BRIDGE_SECRET=dummy-secret DASHBOARD_PASSWORD=testpass123 \
  DRY_RUN=true AUTOSTART_BOTS=false SNIPER_HOST=127.0.0.1 SNIPER_PORT="$PORT" \
  ALLOW_PUBLIC_BIND=false

LOG=/tmp/panel-smoke.log
"$NODE_BIN" sniper/api-server.js >"$LOG" 2>&1 &
PID=$!
trap 'kill "$PID" 2>/dev/null' EXIT

for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  curl -sf -m 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && break
  sleep 0.5
done

echo "--- напрямую на :$PORT ---"
curl -s -m 5 "http://127.0.0.1:$PORT/health"; echo
curl -s -m 5 -o /dev/null -w "dashboard:%{http_code}\n" "http://127.0.0.1:$PORT/dashboard"

echo "--- через nginx, как снаружи ---"
curl -s -m 5 "http://127.0.0.1/app/health"; echo
curl -s -m 5 -o /dev/null -w "app/dashboard:%{http_code}\n" "http://127.0.0.1/app/dashboard"

echo "--- последние строки лога ---"
tail -n 8 "$LOG"

#!/usr/bin/env bash
# Ручной запуск панели в фоне: без supervisord и без портала.
#
# Зачем: платформа не создала [program:framework] (стек при деплое не выбран),
# а supervisord.conf принадлежит root и править его нечем. Этот скрипт поднимает
# приложение отсоединённым процессом — оно живёт, пока жив контейнер.
# Для настоящего always-on нужен Start Command в портале Uppcoder.
#
# Использование:
#   bash deploy/uppcoder/dev-run.sh start
#   bash deploy/uppcoder/dev-run.sh status
#   bash deploy/uppcoder/dev-run.sh stop
#   bash deploy/uppcoder/dev-run.sh logs
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

LOG_DIR="$HOME/log"
STDOUT_LOG="$LOG_DIR/giftarb-stdout.log"
STDERR_LOG="$LOG_DIR/giftarb-stderr.log"
ACTION="${1:-start}"

mkdir -p "$LOG_DIR"

check_env() {
  if [ ! -f "$ROOT/.env" ]; then
    echo "Нет $ROOT/.env. Скопируй: cp deploy/uppcoder/.env.template .env" >&2
    return 1
  fi
  if grep -qE 'YOUR_[A-Z_]+|LONG_RANDOM_[A-Z_]+' "$ROOT/.env"; then
    echo "В .env остались заглушки — заполни токены." >&2
    grep -nE 'YOUR_[A-Z_]+|LONG_RANDOM_[A-Z_]+' "$ROOT/.env" | sed 's/=.*/= <не заполнено>/' >&2
    return 1
  fi
  return 0
}

running_pid() {
  pgrep -f 'node sniper/api-server.js' | head -1
}

case "$ACTION" in
  start)
    check_env || exit 1

    if [ -n "$(running_pid)" ]; then
      echo "Уже запущено, pid $(running_pid). Сначала: bash deploy/uppcoder/dev-run.sh stop"
      exit 1
    fi

    if curl -sf -m 2 "http://127.0.0.1:8000/health" >/dev/null 2>&1; then
      echo "Порт 8000 занят посторонним процессом." >&2
      echo "Кто слушает: ss -ltnp 2>/dev/null | grep 8000" >&2
      exit 1
    fi

    echo "Запускаю отсоединённо..."
    setsid bash "$ROOT/deploy/uppcoder/start.sh" >>"$STDOUT_LOG" 2>>"$STDERR_LOG" </dev/null &
    disown 2>/dev/null || true

    for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
      curl -sf -m 2 "http://127.0.0.1:8000/health" >/dev/null 2>&1 && break
      sleep 1
    done

    echo "--- health напрямую ---"
    curl -s -m 5 "http://127.0.0.1:8000/health"; echo
    echo "--- health через nginx ---"
    curl -s -m 5 "http://127.0.0.1/app/health"; echo
    echo
    echo "Панель: <URL приложения>/app/dashboard"
    echo "Логи:   bash deploy/uppcoder/dev-run.sh logs"
    ;;

  stop)
    PID="$(running_pid)"
    if [ -z "$PID" ]; then
      echo "Не запущено."
      exit 0
    fi
    echo "Останавливаю pid $PID (SIGTERM, панель сама гасит ботов)..."
    kill "$PID" 2>/dev/null
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      [ -z "$(running_pid)" ] && break
      sleep 1
    done
    if [ -n "$(running_pid)" ]; then
      echo "Не завершился сам, SIGKILL."
      kill -9 "$(running_pid)" 2>/dev/null
    fi
    sleep 1
    LEFT="$(pgrep -af 'arbitrage|api-server' || true)"
    if [ -n "$LEFT" ]; then
      echo "Остались процессы:"; echo "$LEFT"
    else
      echo "Чисто."
    fi
    ;;

  status)
    PID="$(running_pid)"
    if [ -n "$PID" ]; then
      echo "Работает, pid $PID, uptime: $(ps -o etime= -p "$PID" | tr -d ' ')"
    else
      echo "Не запущено."
    fi
    echo "--- health ---"
    curl -s -m 5 "http://127.0.0.1/app/health" || echo "(нет ответа)"
    echo
    ;;

  logs)
    tail -n 40 "$STDOUT_LOG" "$STDERR_LOG" 2>/dev/null
    ;;

  *)
    echo "Использование: $0 {start|stop|status|logs}" >&2
    exit 2
    ;;
esac

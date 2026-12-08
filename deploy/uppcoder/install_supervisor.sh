#!/usr/bin/env bash
# Прописать gift-arb в supervisord Uppcoder и запустить под PID 1.
#
# Зачем: платформа не держит приложение в supervisord (там только nginx, ttyd,
# filebrowser, sshd, прокси, openvscode). Этот скрипт добавляет [program:giftarb]
# с автоперезапуском, чтобы панель и боты жили без ручного запуска.
#
# ВАЖНО: токены берутся из .env в корне проекта (start.sh читает его первым).
# Если .env нет, программа стартует и упадёт на проверке токенов.
#
# После пересоздания контейнера платформа может перезаписать supervisord.conf —
# тогда просто запусти этот скрипт снова, он идемпотентный.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONF="${SUPERVISORD_CONF:-$HOME/.config/supervisord.conf}"

if [ ! -f "$CONF" ]; then
  echo "Не нашёл $CONF" >&2
  exit 1
fi

if [ ! -f "$ROOT/.env" ]; then
  echo "Нет $ROOT/.env — сначала создай его из deploy/uppcoder/.env.template." >&2
  echo "Без токенов программа будет падать на старте." >&2
  exit 1
fi

if grep -qE 'YOUR_[A-Z_]+|LONG_RANDOM_[A-Z_]+' "$ROOT/.env"; then
  echo "В $ROOT/.env остались заглушки — заполни токены перед запуском." >&2
  grep -nE 'YOUR_[A-Z_]+|LONG_RANDOM_[A-Z_]+' "$ROOT/.env" | sed 's/=.*/= <не заполнено>/' >&2
  exit 1
fi

if grep -q '^\[program:giftarb\]' "$CONF"; then
  echo "Программа giftarb уже прописана в $CONF — обновляю только перезапуском."
else
  BACKUP="$CONF.bak.$(date +%Y%m%d-%H%M%S)"
  cp "$CONF" "$BACKUP"
  echo "Бэкап конфига: $BACKUP"

  cat >>"$CONF" <<EOF

[program:giftarb]
command=/bin/bash $ROOT/startup-app.sh
directory=$ROOT
environment=HOME="$HOME",PATH="$ROOT/.runtime/node/bin:/opt/pixi/.pixi/envs/default/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
autostart=true
autorestart=true
startsecs=15
startretries=3
stopsignal=TERM
stopwaitsecs=20
stopasgroup=true
killasgroup=true
stdout_logfile=$HOME/log/giftarb-stdout.log
stderr_logfile=$HOME/log/giftarb-stderr.log
stdout_logfile_maxbytes=10MB
stderr_logfile_maxbytes=10MB
EOF
  echo "Добавлено [program:giftarb] в $CONF"
fi

supervisorctl reread
supervisorctl update
sleep 2
supervisorctl status giftarb || true

echo
echo "Логи: tail -f $HOME/log/giftarb-stdout.log"
echo "Проверка: curl -s http://127.0.0.1/app/health"

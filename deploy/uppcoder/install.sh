#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

if [ ! -f .env ]; then
  echo "Файла .env нет — использую переменные окружения Uppcoder."
fi

python3 -m venv .venv
# shellcheck disable=SC1091
source .venv/bin/activate
python -m pip install --upgrade pip wheel

if ! python -m pip install -r arbitrage/requirements.txt; then
  echo "Основная установка не прошла, пробуем fallback для rlottie-python ..."
  python -m pip install --no-build-isolation -r arbitrage/requirements.txt
fi

python -m pip install "aportalsmp==1.3" "python-dotenv>=1.0"

# shellcheck disable=SC1091
source deploy/uppcoder/bootstrap_node.sh

(
  cd sniper
  npm ci --omit=dev
)

# config.py нужен только на старте. На этапе установки токенов может ещё не быть,
# поэтому неудача здесь не должна валить всю установку.
python deploy/uppcoder/render_config.py \
  || echo "config.py пока не собран (нет токенов) — соберётся при старте приложения."
mkdir -p logs/bots

echo "Готово. Запуск: bash deploy/uppcoder/start.sh"

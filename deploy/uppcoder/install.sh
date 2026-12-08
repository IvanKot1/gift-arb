#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

if [ ! -f .env ]; then
  cp deploy/uppcoder/.env.template .env
  chmod 600 .env
  echo "Создан .env. Заполни секреты и снова запусти: bash deploy/uppcoder/install.sh"
  exit 1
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

python deploy/uppcoder/render_config.py
mkdir -p logs/bots

echo "Готово. Запуск: bash deploy/uppcoder/start.sh"

#!/usr/bin/env bash
# Uppcoder запускает этот файл вместо стандартного python app.py / uvicorn main:app.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

if [ ! -x .venv/bin/python ] || [ ! -d sniper/node_modules ]; then
  bash deploy/uppcoder/install.sh
fi

exec bash deploy/uppcoder/start.sh

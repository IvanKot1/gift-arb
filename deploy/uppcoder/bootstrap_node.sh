#!/usr/bin/env bash
# Поставить локальный Node.js в проект, если в стеке Uppcoder нет node/npm.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
  echo "Node уже есть: $(node --version), npm $(npm --version)"
  exit 0
fi

NODE_VERSION="${NODE_VERSION:-v22.14.0}"
ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64) NODE_ARCH="x64" ;;
  aarch64|arm64) NODE_ARCH="arm64" ;;
  *) echo "Неизвестная архитектура: $ARCH" >&2; exit 1 ;;
esac

DEST="$ROOT/.runtime/node"
TARBALL="node-${NODE_VERSION}-linux-${NODE_ARCH}.tar.xz"
URL="https://nodejs.org/dist/${NODE_VERSION}/${TARBALL}"

mkdir -p "$DEST"
if [ ! -x "$DEST/bin/node" ]; then
  echo "Скачиваю Node ${NODE_VERSION} (${NODE_ARCH})..."
  curl -fsSL "$URL" -o "$DEST/$TARBALL"
  tar -xJf "$DEST/$TARBALL" -C "$DEST" --strip-components=1
  rm -f "$DEST/$TARBALL"
fi

export PATH="$DEST/bin:$PATH"
echo "Локальный Node: $(node --version), npm $(npm --version)"

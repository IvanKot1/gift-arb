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
mkdir -p "$DEST"

# Node публикует и .tar.gz, и .tar.xz. В минимальных образах (в том числе на
# Uppcoder) часто нет xz, поэтому сначала пробуем .tar.gz — его распаковывает
# обычный tar, без внешних утилит.
download_and_extract() {
  local ext="$1"
  local tarball="node-${NODE_VERSION}-linux-${NODE_ARCH}.${ext}"
  local url="https://nodejs.org/dist/${NODE_VERSION}/${tarball}"

  echo "Скачиваю Node ${NODE_VERSION} (${NODE_ARCH}, ${ext})..."
  if ! curl -fsSL "$url" -o "$DEST/$tarball"; then
    echo "Не удалось скачать $tarball — пробуем следующий вариант."
    rm -f "$DEST/$tarball"
    return 1
  fi

  local ok=0
  if [ "$ext" = "tar.gz" ]; then
    tar -xzf "$DEST/$tarball" -C "$DEST" --strip-components=1 && ok=1
  else
    tar -xJf "$DEST/$tarball" -C "$DEST" --strip-components=1 && ok=1
  fi
  rm -f "$DEST/$tarball"
  return $((1 - ok))
}

if [ ! -x "$DEST/bin/node" ]; then
  download_and_extract tar.gz || {
    if command -v xz >/dev/null 2>&1; then
      download_and_extract tar.xz || true
    else
      echo "xz нет в системе — вариант .tar.xz недоступен."
    fi
  }
fi

if [ ! -x "$DEST/bin/node" ]; then
  echo "Node поставить не удалось: нет сети, curl или tar. Поставь node/npm в стек." >&2
  exit 1
fi

export PATH="$DEST/bin:$PATH"
echo "Локальный Node: $(node --version), npm $(npm --version)"

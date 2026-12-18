#!/bin/sh
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ] && [ -x "$HOME/.local/bin/node" ]; then
  NODE_BIN="$HOME/.local/bin/node"
elif [ -z "$NODE_BIN" ] && [ -x "/opt/homebrew/bin/node" ]; then
  NODE_BIN="/opt/homebrew/bin/node"
elif [ -z "$NODE_BIN" ] && [ -x "/usr/local/bin/node" ]; then
  NODE_BIN="/usr/local/bin/node"
fi
if [ -z "$NODE_BIN" ]; then
  echo "[Hakimi] 未找到 Node.js，请先安装 Node.js 22+ (https://nodejs.org)"
  exit 1
fi
"$NODE_BIN" "$SCRIPT_DIR/install-macos-autostart.mjs" "$@"
echo ""
printf "按回车键关闭窗口..."
read -r _

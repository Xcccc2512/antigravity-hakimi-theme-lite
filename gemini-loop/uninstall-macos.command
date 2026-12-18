#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

NODE_BIN="$(command -v node || true)"
if [ -n "$NODE_BIN" ]; then
  "$NODE_BIN" "$SCRIPT_DIR/uninstall.mjs" "$@"
else
  echo "[Hakimi Uninstall] 未检测到 Node.js，改用基础 macOS 清理模式..."
  UID_NUM="$(id -u)"
  for plist in "$HOME"/Library/LaunchAgents/*hakimi*.plist; do
    [ -f "$plist" ] || continue
    launchctl bootout "gui/$UID_NUM" "$plist" 2>/dev/null || true
    rm -f "$plist"
    echo "[Hakimi Uninstall] Removed LaunchAgent: $plist"
  done
  pkill -f "loop-companion\.mjs" 2>/dev/null || true
  pkill -f "floating-pet\.js" 2>/dev/null || true
  echo "[Hakimi Uninstall] 已停止后台服务并移除自启，重启 Antigravity 即可恢复原生外观。"
fi

if [ -t 0 ] && [ "$#" -eq 0 ]; then
  echo ""
  read -r -p "按回车键关闭窗口..." _
fi

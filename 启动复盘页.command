#!/bin/bash
# 双击启动「岩壁复盘」本地服务并打开浏览器。
# 停止：在弹出的终端窗口按 Ctrl+C，或直接关闭该窗口。
cd "$(dirname "$0")" || exit 1

PORT="${PORT:-8765}"
URL="http://127.0.0.1:${PORT}/"

# 若端口已有服务在跑，直接打开浏览器。
if curl -s -o /dev/null --max-time 1 "${URL}api/health" 2>/dev/null; then
  open "$URL"
  exit 0
fi

echo "正在启动岩壁复盘：$URL"
echo "首次运行如提示需要 Python3，请先安装 Xcode 命令行工具（xcode-select --install）。"
echo "按 Ctrl+C 停止服务。"
exec python3 server.py --port "$PORT" --open

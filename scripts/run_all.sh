#!/usr/bin/env bash
# 一键：启动双站点 -> 用真实 Chrome(Playwright channel=chrome) 录制三段网络与位移 -> 生成 report/
set -euo pipefail
cd "$(dirname "$0")/.."

bash scripts/start.sh

echo
echo "================ 开始 Chrome 录制 ================"
python3 scripts/record_chrome.py "$@"

echo
echo "完成。证据与报告在 report/ 目录："
echo "  report/recording-report.md   实测核对报告"
echo "  report/network-chrome.json  Chrome 侧三段网络记录"
echo "  report/layout-*.json        位移/事件轨迹"
echo "  report/screenshots/          关键节点截图"

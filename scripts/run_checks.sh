#!/bin/bash
# 一键自检：单元测试 + 端到端验收（含 10 万特征性能与崩溃恢复演练）。
# 用法：在仓库根目录执行  bash scripts/run_checks.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== 1/2 单元测试 =="
python3 -m unittest discover -s tests -v

echo
echo "== 2/2 端到端验收 =="
python3 scripts/acceptance.py

echo
echo "全部检查完成。报告：work/acceptance/acceptance_report.json"

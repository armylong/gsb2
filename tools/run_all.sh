#!/usr/bin/env bash
# 一键重建数据、运行全部测试、生成 outputs/ 证据产物。
# 用法：bash tools/run_all.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== [1/3] 生成数据夹具 =="
python3 tools/make_cases.py

echo "== [2/3] 运行验收测试 =="
python3 -m unittest discover -s tests -t .

echo "== [3/3] 生成复核产物 =="
python3 tools/generate_outputs.py

echo "全部完成。总验收见 outputs/verification_summary.json"

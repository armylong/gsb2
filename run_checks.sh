#!/usr/bin/env bash
# 一键复现全部交付证据：单元测试 + 全量验收（含 200 万行/128 配方/96MiB）+ 报告生成。
# 纯 Python 3.10+ 标准库；首次运行若缺少 data/benchmark_2m 会自动生成（约 150MiB）。
set -euo pipefail
cd "$(dirname "$0")"

echo "== [1/3] 单元测试 =="
python3 -m unittest discover -s tests -p 'test_*.py' -v 2>&1 | tee verification/unittest_console.txt

echo "== [2/3] 验收检查（verify --full） =="
python3 -m powder_audit.cli verify --full

echo "== [3/3] 生成 REPORT.md =="
python3 -m powder_audit.cli report

echo "全部完成。证据: verification/acceptance_report.json, verification/benchmark_report.json, REPORT.md"

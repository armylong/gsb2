#!/usr/bin/env bash
# 任务 71337 一键自查: 26 项确定性对齐测试 + 生成 records/ 全部模拟记录。
# 纯 CPU / 仅依赖 NumPy; 建议单线程 BLAS 以获得逐位可复现的求和次序。
set -euo pipefail
cd "$(dirname "$0")"

export PYTHONPATH="$(pwd)/src${PYTHONPATH:+:$PYTHONPATH}"
export OMP_NUM_THREADS=1
export OPENBLAS_NUM_THREADS=1
export MKL_NUM_THREADS=1
export NUMEXPR_NUM_THREADS=1

mkdir -p records
echo "== [1/2] 核心核对套件 =="
python3 tests/test_core.py 2>&1 | tee records/test_output.txt

echo
echo "== [2/2] 生成模拟核对记录 (含 5 万根规模与内存测量, 约 2-4 分钟) =="
python3 -m dryer_batch.cli records 2>&1 | tee records/records_output.txt

echo
echo "全部完成。汇总见 records/SUMMARY.md 与 records/manifest.json"

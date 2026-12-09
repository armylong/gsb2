#!/usr/bin/env bash
# 一键交付自查: 编译原生核心 -> 单元测试 -> 全量等价性验收 -> ASan 内存压力。
# 性能基准请单独运行: python3 bench.py (完整 10万x1万, 参考侧约数分钟)。
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

echo "== [1/4] 编译 C 核心 =="
bash spatial3d/native/build.sh

echo "== [2/4] unittest 回归 =="
python3 -I -m unittest discover -s tests -v

echo "== [3/4] 全量等价性验收 (9600+ 项检查) =="
python3 -I verify.py

echo "== [4/4] ASan/UBSan 内存安全压力 =="
bash tests/run_asan.sh

echo "ALL CHECKS PASSED"

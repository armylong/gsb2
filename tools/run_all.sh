#!/usr/bin/env bash
# 一键构建 + 自检 + 两档网格全场景 + 独立验证。
# 用法：bash tools/run_all.sh
set -euo pipefail

cd "$(dirname "$0")/.."

echo "== 1/3 构建 =="
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release >/dev/null
cmake --build build -j

echo "== 2/3 C++ 数值方法自检 =="
./build/membrane_calc selftest

echo "== 3/3 六场景 × 两档网格（稀疏/较密）+ Python 独立验证 =="
for s in pluck-ffff pluck-mixed driven-damped ideal-free strip thick-disk; do
  ./build/membrane_calc run "$s" grid=0 >/dev/null
  ./build/membrane_calc run "$s" grid=1 >/dev/null
  echo "  场景 $s 完成（records/${s}_{coarse,fine}/）"
done

python3 -I tools/verify.py
echo
echo "全部完成。记录位于 records/，每个运行目录含 manifest.csv / timeseries.csv / peaks.csv / snapshot.csv"

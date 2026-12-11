#!/usr/bin/env bash
# 正确性测试：小样本 + 边界场景 + 随机压力（对照暴力重算与多次乱序重放）。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TOOL="$ROOT/build/scoretool"
T="$ROOT/tests"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "== build =="
make -C "$ROOT" all >/dev/null

echo "== 1. small sample（手工小样本，多轮乱序重放）=="
for seed in 1 2 3 4 5; do
  python3 -I "$T/check_small.py" "$TOOL" "$T/small_sample.txt" --shuffle-seed "$seed" \
    | grep -v '^METRICS' > "$WORK/small.$seed.out"
done
# 所有乱序重放的报表行必须与顺序执行逐字节一致（METRICS 含运行期内存噪声，剔除）
python3 -I "$T/check_small.py" "$TOOL" "$T/small_sample.txt" \
  | grep -v '^METRICS' > "$WORK/small.base.out"
for seed in 1 2 3 4 5; do
  if ! diff -u "$WORK/small.base.out" "$WORK/small.$seed.out" >/dev/null; then
    echo "FAIL: 乱序重放 seed=$seed 与顺序执行结果不一致" >&2
    diff -u "$WORK/small.base.out" "$WORK/small.$seed.out" >&2 || true
    exit 1
  fi
done
echo "    5 轮乱序重放结果一致"

echo "== 2. edge cases（零对/全同分/改回缺失/ROLLBACK/旧修订）=="
python3 -I "$T/check_small.py" "$TOOL" "$T/edge_cases.txt" >/dev/null
for seed in 7 8; do
  python3 -I "$T/check_small.py" "$TOOL" "$T/edge_cases.txt" --shuffle-seed "$seed" >/dev/null
done

echo "== 3. 随机压力（暴力核对，小而密）：300 篇 / 1500 条修订单，4 种送达顺序 =="
python3 -I "$T/gen_stress.py" --submissions 300 --ops 1500 --seed 42 \
  > "$WORK/stress.txt"
python3 -I "$T/check_small.py" "$TOOL" "$WORK/stress.txt" >/dev/null
for seed in 11 22 33; do
  python3 -I "$T/check_small.py" "$TOOL" "$WORK/stress.txt" \
    --shuffle-seed "$seed" >/dev/null
done
echo "    4 种送达顺序全部与暴力重算一致"

echo "== 4. 中规模原生自检：8000 篇，含更正与批次，依赖内置 O(n^2) SELFCHECK =="
"$ROOT/build/loadgen" --submissions 8000 --corrections 1000 --seed 9 \
  --batched 200 > "$WORK/mid.txt"
"$TOOL" < "$WORK/mid.txt" | grep -v '^REPORT' > "$WORK/mid.out"
if ! grep -q '^SELFCHECK OK' "$WORK/mid.out"; then
  echo "FAIL: 中规模 SELFCHECK 不一致" >&2
  cat "$WORK/mid.out" >&2
  exit 1
fi
echo "    SELFCHECK 全部通过，末行：$(tail -1 "$WORK/mid.out")"

echo "== 5. 协议错误处理 =="
if "$TOOL" < <(printf 'PUT x 1 4096 1\n') 2>"$WORK/err"; then
  echo "FAIL: 越界分数未被拒绝" >&2; exit 1
fi
if "$TOOL" < <(printf 'COMMIT\n') 2>/dev/null; then
  echo "FAIL: 无 BEGIN 的 COMMIT 未被拒绝" >&2; exit 1
fi
if "$TOOL" < <(printf 'BEGIN\nBEGIN\n') 2>/dev/null; then
  echo "FAIL: 嵌套 BEGIN 未被拒绝" >&2; exit 1
fi

echo "ALL TESTS PASSED"

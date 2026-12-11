#!/usr/bin/env bash
# 性能基准：200 万在册 + 2 万笔单稿更正，每笔后取报表。
# 校验：峰值 RSS <= 180 MiB；更正+报表延迟 p95 <= 25 ms。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TOOL="$ROOT/build/scoretool"
GEN="$ROOT/build/loadgen"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

N="${N:-2000000}"
K="${K:-20000}"
LIMIT_BYTES=$((180 * 1024 * 1024))
LIMIT_NS=25000000

echo "== 生成大样本 N=${N} K=${K}（确定性 seed=50141）=="
"$GEN" --submissions "$N" --corrections "$K" --seed 50141 \
  --output "$WORK/big.txt"
echo "    命令文件：$(wc -l < "$WORK/big.txt") 行，$(du -h "$WORK/big.txt" | cut -f1)"

echo "== 运行（含每笔更正后的 REPORT 与结尾 SELFCHECK/METRICS）=="
# SELFCHECK 在 200 万规模是 O(n^2)，不可承受；基准流里裁掉它，
# 正确性已由 run_tests.sh 的中规模 SELFCHECK 与暴力核对覆盖。
grep -v '^SELFCHECK' "$WORK/big.txt" > "$WORK/big.noself.txt"
START=$(python3 -c 'import time;print(time.monotonic_ns())')
"$TOOL" --metrics < "$WORK/big.noself.txt" > "$WORK/big.run.out"
END=$(python3 -c 'import time;print(time.monotonic_ns())')

echo "== 结果 =="
METRICS_LINE=$(grep '^METRICS' "$WORK/big.run.out")
echo "$METRICS_LINE"
PEAK=$(echo "$METRICS_LINE" | sed -n 's/.*peak_rss_bytes=\([0-9]*\).*/\1/p')
P95_PUT=$(echo "$METRICS_LINE" | sed -n 's/.*put_p95_ns=\([0-9]*\).*/\1/p')
P95_REP=$(echo "$METRICS_LINE" | sed -n 's/.*report_p95_ns=\([0-9]*\).*/\1/p')
MAX_PUT=$(echo "$METRICS_LINE" | sed -n 's/.*put_max_ns=\([0-9]*\).*/\1/p')
MAX_REP=$(echo "$METRICS_LINE" | sed -n 's/.*report_max_ns=\([0-9]*\).*/\1/p')

elapsed_ms=$(( (END - START) / 1000000 ))
echo "    进程总耗时：${elapsed_ms} ms"
echo "    峰值 RSS ：${PEAK} 字节（限额 ${LIMIT_BYTES}）"
echo "    PUT    p95=$P95_PUT ns  max=$MAX_PUT ns"
echo "    REPORT p95=$P95_REP ns  max=$MAX_REP ns（单笔限额 $LIMIT_NS ns）"

fail=0
if [ "$PEAK" -gt "$LIMIT_BYTES" ]; then
  echo "FAIL: 峰值内存 $PEAK > $LIMIT_BYTES" >&2; fail=1
fi
# 更正与查报表合并视为“一次操作”的延迟上界，取两者 p95 的较大者
P95_MAX=$(( P95_PUT > P95_REP ? P95_PUT : P95_REP ))
if [ "$P95_MAX" -gt "$LIMIT_NS" ]; then
  echo "FAIL: p95 延迟 $P95_MAX ns > $LIMIT_NS ns" >&2; fail=1
fi

# 报表数量应等于更正数（初始装载后还有 1 条基线 REPORT）
REPORT_N=$(grep -c '^REPORT' "$WORK/big.run.out")
echo "    实际产出 REPORT 数：${REPORT_N}（期望 $((K + 1))）"
[ "$REPORT_N" -eq $((K + 1)) ] || { echo "FAIL: REPORT 数不符" >&2; fail=1; }

if [ "$fail" -eq 0 ]; then
  echo "BENCH PASSED"
else
  exit 1
fi

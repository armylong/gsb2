#!/usr/bin/env bash
# 本地复算：生成可还原 >=200 万织行的清单，全量处理并输出，
# 校验 (1) 织行确实逐条输出、没有略过；(2) 峰值内存 <= 64MiB。
# 不依赖任何外部服务，只用本机 Go 工具链。
set -euo pipefail

cd "$(dirname "$0")/.."
BIN="$(mktemp -d)"
trap 'rm -rf "$BIN"' EXIT

go build -o "$BIN/colcheck" ./cmd/colcheck
go build -o "$BIN/hugegen" ./cmd/hugegen

MANIFEST="$BIN/huge.txt"
OUT="$BIN/huge.out"
ERR="$BIN/huge.err"
"$BIN/hugegen" > "$MANIFEST"

# 64MiB 上限（KiB）。
LIMIT_KIB=$((64 * 1024))

echo ">> 处理全量清单（含逐条织行输出）..."
set +e
if [[ "$(uname -s)" == "Darwin" ]]; then
  # macOS /usr/bin/time -l 的 maximum resident set size 单位是字节。
  /usr/bin/time -l "$BIN/colcheck" -memstats "$MANIFEST" > "$OUT" 2> "$ERR"
  RC=$?
  PEAK_BYTES=$(awk '/maximum resident set size/ {print $1; exit}' "$ERR")
  PEAK_KIB=$((PEAK_BYTES / 1024))
else
  # GNU time -v 的 Maximum resident set size 单位是 KiB。
  /usr/bin/time -v "$BIN/colcheck" -memstats "$MANIFEST" > "$OUT" 2> "$ERR"
  RC=$?
  PEAK_KIB=$(awk '/Maximum resident set size/ {print $NF; exit}' "$ERR")
fi
set -e

ROW_LINES=$(grep -c '^织行 ' "$OUT" || true)
DECLARED=$(grep '^织行数:' "$OUT" | awk '{s+=$2} END {print s+0}')

echo ">> 逐条织行输出数: $ROW_LINES"
echo ">> 清单声明织行数: $DECLARED"
echo ">> 峰值常驻内存:   ${PEAK_KIB}KiB（上限 ${LIMIT_KIB}KiB）"

[[ "$RC" == 0 ]] || { echo "工具返回非零退出码 $RC"; cat "$ERR"; exit 1; }
[[ "$ROW_LINES" -ge 2000000 ]] || { echo "织行输出不足 200 万"; exit 1; }
[[ "$ROW_LINES" == "$DECLARED" ]] || { echo "输出行数与声明不符（存在略过）"; exit 1; }
[[ "$PEAK_KIB" -gt 0 && "$PEAK_KIB" -le "$LIMIT_KIB" ]] || { echo "峰值内存超过 64MiB"; exit 1; }

echo ">> OK: 全量逐行输出，峰值内存 ${PEAK_KIB}KiB <= 64MiB"

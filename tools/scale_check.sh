#!/usr/bin/env bash
# 需求 6 的本机规模验收：6 万条开机记录 / 300 万有效采样（含 12 万长记录、
# 空记录、单采样、停采缺口），8 路并发；验证：
#   1. 结构与顺序：输出 6 万条记录、风险总数 300 万、seq 与输入有效采样逐一对应；
#   2. 数值一致性：concurrency=1 vs 8、整记录一段 vs 默认 4096 分段，输出字节级一致；
#   3. 独立 oracle 对含 12 万长记录的子集核对（容差 1e-9）；
#   4. 峰值 RSS <= 128 MiB（子进程 rusage 与进程自报两处证据）。
#
# 在仓库根目录执行： bash tools/scale_check.sh
# 产物全部落在 tmp/scale/（已被 .gitignore 忽略），结束时清理大体积中间文件。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
T="$ROOT/tmp/scale"
mkdir -p "$T"

BIN="$ROOT/tmp/pumprisk"
GEN="$ROOT/tmp/genscale"
PARAMS="$ROOT/config/model_params.json"

echo "== [1/6] 构建 =="
go build -o "$BIN" ./cmd/pumprisk
go build -o "$GEN" ./cmd/genscale

echo "== [2/6] 生成 60000 记录 / 3000000 有效采样数据集 =="
"$GEN" --out "$T/batch.jsonl" --records 60000 --valid 3000000 \
  --long-samples 120000 --long-at 0 --empty 240 --one 2400 --seed 49444 \
  | tee "$T/manifest.json"
DATA_BYTES="$(wc -c < "$T/batch.jsonl" | tr -d ' ')"
echo "数据集大小: $((DATA_BYTES/1024/1024)) MiB ($DATA_BYTES bytes)"

echo "== [3/6] 8 路并发正式跑（子进程 rusage 测峰值内存，预算 128 MiB） =="
python3 -I tools/run_mem.py --limit-mib 128 -- \
  "$BIN" batch --input "$T/batch.jsonl" --params "$PARAMS" \
  --concurrency 8 --segment-samples 4096 --window-samples 262144 \
  --format jsonl --output "$T/out_c8.jsonl" --stats-file "$T/stats_c8.json" \
  2> "$T/run_c8.stderr" | tee "$T/mem_c8.txt"
cat "$T/run_c8.stderr"

echo "== [4/6] 对照跑：concurrency=1 与 整条一段 =="
"$BIN" batch --input "$T/batch.jsonl" --params "$PARAMS" \
  --concurrency 1 --segment-samples 4096 --output "$T/out_c1.jsonl" \
  2> "$T/run_c1.stderr"
"$BIN" batch --input "$T/batch.jsonl" --params "$PARAMS" \
  --concurrency 8 --segment-samples 100000000 --output "$T/out_whole.jsonl" \
  2> "$T/run_whole.stderr"
cat "$T/run_c1.stderr" "$T/run_whole.stderr"

echo "== [5/6] 字节级一致性 + 结构/顺序/总数核对 =="
cmp "$T/out_c1.jsonl" "$T/out_c8.jsonl"
echo "cmp c1 vs c8: 字节一致"
cmp "$T/out_c1.jsonl" "$T/out_whole.jsonl"
echo "cmp c1(4096分段) vs c8(整条一段): 字节一致"
python3 -I tools/check_scale.py --input "$T/batch.jsonl" --output "$T/out_c8.jsonl" \
  --expected-valid 3000000

echo "== [6/6] 独立 Python oracle 子集核对（前 300 条，含 12 万长记录与掉压记录） =="
head -n 300 "$T/batch.jsonl" > "$T/subset.jsonl"
"$BIN" batch --input "$T/subset.jsonl" --params "$PARAMS" \
  --concurrency 8 --segment-samples 4096 --output "$T/subset_go.jsonl" 2>/dev/null
python3 -I tools/oracle.py batch --input "$T/subset.jsonl" --params "$PARAMS" \
  --output "$T/subset_oracle.jsonl"
python3 -I tools/compare.py "$T/subset_go.jsonl" "$T/subset_oracle.jsonl" \
  --tol 1e-9 --check-order

echo "== 内存预算复核（进程自报 rusage） =="
python3 -I - "$T/stats_c8.json" <<'PY'
import json, sys
rep = json.load(open(sys.argv[1], encoding="utf-8"))
rss = rep["max_rss_mib"]
s = rep["stats"]
print(f"进程自报峰值 RSS = {rss:.2f} MiB; 用时 {rep['wall_seconds']}s")
print(f"记录读取 {s['records_read']} 交付 {s['records_delivered']} (空 {s['empty_records']}); "
      f"唯一风险 {s['risks_unique']}; 告警 {s['alerts']}; 重复段 {s['duplicate_segment_arrivals']}, "
      f"重复样本 {s['duplicate_sample_hits']}")
assert rss <= 128.0, f"峰值 RSS {rss} MiB 超过 128 MiB 预算"
assert s["records_delivered"] == 60000
assert s["risks_unique"] == 3000000
print("MEMORY_OK: 峰值 RSS 在 128 MiB 以内")
PY

# 清理大体积对照产物，保留数据集、正式输出与全部报告。
rm -f "$T/out_c1.jsonl" "$T/out_whole.jsonl" "$T/subset.jsonl" \
      "$T/subset_go.jsonl" "$T/subset_oracle.jsonl"
echo
echo "SCALE_OK: 60000 记录 / 3000000 采样全部交付，顺序与对齐正确，"
echo "          并发/分段结果字节一致，oracle 对齐 <=1e-9，峰值内存 <=128MiB。"
echo "产物目录: $T (batch.jsonl, out_c8.jsonl, manifest.json, stats_c8.json, mem_c8.txt, *.log)"

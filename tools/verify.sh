#!/usr/bin/env bash
# 需求 2/3/4/5 的小样级端到端核对：
#   - go vet + 全部 Go 测试（含与 Python 独立 oracle 的黄金比对）
#   - 固定参数小样：single 与 batch 同口径；Go 与 Python 独立实现对齐 1e-9
#   - 两套模型参数（默认 + 更换参数）走同样核对
#   - 不同并发/分段大小输出逐位一致（cmp）
#   - 真实子进程分段链（状态 JSON 检查点跨批次）与单条一致
#   - chaos：段失败 + 迟到旧结果的幂等去重
#
# 在仓库根目录执行： bash tools/verify.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BIN="$ROOT/tmp/pumprisk"
V="$ROOT/tmp/verify"
SMALL="$ROOT/testdata/small"
mkdir -p "$V"

echo "== [1/7] gofmt / vet / test =="
UNFMT="$(gofmt -l cmd internal)"
if [ -n "$UNFMT" ]; then
  echo "以下文件未格式化，请先运行 make fmt:" >&2
  echo "$UNFMT" >&2
  exit 1
fi
go vet ./...
go test ./... -count=1 -timeout 180s

echo "== [2/7] 构建 CLI =="
go build -o "$BIN" ./cmd/pumprisk

run_param_checks() {
  local TAG="$1" PARAMS="$2"
  echo "== [3/7] 参数集 $TAG: $PARAMS =="

  "$BIN" single --input "$SMALL/single_record.json" --params "$PARAMS" \
    --output "$V/single_${TAG}.json"

  "$BIN" batch --input "$SMALL/batch.jsonl" --params "$PARAMS" \
    --concurrency 1 --segment-samples 4096 --output "$V/base_${TAG}.jsonl"

  "$BIN" batch --input "$SMALL/batch.jsonl" --params "$PARAMS" \
    --concurrency 8 --segment-samples 4096 --output "$V/c8_${TAG}.jsonl"

  "$BIN" batch --input "$SMALL/batch.jsonl" --params "$PARAMS" \
    --concurrency 8 --segment-samples 7 --output "$V/seg7_${TAG}.jsonl"

  python3 -I tools/oracle.py batch --input "$SMALL/batch.jsonl" --params "$PARAMS" \
    --output "$V/oracle_${TAG}.jsonl"
  python3 -I tools/oracle.py one --input "$SMALL/single_record.json" --params "$PARAMS" \
    --output "$V/oracle_single_${TAG}.json"

  # 同分段、不同并发：输出必须字节级一致（确定性运算顺序）。
  cmp "$V/base_${TAG}.jsonl" "$V/c8_${TAG}.jsonl"
  # 不同分段大小：概率/告警语义一致（Go 侧实际逐位）。
  python3 -I tools/compare.py "$V/base_${TAG}.jsonl" "$V/seg7_${TAG}.jsonl" \
    --tol 1e-12 --check-order
  # Go 批量 vs 独立 Python 参考实现：题目要求容差 1e-9。
  python3 -I tools/compare.py "$V/c8_${TAG}.jsonl" "$V/oracle_${TAG}.jsonl" \
    --tol 1e-9 --check-order
  # Go 单条 vs Python 单条参考。
  python3 -I tools/compare.py "$V/single_${TAG}.json" "$V/oracle_single_${TAG}.json" \
    --tol 1e-9
  # 单条入口与批量入口中同一记录一致（从批量结果抽出该记录）。
  python3 -I - "$V/c8_${TAG}.jsonl" "$V/decline_from_batch_${TAG}.jsonl" <<'PY'
import json, sys
src, dst = sys.argv[1], sys.argv[2]
with open(src, encoding="utf-8") as f, open(dst, "w", encoding="utf-8") as out:
    for line in f:
        r = json.loads(line)
        if r["record_id"] == "R-PAIR-DECLINE":
            out.write(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n")
            break
PY
  python3 -I tools/compare.py "$V/single_${TAG}.json" "$V/decline_from_batch_${TAG}.jsonl" \
    --tol 1e-12
}

run_param_checks default "$ROOT/config/model_params.json"
run_param_checks alt "$ROOT/config/model_params_alt.json"

echo "== [4/7] 跨进程分段链（每段独立调用 segment + JSON 状态检查点） =="
python3 -I tools/segment_chain.py --binary "$BIN" \
  --record "$SMALL/single_record.json" \
  --params "$ROOT/config/model_params.json" --seg-size 5 \
  --output "$V/chain_seg5.json"
python3 -I tools/compare.py "$V/single_default.json" "$V/chain_seg5.json" --tol 1e-9

echo "== [5/7] chaos：R-MIX-LONG 第 1 段首试失败且迟到旧结果到达 =="
"$BIN" batch --input "$SMALL/batch.jsonl" --params "$ROOT/config/model_params.json" \
  --concurrency 1 --segment-samples 20 --output "$V/base_seg20.jsonl" 2>/dev/null
"$BIN" chaos --input "$SMALL/batch.jsonl" --params "$ROOT/config/model_params.json" \
  --concurrency 1 --segment-samples 20 \
  --fail-record R-MIX-LONG --fail-segment 1 \
  --report "$V/chaos_report.json" --output "$V/chaos_out.jsonl" 2>"$V/chaos_stderr.log"
python3 -I tools/compare.py "$V/base_seg20.jsonl" "$V/chaos_out.jsonl" --tol 1e-12 --check-order
python3 -I - "$V/chaos_report.json" <<'PY'
import json, sys
rep = json.load(open(sys.argv[1], encoding="utf-8"))
s = rep["stats"]
assert s["late_result_arrivals"] == 1, s
assert s["segment_retries"] >= 1, s
assert s["duplicate_segment_arrivals"] == 1, s
assert s["duplicate_sample_hits"] == 20, s
assert s["risks_unique"] == 151, s
print(f"chaos 去重计数正确: {s}")
PY

echo "== [6/8] 因果冻结端到端核对（篡改尾部读数，前部风险必须保持） =="
python3 -I tools/mutate_check.py --binary "$BIN" \
  --input "$SMALL/batch.jsonl" --params "$ROOT/config/model_params.json" \
  --workdir "$V"

echo "== [7/8] 内置 selftest（同读数不同历史/因果冻结/分段一致/确定性） =="
"$BIN" selftest --params "$ROOT/config/model_params.json" > "$V/selftest.json"
python3 -I - "$V/selftest.json" <<'PY'
import json, sys
rep = json.load(open(sys.argv[1], encoding="utf-8"))
assert rep["ok"], rep
for c in rep["checks"]:
    print(f"  - {c['name']}: ok={c['ok']} | {c['detail']}")
PY

echo "== [8/8] 小样关键现象摘录 =="
python3 -I - "$V/c8_default.jsonl" <<'PY'
import json, sys
recs = {}
for line in open(sys.argv[1], encoding="utf-8"):
    r = json.loads(line)
    recs[r["record_id"]] = r
for rid in ("R-PAIR-STABLE", "R-PAIR-DECLINE", "R-CAUSAL-DEMO", "R-EMPTY-01",
            "R-ONE-01", "R-GAPS-01", "R-MIX-LONG", "R-MIX-SHORT"):
    r = recs[rid]
    print(f"{rid} ({r['pump_id']}): risks={len(r['risks'])} "
          f"alerts={[x['seq'] for x in r['risks'] if x['alert']]}")
def show(rid, seq, label):
    for x in recs[rid]["risks"]:
        if x["seq"] == seq:
            print(f"  {label}: {rid} seq={seq} p={x['probability']:.12f} alert={x['alert']}")
show("R-PAIR-STABLE", 24, "同一快照 S=(0.36,0.78,108,1420) · 长期平稳历史")
show("R-PAIR-DECLINE", 14, "同一快照 S=(0.36,0.78,108,1420) · 连续掉压历史")
PY

echo
echo "VERIFY_OK: 全部小样核对、双参数口径、并发/分段一致性、分段链与 chaos 去重通过。"

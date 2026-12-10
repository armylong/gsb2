#!/usr/bin/env bash
# 可重现的长拍摄端到端验证（对应需求 2、3、4、5）。
#
# 默认输入: 25 张 x 128 MiB = 3200 MiB (3.125 GiB / 3.36 GB)，固定 seed，
# 每次运行字节完全一致。为控制磁盘占用，中间导出目录比对完即删，源输入在
# 最后一次摄入后删除；JSON 证据全部保留在 WORK。
#
# 流程:
#   1. 生成确定性长拍摄输入 + manifest；
#   2. 同一归档先只接收 1-6 号（批次结束前先看的几张），导出并留存哈希报告；
#   3. 同一归档全量摄入：1-6 重发去重、7-25 补齐；再跑一次验证幂等；
#   4. 比对早期 1-6 与补齐后同编号导出哈希；两次中间三张预览目录逐字节一致；
#   5. 用 CLI 自报峰值 RSS 校验中间三张预览 <= 96 MiB；
#   6. 扫描 testdata/cases 畸形样例目录，确认诊断定位与续扫健康文件。
#
# 可用 PSQ_WORK=/path 改变工作目录（默认 repo/tmp/longshot，已被 .gitignore）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
WORK="${PSQ_WORK:-$ROOT/tmp/longshot}"
BUDGET_BYTES=$((96 * 1024 * 1024))
SEED="${PSQ_LONG_SEED:-20261211}"
COUNT="${PSQ_LONG_COUNT:-25}"
SIZE="${PSQ_LONG_SIZE:-128MiB}"

mkdir -p "$WORK"
PSQ="$WORK/psq"
GENLONG="$WORK/genlong"

echo "[1/7] 构建 psq 与 genlong"
go build -o "$PSQ" "$ROOT/cmd/psq"
go build -o "$GENLONG" "$ROOT/cmd/genlong"

echo "[2/7] 生成可重现长拍摄输入 (seed=$SEED count=$COUNT size=$SIZE)"
"$GENLONG" --out "$WORK/input" --seed "$SEED" --count "$COUNT" \
  --photo-size "$SIZE" --shoot LONG-SHOOT-20261211-3GB \
  --created-at 2026-12-11T00:00:00Z

python3 - "$WORK/input/manifest.json" "${PSQ_MIN_GIB:-3}" <<'PY' > "$WORK/manifest-summary.txt"
import json, sys
m = json.load(open(sys.argv[1]))
min_gib = float(sys.argv[2])
print(f"total_bytes={m['total_bytes']}")
print(f"photo_size={m['photo_size']}")
print(f"giB={m['total_bytes']/1073741824:.3f}")
assert m["total_bytes"] > int(min_gib * 1024**3), f"long shoot must exceed {min_gib} GiB"
PY
cat "$WORK/manifest-summary.txt"

ARC="$WORK/longshot.psq"

echo "[3/7] 阶段一：同一归档先接收 1-6 号并导出"
"$PSQ" ingest --archive "$ARC" --manifest "$WORK/input/manifest.json" \
  --seqs 1-6 --json > "$WORK/stage1-ingest.json"
"$PSQ" list --archive "$ARC" --json > "$WORK/stage1-list.json"
"$PSQ" export --archive "$ARC" --out "$WORK/stage1-export" --seqs 1-6 \
  > "$WORK/stage1-export.json"
STAGE1_SEQS="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(",".join(str(r["seq"]) for r in d["records"]))' "$WORK/stage1-list.json")"
echo "      阶段一可见编号: $STAGE1_SEQS"
[ "$STAGE1_SEQS" = "1,2,3,4,5,6" ]
# 留存哈希报告后删除大导出目录（最终比对用 JSON 里的 sha256 + 最终实读）。
cp "$WORK/stage1-export/export-manifest.json" "$WORK/stage1-manifest.json"
rm -rf "$WORK/stage1-export"

echo "[4/7] 设备补齐：同一归档全量摄入（1-6 重发去重，7..$COUNT 新增），再重跑一次"
"$PSQ" ingest --archive "$ARC" --manifest "$WORK/input/manifest.json" \
  --json > "$WORK/full-ingest.json"
"$PSQ" ingest --archive "$ARC" --manifest "$WORK/input/manifest.json" \
  --json > "$WORK/reesend-ingest.json"
python3 - "$WORK/full-ingest.json" "$WORK/reesend-ingest.json" "$COUNT" <<'PY'
import json, sys
first = json.load(open(sys.argv[1]))
second = json.load(open(sys.argv[2]))
count = int(sys.argv[3])
new_count = count - 6
assert first["added"] == new_count, first
assert first["duplicated"] == 6, first
assert first["failed"] == 0, first
assert second["added"] == 0 and second["duplicated"] == count and second["failed"] == 0, second
print(f"      首次补齐: added={first['added']} duplicate={first['duplicated']}; "
      f"二次重发: duplicate={second['duplicated']}")
PY
# 源输入此后不再需要，释放磁盘。
rm -rf "$WORK/input"

echo "[5/7] 编号稳定与导出确定性"
"$PSQ" list --archive "$ARC" --json > "$WORK/final-list.json"
python3 - "$WORK/final-list.json" "$COUNT" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
count = int(sys.argv[2])
seqs = [r["seq"] for r in d["records"]]
assert seqs == list(range(1, count + 1)), seqs
print(f"      整包打开编号: 1..{count}（与边接收边看的 1..6 一致且未漂移）")
PY
"$PSQ" export --archive "$ARC" --out "$WORK/final-early" --seqs 1-6 \
  > "$WORK/final-early-export.json"
python3 - "$WORK/stage1-manifest.json" "$WORK/final-early/export-manifest.json" <<'PY'
import json, sys
early = {p["seq"]: p for p in json.load(open(sys.argv[1]))["photos"]}
final = {p["seq"]: p for p in json.load(open(sys.argv[2]))["photos"]}
assert set(early) == set(final) == {1, 2, 3, 4, 5, 6}
for seq, e in early.items():
    f = final[seq]
    assert e["file"] == f["file"], (seq, e["file"], f["file"])
    assert e["size"] == f["size"] and e["sha256"] == f["sha256"], seq
print("      早期 1-6 的文件名/大小/SHA-256 与补齐后导出完全一致")
PY
rm -rf "$WORK/final-early"

"$PSQ" preview --archive "$ARC" --middle 3 --out "$WORK/preview-a" --json \
  > "$WORK/preview-a.json"
"$PSQ" preview --archive "$ARC" --middle 3 --out "$WORK/preview-b" --json \
  > "$WORK/preview-b.json"
diff -r "$WORK/preview-a" "$WORK/preview-b"
echo "      中间三张两次预览导出目录逐字节一致 (diff -r OK)"
python3 - "$WORK/preview-a.json" "$WORK/manifest-summary.txt" "$BUDGET_BYTES" <<'PY'
import json, sys
rep = json.load(open(sys.argv[1]))
summary = dict(line.split("=", 1) for line in open(sys.argv[2]).read().splitlines())
per = int(summary["photo_size"])
budget = int(sys.argv[3])
rss = rep["peak_rss_bytes"]
p = rep["preview"]
assert len(p["files"]) == 3
assert p["total_bytes"] == 3 * per, (p["total_bytes"], 3 * per)
assert rss > 0 and rss <= budget, f"RSS {rss} exceeds budget {budget}"
print(f"      中间三张: seqs {p['first_seq']}..{p['last_seq']} "
      f"files={len(p['files'])} bytes={p['total_bytes']} buffer={p['buffer_bytes']}B")
print(f"      peak RSS = {rss/1048576:.1f} MiB / budget 96 MiB")
PY
rm -rf "$WORK/preview-a" "$WORK/preview-b"

echo "[6/7] 畸形输入目录扫描：诊断定位 + 续扫健康文件"
set +e
"$PSQ" scan --dir "$ROOT/testdata/cases" --json > "$WORK/cases-scan.json"
SCAN_RC=$?
set -e
[ "$SCAN_RC" -eq 2 ]
python3 - "$WORK/cases-scan.json" <<'PY'
import json, sys
rep = json.load(open(sys.argv[1]))
assert rep["records"] == 12, rep["records"]
assert rep["healthy_files"] == 4 and rep["damaged_files"] == 3, \
    (rep["healthy_files"], rep["damaged_files"])
codes = {}
for f in rep["files"]:
    for d in (f.get("diagnostics") or []):
        codes[d["code"]] = codes.get(d["code"], 0) + 1
        if d["code"] in ("truncated_record", "checksum_mismatch", "bad_magic"):
            assert d["file"].endswith(".psq"), d
            assert d["offset_end"] > d["offset_start"], d
assert codes.get("truncated_record", 0) >= 1, codes
assert codes.get("checksum_mismatch", 0) >= 1, codes
assert codes.get("bad_magic", 0) >= 1, codes
assert codes.get("unknown_annotation", 0) >= 2, codes
assert codes.get("unknown_block_type", 0) >= 1, codes
assert codes.get("duplicate_record", 0) >= 1, codes
six = [f for f in rep["files"] if f["path"].endswith("06-next-healthy.psq")][0]
assert six["shoot_id"] == "SHOOT-NEXT-OK" and len(six["records"]) == 2, six
half = [f for f in rep["files"] if f["path"].endswith("02-half-photo.psq")][0]
assert half["shoot_id"] == "SHOOT-HALF" and len(half["records"]) == 2, half
print(f"      诊断码分布: {dict(sorted(codes.items()))}")
print("      02-half 保留 2 张完好照片; 06-next-healthy 在坏文件之后正常打开")
PY

echo "[7/7] 写证据摘要"
RSS="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["peak_rss_bytes"])' "$WORK/preview-a.json")"
TOTAL="$(sed -n 's/^total_bytes=//p' "$WORK/manifest-summary.txt")"
cat > "$WORK/CHECK-REPORT.txt" <<EOF
psq long-shot verification OK
seed=$SEED count=$COUNT size=$SIZE total_bytes=$TOTAL
archive=$ARC
stage1_seqs=$STAGE1_SEQS
peak_rss_bytes=$RSS
budget_bytes=$BUDGET_BYTES
scan_exit=$SCAN_RC
EOF

echo
echo "ALL LONG-SHOT CHECKS PASSED"
echo "证据目录: $WORK (CHECK-REPORT.txt, *.json)"
echo "归档保留: $ARC ($(du -h "$ARC" | cut -f1)); 清理全部大文件: rm -rf '$WORK'"

#!/usr/bin/env bash
# 镶嵌画图案包工具的一键验收：格式检查、单测、端到端需求核对、
# 8100 万格内存预算测试，以及 /usr/bin/time -l 的独立 RSS 证据。
# 用法: bash scripts/acceptance.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

say() { printf '\n================ %s ================\n' "$*"; }

say "1/8 gofmt / vet / 编译"
UNFMT="$(gofmt -l cmd internal)"
if [ -n "$UNFMT" ]; then
  echo "以下文件未格式化: $UNFMT" >&2
  exit 1
fi
go vet ./...
go build -o bin/mosaic ./cmd/mosaic

say "2/8 单元与对抗测试（含百万行长/百万行高边界）"
go test ./... -count=1 -timeout 300s

say "3/8 重新生成示例与全套损坏样本（确定性）"
./bin/mosaic fixture --out examples
# 再生成一次，确认已提交的示例字节稳定（fixture 全部确定性输出）
cp -R examples "$TMP/examples-first"
./bin/mosaic fixture --out examples
if ! diff -rq "$TMP/examples-first" examples >/dev/null; then
  echo "fixture 重复生成结果不一致" >&2
  exit 1
fi
echo "fixture 重复生成字节一致"

say "4/8 需求1/2：文本导入确定性、换色最后生效、读写校对"
./bin/mosaic import -i examples/sample.legacy.txt -o "$TMP/a.mpk"
./bin/mosaic import -i examples/sample.legacy.txt -o "$TMP/b.mpk"
cmp "$TMP/a.mpk" "$TMP/b.mpk"
echo "同一文本重复导入 -> 字节一致"
./bin/mosaic verify -f examples/sample.mpk --rewrite "$TMP/sample.r1.mpk" --json > "$TMP/v.json"
grep -q '"ok": true' "$TMP/v.json"
./bin/mosaic verify -f examples/sample.mpk --rewrite "$TMP/sample.r2.mpk" >/dev/null
cmp "$TMP/sample.r1.mpk" "$TMP/sample.r2.mpk"
echo "verify+rewrite 校对通过且重写包字节稳定"
# 同格多次覆盖：(2,1) 终值必须是最后一次的 3
./bin/mosaic extract -f examples/sample.mpk -i 1 --format raw -o "$TMP/p1.raw"
python3 -I - "$TMP/p1.raw" <<'PY'
import struct, sys
d = open(sys.argv[1], 'rb').read()
assert len(d) == 6*4*4, len(d)
grid = struct.unpack('<%dI' % (6*4), d)
assert grid[1*6 + 2] == 3, grid[1*6 + 2]   # 两次 @patch 后最后值
assert grid[0*6 + 0] == 7                  # 键值换色
assert grid[0*6 + 2] == 0                  # 透明格
print('patch last-wins / transparent OK: cell(2,1)=', grid[1*6+2])
PY

say "5/8 需求3：损坏定位 + 合法幅独立读取 + 跨包隔离"
check_diag() { # file expected-fragment
  local out
  out="$(./bin/mosaic list -f "$1" 2>&1 || true)"
  echo "$out" | grep -qF "$2" || { echo "诊断缺少 '$2' in $1:" >&2; echo "$out" >&2; exit 1; }
  echo "  $1 -> $2"
}
check_diag examples/bad-truncated.mpk     "第2幅 [base-row:6]"
check_diag examples/bad-row-crc.mpk        "第2幅 [base-row:1]"
check_diag examples/bad-header-crc.mpk     "第2幅 [image-header]"
check_diag examples/bad-patch-crc.mpk    "第2幅 [patch-record:1]"
check_diag examples/bad-size.mpk          "[base-row:2]"
check_diag examples/bad-encoding.mpk      "[base-row:1]"
check_diag examples/bad-oversize.mpk     "超过允许上限"
check_diag examples/bad-rowlen.mpk         "行块声明长度"
./bin/mosaic list -f examples/bad-magic.mpk 2>&1 | grep -q "不是 MOSAICPK 包" \
  && echo "  bad-magic -> 包头魔数诊断"
# 坏包中第 3 幅必须能独立取出，raw 恰为 12x12x4
./bin/mosaic extract -f examples/bad-row-crc.mpk -i 3 --format raw -o "$TMP/survivor.raw" 2>/dev/null
test "$(wc -c < "$TMP/survivor.raw" | tr -d ' ')" = "$((12*12*4))"
echo "  bad-row-crc 中第3幅独立提取成功，576 字节"
# 健康目录批量处理（一个进程多个包）
./bin/mosaic batch -d examples/cases | grep -q "批次完成: 2 个包，0 个存在损坏幅"
echo "  batch 健康目录通过"

say "6/8 需求4：旧版 v1 回读与极限尺寸（由 go test 覆盖）"
./bin/mosaic verify -f examples/cases/old-v1.mpk --rewrite "$TMP/v1.mpk" >/dev/null
./bin/mosaic extract -f examples/cases/old-v1.mpk -i 1 2>/dev/null | cmp - <(./bin/mosaic extract -f "$TMP/v1.mpk" -i 1 2>/dev/null)
echo "  旧版二进制 v1 -> v2 终格一致"

say "7/8 需求5：8100 万格包 + 80MiB 进程内存预算（子进程 wait4 实测）"
MOSAIC_RUN_BIG=1 MOSAIC_BIN="$ROOT/bin/mosaic" \
  go test ./internal/mosaic/ -run TestBigPackageMemoryBudget -v -count=1 -timeout 600s \
  | tee docs/big-memory-test.txt | grep -E 'RSS|PASS|FAIL'

say "8/8 独立 RSS 旁证：/usr/bin/time -l（81M 包完整重写）"
mkdir -p docs
MEMDIR="$ROOT/tmp/mem-evidence"
mkdir -p "$MEMDIR"
./bin/mosaic gen -o "$MEMDIR/big.mpk" --spec '20000x2000:seed=1:patches=2000,10000x4100:seed=2:patches=3000'
{
  echo "# /usr/bin/time -l 独立测量 (Darwin, peak memory footprint 单位为字节)"
  echo "# 时间: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo
  echo "## verify --rewrite (完整读写校对)"
  /usr/bin/time -l ./bin/mosaic verify -f "$MEMDIR/big.mpk" --rewrite "$MEMDIR/big.r.mpk" >/dev/null
  echo "exit=$?"
  echo
  echo "## extract 小区域 (第2幅中心 512x256 raw)"
  /usr/bin/time -l ./bin/mosaic extract -f "$MEMDIR/big.mpk" -i 2 \
    -x0 5000 -y0 2050 -w 512 -h 256 --format raw -o "$MEMDIR/reg.raw" >/dev/null
  echo "exit=$? region_bytes=$(wc -c < "$MEMDIR/reg.raw" | tr -d ' ')"
  echo
  echo "## export final -> /dev/null"
  /usr/bin/time -l ./bin/mosaic export -f "$MEMDIR/big.mpk" --mode final -o /dev/null >/dev/null
  echo "exit=$?"
} 2>&1 | tee docs/memory-evidence.txt
rm -rf "$MEMDIR"

say "全部验收通过 ✅"
echo "证据: docs/big-memory-test.txt, docs/memory-evidence.txt, docs/VERIFICATION.md"

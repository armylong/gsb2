#!/usr/bin/env bash
# e2e.sh — RUGA 工具链端到端自测
# 覆盖: C 单测; 正常档清单/核对/JSON/像素/来源图; 清单构建; 往返保真;
#       六类畸形档诊断与版本隔离; >1GB 档局部读取的 40MB 内存闸门。
# 用法: tests/e2e.sh [--asan]   (--asan 时跳过 >1GB 场景，配合 make asan)
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
B="$ROOT/build"
R="$B/ruga"; MK="$B/ruga-mk"; MT="$B/memrun"; IC="$B/imgcheck"; RT="$B/rugatest"
ASAN=0; [ "${1:-}" = "--asan" ] && ASAN=1

if [ ! -x "$R" ] || [ ! -x "$MK" ] || [ ! -x "$MT" ] || [ ! -x "$IC" ] || [ ! -x "$RT" ]; then
  echo "==> 构建缺失，先执行 make all"
  make -C "$ROOT" all >/dev/null
fi

T="$(mktemp -d /tmp/ruga-e2e.XXXXXX)"
cleanup() { if [ "${KEEP:-0}" != "1" ]; then rm -rf "$T"; fi; }
trap cleanup EXIT

PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  \033[32m✓\033[0m %s\n' "$*"; }
bad()  { FAIL=$((FAIL+1)); printf '  \033[31m✗ %s\033[0m\n' "$*" >&2; }
# assert_eq <actual> <expected> <label>
assert_eq() {
  if [ "$1" = "$2" ]; then ok "$3"; else bad "$3：期望 [$2] 实际 [$1]"; fi
}
assert_rc0() { if [ "$1" -eq 0 ]; then ok "$2（退出码 0）"; else bad "$2：退出码 $1"; fi; }
assert_rcN() { if [ "$1" -eq "$2" ]; then ok "$3（退出码 $2）"; else bad "$3：期望退出码 $2，实际 $1"; fi; }
assert_contains() {
  if printf '%s' "$1" | grep -Fq -- "$2"; then ok "$3"; else bad "$3：输出中缺少 [$2]"; fi
}
assert_grep() {
  if printf '%s' "$1" | grep -Eq -- "$2"; then ok "$3"; else bad "$3：输出未匹配 /$2/"; fi
}
assert_not_contains() {
  if printf '%s' "$1" | grep -Fq -- "$2"; then bad "$3：不应包含 [$2]"; else ok "$3"; fi
}

echo "==> [0] C 单元/对抗测试"
if [ "$ASAN" = "1" ]; then
  ASAN_OPTIONS=detect_leaks=0 "$RT" >"$T/rt.txt" 2>&1; rc=$?
else
  "$RT" >"$T/rt.txt" 2>&1; rc=$?
fi
assert_rc0 $rc "rugatest 全部通过"
tail -2 "$T/rt.txt" | sed 's/^/    /'

echo "==> [1] 丰富演示档：list / verify / trust / JSON"
"$MK" demo "$T/demo.ruga" >/dev/null
"$R" verify "$T/demo.ruga" >"$T/verify.txt" 2>&1; vrc=$?
assert_rc0 $vrc "正常档 verify 退出 0"
assert_contains "$(cat "$T/verify.txt")" "可交付版本 8 个" "核对结论为 8 个可交付版本"
assert_contains "$(cat "$T/verify.txt")" "索引状态: 完好" "索引完好"
"$R" trust "$T/demo.ruga" >"$T/trust.txt" 2>/dev/null; trc=$?
assert_rc0 $trc "trust 退出 0"
EXPECTED_TRUST=$'2001\n2002\n2003\n4001\n4002\n4003\n4004\n4005'
assert_eq "$(cat "$T/trust.txt")" "$EXPECTED_TRUST" "可交付 id 清单精确"

"$R" verify --json "$T/demo.ruga" >"$T/verify.json" 2>/dev/null
if command -v jq >/dev/null 2>&1; then
  jq -e '.index_state=="ok"' "$T/verify.json" >/dev/null && ok "JSON index_state=ok" || bad "JSON index_state"
  jq -e '(.versions|length)==8' "$T/verify.json" >/dev/null && ok "JSON 8 个版本" || bad "JSON versions"
  jq -e '[.versions[]|select(.trusted)]|length==8' "$T/verify.json" >/dev/null && ok "JSON 8 个可信" || bad "JSON trusted"
  jq -e '.counts.patch==5 and .counts.base==3 and .counts.pattern==2' "$T/verify.json" >/dev/null && ok "JSON 计数正确" || bad "JSON counts"
  jq -e '(.versions[]|select(.id==4003)|.chain)==[2001,4001,4003]' "$T/verify.json" >/dev/null && ok "JSON 补版链 2001->4001->4003" || bad "JSON chain"
  jq -e '(.versions[]|select(.id==4001)|.diagnostics|length)==0' "$T/verify.json" >/dev/null && ok "JSON 可信版无诊断" || bad "JSON diag"
else
  echo "    (jq 不可用，跳过 JSON 结构断言)"
fi

echo "==> [2] 还原 PPM / 哈希 / 来源区块图"
"$R" render "$T/demo.ruga" --version 4003 -o "$T/p4003.ppm" >"$T/r.log" 2>&1; rc=$?
assert_rc0 $rc "render 链式补版 4003"
assert_eq "$("$IC" size "$T/p4003.ppm")" "120 80 255" "PPM 尺寸 120x80"
"$IC" hash "$T/p4003.ppm" >"$T/ppmhash.txt"
"$R" render "$T/demo.ruga" --version 4003 --hash >"$T/rhash.txt" 2>/dev/null
CRC_PPM=$(sed -n 's/.*crc32=\([0-9a-f]*\).*/\1/p' "$T/ppmhash.txt")
CRC_RUGA=$(sed -n 's/.*crc32=\([0-9a-f]*\).*/\1/p' "$T/rhash.txt")
assert_eq "$CRC_RUGA" "$CRC_PPM" "ruga --hash 与 imgcheck 的 RGB CRC 一致 ($CRC_PPM)"
"$R" render "$T/demo.ruga" --version 4003 --map -o "$T/map4003.ppm" >/dev/null 2>&1
assert_eq "$("$IC" pixel "$T/map4003.ppm" 10 5)" "214 64 64" "来源图 P4001 区块色 (10,5)"
assert_eq "$("$IC" pixel "$T/map4003.ppm" 30 20)" "46 140 220" "来源图 P4003 顶层区块色 (30,20)"
assert_eq "$("$IC" pixel "$T/map4003.ppm" 0 0)" "96 96 112" "来源图根原样灰底 (0,0)"
"$R" provenance "$T/demo.ruga" --version 4003 --map "$T/prov4003.ppm" >"$T/prov.txt" 2>&1; prc=$?
assert_rc0 $prc "provenance 4003 退出 0"
assert_contains "$(cat "$T/prov.txt")" "层0 原样 #2001" "来源表列出根原样"
assert_contains "$(cat "$T/prov.txt")" "层1 补版 #4001" "来源表列出第一层补版"
assert_contains "$(cat "$T/prov.txt")" "层2 补版 #4003" "来源表列出目标补版"
assert_contains "$(cat "$T/prov.txt")" "叠补花心" "每块可核对到所属变更名称"
assert_grep "$(cat "$T/prov.txt")" '一致，未拿错底样' "指纹核对通过"
assert_eq "$("$IC" size "$T/prov4003.ppm")" "120 80 255" "provenance --map 产出区块图"

echo "==> [3] 文本清单 build + 精确像素 + 往返保真"
"$MK" manifest "$T/mf" >/dev/null
"$R" build "$T/mf/manifest.txt" -o "$T/mf.ruga" >"$T/build.log" 2>&1; rc=$?
assert_rc0 $rc "manifest build"
"$R" verify "$T/mf.ruga" >"$T/mfv.txt" 2>&1; rc=$?
assert_rc0 $rc "清单档 verify 干净"
assert_contains "$(cat "$T/mfv.txt")" "可交付版本 2 个" "清单档 2 个版本可信"
"$R" render "$T/mf.ruga" --version 8301 -o "$T/m8301.ppm" >/dev/null 2>&1
assert_eq "$("$IC" pixel "$T/m8301.ppm" 4 3)" "210 140 60" "补版原点按本版调色表 pal_1 idx2"
assert_eq "$("$IC" pixel "$T/m8301.ppm" 5 3)" "120 30 20" "补版 pal_1 idx1"
assert_eq "$("$IC" pixel "$T/m8301.ppm" 0 0)" "18 38 96" "补版外保持底样 pal_0 青花蓝"
assert_eq "$("$IC" pixel "$T/m8301.ppm" 10 10)" "120 30 20" "交叠区域由补版覆盖（底样中心红被替换）"
"$R" pack "$T/mf.ruga" "$T/mf-rt.ruga" >"$T/mfpack.txt" 2>&1; rc=$?
assert_rc0 $rc "清单档 pack 往返无跳过"
"$R" verify "$T/mf-rt.ruga" >/dev/null 2>&1; rc=$?
assert_rc0 $rc "往返档 verify 干净"
"$R" render "$T/mf.ruga" --version 8301 --hash >"$T/h_a.txt" 2>/dev/null
"$R" render "$T/mf-rt.ruga" --version 8301 --hash >"$T/h_b.txt" 2>/dev/null
assert_eq "$(cat "$T/h_a.txt")" "$(cat "$T/h_b.txt")" "往返后还原哈希逐字节一致"
"$R" extract "$T/mf.ruga" --record 8101 -o "$T/base.ext" >/dev/null 2>&1
"$R" extract "$T/mf-rt.ruga" --record 8101 -o "$T/base-rt.ext" >/dev/null 2>&1
if cmp -s "$T/base.ext" "$T/mf/base.idx" && cmp -s "$T/base-rt.ext" "$T/mf/base.idx"; then
  ok "原样像素抽出与源文件逐字节一致（含往返）"
else bad "原样像素不一致"; fi
"$R" notes "$T/mf-rt.ruga" 2>/dev/null | grep -Fq "VENDOR-BLOB-FOR-MANIFEST" \
  && ok "不透明厂商说明往返后仍可读出" || bad "不透明说明丢失"

echo "==> [4] 六类畸形档：诊断范围 + 版本隔离"
# 4.1 EOF 截断补版
"$MK" fault "$T/trunc.ruga" --fault trunc-patch >/dev/null
"$R" verify "$T/trunc.ruga" >"$T/trunc.v" 2>&1; rc=$?
assert_rcN $rc 2 "截断档 verify 退出 2"
assert_contains "$(cat "$T/trunc.v")" "FRAME_TRUNCATED" "给出截断码"
assert_grep "$(cat "$T/trunc.v")" '载荷声明 300 字节、实到 120 字节' "截断长度诊断精确"
assert_grep "$(cat "$T/trunc.v")" '\[3299,[0-9]*\)' "给出记录字节范围"
"$R" trust "$T/trunc.ruga" >"$T/trunc.trust" 2>/dev/null
assert_grep "$(cat "$T/trunc.trust")" '(^| )200( |$)' "独立原样 #200 仍可信"
grep -qx 401 "$T/trunc.trust" && ok "独立补版 #401 仍可信" || bad "#401 应可信"
grep -qx 400 "$T/trunc.trust" && bad "截断补版 #400 不得进入可信清单" || ok "截断补版 #400 不在可交付清单"
"$R" render "$T/trunc.ruga" --version 200 -o "$T/good200.ppm" >/dev/null 2>&1; assert_rc0 $? "截断档中独立原样可还原"
"$R" render "$T/trunc.ruga" --version 400 -o "$T/bad400.ppm" >/dev/null 2>&1; assert_rcN $? 4 "截断补版还原被拒绝(退出4)"
"$R" extract "$T/trunc.ruga" --record 200 -o "$T/e200.bin" >/dev/null 2>&1; assert_rc0 $? "独立原样可直接抽出"
if command -v jq >/dev/null 2>&1; then
  "$R" verify --json "$T/trunc.ruga" >"$T/trunc.json" 2>/dev/null
  jq -e '.index_state=="missing"' "$T/trunc.json" >/dev/null && ok "截断档 JSON index_state=missing" || bad "截断档 JSON index_state"
  jq -e '[.scan_diagnostics[].code] | index("FRAME_TRUNCATED")' "$T/trunc.json" >/dev/null && ok "截断档 JSON 含 FRAME_TRUNCATED 诊断对象" || bad "截断档 JSON 诊断码（可能 JSON 非法）"
  jq -e '(.versions[]|select(.id==400)|.trusted)==false' "$T/trunc.json" >/dev/null && ok "截断档 JSON #400 不可信" || bad "截断 JSON #400"
  jq -e '(.versions[]|select(.id==200)|.trusted)==true' "$T/trunc.json" >/dev/null && ok "截断档 JSON #200 仍可信" || bad "截断 JSON #200"
fi

# 4.2 底样缺失
"$MK" fault "$T/missing.ruga" --fault missing-base >/dev/null
"$R" verify "$T/missing.ruga" >"$T/miss.v" 2>&1; rc=$?
assert_rcN $rc 2 "缺底样档 verify 退出 2"
assert_contains "$(cat "$T/miss.v")" "SOURCE_MISSING" "给出来源缺失码"
assert_contains "$(cat "$T/miss.v")" "来源版本 #999 找不到" "明确指出丢失的底样 id"
"$R" trust "$T/missing.ruga" >"$T/miss.trust" 2>/dev/null
grep -qx 200 "$T/miss.trust" && grep -qx 401 "$T/miss.trust" && ok "缺源档中 #200/#401 仍可信" || bad "独立版本应仍可信"
grep -qx 400 "$T/miss.trust" && bad "缺源补版 #400 不得可信" || ok "缺源补版 #400 被排除"
"$R" render "$T/missing.ruga" --version 200 -o /dev/null >/dev/null 2>&1; assert_rc0 $? "缺源档中独立原样可还原"
"$R" render "$T/missing.ruga" --version 400 -o /dev/null >/dev/null 2>&1; assert_rcN $? 4 "缺源补版还原被拒绝"

# 4.3 载荷 CRC 损坏
"$MK" fault "$T/badcrc.ruga" --fault bad-crc >/dev/null
"$R" verify "$T/badcrc.ruga" >"$T/bc.v" 2>&1; rc=$?
assert_rcN $rc 2 "CRC 损坏档 verify 退出 2"
assert_contains "$(cat "$T/bc.v")" "FRAME_PAYLOAD_CRC" "给出载荷 CRC 诊断"
"$R" trust "$T/badcrc.ruga" >"$T/bc.trust" 2>/dev/null
[ ! -s "$T/bc.trust" ] && ok "CRC 损坏的唯一版本不进可信清单" || bad "CRC 损坏版本不应可信"

# 4.4 索引损坏（记录流兜底，版本全部可判）
"$MK" fault "$T/badindex.ruga" --fault bad-index >/dev/null
"$R" verify "$T/badindex.ruga" >"$T/bi.v" 2>&1; rc=$?
assert_rcN $rc 2 "坏索引档 verify 退出 2"
assert_contains "$(cat "$T/bi.v")" "INDEX_BAD_CRC" "给出索引 CRC 诊断与范围"
"$R" trust "$T/badindex.ruga" >"$T/bi.trust" 2>/dev/null
assert_eq "$(cat "$T/bi.trust")" "$EXPECTED_TRUST" "坏索引下物理扫描仍判出全部 8 版可信"
"$R" render "$T/badindex.ruga" --version 4003 -o "$T/bi4003.ppm" >/dev/null 2>&1; assert_rc0 $? "坏索引下仍可按 id 还原"

# 4.5 底样指纹错配（故事核心：不得悄悄拿另一版底样）
"$MK" fault "$T/swap.ruga" --fault swap-source >/dev/null
"$R" verify "$T/swap.ruga" >"$T/swap.v" 2>&1; rc=$?
assert_rcN $rc 2 "错配档 verify 退出 2"
assert_contains "$(cat "$T/swap.v")" "SOURCE_FINGERPRINT" "给出来源指纹不符码"
assert_contains "$(cat "$T/swap.v")" "疑似拿了另一版底样" "中文明确提示拿错底样"
"$R" trust "$T/swap.ruga" >"$T/swap.trust" 2>/dev/null
for id in 200 202 401; do grep -qx "$id" "$T/swap.trust" && ok "错配档中正确版本 #$id 可信" || bad "#$id 应可信"; done
grep -qx 400 "$T/swap.trust" && bad "错配补版 #400 不得可信" || ok "错配补版 #400 被排除"
"$R" render "$T/swap.ruga" --version 401 -o "$T/swap401.ppm" >/dev/null 2>&1; assert_rc0 $? "正确链接的 #401 可还原"
"$R" render "$T/swap.ruga" --version 400 -o /dev/null >/dev/null 2>&1; assert_rcN $? 4 "错配补版拒绝还原"

# 4.6 索引尾部截断
"$MK" fault "$T/truncidx.ruga" --fault trunc-index >/dev/null
"$R" verify "$T/truncidx.ruga" >"$T/ti.v" 2>&1; rc=$?
assert_rcN $rc 2 "索引截断档 verify 退出 2"
assert_contains "$(cat "$T/ti.v")" "INDEX_BAD_FRAME" "索引帧截断诊断"
assert_contains "$(cat "$T/ti.v")" "FRAME_TRUNCATED" "记录范围诊断"
"$R" trust "$T/truncidx.ruga" >"$T/ti.trust" 2>/dev/null
assert_eq "$(cat "$T/ti.trust")" "$EXPECTED_TRUST" "索引截断下全部 8 版仍可信"

echo "==> [5] 正常档 pack 往返：像素/来源/说明复核"
"$R" pack "$T/demo.ruga" "$T/demo-rt.ruga" >"$T/dpack.txt" 2>&1; rc=$?
assert_rc0 $rc "demo pack 无跳过"
assert_contains "$(cat "$T/dpack.txt")" "复制 16 条完整记录" "复制 16 条数据记录（索引重建）"
"$R" verify "$T/demo-rt.ruga" >/dev/null 2>&1; assert_rc0 $? "往返档 verify 干净"
for v in 2001 4001 4003 4005; do
  "$R" render "$T/demo.ruga" --version "$v" --hash >"$T/ha.txt" 2>/dev/null
  "$R" render "$T/demo-rt.ruga" --version "$v" --hash >"$T/hb.txt" 2>/dev/null
  assert_eq "$(cat "$T/ha.txt")" "$(cat "$T/hb.txt")" "版本 #$v 往返后像素哈希一致"
done
"$R" extract "$T/demo.ruga" --record 7002 -o "$T/n1.bin" >/dev/null 2>&1
"$R" extract "$T/demo-rt.ruga" --record 7002 -o "$T/n2.bin" >/dev/null 2>&1
cmp -s "$T/n1.bin" "$T/n2.bin" && ok "不透明 NOTE #7002 载荷往返逐字节一致" || bad "NOTE 载荷不一致"
"$R" notes "$T/demo-rt.ruga" 2>/dev/null | grep -Fq "VENDOR-PROPRIETARY-NOTE" \
  && ok "未知补充说明在往返档中可读" || bad "未知补充说明丢失"

echo "==> [6] >1GB 总档：4MB 级局部稿读取 + 40MB 额外内存闸门"
if [ "$ASAN" = "1" ]; then
  echo "    (--asan 模式跳过 1GB 场景)"
else
  AVAIL_KB=$(df -k "$T" | awk 'NR==2 {print $4}')
  if [ "${AVAIL_KB:-0}" -lt 3000000 ]; then
    echo "    磁盘可用 ${AVAIL_KB}KB < 3GB，跳过 1GB 场景（请清理磁盘后运行 make check）"
  else
    "$MK" demo "$T/big.ruga" --big-mb 1100 >"$T/bigmk.log" 2>&1
    BIG_SIZE=$(wc -c <"$T/big.ruga" | tr -d ' ')
    if [ "$BIG_SIZE" -gt 1000000000 ]; then ok "大档体积 $BIG_SIZE 字节 > 1GB"; else bad "大档体积不足: $BIG_SIZE"; fi

    "$MT" 40 -- "$R" list "$T/big.ruga" >"$T/biglist.txt" 2>&1; lrc=$?
    assert_rc0 $lrc "memrun 下 list 大档成功"
    RSS=$(sed -n 's/.*MEMRUN_MAXRSS_KB=\([0-9]*\).*/\1/p' "$T/biglist.txt")
    if [ -n "$RSS" ] && [ "$RSS" -le 40960 ]; then ok "list 峰值内存 ${RSS}KiB ≤ 40MiB"; else bad "list 内存异常: ${RSS:-none}KiB"; fi

    "$MT" 40 -- "$R" render "$T/big.ruga" --version 9001 \
        --region 1000,1000,1024,1024 -o "$T/bigregion.ppm" --io-stats \
        >"$T/bigrender.txt" 2>"$T/bigio.txt"; rrc=$?
    assert_rc0 $rrc "memrun 下读取 1MiB 局部稿成功"
    RSS=$(sed -n 's/.*MEMRUN_MAXRSS_KB=\([0-9]*\).*/\1/p' "$T/bigrender.txt")
    if [ -n "$RSS" ] && [ "$RSS" -le 40960 ]; then ok "局部还原峰值内存 ${RSS}KiB ≤ 40MiB"; else bad "局部还原内存异常: ${RSS:-none}KiB"; fi
    assert_eq "$("$IC" size "$T/bigregion.ppm")" "1024 1024 255" "局部 PPM 为 1024x1024"
    IO_BYTES=$(sed -n 's/.*本次读取 \([0-9]*\) 字节.*/\1/p' "$T/bigio.txt")
    if [ -n "$IO_BYTES" ] && [ "$IO_BYTES" -lt 67108864 ]; then
      ok "局部读取仅触发 ${IO_BYTES} 字节 IO（<64MiB，远小于 1GB 整档）"
    else bad "局部读取 IO 量异常: ${IO_BYTES:-none} 字节"; fi

    "$MT" 40 -- "$R" verify "$T/big.ruga" >"$T/bigv.txt" 2>&1; vrc=$?
    assert_rc0 $vrc "memrun 下完整核对 1GB 档成功"
    assert_contains "$(cat "$T/bigv.txt")" "可交付版本 10 个" "大档 10 个版本（8 演示+大原样+大补版）全部可信"
    RSS=$(sed -n 's/.*MEMRUN_MAXRSS_KB=\([0-9]*\).*/\1/p' "$T/bigv.txt")
    if [ -n "$RSS" ] && [ "$RSS" -le 40960 ]; then ok "全档核对峰值内存 ${RSS}KiB ≤ 40MiB（CRC 流式）"; else bad "verify 内存异常: ${RSS:-none}KiB"; fi
  fi
fi

echo
echo "=========================================="
echo "e2e: $PASS 通过, $FAIL 失败"
echo "临时目录: ${T}（KEEP=1 可保留）"
if [ "$FAIL" -ne 0 ]; then echo "E2E FAILED"; exit 1; fi
echo "E2E PASSED"

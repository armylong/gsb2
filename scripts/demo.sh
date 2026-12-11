#!/usr/bin/env bash
# demo.sh — 用一个确定性演示档，按题目五条要求走一遍 ruga 工具链。
# 不依赖网络或第三方库；产物在 /tmp/ruga-demo-<pid>/，可自行检查。
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
B="$ROOT/build"
R="$B/ruga"; MK="$B/ruga-mk"; IC="$B/imgcheck"
if [ ! -x "$R" ] || [ ! -x "$MK" ]; then make -C "$ROOT" all >/dev/null; fi

D="$(mktemp -d /tmp/ruga-demo.XXXXXX)"
echo "演示工作目录: $D"
say() { printf '\n\033[1;36m──── %s ────\033[0m\n' "$*"; }
fail=0
need() { if printf '%s' "$2" | grep -Fq -- "$3"; then printf '  ✓ %s\n' "$1"; else printf '  ✗ %s\n' "$1"; fail=1; fi; }

say "0. 生成演示档（2 个独立花样 / 3 个不同分辨率原样 / 5 块补版 / 变更链 / 换色表 / 未知说明）"
"$MK" demo "$D/demo.ruga"

say "1. 列档：每版是什么、矩形范围、精确来源、保留的未知 TLV"
"$R" list "$D/demo.ruga" | sed -n '1,20p'

say "2. 核对并直接回答“哪几版还能信”"
"$R" verify "$D/demo.ruga" > "$D/verify.txt"
sed -n '/\[逐版核对\]/,$p' "$D/verify.txt"
need "8 个版本全部可信" "$(cat "$D/verify.txt")" "可交付版本 8 个"

say "3. 读任意一版还原完整稿：链式交叠 + 各版自有调色表"
"$R" render "$D/demo.ruga" --version 4003 -o "$D/p4003.ppm"
echo "  PPM 尺寸: $("$IC" size "$D/p4003.ppm")"
echo "  补版外 (0,0) 取底样青花蓝            = $("$IC" pixel "$D/p4003.ppm" 0 0) （期望 18 38 96）"
echo "  P4001 区域内、P4003 外 (10,5)       = $("$IC" pixel "$D/p4003.ppm" 10 5) （期望 210 140 60）"
echo "  链顶 P4003 覆盖点 (30,21) 以后层为准 = $("$IC" pixel "$D/p4003.ppm" 30 21) （期望 120 30 20）"
"$R" provenance "$D/demo.ruga" --version 4003 | sed -n '1,16p'

say "4. 边界相接/交叠与换色表：清单场景逐点核验"
"$MK" manifest "$D/mf" >/dev/null
"$R" build "$D/mf/manifest.txt" -o "$D/mf.ruga" >/dev/null
"$R" render "$D/mf.ruga" --version 8301 -o "$D/m8301.ppm"
echo "  补版原点(4,3) 按补版调色表 = $("$IC" pixel "$D/m8301.ppm" 4 3) （期望 210 140 60）"
echo "  补版外(0,0) 保持底样颜色   = $("$IC" pixel "$D/m8301.ppm" 0 0) （期望 18 38 96）"

say "5. 往返保真：pack 重建索引后像素哈希/来源/说明可复核"
"$R" pack "$D/demo.ruga" "$D/rt.ruga" >/dev/null
A=$("$R" render "$D/demo.ruga" --version 4003 --hash 2>/dev/null)
B=$("$R" render "$D/rt.ruga" --version 4003 --hash 2>/dev/null)
echo "  原档: $A"
echo "  往返: $B"
[ "$A" = "$B" ] && echo "  ✓ 往返像素哈希一致" || { echo "  ✗ 哈希不一致"; fail=1; }
"$R" notes "$D/rt.ruga" | grep -q VENDOR-PROPRIETARY-NOTE && echo "  ✓ 不透明补充说明保留" || { echo "  ✗ 说明丢失"; fail=1; }

say "6. 畸形档：截断补版被排除，独立完整版本照样取出，并给记录范围诊断"
"$MK" fault "$D/trunc.ruga" --fault trunc-patch >/dev/null
"$R" verify "$D/trunc.ruga" | grep -E "FRAME_TRUNCATED|【可信】|【不可信】|结论"
"$R" trust "$D/trunc.ruga" | tr '\n' ' '; echo "  <- 仍可交付 id"
"$R" render "$D/trunc.ruga" --version 200 -o "$D/good.ppm" >/dev/null 2>&1 && echo "  ✓ 独立原样 #200 成功还原" || { echo "  ✗ 独立版本还原失败"; fail=1; }
"$R" render "$D/trunc.ruga" --version 400 -o "$D/bad.ppm" >/dev/null 2>&1 || echo "  ✓ 截断补版 #400 被拒绝（退出码非 0）"

say "7. 防“拿错另一版底样”：指纹错配被点名"
"$MK" fault "$D/swap.ruga" --fault swap-source >/dev/null
"$R" verify "$D/swap.ruga" | grep -E "SOURCE_FINGERPRINT|不能交付|还能信"

cat <<EOF

演示完成。完整自动化验证（96 项 C 断言、97 项 e2e、>1GB 档与 40MB 内存闸门）:
    make check
内存/Sanitizer:
    make asan
格式与诊断码说明: docs/FORMAT.md
演示产物目录: $D
EOF

exit "$fail"

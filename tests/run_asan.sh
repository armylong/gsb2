#!/usr/bin/env bash
# 用 AddressSanitizer + UndefinedBehaviorSanitizer 编译并运行 C 核心压力桩。
# 覆盖: 400 轮随机云(重复/聚集/零半径/倒置盒/k>n)的构建-查询-释放,
# 空索引与 nq=0, 以及 10 万点 x 100 查询与暴力参考的逐项比对。
set -euo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="${TMPDIR:-/tmp}/spatial3d_asan_harness"
CC_BIN="${CC:-cc}"
"$CC_BIN" -O1 -g -std=c11 -fsanitize=address,undefined \
  -fno-omit-frame-pointer "$DIR/asan_harness.c" -o "$OUT" -lm
# macOS 的 ASan 不支持 detect_leaks; Linux 上可自行打开。
ASAN_OPTIONS="detect_leaks=0:abort_on_error=1:halt_on_error=1" "$OUT"

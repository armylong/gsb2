#!/usr/bin/env bash
# 编译 spatial3d 的 C 核心为本地动态库。
# 正常情况下 import spatial3d 会在缺少/过期动态库时自动调用本脚本等价流程,
# 这里提供手动构建入口(也便于质检/离线检查)。
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$DIR/spatial3d_core.c"

CC_BIN="${CC:-cc}"
if ! command -v "$CC_BIN" >/dev/null 2>&1; then
  CC_BIN="clang"
fi

CFLAGS_COMMON=(-O3 -std=c11 -ffp-contract=off -fvisibility=hidden -fPIC -Wall -Wextra)

case "$(uname -s)" in
  Darwin)
    OUT="$DIR/libspatial3d.dylib"
    "$CC_BIN" "${CFLAGS_COMMON[@]}" -shared "$SRC" -o "$OUT" -lm
    echo "built $OUT"
    ;;
  Linux)
    OUT="$DIR/libspatial3d_core.so"
    "$CC_BIN" "${CFLAGS_COMMON[@]}" -shared "$SRC" -o "$OUT" -lm
    echo "built $OUT"
    ;;
  MINGW*|MSYS*|CYGWIN*)
    OUT="$DIR/spatial3d_core.dll"
    "$CC_BIN" "${CFLAGS_COMMON[@]}" -shared "$SRC" -o "$OUT"
    echo "built $OUT"
    ;;
  *)
    echo "unsupported platform: $(uname -s)" >&2
    exit 1
    ;;
esac

#!/usr/bin/env bash
# 编译 C++ 核心为 ctypes 可加载的共享库，输出到 spotstats/ 目录。
# 无外部依赖：只用系统 C++ 编译器，不需要 pybind11 / numpy 头文件。
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="$HERE/spotstats"
mkdir -p "$OUT_DIR"

OS="$(uname -s)"
case "$OS" in
    Darwin)
        LIB_NAME="libspotstats.dylib"
        SHARED_FLAGS=(-dynamiclib)
        ;;
    Linux)
        LIB_NAME="libspotstats.so"
        SHARED_FLAGS=(-shared -fPIC)
        ;;
    *)
        echo "Unsupported OS: $OS" >&2
        exit 1
        ;;
esac

CXX="${CXX:-c++}"
"$CXX" -O3 -std=c++17 -DNDEBUG -fvisibility=hidden \
    "${SHARED_FLAGS[@]}" -pthread \
    "$HERE/src/spotstats_core.cpp" \
    -o "$OUT_DIR/$LIB_NAME"

echo "built $OUT_DIR/$LIB_NAME"

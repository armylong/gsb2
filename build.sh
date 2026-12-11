#!/usr/bin/env bash
# Build the touledger core into a ctypes-loadable shared library.
# No third-party headers or libraries are needed: only the system C++ compiler.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="$HERE/touledger"
mkdir -p "$OUT_DIR"

case "$(uname -s)" in
    Darwin)
        LIB_NAME="libtouledger.dylib"
        SHARED=(-dynamiclib)
        ;;
    Linux)
        LIB_NAME="libtouledger.so"
        SHARED=(-shared -fPIC)
        ;;
    *)
        echo "unsupported OS: $(uname -s)" >&2
        exit 1
        ;;
esac

CXX="${CXX:-c++}"
"$CXX" -O3 -std=c++17 -DNDEBUG \
    "${SHARED[@]}" -pthread \
    -I"$HERE/include" \
    "$HERE/src/touledger.cpp" \
    -o "$OUT_DIR/$LIB_NAME"

echo "built $OUT_DIR/$LIB_NAME"

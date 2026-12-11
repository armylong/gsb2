#!/usr/bin/env bash
# 直接用 clang++/g++ 构建 C++ 共享库（不依赖 cmake/pybind11）。
# 输出 build/libregcheck.<dylib|so>，Python 包 regcheck.native 会自动查找。
set -euo pipefail
cd "$(dirname "$0")/.."

CXX="${CXX:-clang++}"
if ! command -v "$CXX" >/dev/null 2>&1; then
  CXX="g++"
fi
mkdir -p build

UNAME_S="$(uname -s)"
if [ "$UNAME_S" = "Darwin" ]; then
  LIB="build/libregcheck.dylib"
  LINK="-dynamiclib"
else
  LIB="build/libregcheck.so"
  LINK="-shared"
fi

echo "building $LIB with $CXX"
"$CXX" -std=c++17 -O3 -Wall -Wextra -pthread -fPIC \
  -Icpp $LINK -o "$LIB" cpp/regcheck.cpp
echo "OK: $LIB"

#!/usr/bin/env bash
# Build the native extension without any third-party Python packaging.
#
# Uses python3-config to locate the CPython headers and the platform shared
# library flags, then invokes clang++ (or $CXX) directly. The resulting
# extension is placed inside the package directory as _native*.so.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$HERE"

PYTHON="${PYTHON:-python3}"
CXX_BIN="${CXX:-clang++}"

INCLUDES="$($PYTHON-config --includes)"
EXT_SUFFIX="$($PYTHON-config --extension-suffix)"

# -fvisibility=hidden keeps the dynamic table small; only PyInit__native is
# exported via the CPython macro.
$CXX_BIN -O3 -std=c++17 -fPIC -fvisibility=hidden -DNDEBUG \
    -Wall -Wextra -Wno-unused-parameter \
    $INCLUDES \
    -shared \
    -undefined dynamic_lookup \
    -o "fastsearch/_native${EXT_SUFFIX}" \
    fastsearch/_native.cpp

echo "built fastsearch/_native${EXT_SUFFIX}"

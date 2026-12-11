#!/usr/bin/env bash
# Zero-dependency build of vaporflow (C++17, single translation unit).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
CXX="${CXX:-c++}"
"$CXX" -std=c++17 -O2 -Wall -Wextra -Wpedantic src/main.cpp -o build/vaporflow
echo "==> built build/vaporflow"

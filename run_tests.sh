#!/usr/bin/env bash
# Build the native extension and run every test / benchmark gate.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$HERE"

echo "==> building native extension"
./build_native.sh

echo "==> native C++ core unit tests"
clang++ -O2 -std=c++17 -I fastsearch tests/native_core_test.cpp -o /tmp/fastsearch_native_test
/tmp/fastsearch_native_test

echo "==> cross-engine correctness (native vs pure-python reference)"
python3 -I tests/test_correctness.py

echo "==> stability / boundary safety"
python3 -I tests/test_stability.py

echo "==> randomised fuzzing"
python3 -I tests/test_fuzz.py

echo "ALL GATES PASSED"

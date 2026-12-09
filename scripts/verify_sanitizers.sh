#!/usr/bin/env bash
# Memory-safety / undefined-behaviour verification with AddressSanitizer and
# UndefinedBehaviorSanitizer.  Builds a dedicated Debug-ish tree under
# build-asan/ and runs the invariant suite plus the demo.  Pure standard C++
# with RAII containers only; this is the evidence for "memory safe, no leaks".
#
# Usage: bash scripts/verify_sanitizers.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD="$ROOT/build-asan"
SAN_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer -g -O1"

echo "==> Configure ASan+UBSan build ($BUILD)"
cmake -S "$ROOT" -B "$BUILD" \
  -DCMAKE_BUILD_TYPE=Debug \
  -DCMAKE_CXX_FLAGS="$SAN_FLAGS" \
  -DCMAKE_EXE_LINKER_FLAGS="$SAN_FLAGS" \
  -DGMMHMM_BUILD_TESTS=ON \
  -DGMMHMM_BUILD_EXAMPLES=ON

cmake --build "$BUILD" -j"$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"

# LeakSanitizer is Linux-only; on macOS leak checking is done with the system
# `leaks` tool (scripts/verify_leaks.sh).  ASan still catches out-of-bounds /
# use-after-free / stack issues on every platform.
export ASAN_OPTIONS="${ASAN_OPTIONS:-abort_on_error=0}"
export UBSAN_OPTIONS="print_stacktrace=1:halt_on_error=1"

echo "==> Run invariant test suite under ASan+UBSan"
"$BUILD/gmm_hmm_tests" >"$BUILD/tests-asan.log" 2>&1
tail -n 6 "$BUILD/tests-asan.log"
grep -q "ALL TESTS PASSED" "$BUILD/tests-asan.log"

echo "==> Run demo under ASan+UBSan"
"$BUILD/gmm_hmm_demo" >"$BUILD/demo-asan.log" 2>&1
tail -n 4 "$BUILD/demo-asan.log"
grep -q "DEMO RESULT: ALL SCENARIOS PASSED" "$BUILD/demo-asan.log"

echo
echo "============================================================"
echo " SANITIZER RUN PASSED (AddressSanitizer + UndefinedBehaviorSanitizer)"
echo "============================================================"

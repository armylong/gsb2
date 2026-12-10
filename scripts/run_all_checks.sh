#!/usr/bin/env bash
# One-command end-to-end check for assetvault:
#   1. configure + build (Release)
#   2. unit/integration tests (148 checks)
#   3. deterministic fork crash-recovery verification
#   4. CLI external kill-9 crash loop + functional smoke
#   5. 8-process concurrent publisher test
#   6. the headline 200k-change / multi-reader / 2x disk verification
#
# Environment:
#   CHANGES=200000   change count for the stress run (set CHANGES=20000 for a quick pass)
#   BUILD_DIR=build  CMake build directory
#   BUILD_TYPE=Release
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BUILD_DIR="${BUILD_DIR:-build}"
BUILD_TYPE="${BUILD_TYPE:-Release}"
CHANGES="${CHANGES:-200000}"
JOBS="$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"

echo "==> [1/6] configure + build ($BUILD_TYPE, -j$JOBS)"
cmake -S . -B "$BUILD_DIR" -DCMAKE_BUILD_TYPE="$BUILD_TYPE"
cmake --build "$BUILD_DIR" -j "$JOBS"

echo "==> [2/6] unit + integration tests"
"$BUILD_DIR/av_tests"

echo "==> [3/6] fork crash-recovery verification"
"$BUILD_DIR/av_verify" crash --workdir "$BUILD_DIR/verify-crash"

echo "==> [4/6] CLI kill-9 crash loop + smoke"
bash scripts/crash_cli.sh

echo "==> [5/6] multi-process concurrency"
bash scripts/mp_test.sh

echo "==> [6/6] stress verification (CHANGES=$CHANGES)"
"$BUILD_DIR/av_verify" stress \
  --changes "$CHANGES" --batch 32 --readers 4 --gc-interval-ms 1000 \
  --workdir "$BUILD_DIR/verify-work" \
  --report "$BUILD_DIR/verify-report.txt"

echo
echo "ALL CHECKS PASSED. Stress report: $BUILD_DIR/verify-report.txt"

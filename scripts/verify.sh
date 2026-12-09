#!/usr/bin/env bash
# Full local verification for gmm_hmm: configure, build (Release), run the
# C++ invariant suite via CTest, the end-to-end demo and the Python CLI scale
# checker.  Only a C++17 compiler, CMake and python3 (stdlib) are required.
#
# Override the build directory with BUILD_DIR=/path/to/build bash scripts/verify.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD="${BUILD_DIR:-$ROOT/build}"

echo "==> [1/4] CMake configure + Release build ($BUILD)"
cmake -S "$ROOT" -B "$BUILD" \
  -DCMAKE_BUILD_TYPE=Release \
  -DGMMHMM_BUILD_TESTS=ON \
  -DGMMHMM_BUILD_EXAMPLES=ON

cmake --build "$BUILD" -j"$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"

echo "==> [2/4] CTest: statistical invariant suite"
( cd "$BUILD" && ctest --output-on-failure --timeout 300 )

echo "==> [3/4] End-to-end demo (all five scenarios + self-checks)"
"$BUILD/gmm_hmm_demo" >"$BUILD/demo.log" 2>&1
tail -n 12 "$BUILD/demo.log"
grep -q "DEMO RESULT: ALL SCENARIOS PASSED" "$BUILD/demo.log"

echo "==> [4/4] Black-box CLI scale-invariance checker (python3 stdlib)"
GMMHMM_CLI="$BUILD/gmm_hmm_cli" python3 -I "$ROOT/tools/check_cli_scale.py"

echo
echo "============================================================"
echo " VERIFY SUITE PASSED: unit invariants + demo + CLI checks"
echo "============================================================"

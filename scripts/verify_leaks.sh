#!/usr/bin/env bash
# macOS leak check via the system `leaks` tool (LSan is unavailable on
# Darwin).  Builds the Release tree with CMake if needed, then runs the test
# suite and demo under `leaks --atExit`.  Fails if any leak is reported.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD="${BUILD_DIR:-$ROOT/build}"

if [ ! -x "$BUILD/gmm_hmm_tests" ]; then
    cmake -S "$ROOT" -B "$BUILD" -DCMAKE_BUILD_TYPE=Release \
        -DGMMHMM_BUILD_TESTS=ON -DGMMHMM_BUILD_EXAMPLES=ON
    cmake --build "$BUILD" -j"$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"
fi

echo "==> leaks: invariant test suite"
leaks --atExit -- "$BUILD/gmm_hmm_tests" >"$BUILD/leaks-tests.log" 2>&1 || {
    # `leaks` returns non-zero when leaks are found; show the report tail.
    tail -n 40 "$BUILD/leaks-tests.log"
    echo "LEAK CHECK FAILED (tests)"
    exit 1
}
grep -E "leaks Report|total (malloc|leaked)" "$BUILD/leaks-tests.log" | tail -n 5 || true
grep -q "ALL TESTS PASSED" "$BUILD/leaks-tests.log"

echo "==> leaks: demo"
leaks --atExit -- "$BUILD/gmm_hmm_demo" >"$BUILD/leaks-demo.log" 2>&1 || {
    tail -n 40 "$BUILD/leaks-demo.log"
    echo "LEAK CHECK FAILED (demo)"
    exit 1
}
grep -q "DEMO RESULT: ALL SCENARIOS PASSED" "$BUILD/leaks-demo.log"

echo "==> No leaks reported; leak check passed."

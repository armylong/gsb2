#!/usr/bin/env bash
# One-command verification for scalefast:
#   1. build the C++ engine
#   2. run the Python unittest suite (correctness + shard alignment + memory)
#   3. build & run the direct C++ ABI tests
#   4. build & run the C++ tests under AddressSanitizer + UBSan
#   5. run the independent three-way segment check
#   6. run the full 50M x 30 x 3 acceptance benchmark (speedup gate + memory)
#
# Pass --quick to skip the full benchmark and run only a smoke benchmark.
set -euo pipefail
cd "$(dirname "$0")/.."

QUICK=0
for arg in "$@"; do
  if [ "$arg" = "--quick" ]; then QUICK=1; fi
done

echo "== [1/6] build native engine =="
python3 tools/build_native.py --force

echo "== [2/6] Python unittest suite =="
python3 tools/run_tests.py --no-build

echo "== [3/6] C++ ABI tests =="
make test-cpp

echo "== [4/6] C++ ABI tests under ASan+UBSan =="
make test-cpp-asan

echo "== [5/6] independent per-segment check =="
python3 tools/independently_check.py >/tmp/scalefast_independent.log
tail -3 /tmp/scalefast_independent.log

echo "== [6/6] full-scale acceptance benchmark =="
if [ "$QUICK" -eq 1 ]; then
  python3 bench/benchmark.py --quick
else
  python3 bench/benchmark.py --json build/benchmark_result.json
fi

echo
echo "ALL VERIFICATION STEPS COMPLETED"

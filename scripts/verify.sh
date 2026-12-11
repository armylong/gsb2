#!/usr/bin/env bash
# One-command verification for toolscan:
#   1. build the C++17 engine shared library
#   2. run the Python unittest suite (semantics / equivalence / orientation /
#      memory probe smoke)
#   3. build & run the direct C ABI tests (140k+ checks)
#   4. build & run the C ABI tests under AddressSanitizer + UBSan
#   5. run the independent three-way check (C++ / scalar Python / NumPy)
#   6. run the full 20M x 8 widths x 10 rounds acceptance benchmark, which also
#      runs the fresh-process 120 MiB memory probe and the complete edge-to-edge
#      result reconciliation
#
# Pass --quick for the smoke benchmark (the other steps still run fully).
set -euo pipefail
cd "$(dirname "$0")/.."

QUICK=""
for arg in "$@"; do
  if [ "$arg" = "--quick" ]; then QUICK="--quick"; fi
done

echo "== [1/6] build native engine =="
python3 tools/build_native.py --force

echo "== [2/6] Python unittest suite =="
python3 tools/run_tests.py

echo "== [3/6] C++ ABI tests =="
make test-cpp

echo "== [4/6] C++ ABI tests under ASan+UBSan =="
make test-cpp-asan

echo "== [5/6] independent three-way check =="
python3 tools/independently_check.py | tee /tmp/toolscan_independent.log | tail -5

echo "== [6/6] acceptance benchmark (speed gate + full reconciliation + memory) =="
# shellcheck disable=SC2086
python3 bench/benchmark.py $QUICK --json build/benchmark_result.json

echo
echo "ALL VERIFICATION STEPS COMPLETED"

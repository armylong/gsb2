#!/usr/bin/env bash
# Full offline verification for membrane-solver:
#   configure + build (CMake, vendored Eigen) -> C++ selftest ->
#   python3 -I tests/validate.py (analytic reference, reciprocity/phase,
#   two-peak 0.5% fine-grid comparison, 6-window memory batch, resilience).
set -euo pipefail

cd "$(dirname "$0")/.."

cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j "$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"

./build/membrane-solver selftest

exec python3 -I tests/validate.py "$@"

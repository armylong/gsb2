#!/usr/bin/env bash
# One-command reproducible verification for moldcool.
# Builds (Release), runs CTest unit tests, regenerates the representative
# sample, and runs the full numeric gate driver (thresholds + memory + report).
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"

BUILD="${BUILD_DIR:-build}"
JOBS="${JOBS:-$(sysctl -n hw.ncpu 2>/dev/null || nproc 2>/dev/null || echo 4)}"

echo "==> cmake configure + build ($BUILD)"
cmake -S . -B "$BUILD" -DCMAKE_BUILD_TYPE=Release
cmake --build "$BUILD" -j"$JOBS"

echo "==> CTest unit tests"
ctest --test-dir "$BUILD" --output-on-failure

echo "==> regenerate representative sample cases"
"$BUILD/moldcool" gen-sample cases/sample_mold.json cases/sample_uniform.json

echo "==> numerical verification gates"
python3 tools/verify.py --repo "$REPO" --build "$BUILD"

echo "==> report: reports/verification_report.md"

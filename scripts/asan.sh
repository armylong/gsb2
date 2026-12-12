#!/usr/bin/env bash
# Build with AddressSanitizer + UndefinedBehaviorSanitizer and run the unit
# tests plus the small gate cases to catch memory/UB issues.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"
BUILD="${BUILD_DIR:-build-asan}"
cmake -S . -B "$BUILD" -DCMAKE_BUILD_TYPE=Debug -DMOLDCOOL_ASAN=ON
cmake --build "$BUILD" -j"$(sysctl -n hw.ncpu 2>/dev/null || nproc)"
ctest --test-dir "$BUILD" --output-on-failure
mkdir -p runs/asan
"$BUILD/moldcool" run cases/verify_insulated.json --out runs/asan/ins.json --quiet
"$BUILD/moldcool" run cases/verify_hole.json --out runs/asan/hole.json --quiet
"$BUILD/moldref" cases/verify_two_material.json --out runs/asan/m_ref.json
echo "ASan smoke completed without diagnostics."

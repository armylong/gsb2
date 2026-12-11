#!/usr/bin/env bash
# Full local verification for the ceramic rotary-table thermal tool.
#
#   1. CMake configure + Release build (with the invariant test suite)
#   2. CTest: 312 angle/topology, cyclic-solver oracle, conservation,
#      maximum-principle and coordinate-equivariance checks
#   3. `thermal verify`: the six acceptance batteries (origin relabel,
#      half-turn alignment, ledger closure + steady state, cooldown maximum
#      principle, uniform-vs-Fourier independent reference, prescribed
#      two-group 1-degree / 1e-3 balance / refinement convergence)
#   4. CLI smoke runs on every shipped scenario config
#   5. Angle-start relabel equivalence pair through the public CLI
#
# Only a C++17 compiler and CMake are required.  Override the build dir with
# BUILD_DIR=/path/to/build bash scripts/verify.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD="${BUILD_DIR:-$ROOT/build}"
NCPU="$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"
TOOL="$BUILD/thermal_tool"

cd "$ROOT"

echo "==> [1/5] CMake configure + Release build ($BUILD)"
cmake -S "$ROOT" -B "$BUILD" -DCMAKE_BUILD_TYPE=Release -DTHERMAL_BUILD_TESTS=ON
cmake --build "$BUILD" -j"$NCPU"

echo "==> [2/5] CTest invariant suite"
( cd "$BUILD" && ctest --output-on-failure --timeout 300 )

echo "==> [3/5] Acceptance battery (thresholds from the task)"
"$TOOL" verify --out "$ROOT/output/verify" 2>&1 | tee "$ROOT/output/verify_console.log"
grep -q "VERIFY RESULT: ALL CHECKS PASSED" "$ROOT/output/verify_console.log"

echo "==> [4/5] CLI runs on shipped scenario configs"
mkdir -p "$ROOT/output/cli" "$ROOT/output/reference"
for cfg in acceptance uniform seam_origin two_material cooldown; do
    echo "    run configs/$cfg.cfg"
    "$TOOL" run --config "$ROOT/configs/$cfg.cfg" \
        --out "$ROOT/output/cli" --tag "$cfg" >"$ROOT/output/cli/$cfg.console.log"
done
echo "    independent uniform-vs-Fourier reference (coarse + refined)"
"$TOOL" reference --level coarse  --max-peak-err-deg 1.0 \
    --out "$ROOT/output/reference" >"$ROOT/output/reference/coarse.log"
"$TOOL" reference --level medium --max-peak-err-deg 1.0 \
    --out "$ROOT/output/reference" >"$ROOT/output/reference/medium.log"
grep -q "REFERENCE RESULT: OK" "$ROOT/output/reference/coarse.log"

echo "==> [5/5] Public CLI angle-origin equivalence pair"
"$TOOL" equivalent \
    --config-a "$ROOT/configs/origin_a.cfg" \
    --config-b "$ROOT/configs/origin_b.cfg" \
    --out "$ROOT/output/equiv" | tee "$ROOT/output/equiv/console.log"
grep -q "EQUIVALENCE RESULT: PASSED" "$ROOT/output/equiv/console.log"

echo
echo "============================================================"
echo " VERIFY SCRIPT PASSED: ctest + acceptance + CLI + equivalence"
echo " Report: output/verify/verify_report.json"
echo "============================================================"

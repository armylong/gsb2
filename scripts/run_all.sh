#!/usr/bin/env bash
# Run the complete rd_solver verification + demonstration pipeline.
# Pure standard C++17; no external libraries or network access.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== [1/8] build =="
make

echo "== [2/8] built-in self test (linear algebra oracle + orders + invariants) =="
./build/bin/rd_solver selftest

echo "== [3/8] high-order convergence study =="
./build/bin/rd_solver convergence

echo "== [4/8] explicit-vs-stiff performance benchmark =="
./build/bin/rd_solver bench

echo "== [5/8] Cahn-Hilliard phase-field evolution =="
./build/bin/rd_solver phasefield

echo "== [6/8] pattern gallery (Gray-Scott / Brusselator / Schnakenberg / FHN) =="
./build/bin/rd_solver patterns

echo "== [7/8] explicit stiffness stress demo =="
./build/bin/rd_solver stress

echo "== [8/8] config-file runs =="
for cfg in configs/*.cfg; do
  echo "---- run $cfg"
  ./build/bin/rd_solver run "$cfg"
done

echo
echo "All done. Tables/fields/snapshots are under results/."
echo "Quick check only:  make test   (build + 'rd_solver selftest --quick')"
echo "Sanitizers:        make asan"

#!/usr/bin/env bash
# Full acceptance pass: build, unit tests, CLI smoke runs, acceptance battery.
set -euo pipefail
cd "$(dirname "$0")/.."

BUILD_DIR=${BUILD_DIR:-build}

echo "== configure"
cmake -S . -B "$BUILD_DIR" -DCMAKE_BUILD_TYPE=Release >/dev/null

echo "== build"
cmake --build "$BUILD_DIR" -j >/dev/null

echo "== unit tests"
"$BUILD_DIR/torsion-unittest"

echo "== CLI smoke runs"
for c in solid_circle hollow_tube slit_annulus two_holes piecewise_inclusion; do
  "$BUILD_DIR/torsion-cli" case "$c" --level 1 >/dev/null
done
echo "   ok"

echo "== round-trip a JSON case"
tmp=$(mktemp -d)
"$BUILD_DIR/torsion-cli" export "$tmp" >/dev/null
"$BUILD_DIR/torsion-cli" run "$tmp/slit_annulus.json" --level 1 >/dev/null
rm -rf "$tmp"
echo "   ok"

echo "== acceptance battery"
"$BUILD_DIR/torsion-cli" verify

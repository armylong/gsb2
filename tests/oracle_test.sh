#!/usr/bin/env bash
# Runs the independent Python/fractions oracle against the C++ tool.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/.." && pwd)"
build="${BUILD_DIR:-$root/build}"
mkdir -p "$build"
CXX="${CXX:-clang++}"
"$CXX" -std=c++17 -O2 -I "$root/include" \
  "$here/oracle_test.cpp" "$root/src/regress.cpp" "$root/src/energy.cpp" "$root/src/engine.cpp" \
  -o "$build/oracle_test"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
"$build/oracle_test" write "$tmp/rows.json"
python3 "$here/oracle.py" "$tmp/rows.json" > "$tmp/rows.json.ref"
"$build/oracle_test" check "$tmp/rows.json.ref"

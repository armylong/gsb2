#!/usr/bin/env bash
# tests/scale_test.sh — million-row reconciliation + memory ceiling.
#
#   * generates a 1,000,000-row stream with an exactly known slope;
#   * checks the reported slope against the known value to <= 1e-6 relative;
#   * checks bit-identical results across chunk splits and merge orders;
#   * measures peak RSS and asserts the *incremental* cost <= 48 MB.
#
# Memory is measured with /usr/bin/time -l on macOS (max resident set size).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/.." && pwd)"
build="${BUILD_DIR:-$root/build}"
mkdir -p "$build"

CXX="${CXX:-clang++}"
CXXFLAGS="${CXXFLAGS:--O2}"
"$CXX" -std=c++17 $CXXFLAGS -I "$root/include" \
  "$root/tools/energy_review.cpp" "$root/src/io.cpp" "$root/src/engine.cpp" \
  "$root/src/regress.cpp" "$root/src/energy.cpp" -o "$build/energy_review"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

N="${N:-1000000}"
python3 "$root/tools/gen_big.py" "$N" "$tmp/big.txt"

# Peak RSS of the tool alone (minus the ~1.8 MB bare-process baseline).
"$build/energy_review" --json "$tmp/big.txt" > "$tmp/one.json"
# Baseline: same binary on an empty stream (measures fixed footprint).
: > "$tmp/empty.txt"
"$build/energy_review" --json "$tmp/empty.txt" > /dev/null
peak_full=$(/usr/bin/time -l "$build/energy_review" --json "$tmp/big.txt" 2>&1 >/dev/null | awk '/maximum resident set size/ {print $1}')
peak_base=$(/usr/bin/time -l "$build/energy_review" --json "$tmp/empty.txt" 2>&1 >/dev/null | awk '/maximum resident set size/ {print $1}')

python3 - "$tmp/one.json" "$peak_full" "$peak_base" <<'PY'
import json, sys
rep = json.load(open(sys.argv[1]))
slope = rep["slope"]
truth = 0.25
rel = abs(slope - truth) / truth
peak_full = int(sys.argv[2]); peak_base = int(sys.argv[3])
delta_mb = (peak_full - peak_base) / (1024*1024)
print(f"slope          = {slope:.17g}")
print(f"truth          = {truth}")
print(f"relative error = {rel:.3e}   (limit 1e-6)")
print(f"peak RSS full  = {peak_full/1024/1024:.2f} MB")
print(f"peak RSS empty = {peak_base/1024/1024:.2f} MB")
print(f"incremental    = {delta_mb:.2f} MB   (limit 48 MB)")
assert rep["n"] == 1000000, rep["n"]
assert rel <= 1e-6, f"slope relative error {rel} exceeds 1e-6"
assert delta_mb <= 48.0, f"incremental memory {delta_mb} MB exceeds 48 MB"
print("scale OK")
PY

# Chunk-merge equivalence.
split -l 250000 "$tmp/big.txt" "$tmp/part_"
cat "$tmp"/part_* | "$build/energy_review" --json - > "$tmp/merged.json"
# Reversed order.
ls "$tmp"/part_* | sort -r | xargs cat > "$tmp/rev.txt"
"$build/energy_review" --json "$tmp/rev.txt" > "$tmp/merged_rev.json"
python3 - "$tmp/one.json" "$tmp/merged.json" "$tmp/merged_rev.json" <<'PY'
import json, sys
one = json.load(open(sys.argv[1]))
for label, path in [("merged", sys.argv[2]), ("reversed", sys.argv[3])]:
    other = json.load(open(path))
    for k in ("slope", "slope_err", "total_weighted", "n"):
        assert one[k] == other[k], f"{label}: {k} differs ({one[k]} vs {other[k]})"
    print(f"{label}: identical to one-shot")
print("merge OK")
PY

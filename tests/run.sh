#!/bin/sh
# Build and run the checks, then exercise the two-million-cell workload and
# confirm the working set stays under 144 MB.  Exits non-zero on any failure.
set -eu
cd "$(dirname "$0")/.."

make >/dev/null

echo "== independent checks =="
./photoexpose check all

echo "== two million cells =="
./photoexpose bytes examples/stripe.cfg

# The measured peak RSS comes from getrusage inside the program, so it is
# printed on the last line of the run.
out=$(./photoexpose run examples/stripe.cfg --out "${TMPDIR:-/tmp}/px_mem")
echo "$out" | grep -E '^(grid|final_mass|steps)'

peak=$(echo "$out" | sed -n 's/.*peak_rss_bytes \([0-9.e+]*\).*/\1/p')
python3 - "$peak" <<'PY'
import sys
peak = float(sys.argv[1])
limit = 144 * 1024 * 1024
print(f"peak_rss_bytes {peak:.0f}  limit {limit}")
if peak > limit:
    sys.exit("memory budget exceeded")
PY

# Sanitised build must also pass the checks.  Kept last and optional because
# it is slower; set SKIP_ASAN=1 to skip.
if [ "${SKIP_ASAN:-0}" != "1" ]; then
    echo "== sanitised checks =="
    make asan >/dev/null
    ./photoexpose check all >/dev/null
    echo "sanitised checks passed"
    make clean >/dev/null
    make >/dev/null
fi

echo "OK"

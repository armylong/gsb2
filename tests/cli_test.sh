#!/usr/bin/env bash
# tests/cli_test.sh — end-to-end checks of the command-line contract.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/.." && pwd)"
bin="${ENERGY_REVIEW:-$root/build/energy_review}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

j() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }

fail=0
check() { if [ "$2" != "$3" ]; then echo "FAIL $1: got '$2' want '$3'"; fail=1; else echo "ok   $1"; fi; }

# 1. slope of a clean line
printf '0 0 1\n10 1 1\n20 2 1\n30 3 1\n' > "$tmp/line.txt"
check "slope" "$("$bin" --json "$tmp/line.txt" | j "round(d['slope'],12)")" "0.1"

# 2. origin invariance (bit-identical slope)
s1="$("$bin" --json --origin 0 "$tmp/line.txt" | j "d['slope']")"
s2="$("$bin" --json --origin 1000000000 "$tmp/line.txt" | j "d['slope']")"
check "origin-invariant slope" "$s1" "$s2"

# 3. missing vs constant distinction
printf '0 5 1\n1 5 1\n2 - 1\n3 5 1\n' > "$tmp/const.txt"
check "missing+constant" "$("$bin" --json "$tmp/const.txt" | j "d['status']")" "constant"
printf '0 - 1\n1 - 1\n' > "$tmp/allmiss.txt"
check "all missing" "$("$bin" --json "$tmp/allmiss.txt" | j "d['status']")" "all_missing"

# 4. coincident timestamps undecidable
printf '5 1 1\n5 2 1\n5 3 1\n5 4 1\n' > "$tmp/coin.txt"
check "coincident" "$("$bin" --json "$tmp/coin.txt" | j "d['status']")" "coincident_times"

# 5. near-constant column is indeterminate
printf '#columns c\n0 1 1 1.0\n1 2 1 1.0000000000000002\n2 3 1 1.0\n' > "$tmp/nc.txt"
check "near-constant column" "$("$bin" --json "$tmp/nc.txt" | j "d['columns'][0]['status']")" "indeterminate"

# 6. split segments partition the range
printf '0 0 1\n10 1 1\n20 2 1\n30 3 1\n40 4 1\n' > "$tmp/sp.txt"
check "split before n" "$("$bin" --json --split 25 "$tmp/sp.txt" | j "d['segments'][0]['n_usable']")" "3"
check "split after n"  "$("$bin" --json --split 25 "$tmp/sp.txt" | j "d['segments'][1]['n_usable']")" "2"

# 7. --range confines the report
check "range n" "$("$bin" --json --range 10 40 "$tmp/sp.txt" | j "d['n']")" "3"

# 8. merge mode equals one-shot
head -n 2 "$tmp/sp.txt" > "$tmp/p1.txt"; tail -n 3 "$tmp/sp.txt" > "$tmp/p2.txt"
a="$("$bin" --json "$tmp/sp.txt" | j "d['slope']")"
b="$("$bin" --merge --json "$tmp/p2.txt" "$tmp/p1.txt" | j "d['slope']")"
check "merge==oneshot" "$a" "$b"

# 9. rolling window isolation
printf '0 1 1\n10 2 1\n20 3 1\n30 4 1\n' > "$tmp/win.txt"
first_n="$("$bin" --json --window 15 "$tmp/win.txt" | head -1 | j "d['n']")"
check "first window n" "$first_n" "2"

if [ "$fail" -ne 0 ]; then echo "CLI TESTS FAILED"; exit 1; fi
echo "CLI tests passed"

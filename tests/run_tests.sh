#!/usr/bin/env bash
#
# Aggregated test entry point for ZARC:
#   1. library self-test (CRC, bit I/O, Huffman, paths, codec round trip)
#   2. end-to-end pack/unpack byte-identity on a generated tree
#   3. malformed/adversarial archive rejection suite
#
# The fuzz campaign is run separately via `make fuzz && python3 tests/fuzz.py`
# because it requires the sanitizer-instrumented build.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "== 1. library self-test =="
./zarc selftest

echo "== 2. end-to-end round trip =="
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/src/deep/nested" "$WORK/src/bin"
printf 'hello world\n%.0s' {1..200} > "$WORK/src/src.txt"
head -c 30000 /dev/urandom > "$WORK/src/bin/rand.bin"
python3 -c "open('$WORK/src/deep/nested/rep.txt','w').write('ZARC'*8000)"
touch "$WORK/src/empty"

./zarc pack -L 6 "$WORK/src" "$WORK/a.zarc"
./zarc test "$WORK/a.zarc"
./zarc unpack "$WORK/a.zarc" "$WORK/out"
diff -r "$WORK/src" "$WORK/out" && echo "round-trip byte-identical"

echo "== 3. malformed input rejection =="
python3 -I tests/malformed_tests.py

echo
echo "all tests passed"

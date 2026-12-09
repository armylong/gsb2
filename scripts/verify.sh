#!/usr/bin/env bash
# One-command verification for the TBC codec library.
#   ./scripts/verify.sh          # build + unit tests + benchmark + quick fuzz
#   ./scripts/verify.sh --asan   # additionally run ASan/UBSan tests + fuzz
# Exits non-zero on any failure. Requires only a C++17 compiler (clang++/g++).
set -euo pipefail

cd "$(dirname "$0")/.."

echo "== [1/4] clean build (tests / bench / demo / fuzz) =="
make clean
make all

echo "== [2/4] unit tests (50 cases, ~3.4k checks) =="
make test

echo "== [3/4] throughput benchmark (threshold 100k msg/s) =="
make bench

echo "== [4/4] deterministic mutation fuzz (50k iterations) =="
./build/tbc_fuzz 50000

if [[ "${1:-}" == "--asan" ]]; then
  echo "== [extra] ASan + UBSan unit tests and fuzz =="
  make test-asan
  if [[ "$(uname -s)" == "Darwin" ]]; then
    echo "== [extra] macOS leaks scan =="
    make leaks
  fi
fi

echo
echo "ALL VERIFICATION STEPS PASSED"

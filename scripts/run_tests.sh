#!/usr/bin/env bash
# Runs the full verification suite. Every stage must exit 0.
#
#   scripts/run_tests.sh                 # default budgets
#   scripts/run_tests.sh --scenarios 200 # crash-injection scenarios
#   scripts/run_tests.sh --quick         # smaller budgets, for a smoke run
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$ROOT/build"
SCENARIOS=80
QUICK=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --scenarios) SCENARIOS="$2"; shift ;;
    --quick) QUICK=1 ;;
    --out) OUT="$2"; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done
if [[ "$QUICK" == 1 ]]; then SCENARIOS=15; fi

if [[ ! -x "$OUT/test_basic" ]]; then
  echo "binaries missing; run scripts/build.sh first" >&2
  exit 2
fi

export ASAN_OPTIONS="${ASAN_OPTIONS:-abort_on_error=1:strict_string_checks=1}"
export UBSAN_OPTIONS="${UBSAN_OPTIONS:-halt_on_error=1:print_stacktrace=1}"

run() {
  local name="$1"; shift
  echo "== $name"
  local t0 t1
  t0=$(date +%s)
  if ! "$@"; then
    echo "FAILED: $name" >&2
    exit 1
  fi
  t1=$(date +%s)
  echo "   ok ($((t1 - t0))s)"
}

run basic      "$OUT/test_basic"
run model      "$OUT/test_model"
run races      "$OUT/test_races"
run stress     "$OUT/test_stress"
run "crash-sim" "$OUT/crash_sim" --scenarios "$SCENARIOS"

echo "ALL SUITES PASSED"

#!/usr/bin/env bash
# One-command verification for the astrocheck library.
# Usage: scripts/run_checks.sh [--slow]
#   default: format check, vet, full unit tests (incl. 2M scale),
#            race suite without the scale fixture, and the Python E2E scenario.
#   --slow: also run the 2M scale fixture under -race (very slow).
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== gofmt =="
unformatted=$(gofmt -l checklist cmd)
if [ -n "$unformatted" ]; then
  echo "files not formatted:"
  echo "$unformatted"
  exit 1
fi
echo "gofmt clean"

echo "== go vet =="
go vet ./...

echo "== go build =="
go build ./...

echo "== go test (full, includes 2M scale) =="
go test ./... -count=1

echo "== go test -race (correctness/concurrency; scale fixture skipped) =="
ASTROCHECK_SKIP_LARGE=1 go test ./... -count=1 -race

if [ "${1:-}" = "--slow" ]; then
  echo "== go test -race scale fixture (slow) =="
  go test ./checklist -run TestScaleTwoMillionParallelPaging -count=1 -race
fi

echo "== python end-to-end scenario =="
python3 -I scripts/verify_scenario.py

echo "ALL CHECKS PASSED"

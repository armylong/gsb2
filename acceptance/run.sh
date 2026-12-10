#!/usr/bin/env bash
# Reproducible acceptance pipeline for task 50120 (Go warehouse transfer
# ledger). Runs static checks, the race-enabled test suite, the 500k-record
# throughput comparison with two old snapshot readers, and the two-kill
# crash/recovery acceptance, then renders acceptance/results/REPORT.md.
#
# Override sizes for a fast smoke run, e.g.:
#   BENCH_PAIRS=2000 CRASH_PAIRS=200 bash acceptance/run.sh
set -euo pipefail

cd "$(dirname "$0")/.."

RES=acceptance/results
BIN=acceptance/bin
DATA=acceptance/data
mkdir -p "$RES" "$BIN" "$DATA"

BENCH_PAIRS="${BENCH_PAIRS:-250000}"   # records = 2 * pairs -> 500000
CRASH_PAIRS="${CRASH_PAIRS:-3000}"    # per kill phase
CRASH_LOCS="${CRASH_LOCS:-120}"
WORKERS="${WORKERS:-32}"               # concurrent terminals; larger batches amortize fsync

echo "== [1/6] gofmt =="
UNFORMATTED="$(gofmt -l cmd internal)"
if [ -n "$UNFORMATTED" ]; then
  echo "gofmt issues:"
  echo "$UNFORMATTED"
  exit 1
fi
echo "gofmt clean"

echo "== [2/6] go vet =="
go vet ./... 2>&1 | tee "$RES/vet.log"

echo "== [3/6] go test -race =="
go test -race -count=1 ./... 2>&1 | tee "$RES/go-test.log"

echo "== [4/6] build binaries =="
go build -o "$BIN/transferd" ./cmd/transferd
go build -o "$BIN/crashaccept" ./cmd/crashaccept

echo "== [5/6] 500k benchmark (no-reader vs two old readers) =="
go run ./cmd/acceptbench \
  -pairs "$BENCH_PAIRS" -locs 1000 -workers "$WORKERS" -rounds 1 \
  -compact-every 50000 -reader-poll-ms 5 \
  -dir "$DATA/bench" -out "$RES/bench-result.json" 2>&1 | tee "$RES/bench.log"

echo "== [6/6] crash recovery: two consecutive SIGKILL phases =="
rm -rf "$DATA/crash"
"$BIN/crashaccept" \
  -server "$BIN/transferd" -workdir "$DATA/crash" \
  -report "$RES/crash-report.json" \
  -pairs "$CRASH_PAIRS" -locs "$CRASH_LOCS" -workers "$WORKERS" \
  2>&1 | tee "$RES/crash.log"

echo "== render REPORT.md =="
go run ./cmd/acceptreport -results "$RES"

echo
echo "ACCEPTANCE PIPELINE COMPLETE — see $RES/REPORT.md"

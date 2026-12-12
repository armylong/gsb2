#!/bin/sh
# One-command acceptance run: build, test, benchmark, and render the report.
set -eu
cd "$(dirname "$0")/.."

OUT="${OUT:-build}"
export OUT
CXX="${CXX:-c++}"
CXXFLAGS="${CXXFLAGS:--O2 -std=c++17 -Wall -Wextra}"

echo "== 1/4 build =="
./build.sh

echo "== 2/4 test suites =="
$CXX $CXXFLAGS -Iinclude -Isrc tests/native_test.cpp src/blob.cpp \
  src/engine.cpp src/chainopt.cpp -o "$OUT/native_test" -pthread
"$OUT/native_test"
PYTHONPATH=python:tools python3 -m unittest discover -s tests -p 'test_*.py'

echo "== 3/4 benchmark (300k ops x 2000 queries) =="
python3 acceptance/bench.py --native-samples 12 \
  --out acceptance/results/bench-result.json

echo "== 4/4 correctness acceptance =="
python3 acceptance/acceptance.py

echo "== render report =="
python3 acceptance/render_report.py

echo "acceptance complete"

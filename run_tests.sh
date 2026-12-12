#!/bin/sh
# Build the library and run every test suite.
set -eu
cd "$(dirname "$0")"

OUT="${OUT:-build}"
CXX="${CXX:-c++}"
CXXFLAGS="${CXXFLAGS:--O2 -std=c++17 -Wall -Wextra}"

echo "== build library =="
OUT="$OUT" CXX="$CXX" CXXFLAGS="$CXXFLAGS" ./build.sh

echo "== build native tests =="
$CXX $CXXFLAGS -Iinclude -Isrc tests/native_test.cpp src/blob.cpp \
  src/engine.cpp src/chainopt.cpp -o "$OUT/native_test" -pthread

echo "== native tests =="
"$OUT/native_test"

echo "== python tests =="
PYTHONPATH=python:tools python3 -m unittest discover -s tests -p 'test_*.py' -v

echo "all tests passed"

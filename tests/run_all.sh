#!/usr/bin/env bash
# One-command build + built-in numerical self tests + end-to-end validation.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "### [1/3] build"
make -j

echo "### [2/3] C++ built-in self test (accuracy stress + 300-run coverage + geometry)"
./build/probe_calib selftest --runs 300

echo "### [3/3] Python end-to-end validation (all six requirements + 1.5M memory)"
python3 tests/validate.py

echo
echo "ALL CHECKS COMPLETE"

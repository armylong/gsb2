#!/usr/bin/env bash
# One-command build + full verification for vaporflow.
set -euo pipefail
cd "$(dirname "$0")"
bash build.sh
python3 scripts/verify.py "$@"

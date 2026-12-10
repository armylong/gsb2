#!/usr/bin/env bash
# Builds the library and every test with ASan+UBSan enabled.
#
# Usage:
#   scripts/build.sh                 # sanitised build (default)
#   scripts/build.sh --tsan          # ThreadSanitizer instead
#   scripts/build.sh --release       # -O2, no sanitizers
#   scripts/build.sh --out DIR       # output directory (default build/)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$ROOT/build"
MODE="san"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --tsan) MODE="tsan" ;;
    --release) MODE="release" ;;
    --out) OUT="$2"; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

CXX="${CXX:-clang++}"
COMMON=(-std=c++20 -g -I"$ROOT/include" -Wall -Wextra -Wno-unused-parameter)
case "$MODE" in
  san)     FLAGS=(-O1 -fsanitize=address,undefined -fno-omit-frame-pointer) ;;
  tsan)    FLAGS=(-O1 -fsanitize=thread) ;;
  release) FLAGS=(-O2 -DNDEBUG) ;;
esac

mkdir -p "$OUT"
SRCS=("$ROOT"/src/*.cpp)
TESTS=(test_basic test_model test_races test_stress)
BUILD_LOG="$OUT/build.log"
: > "$BUILD_LOG"

status=0
for t in "${TESTS[@]}"; do
  echo "building $t${MODE:+ ($MODE)}"
  if ! "$CXX" "${COMMON[@]}" "${FLAGS[@]}" "${SRCS[@]}" \
      "$ROOT/tests/$t.cpp" -o "$OUT/$t" >>"$BUILD_LOG" 2>&1; then
    echo "  build FAILED; see $BUILD_LOG" >&2
    status=1
  fi
done

echo "building crash_sim${MODE:+ ($MODE)}"
if ! "$CXX" "${COMMON[@]}" "${FLAGS[@]}" "${SRCS[@]}" \
    "$ROOT/tests/crash_sim.cpp" -o "$OUT/crash_sim" >>"$BUILD_LOG" 2>&1; then
  echo "  build FAILED; see $BUILD_LOG" >&2
  status=1
fi

if grep -q . "$BUILD_LOG"; then
  echo "compiler diagnostics:" >&2
  sed -n '1,40p' "$BUILD_LOG" >&2
else
  echo "no warnings"
fi
exit "$status"

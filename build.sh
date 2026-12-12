#!/bin/sh
# Build the chainopt shared library.  No external dependencies.
set -eu
cd "$(dirname "$0")"

CXX="${CXX:-c++}"
CXXFLAGS="${CXXFLAGS:--O2 -std=c++17 -fPIC -Wall -Wextra}"
OUT="${OUT:-build}"

case "$(uname -s)" in
  Darwin) LIB=libchainopt.dylib ;;
  MINGW*|MSYS*) LIB=chainopt.dll ;;
  *) LIB=libchainopt.so ;;
esac

mkdir -p "$OUT"
TMP="$OUT/.$LIB.tmp.$$"
trap 'rm -f "$TMP"' EXIT
$CXX $CXXFLAGS -Iinclude -Isrc -shared \
  src/blob.cpp src/engine.cpp src/chainopt.cpp \
  -o "$TMP" -pthread
mv -f "$TMP" "$OUT/$LIB"
trap - EXIT
echo "built $OUT/$LIB"

# Install next to the Python package (in-tree) so `import chainopt` finds it
# without PYTHONPATH gymnastics.  Set INSTALL_PY=0 to skip.
if [ "${INSTALL_PY:-1}" = "1" ]; then
  mkdir -p python/chainopt/_lib
  cp "$OUT/$LIB" "python/chainopt/_lib/.$LIB.tmp.$$"
  mv -f "python/chainopt/_lib/.$LIB.tmp.$$" "python/chainopt/_lib/$LIB"
  echo "installed python/chainopt/_lib/$LIB"
fi

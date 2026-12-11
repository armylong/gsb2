#!/bin/sh
# 构建 C++ 本地库（macOS -> .dylib, Linux -> .so）
set -e
cd "$(dirname "$0")"
case "$(uname -s)" in
  Darwin) OUT=libgsb.dylib ;;
  *)      OUT=libgsb.so ;;
esac
c++ -O2 -std=c++17 -shared -fPIC -Wall -Wextra -o "$OUT" gsb.cpp
echo "built native/$OUT"

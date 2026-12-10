#!/bin/sh
# 构建 C++ 查重引擎动态库
set -e
cd "$(dirname "$0")"
if [ "$(uname)" = "Darwin" ]; then
  LIB=cpp/libdedup.dylib
else
  LIB=cpp/libdedup.so
fi
clang++ -O3 -std=c++17 -shared -fPIC -pthread cpp/dedup.cpp -o "$LIB"
echo "built $LIB"

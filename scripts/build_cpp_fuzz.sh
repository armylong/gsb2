#!/usr/bin/env bash
# 构建并运行 C++ 内核原生 ASan/UBSan 模糊测试(独立可执行文件, ASan 在启动时
# 链接, 规避 macOS 上 ASan 运行时经 dlopen 注入 Python 扩展的拦截器问题)。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PY="${PYTHON:-python3}"
INCDIR="$($PY -c 'import sysconfig; print(sysconfig.get_config_var("INCLUDEPY"))')"
# INCDIR = .../Python.framework/Versions/3.12/include/python3.12
# 框架二进制 = .../Python.framework/Versions/3.12/Python
PYLIB="$INCDIR/../../Python"
CXX="${CXX:-clang++}"

OUT="${OUT:-/tmp/sensor_window_cpp_fuzz}"

echo "[cpp-fuzz] compiling with ASan+UBSan -> $OUT"
"$CXX" -std=c++17 -g -O1 -ffp-contract=off \
  -fsanitize=address,undefined -fno-omit-frame-pointer \
  -I"$INCDIR" \
  tests/cpp_native_fuzz.cpp \
  "$PYLIB" \
  -o "$OUT"

echo "[cpp-fuzz] running (默认 4 场景 x 100 万事件)"
ASAN_OPTIONS="detect_leaks=0:abort_on_error=1" \
UBSAN_OPTIONS="print_stacktrace=1:halt_on_error=1" \
  "$OUT" "$@"

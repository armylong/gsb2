#!/usr/bin/env bash
# 零第三方依赖构建 sensor_window._core 扩展。
# 用法:
#   bash scripts/build.sh          # 发布构建 (-O3, 关闭浮点收缩)
#   bash scripts/build.sh asan     # ASan+UBSan 调试构建 -> _core_asan
# 可通过 PYTHON=/path/python3 CXX=g++ 覆盖解释器与编译器。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PY="${PYTHON:-python3}"
CXX="${CXX:-clang++}"

INCDIR="$($PY -c 'import sysconfig; print(sysconfig.get_config_var("INCLUDEPY"))')"
SUFFIX="$($PY -c 'import sysconfig; print(sysconfig.get_config_var("EXT_SUFFIX"))')"

if [ ! -f "$INCDIR/Python.h" ]; then
  echo "error: Python.h not found under $INCDIR" >&2
  echo "       请安装带开发头文件的 Python (macOS: brew install python@3.12;" >&2
  echo "       Debian/Ubuntu: apt install python3-dev)" >&2
  exit 1
fi

SRC="$ROOT/src/core.cpp"
# macOS 扩展不链接 libpython, 运行时由解释器解析符号; Linux 下 -shared 默认允许未定义符号。
LINK_FLAGS=()
if [ "$(uname -s)" = "Darwin" ]; then
  LINK_FLAGS+=(-undefined dynamic_lookup)
fi

if [ "${1:-release}" = "asan" ]; then
  OUT="$ROOT/sensor_window/_core_asan${SUFFIX}"
  echo "[build] ASan+UBSan -> $OUT"
  "$CXX" -std=c++17 -g -O1 -ffp-contract=off -fPIC -shared \
    "${LINK_FLAGS[@]}" \
    -fsanitize=address,undefined -fno-omit-frame-pointer \
    -DCORE_MODULE_NAME=_core_asan \
    -I"$INCDIR" "$SRC" -o "$OUT"
  echo "[build] 提示: macOS 下运行 ASan 套件请用 bash scripts/run_asan.sh"
else
  OUT="$ROOT/sensor_window/_core${SUFFIX}"
  echo "[build] release (-O3) -> $OUT"
  "$CXX" -std=c++17 -O3 -ffp-contract=off -fPIC -shared \
    "${LINK_FLAGS[@]}" \
    -I"$INCDIR" "$SRC" -o "$OUT"
fi

echo "[build] OK"

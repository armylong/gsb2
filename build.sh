#!/usr/bin/env bash
# 一键构建车床测量批次库（仅需 C++20 编译器 + CMake，无第三方依赖）。
# 用法:
#   ./build.sh            # Release 构建到 build/ 并运行单元/并发/崩溃测试
#   ./build.sh --no-test  # 只构建
#   ./build.sh --san      # 另建 build-san（ASan+UBSan）并运行测试
set -euo pipefail
cd "$(dirname "$0")"

DO_TEST=1
DO_SAN=0
for arg in "$@"; do
  case "$arg" in
    --no-test) DO_TEST=0 ;;
    --san) DO_SAN=1 ;;
    -h|--help)
      grep '^#' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *) echo "未知参数: $arg" >&2; exit 2 ;;
  esac
done

cmake -S . -B build -G "Unix Makefiles" -DCMAKE_BUILD_TYPE=Release
cmake --build build -j"$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"

if [ "$DO_TEST" -eq 1 ]; then
  ctest --test-dir build --output-on-failure
fi

if [ "$DO_SAN" -eq 1 ]; then
  cmake -S . -B build-san -G "Unix Makefiles" -DCMAKE_BUILD_TYPE=Debug -DLATHEBATCH_ASAN=ON
  cmake --build build-san -j"$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"
  ctest --test-dir build-san --output-on-failure
fi

echo
echo "构建完成: build/lathe_cli, build/lathe_bench, build/lathe_tests"

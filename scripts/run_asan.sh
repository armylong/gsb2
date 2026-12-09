#!/usr/bin/env bash
# 用 ASan+UBSan 构建内核并在内存检查下运行测试套件 / 浸泡脚本。
# macOS 上 ASan 运行时必须通过 DYLD_INSERT_LIBRARIES 预加载(python 扩展 dlopen 太晚)。
# 注意: 此平台的 ASan 不支持 LeakSanitizer(detect_leaks=0), 泄漏趋势由
# scripts/soak.py 的 RSS 采样 + 反复创建/销毁引擎覆盖。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

bash scripts/build.sh asan

ASAN_LIB="$(clang++ -print-file-name=libclang_rt.asan_osx_dynamic.dylib 2>/dev/null || true)"
if [ -z "$ASAN_LIB" ] || [ ! -f "$ASAN_LIB" ]; then
  ASAN_LIB="/Library/Developer/CommandLineTools/usr/lib/clang/21/lib/darwin/libclang_rt.asan_osx_dynamic.dylib"
fi
echo "[asan] runtime: $ASAN_LIB"

export SENSOR_WINDOW_CORE=_core_asan
export DYLD_INSERT_LIBRARIES="$ASAN_LIB"
export ASAN_OPTIONS="detect_leaks=0:abort_on_error=1:symbolize=1"
export UBSAN_OPTIONS="print_stacktrace=1:halt_on_error=1"

if [ "${1:-suite}" = "soak" ]; then
  shift || true
  exec python3 scripts/soak.py --cycles 12 --events-per-cycle 50000 "$@"
else
  exec python3 tests/test_suite.py "$@"
fi

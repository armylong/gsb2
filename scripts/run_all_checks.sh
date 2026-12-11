#!/usr/bin/env bash
# 车床测量批次库 —— 一键验收（无第三方依赖，仅需 C++20 编译器 + CMake）。
# 依次执行：Release 构建 → 14 项测试（含并发/真实杀进程崩溃/多进程）→
# 需求 1 叙事证据 → ASan+UBSan 构建与测试 → 500 万读数基准（重开≤10s）→ 汇总。
set -euo pipefail
cd "$(dirname "$0")/.."

NCPU="$(sysctl -n hw.ncpu 2>/dev/null || nproc 2>/dev/null || echo 4)"
mkdir -p results
LOG=results/run_all.log
: > "$LOG"
say() { echo "$@" | tee -a "$LOG"; }

say "== [1/6] Release configure + build =="
cmake -S . -B build -G "Unix Makefiles" -DCMAKE_BUILD_TYPE=Release >>"$LOG" 2>&1
cmake --build build -j"$NCPU" >>"$LOG" 2>&1

say "== [2/6] 功能/并发/崩溃/多进程测试（直接运行 + ctest） =="
./build/lathe_tests 2>&1 | tee results/tests_release.txt
ctest --test-dir build --output-on-failure 2>&1 | tee -a "$LOG"

say "== [3/6] 需求 1 叙事：同一零件三个测量版本 + 三次签收 + 报告绑定 =="
rm -rf build/accept-demo
./build/lathe_cli demo --dir build/accept-demo > results/sample_demo.txt 2>&1
./build/lathe_cli report --dir build/accept-demo --no SO-SHAFT-001 > results/sample_report_pass.json
./build/lathe_cli report --dir build/accept-demo --no SO-SHAFT-002 > results/sample_report_fail.json
./build/lathe_cli window --dir build/accept-demo --id W-SHIFT-DEMO > results/sample_window.json
./build/lathe_cli verify --dir build/accept-demo > results/sample_verify.json

say "== [4/6] ASan + UBSan 构建并运行全部测试 =="
cmake -S . -B build-san -G "Unix Makefiles" -DCMAKE_BUILD_TYPE=Debug -DLATHEBATCH_ASAN=ON >>"$LOG" 2>&1
cmake --build build-san -j"$NCPU" >>"$LOG" 2>&1
ASAN_OPTIONS=detect_leaks=0 UBSAN_OPTIONS=print_stacktrace=1 \
  ./build-san/lathe_tests 2>&1 | tee results/tests_asan.txt

say "== [5/6] 5,000,000 条基础读数负载：重开至首个正确报告 ≤ 10s =="
./build/lathe_bench --dir build/bench-data-5m --out results/bench_5m.json \
  2>&1 | tee results/bench_5m.run.txt
# 基准进程退出后，用独立 CLI 进程对最终库做全量核对（同时触发开库孤儿段 GC）。
./build/lathe_cli verify --dir build/bench-data-5m > results/bench_5m_verify.json 2>&1

say "== [6/6] 汇总证据 =="
python3 -I scripts/summarize.py
say "ALL CHECKS DONE —— 见 results/checks-summary.md"

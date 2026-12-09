#!/usr/bin/env bash
# =============================================================================
# run_all.sh — 一键构建 + 自测 + 全套演示 + 两个配置示例复现
# 用法: bash scripts/run_all.sh
# 日志: results/run_all.log
# =============================================================================
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
mkdir -p results

{
    echo "########## [1/4] 构建 (Makefile, C++17) ##########"
    make -j"$(sysctl -n hw.ncpu 2>/dev/null || echo 4)"

    echo "########## [2/4] 断言自测 ##########"
    ./build/pde_selftest

    echo "########## [3/4] 全套演示 (收敛/时间阶/间断/混合边界/参数保护) ##########"
    ./build/pde_solver demo --out results/demo

    echo "########## [4/4] 配置文件示例 ##########"
    ./build/pde_solver run --config examples/config_mms.conf
    ./build/pde_solver run --config examples/config_sharp.conf
    ./build/example_custom

    echo "########## ALL STEPS COMPLETED ##########"
} 2>&1 | tee results/run_all.log

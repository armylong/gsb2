#!/usr/bin/env bash
# 全量验证：构建 + 三个基准算例的细化收敛/守恒/保正/通量对账
# 用法：bash verify/run_all.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "############ 构建 ############"
make clean >/dev/null 2>&1 || true
make

echo
echo "############ 基准 1：光滑周期分布（两整周期，二阶收敛）############"
python3 verify/check.py sweep cases/periodic_smooth.cfg runs/sweep_smooth 32,64,128,256

echo
echo "############ 周期窄高斯凸峰（不跨边、形状复原、保正）############"
python3 verify/check.py sweep cases/periodic_gaussian.cfg runs/sweep_gaussian 100,200,400

echo
echo "############ 基准 2：开放域脉冲（局部注入+流出，通量对账）############"
python3 verify/check.py sweep cases/open_pulse.cfg runs/sweep_open 100,200,400

echo
echo "############ 几何复核：长宽比 2:1 + 中心局部细化（同一物理输入）############"
python3 verify/check.py replay cases/periodic_smooth.cfg runs/geometry_rect \
  Lx=2.0 Ly=1.0 nx=128 ny=64 mesh_x=center Kx=0.6 mesh_y=uniform Ky=0.0

echo
echo "############ 可重放基线结果（固定配置，供逐位/逐指标复核）############"
python3 verify/check.py replay cases/periodic_smooth.cfg runs/replay_smooth nx=128 ny=128
python3 verify/check.py replay cases/open_pulse.cfg      runs/replay_open   nx=200 ny=200

echo
echo "全部验证完成。结果位于 runs/ 下各子目录的 summary.txt 与 metrics.csv。"

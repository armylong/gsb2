# 薄膜振动计算器（C++17，仅标准库）

二维非均匀薄膜横向振动的数值求解器，面向车间工况：混合固定/自由边、局部外力、
可设置阻尼、局部加厚。重点解决历史上"一边固定一边自由时，没加能量数值却自己
越振越大"的问题。

## 1. 物理模型与离散

控制方程（`rho` 面密度、`T` 张力、`b` 阻尼系数，均可空间变化）：

```
rho(x,y) u_tt + b(x,y) u_t = div( T(x,y) grad u ) + f(x,y,t)
```

- **单元中心有限体积**：所有未知量都是活跃单元，边界只通过通量规则进入。
- **刚度算子 K 严格对称**：内部单元面用调和平均张力系数保证局部守恒；
  自由边法向通量为零（自然边界，不做任何单边差分）；固定边用到壁面距离的
  二倍梯度，对角项与跨单元耦合保持对称。`selftest` 会用单位向量探测直接
  验证 K_pq = K_qp，包括混合边 + 张力跳变的情形。
- K 为负半定离散拉普拉斯（全自由边含零能刚体模态），弹性势能 `-0.5 u^T K u >= 0`。

## 2. 为什么不会再"自己越振越大"

时间推进用**交错蛙跳（staggered leapfrog）**：

```
v^{n+1/2} = ( v^{n-1/2} + dt M^{-1}(K u^n + F^n) ) / (1 + dt B/M)
u^{n+1}   = u^n + dt v^{n+1/2}
```

无阻尼时存在**严格离散能量恒等式**（修改能量，modified energy）：

```
E* = 0.5 v^T M v + 0.5 dt v^T K u - 0.5 u^T K u
```

由蛙跳更新与 K 的对称性逐项展开可证 `E*(u^{n+1}, v^{n+1/2}) = E*(u^n, v^{n-1/2})`，
实测相对偏差在机器精度（~1e-14）。阻尼项使分母 `(1+dt B/M) > 1`，E* 每步
严格减少。该性质是代数恒等式，只要求 K 对称和 CFL 稳定，**与边界组合无关**，
因此固定/自由混合边（含零模态）同样成立。

时间步由本地波速自动按 CFL 条件给出：
`dt <= 0.5 / (c sqrt(1/dx^2 + 1/dy^2))`，并对阻尼项再做约束。

显式 5 点模板意味着信息以有限模板速度逐格传播：波前到达前远区位移只有
浮点逐级下溢噪声（实测 1e-13 ~ 1e-313），不会伪报传播。

## 3. 目录结构

```
src/analytic.hpp   均匀矩形膜解析特征频率（fixed-fixed / free-free / 混合）
src/membrane.hpp   有限体积离散 + 蛙跳推进 + 能量记账
src/fft.hpp        radix-2 FFT、Hann 窗、抛物线插值的频谱峰值提取
src/main.cpp       场景、CLI、CSV 记录、数值方法自检
tools/verify.py    独立 Python 验证（纯标准库，自带解析解与 DFT，不引用 C++ 代码）
tools/run_all.sh   一键构建 + 自检 + 全场景两档网格 + 独立验证
records/           每次运行的持久记录（见下）
```

## 4. 构建与运行

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j

./build/membrane_calc selftest                  # 数值方法自检（6 项）
./build/membrane_calc run pluck-ffff grid=0     # 稀疏网格（32x32）
./build/membrane_calc run pluck-ffff grid=1     # 较密网格（64x64）
bash tools/run_all.sh                           # 一键全流程
python3 -I tools/verify.py                      # 独立验证（24 项判据）
```

预置场景：

| 场景 | 用途 | 对应要求 |
|---|---|---|
| `pluck-ffff` | 四边固定均匀膜自由振动，测频率 | 3、5 |
| `pluck-mixed` | 左固定/右自由/上下固定（历史缺陷构型） | 5 |
| `driven-damped` | 局部推动 1s 后关力 + 阻尼，能量必须衰减 | 1、2 |
| `ideal-free` | 全自由边无阻尼零净动量激励，能量守恒对照 | 2 |
| `strip` | 4:1 长条膜，远区探针检查有限传播 | 4 |
| `thick-disk` | 局部加厚 4 倍的非均匀膜，时序稳定性 | 1、4 |

也可完全自定义：

```bash
./build/membrane_calc custom name=demo nx=48 ny=48 lx=2 ly=1 \
    bc=fixed,free,fixed,free rho=1 tension=100 damping=0.5 \
    mode=driven t_end=4 t_off=1
```

## 5. 输出记录（网格变化前后均可追溯）

每个 `records/<场景>_<coarse|fine>/` 含：

- `manifest.csv`：全部参数、dt/步数、初始/最大/关力后/最终能量、波到达时间、
  FFT 主频峰、前 9 个解析模态频率
- `timeseries.csv`：等间隔 `t, energy, probe_u, forcing_on`
- `peaks.csv`：频谱峰值（Hz 与对数功率）
- `snapshot.csv`：终态全场位移网格

## 6. 验证结论（摘要，完整输出见 `python3 -I tools/verify.py`）

- 关力后三个阻尼场景的修改能量最大增量均为 0，末态能量显著低于关力时刻；
  理想自由边无阻尼对照的能量相对波动为 0（辛守恒）。
- 两类规定边缘组合的主频对解析参考相对误差：四边固定 0.005%–0.029%，
  固定/自由混合 0.008%–0.058%，均远小于 1%；稀疏与较密网格基频互差 ~0.02%。
- 稀疏网格即可分辨 5–6 个独立模态峰。
- 长条膜远区在理论波前到达前只有 < 3e-13 的舍入噪声，实测到达时间与
  距离/波速估计同量级；局部加厚膜全程有限、关力后能量持续下降。

频率分析在两端独立实现：C++ 端用自带 radix-2 FFT，Python 验证端用独立的
逐频 DFT 扫描，解析公式各自分开书写，避免同源错误。

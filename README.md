# SWE 1D/2D —— 高精度浅水波方程组数值求解程序

使用 C++17 从零实现的一维/二维浅水波（Saint-Venant）方程有限体积求解器，面向
**溃坝波前演进** 与 **复杂起伏地形（含干岛、干湿交替岸线）上的水流模拟**。
核心数值方法为 **MUSCL 二阶重构 + Audusse 静水重构（Hydrostatic Reconstruction）
+ HLL/HLLC 黎曼通量 + SSP-RK3 时间推进**，天然满足：

- 任意非平坦底坡、部分露出水面的干岛地形上，静止水面初值可被**精确保持**
  （长时间演进后自由水面与虚假流速维持在 `1e-14` 量级）；
- 干湿界面水深**全程非负**、总水量以机器精度守恒（封闭/周期边界相对误差 `~1e-15`）；
- Ritter 干床溃坝、Stoker 湿床溃坝的激波/稀疏波/波前与解析解高度一致，
  激波无非物理振荡、无明显涂抹；
- 光滑工况随网格加密达到 **≈2 阶收敛**（一维实测速率 2.05，二维 2.15）；
- 纯标准库、无第三方依赖、无动态内存泄漏路径；ASan + UBSan 全场景零报告。

## 1. 控制方程

一维（`x`）：

\[
\partial_t \begin{pmatrix}h\\ q\end{pmatrix}
+\partial_x \begin{pmatrix}q\\ q^2/h+\tfrac12 g h^2\end{pmatrix}
=\begin{pmatrix}0\\ -g h\, b_x\end{pmatrix},\qquad q=hu .
\]

二维（`x,y`），`U=(h,hu,hv)`：

\[
\partial_t U+\partial_x F+\partial_y G=S,\quad
F=(hu,\,hu^2+\tfrac12gh^2,\,huv),\quad
G=(hv,\,huv,\,hv^2+\tfrac12gh^2),
\]
\[
S=(0,\,-gh\,b_x,\,-gh\,b_y).
\]

其中 `h` 为水深，`b(x,y)` 为底坡高程，`g=9.81 m/s²`（基准算例取 `g=1` 无量纲）。

## 2. 数值方法要点

| 环节 | 实现 |
|---|---|
| 网格 | 一维均匀单元中心网格；二维均匀结构化笛卡尔网格（`Nx×Ny`） |
| 空间重构 | MUSCL 线性重构，默认 `vanLeer`（锐利且 TVD）；可选 `minmod`（最保守、数值耗散略大）、`none`（无限制中心，用于收敛阶验证）、`first`（一阶 Godunov 基线） |
| 重构变量 | `(h, η=h+b, u, v)` 原始变量；重构速度而非动量，避免干湿界面 `q/h` 痕迹不一致产生虚假高速 |
|  well-balanced | 二阶 Audusse 静水重构：界面 `z*=max(z_L^tr,z_R^tr)`，`h^- = max(0,η_L^tr−z*)`、`h^+=max(0,η_R^tr−z*)`；界面 HR 修正源 + 中心二阶地形源 `S_ci = g(h_l+h_r)/2·(z_l−z_r)`。静止湖（含干岛）是离散格式的精确不动点 |
| 黎曼通量 | HLL（默认，极值波速估计，严格保正）与 HLLC（Toro 型，含切向分量，非法星态自动回退 HLL）；二维逐方向使用三分量通量自然输运切向动量 |
| 干湿处理 | HR 保证重构水深非负；`h≤1e-12 m` 视为干单元并清零动量；CFL 波速含干侧；最终安全钳制仅作兜底并计数（所有基准场景 `clamp=0`） |
| 时间推进 | SSP-RK3（强稳定保凸），自适应步长；一维 `dt=CFL·dx/max(\|u\|+√gh)`，二维 `dt=CFL/max_i[(|u|+c)/dx+(|v|+c)/dy]`，默认 `CFL=0.45`（收敛算例 0.35） |
| 边界 | 每条边独立配置 `open`（零梯度边态/透射）、`reflect`（镜像边迹、法向质量通量严格置零）、`inflow`（给定 `h,u[,v]`）、`periodic`（周期缝面用完整 MUSCL 迹重构） |
| 守恒 | 质量更新仅依赖界面通量差，望远镜求和；反射边界质量通量恒为 0；质量误差仅来自浮点求和 |
| 输出 | 1D CSV（`x,b,h,u,eta,q`）、2D CSV 网格、Legacy VTK（`STRUCTURED_POINTS`，含 `h,bed,eta,u,v` 与速度矢量，可直接 ParaView 打开） |

## 3. 构建

要求 CMake ≥ 3.16 与支持 C++17 的编译器（已在 Apple clang 21 / macOS arm64 与
clang++ 下验证；Linux 上 g++/clang++ 同样可用）。**无任何第三方依赖。**

```bash
cmake -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j4
ctest --test-dir build --output-on-failure   # 41 项断言，约 0.4 s
```

可选的 Sanitizer 构建（已用于本项目验证）：

```bash
cmake -B build-asan -DCMAKE_BUILD_TYPE=Debug \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer -g -O1"
cmake --build build-asan -j4
./build-asan/swe_tests
```

## 4. 一键验证（推荐）

```bash
python3 scripts/verify.py                 # 构建 + ctest + 全部 8 个场景 + 绘图
# 或：
cmake --build build --target verify       # 等价的 CMake 集成入口
python3 scripts/verify.py --quick         # 秒级冒烟（粗网格 + 放宽精度门限）
```

脚本在 `results/` 下写入每个场景的 CSV/VTK 快照、`summary.json` 以及
`db1d_dry_h.svg / db1d_wet_h.svg / conv1d.svg / conv2d.svg` 对比图
（纯标准库生成，无需 matplotlib）。退出码 0 表示 CTest 与全部场景通过。

## 5. 命令行用法

```
./build/swe <command> [options]
```

| 命令 | 内容 | 默认网格/时长 |
|---|---|---|
| `wb1d` | 一维抛物凸包湿湖 + 露出干岛的静止湖长时间保持 | N=200, T=100 |
| `wb2d` | 二维复合地形（多高斯丘 + 锥形岛 + 浅槽）干岛静止湖 | 100×100, T=50 |
| `db1d` | Ritter 干床溃坝 + Stoker 湿床溃坝，对比解析解 | N=500, T=2 |
| `db2d` | 二维全宽溃坝（中线复现 Ritter）+ 堤坝缺口溃决 | 240×24 / 160×160 |
| `conv1d` | 一维光滑制造波周期解收敛（N=32…256） | T=0.5 |
| `conv2d` | 二维光滑制造波周期解收敛（N=32/64/128） | T=0.3 |
| `terrain2d` | 复合地形 + 左侧入流、右侧开放、上下反射的水流绕岛演进 | 120×120, T=30 |
| `bc1d` | 反射（质量守恒）、入流（均匀流保持）、开放出流三类边界 | — |
| `all` | 依次运行以上全部场景 | — |
| `help` | 帮助 | — |

通用选项：

```
--nx N --ny N   网格分辨率（缺省用各场景默认值）
--T t           终止时间
--cfl C         CFL 数
--limiter m     vanleer(默认, 锐利 TVD) | minmod(最保守) | none(无限制, 收敛验证) | first
--riemann r     hll(默认, 保正) | hllc(更锐利, 非法态自动回退)
--case name     场景子项，如 wb1d --case island|bump|all；db2d --case fullwidth|breach
--out DIR       写出 CSV/VTK/SVG 到 DIR
--quick         快速冒烟配置
```

每个场景打印人类可读指标，并输出一行机器可读的
`JSON_RESULT {...}`（含各项误差与 `ok` 布尔门限），供自动化评测解析。

示例：

```bash
./build/swe wb1d --case island --T 200 --out results/wb1d_island
./build/swe db1d --limiter vanleer --riemann hll --nx 800
./build/swe wb2d --T 200
./build/swe terrain2d --out results/terrain
```

## 6. 实测验证结果（本仓库默认配置，Release / Apple clang）

| 验证项 | 关键指标 | 门限 | 结果 |
|---|---|---|---|
| 1D 凸包湿湖 T=100（4922 步） | `max\|η−η₀\|` / `max\|u\|` / 质量相对误差 | `<1e-9` / `<1e-9` / `<1e-11` | `2.7e-14` / `1.3e-14` / `5.9e-14` ✅ |
| 1D 干岛静止湖 T=100（3813 步） | 同上（对照初始自由面场） | 同上 | `8.0e-15` / `2.8e-15` / `2.4e-14` ✅ |
| 2D 复合地形干岛 T=50（2461 步） | `etaErr` / `uMax` / 质量 | `<1e-9` | `5.4e-15` / `8.6e-15` / `8.0e-15` ✅ |
| 2D 复合地形 T=200（9844 步，压力测试） | 同上 | — | `2.1e-14` / `8.1e-15` / `3.4e-14` ✅ |
| Ritter 干床溃坝 N=500,T=2 | 剖面 L1 相对误差；扇内等高线 `h=0.02` 波速误差/位置误差；钳制次数 | `<5e-3` / `<8%` / `<8%` / `0` | `1.25e-3` / `2.4%` / `1.1%` / `0` ✅ |
| Stoker 湿床溃坝 hL=1,hR=0.1,N=500,T=2 | L1；平台水深 h₂=0.39617 误差；激波位置误差 | `<8e-3` / `<2%` / `<2 dx` | `1.40e-3` / `0.001%` / `0.43 dx` ✅ |
| 2D 全宽溃坝（对 Ritter） | 中线 L1；沿 y 方向最大偏差；质量 | `<1.2e-2` / `<1e-10` | `2.63e-3` / `4.4e-16` / `2.5e-15` ✅ |
| 2D 缺口溃决 N=160 | 负水深钳制、NaN、质量 | 全 0 / `<1e-10` | `clamp=0`，质量 `1.7e-14` ✅ |
| 1D 制造波收敛 N=32→256 | 相邻加密速率（末段） | `≥1.7` | `2.15 / 2.09 / 2.05`，最细 L1 `6.7e-6` ✅ |
| 2D 制造波收敛 N=32→128 | 速率 | `≥1.7` | `2.25 / 2.15`，最细 L1 `2.2e-5` ✅ |
| 边界条件 | 反射质量守恒；入流均匀流保持；开放出流 | — | 质量 `4.1e-15`；`max\|h−1\|=0`；出流后体积分数 0.864 ✅ |
| ASan+UBSan（含全部 quick 场景） | 越界/未定义行为/泄漏 | 0 报告 | 0 报告，41 项单测全过 ✅ |

> 关于干床波前：Ritter 解在 `h→0` 的波前是退化真空边界，有限体积/黎曼求解器
> 对最尖端薄层存在已知的数值扩散（仓库自带的独立纯 Python 一阶 HLL 参考
> `scripts/reference_ritter.py` 复现了同样现象，确认非程序缺陷）。因此程序以
> **扇内可分辨等高线的波速/位置**（误差 ~2%）与**整体剖面 L1（~0.1%）**
> 作为波前一致性主判据，
> 极浅前缘位置另给宽公差指标；加密到 N=800–1600 时前缘指标继续收敛。
> 湿床激波则在 1 个网格内定位、无过冲、无振荡。

## 7. 目录结构

```
repo/
├── CMakeLists.txt            # 构建 swe 可执行文件与 swe_tests，注册 ctest/verify
├── README.md
├── include/swe/
│   ├── common.hpp            # 枚举、minmod/vanLeer、HLL/HLLC 三分量黎曼通量
│   ├── analytic.hpp          # Ritter、Stoker 解析解、制造波、基准地形
│   ├── solver1d.hpp          # 一维 MUSCL-HR-SSPRK3 求解器与四类边界
│   ├── solver2d.hpp          # 二维逐方向 MUSCL-HR-SSPRK3 求解器
│   ├── cli.hpp               # 参数解析、误差/波前跟踪、JSON 报告
│   ├── scenarios1d.hpp       # wb1d / db1d / conv1d / bc1d 场景与门限
│   ├── scenarios2d.hpp       # wb2d / conv2d / db2d / terrain2d 场景
│   └── io.hpp                # CSV / VTK 输出
├── src/main.cpp              # CLI 分发
├── tests/test_swe.cpp        # 41 项 CTest 断言（WB、Ritter、Stoker、收敛、BC）
└── scripts/
    ├── verify.py             # 构建+测试+全场景+summary.json+SVG 对比图
    └── reference_ritter.py   # 独立纯 Python 一阶 HLL Ritter 参考（交叉验证干锋扩散）
```

## 8. 方法依据

- Audusse, Bouchut, Bristeau, Klein, Perthame (2004),
  *A fast and stable well-balanced scheme with hydrostatic reconstruction
  for shallow water flows*, SIAM J. Sci. Comput. 25(6)：静水重构、保正性、
  二阶重构与中心源 `S_ci` 的完整推导（本实现严格对应其 §2–§3 公式）。
- Toro, *Riemann Solvers and Numerical Methods for Fluid Dynamics*（HLL/HLLC）。
- Ritter (1892) 干床溃坝解；Stoker (1957) 湿床溃坝解。
- Shu & Osher SSP-RK3 强稳定时间离散。

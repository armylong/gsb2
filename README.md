# 二维非均匀各向异性对流–扩散–反应方程高精度求解器

面向污染物输运模拟的纯标准 C++17 有限体积程序。针对低阶程序在网格加密时收敛缓慢、
强对流陡峭间断下出现振荡/负浓度、参数越界发散成 NaN 三类问题，给出**二阶以上收敛、
机器精度质量守恒、TVD 保界、非法参数拒绝与失稳步长自动保护**的完整实现。

- 语言/依赖：**纯 C++17 标准库**，不依赖任何外部数学库（无 Eigen/SuiteSparse/PETSc 等）
- 构建：`make`（或 CMake ≥ 3.14），Apple clang / GCC 均可
- 内置可复现验证：MMS 制造解收敛表（空间+时间）、强对流旋转间断长时算例、
  混合边界工程算例、参数保护测试、63 项断言自测、ASan/UBSan 核查

---

## 1. 控制方程与覆盖的物理

求解二维矩形域 Ω=[x0,x1]×[y0,y1] 上的保守型对流–扩散–反应方程：

\[
\frac{\partial C}{\partial t}+\nabla\cdot(\mathbf u(\mathbf x,t)\,C)
=\nabla\cdot\!\bigl(\mathbf D(\mathbf x,t)\nabla C\bigr)
 +R(C,\mathbf x,t)+f(\mathbf x,t)
\]

其中：

- `u=(u(x,y,t), v(x,y,t))`：**随空间变化**的流速场（内置刚体旋转、剪切流、周期振荡流）；
- `D = [[Dxx,Dxy],[Dxy,Dyy]]`：**非均匀、各向异性**扩散张量，处处半正定（允许全零=纯对流），
  面通量中包含交叉导数 `Dxy` 的贡献；
- `R(C,…)`：反应项（内置一阶衰减 `-kC`，可任意自定义）；
- `f(x,y,t)`：源项（MMS 算例中由制造解解析推导）。

每条边可独立指定边界条件，支持三者任意混合：

| 边界类型 | 处理方式 |
|---|---|
| `periodic` 周期 | 对边必须成对（构造时校验）；周期缝两面使用同一通量值，保证望远镜守恒 |
| `dirichlet` 固定值 | 对流流入边取给定 `g`（流出边取内部迎风重构）；扩散通量用**含边值的三点二阶单侧公式** `(-8g/3+3C0-C1/3)/dx` |
| `neumann-zero-flux` 零通量 | 强制法向扩散通量 `(D∇C)·n=0`（各向异性时即 `Dxx Cx+Dxy Cy=0`，含交叉项）；对流取边界重构面状态 |

---

## 2. 数值方法

### 2.1 空间离散：单元中心有限体积 + MUSCL

- 笛卡尔均匀网格（`nx×ny` 单元，单元中心存储），面通量只计算一次存入 `Fx[(nx+1)·ny]`、
  `Fy[nx·(ny+1)]`，单元更新由面通量差分组装；**内部面与周期缝的左右单元共用同一通量值**，
  全局求和时严格望远镜抵消，离散质量守恒不依赖求和顺序。
- 对流面状态采用线性重构 + 迎风选取，斜率逐方向计算，提供五种重构：
  `upwind1`（一阶）、`linear`（无限幅中心斜率，光滑场达二阶）、
  `minmod` / `mc` / `vanleer`（TVD 限幅，间断算例保界抑振荡）。
- 扩散面通量为保守形式 `J_diff = -(D∇C)·n`：
  - 法向导数：相邻单元中心二阶中心差分；
  - 切向导数：相邻单元二阶中心梯度的平均（边界处自动切换为二阶单侧模板，周期处包裹）；
  - 张量在**面坐标**处求值，天然支持非均匀场。
- 所有关键求和使用 Kahan 补偿，质量诊断达到舍入极限。

### 2.2 时间离散：SSP-RK3（三阶强稳定）

Shu–Osher 形式（等价经典 `1/6,1/6,2/3` 权重），三个阶段的时间分别取
`t`、`t+dt`、`t+dt/2`，正确支持时间相关源/场：

```
U1 = C + dt·L(C, t)
U2 = 3/4·C + 1/4·(U1 + dt·L(U1, t+dt))
C' = 1/3·C + 2/3·(U2 + dt·L(U2, t+dt/2))
```

### 2.3 步长控制与安全保护（对应要求 4）

- **稳定上限自动估计**：对流按经典 CFL 数 `max(|u|/dx+|v|/dy) ≤ cfl`（默认 0.4）；
  扩散按离散算子行和的保守界 `dt ≤ 0.5 / max[4(Dxx/dx²+Dyy/dy²+|Dxy|/(dx·dy))]`；
  两者取小。显式指定 `dt` 超过上限时，`dt_policy=clamp`（默认）自动截断并告警，
  `dt_policy=error` 直接抛错拒绝。
- **NaN/Inf 防线**：每步检查更新结果有限性；失败则步长减半重试（默认最多 8 次），
  从同一状态重算，成功前不修改解；连续失败则抛出 `NumericalError` 并以非零码退出，
  **绝不会把 NaN/Inf 写进结果**。
- **参数构建期校验**：网格尺寸/域、`T/dt/cfl`、周期配对、所有面采样点上流速有限、
  扩散分量有限且 `Dxx,Dyy≥0`、行列式 `Dxx·Dyy-Dxy²≥0`（半正定）、初值有限；
  非法输入抛 `ConfigError`，`main` 捕获后打印中文错误并返回退出码 2。
- **内存安全**：全部状态使用 `std::vector<double>` 定长数组与 RAII，热循环无裸分配；
  已通过 `-fsanitize=address,undefined` 构建的 63 项自测与全部 CLI 子命令冒烟，
  **0 条 sanitizer 诊断**。

---

## 3. 构建与运行

```bash
# 方式一: Makefile (推荐, macOS 自带 clang++ / Linux g++)
make                # 生成 build/pde_solver, build/pde_selftest, build/example_custom
make test           # 构建并运行 63 项断言自测
make run            # 运行全套演示 (等价 ./build/pde_solver demo)
make asan           # AddressSanitizer+UBSan 版自测

# 方式二: CMake
cmake -S . -B build-cmake
cmake --build build-cmake -j
ctest --test-dir build-cmake

# 一键复现本文全部结果 (构建+自测+演示+配置示例)
bash scripts/run_all.sh
```

不接任何参数时 `./build/pde_solver` 即运行全套验证演示（约 40 秒，Apple M 系列），
退出码 0 表示所有指标达标。

### 命令行子命令

```bash
./build/pde_solver demo [--out results/demo]
#   空间收敛(3 个 MMS) + 时间收敛 + 旋转/平移间断 + 混合边界 + 参数保护测试

./build/pde_solver convergence [--case all|mms_periodic|mms_mixed|mms_diff] \
                                [--levels 16,32,64,128] [--out FILE.csv] [--check]
./build/pde_solver temporal  [--out results/demo/convergence_temporal.csv]
./build/pde_solver sharp  [--case sharp_rotation|sharp_translate|sharp_diagonal] \
                          [--nx 128] [--T 4] [--out results/sharp_rotation]
./build/pde_solver mixed  [--out results/mixed_inlet]
./build/pde_solver validate          # 非法参数/失稳步长拒绝与保护行为测试
./build/pde_solver run --config examples/config_mms.conf
./build/pde_solver help
```

退出码：`0` 成功/指标达标；`1` 演示中有检查未达标；`2` 配置或物理参数非法；`3` 未预期异常。

### 配置文件（`key = value`，`#` 注释）

```ini
case        = sharp_rotation      # 内置工况名
nx          = 160
ny          = 160
T           = 4.0
dt          = auto                # 或固定数值; 超稳定上限按 dt_policy 处理
cfl         = 0.4
recon       = mc                  # upwind1|linear|minmod|mc|vanleer
dt_policy   = clamp               # clamp(自动保护) | error(拒绝)
snapshot_dt = 1.0                 # 过程帧间隔, 0=只输出终场
output_dir  = results/config_sharp
write_vtk   = true
write_field_csv = true
```

仓库自带两个示例：`examples/config_mms.conf`（光滑高阶收敛）、
`examples/config_sharp.conf`（强对流旋转间断保界）。

### 输出产物

- `convergence_spatial.csv` / `convergence_temporal.csv`：误差与收敛阶表；
- `<case>/final_field.csv`：单元中心场 `x,y,c`（长表，可直接用 pandas/numpy 读取）；
- `<case>/final.vtk` / `frame_*.vtk`：Legacy ASCII VTK 结构化网格（ParaView 可直接打开）；
- `<case>/metrics.csv`：逐帧 `t,mass,cmin,cmax,total_variation`；
- `diagnostics.txt`：质量、极值、步数、重试、收支残差等诊断。

---

## 4. 验证结果（本机实测，可由 `make run` / `scripts/run_all.sh` 复现）

测试平台：Apple clang 21（C++17，`-O2 -Wall -Wextra -Wpedantic`），macOS arm64。

### 4.1 光滑场空间收敛（要求 2：稳定二阶以上）

三个制造解工况均带**解析精确解与逐项解析推导的源项**（非有限差分近似），
`dt` 随网格协同加密（对流算例 `dt∝h`，扩散算例 `dt∝h²`），重构用无限幅 `linear`：

**`mms_periodic`**：全周期；变剪切流速 `u=1+0.3sin(2πy), v=0.2+0.25sin(2πx)`；
非均匀各向异性张量 `D=[[0.005(2+sin2πx), 0.00125 sin2πx sin2πy],[…, 0.005(2+cos2πy)]]`；
反应 `-0.1C`；精确解 `C*=e^{-0.3t}(1+0.8 sin2πx sin2πy)`，T=0.5。

| N | dx | L1 | L2 | L∞ | r(L1) | r(L2) | r(L∞) |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 16 | 6.25e-2 | 6.021e-3 | 7.340e-3 | 1.546e-2 | – | – | – |
| 32 | 3.125e-2 | 1.412e-3 | 1.718e-3 | 3.544e-3 | 2.09 | 2.09 | 2.13 |
| 64 | 1.563e-2 | 3.500e-4 | 4.258e-4 | 8.779e-4 | 2.01 | 2.01 | 2.01 |
| 128 | 7.813e-3 | 8.776e-5 | 1.068e-4 | 2.205e-4 | 2.00 | 2.00 | 1.99 |

**混合边界 MMS `mms_mixed`**（左 Dirichlet=精确边值、右零通量、上下周期；
张量交叉项在右边界自动为 0，精确满足零通量条件）：

| N | r(L1) | r(L2) | r(L∞) |
|---:|---:|---:|---:|
| 16→32 | 2.07 | 2.08 | 2.10 |
| 32→64 | 2.10 | 2.11 | 2.02 |
| 64→128 | 2.21 | 2.24 | 1.95 |

N=128 时 L1/L2/L∞ 分别降至 `1.97e-5 / 2.30e-5 / 8.27e-5`。

**扩散主导 `mms_diff`**（强非均匀各向异性 D，Dxx/Dyy 达 0.1、Dxy 达 0.015）：

| N | r(L1) | r(L2) | r(L∞) |
|---:|---:|---:|---:|
| 16→32 | 1.86 | 1.87 | 1.86 |
| 32→64 | 1.93 | 1.94 | 1.94 |

全部级数通过 `--check` 阈值（L1/L2 ≥ 1.8，L∞ ≥ 1.6），自测中阈值更严
（L2 ≥ 1.8、L1 ≥ 1.6、L∞ ≥ 1.4）也全部通过。

**时间收敛**（固定 N=64 空间网格，与 `dt_ref=dt_base/8` 的细时间参考解比较，
隔离时间离散误差）：

| dt | ‖C_dt−C_ref‖L2 | r(L2) |
|---:|---:|---:|
| dt0 | 4.05e-11 | – |
| dt0/2 | 5.00e-12 | 3.02 |
| dt0/4 | 5.65e-13 | 3.14 |

即 SSP-RK3 稳定展现**三阶时间精度**（自测 N=32 上测得 3.02）。

### 4.2 强对流 + 陡峭间断长时演化（要求 3）

`sharp_rotation`：[0,1]² 全周期，刚体旋转场 `u=-2π(y-0.5), v=2π(x-0.5)`
（角速度 2π，旋转周期 1，最大速度约 3.14），初值为中心 `[0.3,0.7]²` 方形顶帽硬间断
（单元中心严格 0/1），叠加小幅非均匀各向异性**对角**扩散（D≈1e-5，
网格 Pe 数极大、强对流主导），`recon=mc, cfl=0.4`。

N=128、T=4（**连续旋转 4 周**，7980 个接受步、0 次重试）：

| 指标 | 结果 |
|---|---|
| 初始质量 M0 | 0.1650390625 |
| 终态质量 MEnd | 0.165039062499954 |
| 质量相对漂移（Kahan 统计） | ≈ 4.6e-14（相对质量约 2.8e-13，**机器精度量级**） |
| 终场 Cmin / Cmax | ≈ 1.0e-25 / 1.0000000000 |
| 虚假过冲 / 负浓度幅度（1e-9 判据） | 0 / 0（PASS） |
| 质量收支残差 | ≈ 0 |

`sharp_translate`（N=128，斜向/单向周期平移，T=2）同样质量严格守恒、极值保持 [0,1]。
自测还覆盖 `minmod`、`vanLeer` 限幅（均机器级保界），以及**全交叉张量
D=[[1e-5,2e-6],[2e-6,1e-5]] + 旋转间断**的更严苛组合：MC 下伪影 < 1e-6（N=64,T=1，
无 NaN、质量漂移 6e-15），vanLeer 下 Cmin≈-5.6e-12（机器级）。

### 4.3 混合边界工程工况

`mixed_inlet`：左 Dirichlet 注入非均匀入口剖面 `g(y)=1+0.1cos(2πy)`，
右 Neumann 零通量出口（流速全程向外），上下周期；剪切流速 + 非均匀各向异性 D；
初值全零，N=128，T=1.2，MC 限幅。污染锋面随剪切流推进，指标轨迹物理合理：

| t | 质量 | Cmin | Cmax |
|---:|---:|---:|---:|
| 0.2 | 0.210 | ~0 | 1.0997 |
| 0.6 | 0.610 | 2.4e-7 | 1.0998 |
| 1.0 | 0.926 | 0.108 | 1.0998 |
| 1.2 | 0.983 | 0.569 | 1.0998 |

`Cmax` 始终等于入口剖面最大值 1.1（无越界），质量收支闭合残差 < 1e-8（实测 0），
全程无负浓度、无 NaN。

### 4.4 参数保护与内存安全（要求 4）

`pde_solver validate` 与自测逐项验证：`nx<4`、非法域、`cfl∉(0,1]`、`T≤0`、
周期边界不成对、扩散张量行列式为负（如 D=[[1,2],[2,1]]）、负 Dxx、NaN 流速、
缺失配置文件、`dt=1000 + dt_policy=error` 等均被**明确抛错拒绝**；
`dt=1000 + clamp` 则自动截断到稳定上限并完整运行，结果有限、质量守恒、保界。

- `make test`（Release）：**63/63 断言通过**，ctest 同样通过（约 5 s）。
- `make asan`（AddressSanitizer + UndefinedBehaviorSanitizer，`-O1 -g`）：
  63 项断言全部通过，**0 条 `ERROR`/`runtime error` 诊断**；
  ASan 版 CLI 的 `validate / sharp / convergence` 子命令冒烟同样 0 诊断。

---

## 5. 代码结构

```
repo/
├── CMakeLists.txt              # CMake 构建 (pde_core 静态库 + 3 个可执行)
├── Makefile                    # make / test / run / convergence / asan / clean
├── README.md
├── scripts/run_all.sh          # 一键构建+自测+演示+配置示例, 日志 results/run_all.log
├── examples/
│   ├── custom_problem.cpp      # 自定义 Problem 子类的完整示例 (make example)
│   ├── config_mms.conf         # 光滑收敛配置
│   └── config_sharp.conf       # 强对流间断配置
├── src/
│   ├── pde.hpp                 # 枚举/网格/BcSet/选项/报告/Kahan/minmod 等基础类型
│   ├── problem.hpp             # Problem 抽象接口 + LambdaProblem 适配器
│   ├── solver.hpp / solver.cpp # 核心: 斜率重构、面通量、RHS、SSP-RK3、自适应保护
│   ├── cases.hpp / cases.cpp   # 6 个内置工况 + MMS 解析源项 + 工况工厂
│   ├── config.hpp / config.cpp # key=value 配置解析与校验
│   ├── output.hpp / output.cpp # 场 CSV / 指标 CSV / 收敛 CSV / ASCII VTK
│   ├── cli.hpp / cli.cpp       # 各子命令实验驱动与阈值检查
│   └── main.cpp                # 命令行入口与异常→退出码
├── tests/selftest.cpp          # 63 项断言自测
└── results/                    # 运行产物 (CSV/VTK/日志, 自动生成)
```

### 扩展自己的物理问题

继承 `pde::Problem` 并实现 `domain/boundaries/velocity/diffusion/initial`，
按需重写 `reaction/source/dirichletValue/exact`，即可直接交给 `pde::Solver`；
也可使用 `LambdaProblem` 以 lambda 快速拼装（见 `examples/custom_problem.cpp`）。
新增工况后在 `src/cases.cpp` 的工厂中注册即可被 CLI/配置按名调用。

---

## 6. 方法边界与使用建议（诚实说明）

1. 空间精度为二阶（MUSCL 重构 + 二阶中心扩散），时间为三阶 SSP-RK3；
   收敛研究中观测到的阶数稳定在 1.9–2.2（空间）与 3.0–3.2（时间）。
2. TVD 限幅（MC/minmod/vanLeer）保证对流占优间断算例无显著过冲/负浓度；
   对**含强非对角交叉项且初值为硬间断**的极端组合，二阶中心交叉导数模板本身
   不是单调模板，可能产生 1e-6 量级的微小伪影（不增长为振荡、不产生 NaN）。
   此时建议：(a) 改用 `recon=vanleer`（该组合下实测回到 1e-11 级保界）；
   (b) 或对间断工况使用对角/弱交叉张量；(c) 适当降低 `cfl`。
   光滑场与正常污染物输运参数下（如本仓库全部演示）指标均在机器精度或 1e-9 判据内。
3. 时间显式格式受 CFL/扩散稳定性约束，程序已自动定步长并在异常时减半重试；
   若物理参数导致稳定步长极小（如巨大扩散系数 + 极细网格），运行时间会相应增加，
   可通过 coarsen 网格、减小 D 或后续接入隐式/IMEX 时间格式扩展。
4. 程序面向二维矩形笛卡尔域；非矩形/非结构网格不在当前实现范围内。

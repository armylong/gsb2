# rd_solver — 二维刚性反应–扩散偏微分方程数值求解程序

面向**化学斑图形成（Turing / Gray–Scott / Brusselator / Schnakenberg / FitzHugh–Nagumo）**与**相场界面演化（Cahn–Hilliard）**的纯标准 C++17 本地求解器。

针对痛点：反应项刚性极强时，常规显式推进的时间步被稳定性压到 `dt ~ 1/K`，算一次演化代价巨大；盲目放大步长又会发散、丢精度、破坏守恒律。本程序用**刚性隐式反应子步 + 无条件稳定的 ADI 扩散 + 全耦合高阶 BDF/Newton** 三套引擎，在远大于显式稳定极限的步长下稳定推进，并以收敛阶实测、守恒/能量不变量、Sanitizer 与零 NaN 检查作为交付证据。

- **零外部数学库、零网络依赖**：仅使用 C++17 标准库；自带带状 LU、Thomas/循环三对角、稠密小矩阵 LU、CSV/VTK 写出和一个无压缩依赖的 PNG 编码器。
- 约 3,800 行 C++，模块化：网格/边界、模型库、线性代数、三套时间积分器、Cahn–Hilliard、IO、实验与自检。

---

## 1. 需求对照（验收点）

| 需求 | 实现与实测证据 |
|---|---|
| 二维非线性刚性反应+扩散耦合，灵活配置常见 BC 与多组刚性系数 | 5 个内置非线性模型（Gray–Scott、Brusselator、Schnakenberg、FHN、可逆 A⇌B），全部带解析 Jacobian；`periodic / neumann / dirichlet` 三类边界（x/y 可分别配置）；配置文件驱动全部系数；刚性旋钮 `K`（1→1e6）与 `reaction_scale` |
| 强刚性下用远大于显式极限的步长稳定推进，同精度耗时数量级缩减 | 内置 `bench` 实测（N=48²，T=0.5，Neumann，D=0.2）：K=1e6 时 RK4 安全步 `dt=1e-6`、50 万步、**30.4 s**；刚性分裂引擎 `dt=0.05`（显式步的 **50,000 倍**）、10 步、**0.0055 s**，相对细步参考误差 `3.4e-4`；**墙钟加速 5,495×**。K=1e4 同精度配置加速 **52.9×**（步缩减 500×）；K=1e2 加速 9.4× |
| 光滑解上空间/时间加密稳定展现高阶收敛，不随刚性增大严重退化 | 制造光滑解 + 全耦合 BDF4（精确负时间历史起步）：四阶中心空间格式实测空间阶 **3.999**（N=16/32/64 误差 4.12e-7→2.27e-8→1.33e-9）；BDF4 时间阶 **≈4.0**（对同网格细时间参考，误差比 14.6/16.5/16.3）；K 从 1 扫到 1e6，误差 `1.16e-6 / 2.27e-8 / 2.31e-11`，**无精度退化** |
| 相场等算例保持质量守恒或自由能单调耗散；全程零 NaN、零内存错误 | Cahn–Hilliard 稳定半隐格式：N=96 椭圆→圆演化，质量相对漂移 `<1e-10`（CSV 精度内为 0），自由能每步最大相对增量 `0.000`，总能量 0.0352→0.0306 单调下降；可逆封闭网络质量漂移 ~`4e-15`；所有命令（含 6 个斑图算例、K=1e6、应力演示）全程有限；`selftest --quick` 在 **ASan+UBSan** 下通过（11,396 项线性代数检查 + 全部数值检查），完整 `selftest` 退出码 0 |
| 纯标准 C++ 本地构建，不依赖外部数学库 | `make` 与 `cmake` 双构建均通过；`ctest` 通过；无任何第三方头文件/链接库 |

> 上述时间均为本机（Apple Clang 21.0，Apple Silicon，`-O3`）实测，数值保存在 `results/*.csv`，可在任意机器复跑（性能数字随机器变化，收敛/守恒结论不变）。

---

## 2. 快速开始

```bash
# 方式 A：Make（自动使用 clang++ 或 g++）
make                      # 构建 build/bin/rd_solver
make test                 # 构建并运行快速自检（约 2 s）
make asan                 # ASan+UBSan 构建并运行快速自检
make full                 # 依次运行 selftest / convergence / bench / patterns / phasefield / stress

# 方式 B：CMake
cmake -S . -B build/cmake -DCMAKE_BUILD_TYPE=Release
cmake --build build/cmake -j
ctest --test-dir build/cmake --output-on-failure

# 一键跑完整验证+全部算例（构建→自检→收敛→基准→相场→斑图→应力→所有 configs）
bash scripts/run_all.sh
```

无需任何第三方库或网络。编译器需支持 C++17（Clang ≥ 10 / GCC ≥ 8 / Apple Clang ≥ 12 均可）。

### 命令一览

```bash
./build/bin/rd_solver selftest [--quick]   # 线性代数 oracle + 收敛阶 + 守恒 + CH 不变量 + 迷你基准 + 斑图冒烟
./build/bin/rd_solver convergence [--quick] # 高阶收敛表（空间 4 阶 / 时间 BDF4 / K 刚性扫描）
./build/bin/rd_solver bench                 # RK4 vs 刚性分裂 的同精度耗时/误差对比（K=1e2,1e4,1e6）
./build/bin/rd_solver patterns [--quick]    # 6 个化学斑图算例，输出 PNG/VTK/CSV
./build/bin/rd_solver phasefield [--quick]   # Cahn-Hilliard 椭圆界面弛豫（质量守恒+能量耗散）
./build/bin/rd_solver stress                # 超大显式步在 K=1e6 下瞬间发散的干净检测演示
./build/bin/rd_solver run <config.cfg> [key=value ...] [--out DIR]  # 运行任意配置
./build/bin/rd_solver help
```

退出码：成功 0；自检发现失败或数值失败为 1/2。

---

## 3. 数值方法

### 3.1 离散与边界条件

- 均匀节点网格 `Nx×Ny`（含边界节点），`hx=Lx/(Nx-1)`、`hy=Ly/(Ny-1)`；状态按 `u[(i*Ny+j)*ns+s]` 交错存储。
- 空间算子：二阶中心五点 Laplacian（所有生产算例）与四阶中心九点式一维模板（收敛研究）。
- 边界：
  - `periodic`：周期环绕模板与周期面梯度；
  - `neumann`：镜像虚节点零法向导数，边界行模板为 `2(u1-u0)/h²`；配合梯形权（边界节点权 1/2）使离散 Laplacian **严格保守**并满足求和分部恒等式 `<u,Lv>_w = -<∇u,∇v>_w`；
  - `dirichlet`：边界节点钉扎到给定值，内部模板直接读取边界值。

### 3.2 三套时间引擎

1. **`RK4Stepper`（显式基线）**：经典四阶 Runge–Kutta + 同一空间算子。步长由扩散谱界 `D(4/hx²+4/hy²)` 与反应 Jacobian 行和范数按 RK4 实轴稳定界 2.5（再乘安全系数 0.8）估计——这正是强刚性下被压到极小的步长；`run` 命令对 RK4 默认自动钳制到该安全步。
2. **`SplitStepper`（生产主力，O(N)/步）**：Strang 对称分裂
   `R(dt/2) – D(dt) – R(dt/2)`。
   - **反应子步**：每个网格单元的 `ns≤4` 维刚性 ODE 用自启动二阶 L-稳定组合 **CN(q)+BDF2(q)**（`q=h/2`），每阶段用解析 Jacobian 做阻尼 Newton + 回退线搜索 + 有限性检查；局部稠密 LU 全部栈上定长数组，无逐单元堆分配。刚性系数 `K=1e6` 时 `dt·K≫1` 仍稳定（ stiff 模态被 BDF2 阻尼）。
   - **扩散子步**：Peaceman–Rachford ADI，x/y 两个方向各解一组三对角（Neumann/Dirichlet）或循环三对角（periodic，Thomas + Woodbury 2×2）系统，**无条件稳定**，每步线性复杂度。
   - 对封闭反应网络（如 A⇌B），反应与带 Neumann/周期的扩散各自离散守恒，Strang 组合保持总质量到机器精度。
3. **`BDFRunner`（全耦合高精度/参考解）**：固定步 BDF1–BDF4（系数表内置，可升阶），每步 Newton 迭代；Jacobian 组装为带状矩阵 `A=(c0/dt)I - dF/du`，带状 LU（对角主元，适用于本问题的对角占优/SPD Newton 矩阵）；支持**冻结 Jacobian 一次分解、全程复用**（制造光滑线性算例因此极快）；制造解可用 `t=-dt,-2dt,-3dt` 的精确历史做 BDF4 全阶启动。

### 3.3 Cahn–Hilliard 相场求解器

方程（迁移率 1，Neumann 无通量）：
`φ_t = Δμ,  μ = -ε²Δφ + φ³ - φ`，自由能
`E = ∫ [ε²/2 |∇φ|² + ¼(φ²-1)²]`。

采用凸分裂/稳定化半隐格式（Eyre 型，`S=2 ≥ max|f''|/2`）：

```
[ I + dt·ε²·L² - dt·S·L ] φ^{n+1}
    = φ^n + dt·L( (φ^n)³ - φ^n - S·φ^n )
```

左端矩阵对固定 `dt,ε,网格` 为常数（含边界感知的 `L²` 带算子），**一次带状 LU 分解后每步只做带回代**。该格式对任意 `dt` 能量稳定，且离散质量严格守恒；自检逐帧校验能量单调与质量漂移。

### 3.4 线性代数与 IO（全部自带）

- `BandMatrix`：行向带状存储 + 带状 LU（乘子存于对角下），`factorize/solve`；随机带状矩阵对稠密 LU oracle 的比对在 `selftest` 中进行（400 个对角占优对称带阵 + Thomas/循环/小稠密共 **11,396** 项检查）。
- `thomasSolve`、`cyclicTriSolve`（Sherman–Morrison–Woodbury）、`denseSolveSmall`（n≤4 带部分主元）、`denseSolveDense`（测试 oracle）。
- 输出：`diagnostics.csv`（逐步质量/极值/能量）、`field_final.csv`（逐节点 i,j,x,y,各物种）、 legacy **VTK STRUCTURED_POINTS**（ParaView 可开）、**PNG**（内置 CRC32/Adler32 与 stored-DEFLATE 的纯手写编码器 + 科学色图，按物种/时刻出图）。

---

## 4. 目录结构

```
repo/
├── CMakeLists.txt          # CMake 构建 + ctest（selftest --quick）
├── Makefile                # make / make test / make asan / make full / clean
├── README.md
├── configs/                 # 9 个可直接 `rd_solver run` 的配置
│   ├── gray_scott_spots.cfg / gray_scott_maze.cfg / gray_scott_worms.cfg
│   ├── brusselator.cfg / schnakenberg.cfg / fhn_waves.cfg
│   ├── stiff_reversible.cfg # K=1e6, dt=1e-3 的守恒刚性算例
│   ├── rk4_reversible.cfg   # 显式 RK4 对照（auto_cfl 钳步）
│   └── bdf_reversible.cfg  # 全耦合 BDF2+Newton+带状 LU
├── scripts/run_all.sh       # 全流程一键脚本
├── src/
│   ├── rd_common.hpp        # Vec/Config(键值解析)/Timer/日志/工具
│   ├── linalg.hpp           # 带状 LU、Thomas、循环三对角、小稠密 LU
│   ├── grid.hpp              # 网格、BC、二阶 Laplacian、权重、能量梯度
│   ├── models.hpp/.cpp      # 5 个反应模型 + 解析 Jac + 初值/种子
│   ├── solvers.hpp/.cpp     # RK4 / Strang-ADI-Split / BDF-Newton / Cahn-Hilliard
│   ├── io.hpp/.cpp          # CSV / VTK / 纯标准 PNG
│   ├── experiments.hpp/.cpp  # 各命令、收敛研究、基准、自检编排、配置运行器
│   ├── tests.cpp            # 线性代数 oracle 测试
│   └── main.cpp             # CLI
└── results/                 # 本次实测产物（CSV/VTK/PNG，运行后生成）
    ├── convergence_*.csv     # 收敛阶原始表
    ├── benchmark.csv        # 基准原始计时/误差
    ├── phasefield/           # 椭圆→圆 快照 PNG/VTK + 诊断
    ├── patterns/<case>/     # 6 个斑图算例快照与场
    ├── runs/<config>/        # configs/ 中各配置的运行产物
    └── selftest/             # 自检各子项产物
```

---

## 5. 配置文件

`key = value`，`#`/`;` 注释；命令行可追加 `key=value` 覆盖，或 `--out DIR`。主要键：

| 键 | 含义 | 默认 |
|---|---|---|
| `case` | `gray_scott` / `brusselator` / `schnakenberg` / `fitzhugh_nagumo` / `reversible` | `gray_scott` |
| `nx,ny`（或 `n`）、`Lx,Ly`（或 `L`） | 节点数与域长 | 64 / 1 |
| `bc` 或 `bcx,bcy` | `periodic` / `neumann` / `dirichlet` | `periodic` |
| `Du,Dv`（每物种扩散系数） | 扩散 | 模型相关 |
| `F,k`（GS）、`A,B`（Brusselator）、`a,b`（Schnakenberg）、`a,b,eps,I`（FHN）、`K`（可逆网络刚性） | 反应系数 | — |
| `reaction_scale` | 整个反应动力学的刚性倍率 | 1 |
| `integrator` | `split`（默认，O(N) 刚性主力）/ `rk4` / `bdf` | `split` |
| `dt`,`t_end`,`t0` | 步长与积分区间 | 0.01 / 1 |
| `bdf_order` | BDF 阶数 1–4（仅 bdf） | 2 |
| `auto_cfl`,`force_dt` | RK4 步长安全钳制 | true / false |
| `init` | `noise` / `uniform` / `gs_seed` / `patch` / `smooth` / `circle` | 模型相关 |
| `u0` | 各物种基线初值（逗号列表） | 模型稳态 |
| `noise_amp`,`seed` | 全局均匀噪声幅度与随机种子 | 0 / 12345 |
| `seed_shape`,`seed_x/y`,`seed_half`,`seed_radius`,`seed_noise` | 局部种子斑几何 | 中心方斑 |
| `log_every`,`snap_count` | 诊断记录步间隔 / 均匀快照数 | 1 / 4 |
| `write_png`,`write_vtk`,`write_field_csv` | 输出开关 | true |
| `out_dir`,`tag` | 输出目录与文件名前缀 | `results/run` / case 名 |

示例：

```bash
# 用 K=1e6 的刚性守恒配置（dt=1e-3，远超显式极限）
./build/bin/rd_solver run configs/stiff_reversible.cfg

# 覆盖步长与输出目录
./build/bin/rd_solver run configs/gray_scott_spots.cfg dt=0.5 t_end=1000 --out /tmp/gs

# 显式对照（会被 auto_cfl 钳到安全步）
./build/bin/rd_solver run configs/rk4_reversible.cfg
```

---

## 6. 实测验证结果（本机，可复跑）

### 6.1 自检

`./build/bin/rd_solver selftest`（完整，45.9 s，退出码 0）/ `--quick`（约 2 s）：

- 线性代数 oracle：**11,396/11,396** 项通过（稠密小 LU 残差、Thomas、循环三对角、400 个带状阵对稠密 LU、Laplacian 带状结构）；
- 收敛研究 PASSED（空间阶 ≥3.4、时间粗对阶 ≥3.2、K 扫描误差阈值）；
- 守恒检查 PASSED（可逆 K=1e4、Neumann、`dt=0.02`、20 步，最大相对质量漂移 `0`（CSV 量级 ~4e-15））；
- Cahn–Hilliard 快速检查 PASSED（质量守恒、能量单调）；
- 迷你基准与 Gray–Scott 周期 ADI 冒烟通过；
- `make asan`（ASan+UBSan，`detect_leaks=0`（macOS 不支持 LeakSanitizer））下 `selftest --quick` 全通过，无任何 sanitizer 报告。

### 6.2 高阶收敛（`results/convergence_*.csv`）

制造解 `u_ex=e^{-t} sin(πx/L) sin(πy/L)`，方程 `u_t = DΔu - K u + Q`，`Q=(K+D·2π²/L²-a)u_ex`；单物种、Dirichlet 精确边界、BDF4 全阶精确历史启动、冻结 Jacobian 一次分解。

空间加密（BDF4，`dt=1/512`，K=1e3，四阶空间格式）：

| N | h | relL2 | 相邻误差比 | 实测阶 |
|---|---|---|---|---|
| 16 | 6.67e-2 | 4.12e-7 | — | — |
| 32 | 3.23e-2 | 2.27e-8 | 18.2 | 4.05 |
| 64 | 1.59e-2 | 1.33e-9 | 17.0 | **3.999（最细对）** |

时间加密（N=64 四阶空间，误差对同网格 `dt=1/512` 细时间参考，以消除空间地板）：

| dt | relL2 vs 细时间参考 | 相邻比 | 阶 |
|---|---|---|---|
| 0.08 | 1.44e-9 | — | — |
| 0.04 | 9.87e-11 | 14.6 | 3.87 |
| 0.02 | 5.97e-12 | 16.5 | 4.05 |
| 0.01 | 3.66e-13 | 16.3 | **4.03** |

刚性扫描（N=32，`dt=0.01`，T=1）：

| K | relL2 vs 精确解 |
|---|---|
| 1 | 1.16e-6 |
| 1e3 | 2.27e-8 |
| 1e6 | 2.31e-11 |

刚性增大没有导致精度退化；隐式处理使刚性快模被阻尼，慢流形上的高阶精度保持。

### 6.3 刚性性能基准（`results/benchmark.csv`，N=48²，T=0.5）

封闭可逆网络，参考解为 `SplitStepper` 细步（K≤1e4：dt=2e-4；K=1e6：dt=1e-4）。表中“匹配精度”取满足 `relL2 ≤ 2e-3` 的最大刚性步：

| K | RK4 安全 dt / 步数 / 墙钟 | 刚性引擎匹配 dt / 步数 / 墙钟 / 误差 | 墙钟加速 | 步数缩减 |
|---|---|---|---|---|
| 1e2 | 5.66e-4 / 884 / 0.0534 s（err 1.8e-10） | 0.05 / 10 / 0.00571 s / 3.38e-4 | **9.4×** | 88× |
| 1e4 | 1.00e-4 / 5,000 / 0.301 s（err 1.8e-10） | 0.05 / 10 / 0.00569 s / 3.38e-4 | **52.9×** | 500× |
| 1e6 | 1.00e-6 / 500,000 / 30.42 s（err 4.4e-11） | 0.05 / 10 / 0.00554 s / 3.38e-4 | **5,495×** | 50,000× |

刚性引擎自身的时间收敛在表中也可见（K=1e4：dt=0.05→0.02→0.01 误差 3.38e-4→1.47e-5→4.39e-7）。注意 RK4 在 K=1e6 下的 30 s 是**真实完整运行**（非外推）；`stress` 命令另演示把 RK4 步放大到安全限的 ~100 倍时第 1–2 步即出现 `max|u|~1e7→1e15` 的发散并被干净检测、提前停止。

### 6.4 物理不变量

- **质量守恒**：可逆网络（反应 `K(u-v)` 严格保持 u+v；Neumann 离散扩散无边界通量）。`configs/stiff_reversible.cfg`（K=1e6，N=64，dt=1e-3，500 步）`diagnostics.csv` 中总质量恒为 1.5，相对漂移 `0`（双精度求和量级 ~1e-15）；自检守恒用例漂移 ~4e-15。
- **自由能单调耗散**：Cahn–Hilliard 稳定格式。完整 `phasefield`（N=96，ε=0.025，S=2，dt=1e-3，T=0.8，800 步）椭圆初值弛豫为圆：质量 `-0.710802012950 → -0.710802012867`（相对漂移 ~1.2e-10），能量 `0.0351918 → 0.0306275` 单调下降，逐帧最大相对能量增量打印为 `0.000`。
- **零 NaN / 零内存错误**：所有内置命令与 9 个配置、6 个斑图算例（N=128，最长 4000 步）均正常结束且状态有限；ASan+UBSan 快速自检无报告。

### 6.5 斑图与界面算例产物（`results/patterns/`、`results/phasefield/`）

- `gs_spots`（Gray–Scott F=0.030,k=0.062）：种子扩散后形成**孤立斑点阵列**；
- `gs_maze`（F=0.029,k=0.057）：经典**迷宫/条纹**；
- `gs_worms`（F=0.058,k=0.065）：高密度**蠕虫状 labyrinth**（T=4000 铺满大部分周期域）；
- `brusselator`（A=2,B=4.6,Du=1,Dv=5）：全局噪声发展出**全流域条纹/迷宫 Turing 斑图**；
- `schnakenberg`（a=0.1,b=0.9,Du=0.2,Dv=3，Dv/Du=15 越过 Turing 阈值 ~8.6）：**全流域迷宫斑图**；
- `fhn_waves`（FitzHugh–Nagumo）：中心刺激斑产生**向外传播的激发波前/靶环**；
- `phasefield/`：椭圆界面在表面张力下弛豫为圆的 8 帧 PNG/VTK 与能量/质量诊断。

PNG 可用任意图片查看器打开；VTK 用 ParaView 打开（`DIMENSIONS nx ny 1`，点数据含各物种标量）；CSV 可用 Python/Excel/gnuplot 绘图。

---

## 7. 扩展指南

- **新增反应模型**：在 `src/models.hpp` 派生 `Model`，实现 `diffusivity / reaction / reactionJac / initialize`（Jacobian 建议解析；Newton 对它敏感），在 `makeModel()` 工厂注册 `case` 名即可被所有引擎、配置、基准使用。
- **新增边界类型**：在 `Grid::laplacian2` 与 `SplitStepper` 的 x/y 线求解（Thomas/循环/Dirichlet  interior）中同步加入闭合系数，并保证权重/求和分部一致以维持守恒。
- **接入更精确空间格式**：收敛研究已示范四阶模板与精确边界/幽灵值；`CoupledSystem` 接口允许把任意 MOL 右端与带状 Jacobian 交给 `BDFRunner`。
- **换编译器/平台**：代码为 C++17 子集，已在 Apple Clang 21 验证；CMake/Make 均不依赖特定平台 API（`resolveRepoPath` 的可执行路径推断对 macOS/Linux 做了兼容）。

## 8. 备注

- `results/` 为本次运行产物（约数十 MB，含未压缩 PNG 与 ASCII VTK）；`build/` 已被 `.gitignore` 忽略。
- 基准墙钟含进程内计时（仅积分循环，不含首次分配/IO）；机器负载会影响绝对加速比，但步缩减比（`dt_RK4/dt_stiff`）与收敛/守恒结论是算法性的、可复现的。
- 若只需快速验证代码正确性，运行 `make test`（约 2 s，退出码即结果）即可；`bash scripts/run_all.sh` 会复现本 README 的全部表格与图片。

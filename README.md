# VaporFlow — 二维水汽穿过多孔样品的计算工具

一个零第三方依赖的 C++17 工具，求解二维多材料多孔介质中的稳态 Darcy 渗流
（水汽在低压差下可按常黏度、常密度处理，密度只用于把体积流量换算成质量流量）。
配套纯标准库 Python 独立参考解、整体旋转转换器和一键验收脚本，专门用来消除
“网格转过角度后横向漏流量突然变大、样品内出现不可能的压力局部高点”这类问题。

## 1. 针对的故障与对策

过去那类旋转后异常，通常不是物理问题，而是离散实现破坏了刚性旋转的协变性与
极值原理，典型根因有三个，本工具逐一从构造上规避：

1. **用全局 x/y 坐标差计算旋转网格的面传导率。** 旋转后的笛卡尔网格，相邻中心
   距离和面边长必须沿网格自身的法向/切向基向量计算。本工具的传导率
   `T_f = A_f / (d1/λ1 + d2/λ2)` 中，`A_f` 是真实面边长×厚度、`d1,d2` 是
   沿面法向的中心到面距离；矩阵系数只由 `dx,dy,k` 决定，转角只参与输出坐标和
   速度向量。因此同一份输入整体旋转任意角度后，离散方程代数完全相同。
2. **材料界面用算术平均渗透率。** 高对比界面（本仓库算例用到 1e6）上算术平均
   会高估串联阻力、破坏通量连续。这里对界面两侧的**半程传导率做调和串联**，
   等价于精确的一维串联电导，单值面通量天然保证界面两侧守恒。
3. **非单调模板 / 迭代未收敛造成压力越界。** 所有面 `T_f ≥ 0`，Dirichlet
   消元后矩阵是对称正定 M 矩阵；使用带状 Cholesky 直接求解（不是低精度迭代），
   离散最大值原理保证单元压力落在给定压力边界的区间内。程序不做任何削顶
   （clipping）——削顶会掩盖守恒错误。

质量守恒由构造保证：每个内部面的通量只计算一次、在相邻单元方程中反号使用；
边界流量用同一套传导率后处理。验收脚本实测净不平衡相对进流为 1e-9～1e-13
量级（阈值 1e-4）。

## 2. 目录结构

```
repo/
├── src/
│   ├── case.h          # 输入格式与解析（无依赖）
│   ├── engine.h        # 网格几何、FV 装配、带状 Cholesky、守恒/分区统计
│   ├── output.h        # pressure/flux/velocity CSV、summary JSON/TXT、VTK
│   └── main.cpp        # CLI
├── cases/              # 全部固定输入与参考算例
│   ├── ref_constant.case          # 参考 A：常系数（解析解）
│   ├── ref_layers_series.case     # 参考 B：层间不连续串联（解析解）
│   ├── fixed_coarse.case          # 需求 5：固定输入·粗粒度 40×20
│   ├── fixed_fine.case            # 需求 5：固定输入·细粒度 160×80
│   ├── challenge_tilted.case      # 斜界面二维 + 细化收敛 + Python 互验
│   └── challenge_aspect.case      # 长宽比 10 + 对比 1e6 应力算例
├── scripts/
│   ├── reference_solver.py       # 独立 Python FV + Jacobi-CG + 解析参考
│   ├── rotate_case.py            # 整份 case 刚体旋转（网格+原点+所有区域）
│   └── verify.py                 # 全部验收检查并生成报告
├── run_checks.sh       # 一键：编译 + 全部验证
├── build.sh            # 直接 c++ 编译（无需 CMake/联网）
├── CMakeLists.txt      # 可选 CMake 构建
└── docs/VERIFICATION_REPORT.md   # 最近一次完整验证报告（证据快照）
```

运行后生成 `results/<算例名>/`：`pressure.csv`、`flux.csv`、`velocity.csv`、
`summary.json`、`summary.txt`、`result.vtk`（可用 ParaView 打开）；
`results/verification_report.md` 是验收报告，`results/checks.json` 是逐项判定。

## 3. 构建与运行

要求：C++17 编译器（Apple clang / g++ / clang 均可）、Python 3.8+（仅标准库）。

```bash
# 方式一：脚本（推荐，产物在 build/vaporflow）
bash build.sh

# 方式二：CMake
cmake -S . -B build-cmake && cmake --build build-cmake

# 运行单个算例
./build/vaporflow run cases/fixed_coarse.case --out results/fixed_coarse
# 网格细化覆盖（材料分区仍按物理坐标重新判定）
./build/vaporflow run cases/ref_constant.case --nx 96 --ny 48 --out results/refA_l2
```

CLI：`vaporflow run <case> [--out DIR] [--nx N] [--ny M]`，
`vaporflow --version`，`vaporflow --help`。

一键完整验收（约 15 秒，64 项检查）：

```bash
bash run_checks.sh
# 或
bash build.sh && python3 scripts/verify.py
```

## 4. 输入文件格式（`.case`，UTF-8 文本，`#` 为注释）

所有几何都在**实验坐标（米）**中描述。网格是结构化笛卡尔网格：节点
`(i,j)` 的位置为 `origin + i*dx*e_u + j*dy*e_v`，其中 `e_u=(cos θ,sin θ)`、
`e_v=(-sin θ,cos θ)`，`θ=angle_deg`；`dx=length_x/nx`，`dy=length_y/ny`。

```ini
title = 我的样品
origin_x = 0.0
origin_y = 0.0
angle_deg = 0.0            # 整个网格 i 轴在实验坐标中的方向
length_x = 1.0               # 样品 x 向长度 [m]
length_y = 0.5               # 样品 y 向长度 [m]
nx = 40
ny = 20
thickness = 1.0              # 二维模型的板厚 [m]，用于 2D->3D 流量
viscosity = 1.0e-5           # 动力黏度 μ [Pa·s]（水汽约 1e-5）
density = 0.6                # 密度 ρ [kg/m³]，仅用于质量流量

# 四条边：xmin / xmax / ymin / ymax
bc_xmin = pressure 200000.0  # 固定压力 [Pa]
bc_xmax = pressure 199000.0
bc_ymin = wall                # 无流出（零法向通量）
bc_ymax = wall
# 也支持：bc_x = flux <法向 Darcy 速度 m/s，向外为正>

[material:easy]               # 材料段可任意多个
permeability = 1.0e-12       # 渗透率 k [m²]

[material:barrier]
permeability = 1.0e-18

default_material = easy       # 未被任何区域命中的单元用此材料

[region:barrier_half]         # 区域按书写顺序匹配，首个命中生效
material = barrier
type = box                    # 轴对齐矩形：x0 y0 x1 y1
x0 = -10.0
y0 = -10.0
x1 = 10.0
y1 = 0.25
```

区域类型：

- `type = box`：`x0,y0,x1,y1`（轴对齐矩形）；
- `type = halfplane`：`a,b,c`，命中条件 `a*x + b*y + c >= 0`（可表达任意
  倾角的材料界面，见 `cases/challenge_tilted.case`）；
- `type = circle`：`cx,cy,r`；
- `type = polygon`：`points = "x,y; x,y; ..."`。

### 整体旋转对照的标准做法

不要只转网格而不转材料（那正是旧故障的输入形态）。用转换器把**整份输入**
刚体旋转同一角度（网格方向、原点、box/halfplane/circle/polygon 全部变换，
边界条件仍绑定在网格边上，随样品一起转）：

```bash
python3 scripts/rotate_case.py cases/fixed_coarse.case \
    results/generated/fixed_coarse_rot37.case 37.0
./build/vaporflow run results/generated/fixed_coarse_rot37.case \
    --out results/fixed_coarse_rot37
```

`scripts/verify.py` 自动完成上述流程，并把旋转输出的实验坐标反旋 `-37°`
与原坐标逐单元比对。

## 5. 输出内容

- `pressure.csv`：`cell_id,i,j,x_lab,y_lab,x_local,y_local,material_id,
  material,permeability_m2,viscosity_Pa_s,pressure_Pa`；
- `flux.csv`：每个面（内部面/边界面）的编号、轴向、邻接单元、中心与法向、
  边长/面积、传导率 `T`、流量 `Q [m³/s]`（沿法向，内部面为 c1→c2）、
  通量密度 `q/A [m/s]`、两侧材料及是否材料界面；
- `velocity.csv`：单元中心 Darcy 速度在样品局部系与实验坐标系的分量及大小
  （由四个面的通量平均得到，与守恒通量一致）；
- `summary.json` / `summary.txt`：`Q_in/Q_out`、质量流量、不平衡绝对/相对值、
  单元平衡残差、压力范围与越界量、每条材料界面的净通量与 `|Q|` 之和、
  每个材料分区的四边流量、界面交换与分区闭合残差；
- `result.vtk`：ASCII VTK 非结构网格（四边形单元 + 压力/材料场）。

## 6. 验证结果（阈值与实测，详见 `docs/VERIFICATION_REPORT.md`）

`bash run_checks.sh` 当前 **64/64 项检查通过**，关键数字：

| 验收点 | 阈值 | 实测 |
|---|---|---|
| `fixed_coarse` (40×20) 不平衡/Qin | ≤ 1e-4 | 2.4e-11 |
| `fixed_fine` (160×80) 不平衡/Qin | ≤ 1e-4 | 1.8e-9 |
| coarse 整体旋转 37°/45°/90° Q 相对差 | ≤ 1e-2 | 0（双精度逐位一致） |
| fine 整体旋转 37° Q 相对差 | ≤ 1e-2 | 0 |
| 旋转坐标反旋回实验坐标最大误差 | — | ≤ 4.0e-16 m |
| 压力越界相对量（1e6 对比、长宽比 10） | 0/极小 | 0 |
| 分区流量 vs 平行层解析公式 | 核对 | 相对差 ≤ 1.1e-9 |
| 参考 A 常系数 96×48 压力/Q 剩余误差 | 细化报告 | 1.2e-13 Pa / 1.7e-13 |
| 参考 B 层间串联 96×48 压力/Q/界面一致 | 细化报告 | 1.3e-13 / 1.4e-13 / 1.9e-13 |
| 斜界面 C++ vs 独立 Python 参考 (80×40) | 互验 | 压力 2.4e-14，Q 2.0e-12 |

斜界面算例三档细化的流量序列为
`1.03480966587e-3 → 1.03675215251e-3 → 1.03569318058e-3 m³/s`，
观测收敛阶约 0.88（倾斜界面用单元中心材料掩码的阶梯表征，属一阶界面逼近的
正常表现）；同网格下两套独立实现一致到机器精度，说明差异只来自离散/界面
表征而非实现错误。

## 7. 需求对照

1. **二维多材料、固定进出口、无流出边界、输出压力和流量**：第 4、5 节格式与输出；
   6 个算例覆盖单材料/多材料/四种区域几何/三类边界。
2. **整体转动换算回实验坐标后出口总流量与材料界面通量一致**：旋转对照 Q 差为 0、
   坐标反旋 ~1e-16 m；串联参考 B 与各固定/应力算例的界面积分通量等于出口总流量
   （一致性 1e-12～1e-14），平行分层中虚假横向漏流为 1e-15 以下相对量。
3. **强材料差异与悬殊网格下压力在物理边界内、分区流量可核对**：1e6 对比 +
   长宽比 10 算例压力零越界，`summary.json` 的分区预算与解析层流公式一致。
4. **两组小算例的独立参考与细化剩余误差**：`cases/ref_constant.case`、
   `cases/ref_layers_series.case` 各配解析参考（`reference_solver.py analytic A/B`）
   和三档细化误差表；另有独立 Python 数值解互验斜界面二维问题。
5. **两种粒度固定输入的量化门槛**：`cases/fixed_coarse.case`、
   `cases/fixed_fine.case` 由 `verify.py` 自动判定不平衡 ≤ 1e-4、旋转 Q 相对差
   ≤ 1%，实测均远超门槛。

## 8. 范围与限制

- 模型为**稳态、单相、不可压缩 Darcy 流**，每材料内 `k/μ` 为常数；未含毛细
  压力、吸附、相变与可压缩气体状态方程（`rho` 仅作常数换算）。这些扩展可在
  `engine.h` 的面传导率/右端项上加入。
- 网格为二维结构化四边形（可整体旋转、允许 `dx≠dy`）；材料按单元中心判定，
  斜界面呈阶梯逼近，细化收敛行为见第 6 节。
- 带状 Cholesky 的带宽为 `nx`，已在 160×80、160×80（斜界面）等网格上秒级
  完成；更大网格（如 500×500）建议改用 CSR + 迭代求解器（接口已隔离在
  `bandedCholeskySolve` 一处）。

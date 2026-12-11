# 陶瓷旋转台热峰角与整圈热量查算工具（C++17，零第三方依赖）

针对题目中的现象：陶瓷旋转台的加热带相对机位固定，陶片随轴匀速转动；
两块同样的陶片只有窄缝相对转轴的方位不同（相差约半圈），按同一扫角比较时，
拾到的稳定热峰却整体早了半圈。本工具用一个保守的环形有限体积热模型，把
**角度坐标换算、跨起点接缝拓扑、逐圈热量账、多个测点的热峰角**放在同一套
可复算的程序里互相核对，并内置达到题目门限的验收电池与细化收敛表。

- 语言/标准：C++17（Apple Clang / GCC 均可），只用标准库；CMake ≥ 3.16 或直接 `make`。
- 无网络、无第三方依赖；产物为 CSV / JSON 文本。
- 一键自检：`bash scripts/verify.sh`（构建 + 312 项 CTest 不变量 + 六项验收 + 全部配置 CLI + 换号等价）。

---

## 1. 物理与数值模型

### 1.1 几何

转台是带**内孔**的圆环（`r_in < r < r_out`，厚度 `h`）。角向网格 `N` 个
周期有限体积单元，单元角宽 `Δθ = 2π/N`；每圈时间步 `M` 个，`Δt = T/M`，
`T = 2π/Ω` 为一圈周期。

角向导热在圆柱坐标下对径向、厚度积分后，相邻单元中心间的导纳为

```
g_j = 1 / ( Δθ / (k_f · h · ln(r_out/r_in)) + R_contact )
```

其中 `k_f` 为相邻材料的调和平均（材料界面处天然给出串联热阻），
`R_contact = R'' / [h·(r_out−r_in)]` 为可选的接缝接触热阻。
内孔不是一个被忽略的洞：`ln(r_out/r_in)` 出现在角向导导里，内孔圆柱面
`2π r_in h` 也参与对外散热面积。

每个角单元的热容与散热面积：

```
C_j   = ρ_j c_j · ½(r_out² − r_in²) h Δθ
A_loss = Δθ · [ (r_out² − r_in²) + h(r_in + r_out) ]
       = 上下环形面 + 内孔圆柱面 + 外圆面  的单元面积
```

### 1.2 材料与接缝

材料按角度区间指派（`configs/*.cfg` 的 `[materials]` 与 `[regions]`），
也可以用 `[seam]` 在基底材料上挖出一条窄缝带（独立材料，例如低导热填缝）。
区间支持 `start > end` 的**跨 0/360 起点**写法；窄缝中心在 0 附近时由
周期弧判定 `inPeriodicArc` 识别为**同一条连续弧**，不会被切成两条。

### 1.3 随转台位置变化的局部热输入

加热带固定在实验室坐标 `θ_b`，半宽 `β`，面热流密度 `q0`，作用在外圆面
（`A_ang = r_out·h`，默认）或上端环面（`A_ang = ½(r_out²−r_in²)`）。
在随台坐标 `a` 中，带中心随转角相位移动：

```
a_b(t) = wrap( θ_b − mount − Ωt )
```

每个时间步对每个单元做**带形与单元区间的周期相交积分**（tophat 为相交弧长；
cosine 为 `cos²` 形的解析积分），得到该步分配到各单元的功率。任意时刻所有
单元的源功率之和恒等于加热带总功率 `P = q0·A_ang·(2β)`（cosine 形为
`q0·A_ang·β`），所以整圈热输入与角度编号、网格相位无关。

### 1.4 对外散热

- 对流：`q_conv = h_conv · A · (T − T_a)`，作用在全部暴露面（上下面、内孔、外圆）。
- 辐射（可选）：`q_rad = ε σ A (T⁴ − T_a⁴)`，后向 Euler 中用割线系数
  `h_rad = εσ(T²+T_a²)(T+T_a)` 冻结迭代到一致；验收主工况用等效线性
  `h_conv`（已含线性化辐射），冷却工况使用非线性辐射。

### 1.5 时间推进、求解器与能量账

后向 Euler（无条件稳定，且满足离散最大值原理：热源关掉后全场最高温不会
上升）。每步得到一个**周期三对角**线性系统，由 `include/thermal/cyclic.hpp`
中的直接 O(N) 循环 Thomas 算法求解（内部链三次 Thomas + 角点 2×2），
无迭代误差，因此离散能量恒等式保持到浮点舍入：

```
Σ_j C_j (T_j^{n+1} − T_j^n) = Δt · ( Q_in^step − Q_out^step )
```

每个完整圈输出一行 `ledger_<tag>.csv`：`Q_in`（加热带能量）、`Q_out`
（各表面散热能量）、`U_start/U_end/dU`（`ΣρcV·T` 储热）、
`closure = Q_in − Q_out − dU` 与相对不平衡、该圈最高/最低温。

另外 `thermal verify` 用一条**独立查算口径**复核：把逐步记录的总热功率按
梯形积分重算整圈 `Q_in/Q_out`，再与边界储能变化比较，得到与时间离散相关、
随加密下降的“逐圈热量不平衡”指标（求解器自身的 FV 账闭合在机器精度）。

### 1.6 角度坐标与“早半圈”的来源

程序区分四个角度量，配置与输出中都写明：

| 坐标 | 含义 |
|---|---|
| 实验室角 `θ_lab` | 加热带、固定拾点所在的机位坐标，0° 为实验室基准 |
| 台体角 `a` | 固定在陶片/转台编号上的角坐标，接缝中心 `seam.center_deg` 在此系 |
| 扫角 `s` | 编码器自圈起点转过的角度 `Ωt mod 360`，即测温序列的横轴 |
| 编号角 `ψ` | 人为选择的角度起始编号，`ψ = wrap(a − angle_origin)`；纯标签平移 |

台体角与实验室角的关系：`θ_lab = wrap(a + mount + s)`。

两块陶片接缝方位相差 180°（`seam.center = 0` 与 `180`，其余完全相同）时，
两个周期稳态解只差**半个周期的时间平移**：同一固定拾点的热峰在原始扫角
编号上恰好移动 180°——这就是实测“早了半圈”。工具的 B 项检查定量证明：
四個固定拾点的峰移与 180° 的最大偏差约 `3e-7°`，按半圈相位对齐后两条
稳定序列 RMS 约 `6.5e-8 K`（未对齐约 `0.047 K`）。把峰事件换算回实验室
角 `θ* = wrap(a_测点 + mount + s_峰)` 后，不同测点/两组测点给出同一热峰角；
只改 `angle_origin_deg` 的两次运行，序列与账本逐位相同（A 项，最大温差 0 K）。

---

## 2. 构建

需要 C++17 编译器与 CMake（≥3.16），不需要任何第三方库。

```bash
# 方式一：CMake（推荐）
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DTHERMAL_BUILD_TESTS=ON
cmake --build build -j
ctest --test-dir build --output-on-failure

# 方式二：便捷 Makefile（内部仍调用 CMake）
make test
make verify

# 一键完整自检（构建 + CTest + verify + 全部配置 + 等价对）
bash scripts/verify.sh
```

macOS 上也可用 ASan/UBSan 复核（本仓库已实测干净）：

```bash
cmake -S . -B build-asan -DCMAKE_BUILD_TYPE=Debug \
  -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer -g -O1" \
  -DTHERMAL_BUILD_TESTS=ON
cmake --build build-asan -j
ASAN_OPTIONS=detect_leaks=0 ./build-asan/thermal_tests
```

---

## 3. 命令行用法

```bash
# 1) 跑随仓配置，产出 output/cli 下的 ledger/traces/summary
./build/thermal_tool run --config configs/acceptance.cfg --out output/cli --tag acceptance

# 2) 用内置规定场景直接跑（coarse=规定档 384×768；medium=加密一次 768×1536；fine=参考档 1024×2048）
./build/thermal_tool run --preset acceptance --level coarse --out output/exp

# 3) 六项验收电池（退出码 0 表示全部门限通过；写 output/verify/verify_report.json）
./build/thermal_tool verify
./build/thermal_tool verify --quick        # 快速冒烟（精度门限放宽，仍跑守恒/冷却/等价）

# 4) 均匀材料对独立 Fourier 解析解的查算（打印峰角/剖面误差并写 JSON）
./build/thermal_tool reference --level coarse --out output/reference

# 5) 角度起始编号等价对（两个仅 angle_origin 不同的配置）
./build/thermal_tool equivalent \
  --config-a configs/origin_a.cfg --config-b configs/origin_b.cfg \
  --out output/equiv
```

内置预设：`uniform`（均匀材料 + Fourier 对照）、`seam-origin`（窄缝贴起点、
材料反差约 52 倍）、`acceptance`（题目规定的两组测点门限工况）、
`two-material`（两种陶瓷各半、接缝跨起点）、`cooldown`（停热 + 非线性辐射）。

### 配置文件格式

行式 `key = value`，`#` 为注释，分节 `[geometry] [time] [grid] [coordinates]
[materials] [regions] [seam] [belt] [loss] [probes]`：

- `material = 名称,rho,cp,k`（可重复）
- `region = 起点度,终点度,材料名`（`起点>终点` 表示跨 0 起点）
- `probe = 名称,角度度,frame,group`，`frame` 取 `table`（台载测点，角度在台体
  坐标）或 `lab`（固定拾点，角度在实验室坐标）；`group` 用于分组统计。
- `[grid] trace_cycles`：保留并输出最后多少圈的逐拍测点序列，`0`=用
  `stable_cycles`，`-1`=全部圈（细网格下 CSV 会很大）。

### 输出

- `ledger_<tag>.csv`：每圈 `Q_in/Q_out/dU/closure/imbalance/Tmax/Tmin`。
- `traces_<tag>.csv`：长表测点序列（`probe,group,cycle,step,t_s,sweep_deg,
  table_coord_deg,T_K,T_C`）。
- `summary_<tag>.json`：配置回显、末 6 圈账汇总、每个测点的稳定峰扫角、
  回收实验室峰角、峰温、相对接缝 passage 的偏移、末圈峰。
- `verify_report.json`：每个检查的通过状态、明细与全部数值指标。

---

## 4. 题目五条要求的落实与本机实测证据

实测环境：Apple clang 21（arm64 macOS），Release，`bash scripts/verify.sh`
全流程退出码 0；`thermal_tests` 为 **312 项检查 0 失败**（含 6 种规模 ×
40 组随机循环三对角对稠密高斯 oracle、角度/跨缝拓扑、守恒、冷却最大值原理、
换号等价、Fourier 对照）。下列数字来自最终代码的 `thermal verify` 报告
（`output/verify/verify_report.json`，确定性可复跑）。

| 要求 | 实现 | 实测结果 |
|---|---|---|
| 1. 内孔转台、两材料接缝、位置相关局部输入、对外散热；输出每圈输入/散出/储热 | 环形 FV（内孔几何因子+内孔面散热）、材料区间/窄缝、移动带相交积分、对流+辐射；`ledger_*.csv` | 末圈 `Q_in=Q_out−dU`；FV 闭合最大相对残差 `9.7e-12`；末圈 `dU/Qin=1.24e-6` |
| 2. 接缝跨起点仍是同一接缝；只改角度起始编号，换回同角度序列与账一致 | 周期弧/周期环形面拓扑；`angle_origin` 纯标签平移；A 项 + `equivalent` CLI + 单测 | 跨 0 缝为**一条**连续弧；编号平移 137.5° 反算误差 `2.8e-14°`；两次运行 24 个测点的全部序列样本最大温差 **0 K**、逐圈账本差 **0**；`origin_a/b` CLI 等价对同样为 0 |
| 3. 匀速稳定输入逐圈稳定后储热变化与账相符；停热后最高温不继续升 | 160 圈瞬态 + 逐圈账；后向 Euler M-矩阵最大值原理；D 项非线性辐射冷却 80 圈 | 末圈 `|dU|/Qin≈1.2e-6<1e-3`，边界储能差分与账内 dU 一致到 0；停热后全场最高温逐拍最大增量 **0 K**，最高温 346.26→303.20 K |
| 4. 均匀材料独立结果 + 窄缝贴起点/材料差异很大的对照 | `src/reference.cpp` 的实验室稳态 Fourier 级数解析解（与时间推进 FV 完全独立）；`seam-origin.cfg`（k 反差 52×）、`two_material.cfg` | 均匀工况 Fourier 峰角 102.117°；粗档两组偏差 0.675°、加密 0.309°；温度剖面 RMS 差 `8.5e-4 K`、最大 `0.018 K`；极端缝工况 Tmax≈348 K 且账本闭合 |
| 5. 两组规定测点稳定热峰角偏差 ≤1°；逐圈热量不平衡 <1e-3；细化一次两项都下降 | F 项：G1/G2 各 12 个台载测点；粗 384×768、加密 768×1536、参考 1024×2048；峰角为各点峰事件回收实验室角的圆周均值；热量不平衡用独立梯形查算口径取全部圈最大值 | 粗档 G1/G2 对参考偏差 **0.517°/0.517°**（两组互差 0.001°）≤1°；加密后 **0.152°/0.152°**（下降）；热量不平衡 **5.33e-5 → 2.67e-5**（<1e-3，细化约减半） |

半圈异常的专门量化（B 项，4 个固定拾点、接缝 0° vs 180°）：

```
原始扫角峰移与 180° 的最大偏差 : 3.0e-7 度
最佳序列对齐平移             : 180.000 度
对齐后稳定序列 RMS           : 6.5e-8 K
未对齐序列 RMS               : 4.7e-2 K
```

即：现象不是热学异常，而是**两块陶片的接缝方位差在编码器角度编号里的
坐标平移**；工具通过台体/实验室/扫角三套坐标的换算、多测点峰事件互证和
整圈热量账同时核对，把“早半圈”还原为可对齐的同一温度序列。

### 细化收敛表（F 项，可由 `verify` 重复生成）

| 档位 | 网格 N | 步/圈 M | G1 峰角偏差 | G2 峰角偏差 | 全周期最大热量不平衡 |
|---|---|---|---|---|---|
| coarse（规定档） | 384 | 768 | 0.517° | 0.517° | 5.33e-5 |
| medium（细化一次） | 768 | 1536 | 0.152° | 0.152° | 2.67e-5 |
| fine（参考） | 1024 | 2048 | — | — | — |

均匀材料对 Fourier 独立解：coarse 0.675° → medium 0.309°，同样单调下降。

---

## 5. 目录结构

```
.
├── CMakeLists.txt          # 构建 thermal_core 静态库 + thermal_tool + thermal_tests
├── Makefile                # cmake 转发封装（make test / make verify）
├── README.md
├── configs/                # 随仓规定工况（与 verify 内置预设同参数）
│   ├── acceptance.cfg       # 题目门限工况：跨起点强对比窄缝 + 两组各12测点
│   ├── uniform.cfg         # 均匀材料（Fourier 对照）
│   ├── seam_origin.cfg      # 窄缝贴起点、材料反差 ~52×
│   ├── two_material.cfg     # 两种陶瓷各半、接缝跨起点
│   ├── cooldown.cfg        # 停热 + 对流/非线性辐射
│   ├── origin_a.cfg / origin_b.cfg   # 仅角度起始编号不同的等价对
├── include/thermal/
│   ├── angle.hpp           # 周期角、跨弧判定、圆周均值、亚采样峰
│   ├── config.hpp          # 配置模型 + 预设声明
│   ├── cyclic.hpp          # 周期三对角直接求解器
│   ├── solver.hpp          # FV 求解器 / 账本 / 峰值接口
│   ├── reference.hpp       # 均匀材料 Fourier 独立参考
│   ├── report.hpp          # CSV/JSON 输出
│   └── verify.hpp          # 验收电池 / 等价核对入口
├── src/
│   ├── config.cpp          # 行式配置解析、材料图、内置预设
│   ├── solver.cpp          # 环形 FV 时间推进、能量账、测点采样与峰提取
│   ├── reference.cpp       # Fourier 级数稳态解与剖面对比
│   ├── report.cpp          # ledger/traces/summary 写出
│   ├── verify.cpp          # A–F 验收电池与等价命令实现
│   └── main.cpp            # CLI：run / verify / equivalent
├── tests/test_core.cpp     # 312 项不变量/oracle 检查（CTest）
└── scripts/verify.sh       # 一键全量自检
```

运行产物写入 `output/`（已在 `.gitignore` 忽略）；`build/`、`build-asan/`
同样不入库。

## 6. 模型边界与可调项

- 角向一维模型假定同一角度上径向/厚度温度均匀（径向导热在本工况的角峰相位
  尺度上为二阶小量；几何仍严格保留内孔半径、厚度与各表面面积）。需要径向
  分辨时可在同一 FV 框架扩展 r 方向，账本与坐标层无需改动。
- 主验收工况采用线性等效散热系数；非线性辐射已在冷却工况实现并通过最大值
  原理与 ASan/UBSan 核查。
- 题目未提供实测数据文件，`configs/` 中的几何、材料、功率、转速与测点为
  题目要求“规定测点/规定工况”的**标定合成参数**，全部可由配置替换；工具
  本身不硬编码任何验收结论，所有门限数字均由当次求解实时计算。

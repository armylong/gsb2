# toolscan — 探针测高 × 多档刀具移动的「最高料点」C++ 计算组件（Python 直调）

车间有一排探针的整数测高记录，刀具横截面是一条带很多台阶档的整数轮廓，
宽度有多种、过一阵还要换刀；每次刀具沿探针排移动到一个位置，都要回答：

- 这次移动刀具会碰到的**最高料点**是哪一个（相对刀具轮廓最突出的料点）；
- 该位置的**安全距离**（刀具轮廓与料面在最严配对处的整数间隙）；
- 胜出的**料点坐标**（数组下标 + 物理坐标，折叠回测/反向录入时能对回同一个物理点）；
- 是否存在**多个同优候选**（平顶、等高档位时给出并列计数与确定性的代表点）。

本仓库把这套扫描做成一个**无第三方构建依赖的 C++17 内核 + 标准库 ctypes
Python 入口**：一次 Python 调用可混多种刀具宽度、不规则缺测和任意移动
范围（包括伸到图外的位置），热路径零堆分配、整数 128 位比较防相减溢出，
并提供独立的纯 Python 逐点参照、NumPy 对账器、C ABI 测试、ASan/UBSan
构建和 20M 点全量验收基准。

> 运行环境（交付机实测）：Apple M4（10 核）/ macOS 27 / Python 3.12.14 /
> NumPy 2.5.5 / Apple Clang 21。所有数字都可用下文命令在本机复现。

---

## 1. 计算口径（与题目五条要求逐条对应）

### 1.1 数据模型与坐标

| 概念 | 表示 | 说明 |
|---|---|---|
| 高度图 `heights` | 整数数组 `H[0..N-1]` | 一排探针的测高记录；支持 int8/16/32/64、uint8/16/32、bool；基准用 int32 |
| 缺测 `valid` | `uint8[N]`（1=有效）或 `missing=` 哨兵 | `0` 位置的高度**绝不参与比较**，也不当作 0；`valid=None` 表示全有效 |
| 刀具 `tool` | 一维整数轮廓 `T[0..W-1]` | `T[k]` 是轮廓第 `k` 档的横截面高度；一次调用可传多个不同宽度的刀具 |
| 移动位置 `p` | int64，物理网格坐标 | 刀具轮廓 0 号偏移（参考边）所在的物理网格；`p` 可以为负或使足迹超出图边 |
| 物理坐标 | `x = origin + spacing * z` | `z` 是料点的物理网格坐标；`origin/spacing` 由调用方按探针标定给出 |

轮廓偏移 `k` 对应物理网格 `z = p + k`。高度数组按**记录顺序**编号，
`orientation` 描述记录顺序与物理方向的关系：

- `orientation="forward"`（正向记录）：数组下标 `i == z`；
- `orientation="reverse"`（整条工件折回去测的回程记录）：`i == N - 1 - z`。

无论哪种方向，引擎内部都在**物理网格 `z`** 上枚举和定并列；数组下标只用于
取回该物理点在当前记录数组里的高度。

### 1.2 每个移动位置算什么

对查询 `(刀具 t, 移动 p)`，枚举足迹内所有有效配对 `(k, z=p+k, i)`，计算
精确整数比较键

```
key = H[i] - T[t][k]          # 料面相对该档刀轮廓的超出量
```

- 胜出者是 **key 最大**的配对（相对刀具形状最高、最可能先碰到的料点）；
- **安全距离** `safety = -best_key = T[t][k*] - H[i*]`，即最严配对处的
  有符号整数间隙：正值表示刀轮廓仍在料面之上，负值表示已干涉；
- 多个配对取得相同最大值时，`tie_count` 为并列候选数、`tie=True`，代表点
  取**物理网格 `z` 最小（物理最左）**的那个。这条规则定义在物理坐标上，
  与记录方向、遍历顺序、单条/整批调用都无关；
- 足迹与图没有任何有效交叠（位置完全在图外，或交叠处全缺测）时，
  `status="empty"`（状态码 1），坐标字段为 `-1`、`safety=0`、
  `tie_count=0`，绝不伪造一个 0 高料点。

输出每行字段：`status / safety(int64) / point_index(数组下标) /
point_grid(物理网格 z) / offset(刀档 k) / tie_count(int32) / tie(bool)`，
另回显 `tool_id / move`，并可用 `result.point_x` 得到
`origin + spacing*point_grid` 的物理坐标。

### 1.3 折叠回测平顶被分给另一边的修复（要求 2 的后半）

旧实现按**扫描/记录顺序**做「第一个最大值胜出」。正向记录时数组升序就是
物理从左到右，侥幸正确；折回去测时数组顺序反转，平顶上一串同高点的第一个
变成物理最右端——于是同一段平顶在去程/回程被分给了两边。

本组件把并列代表点统一为**物理最左 `z`**，并通过 `orientation="reverse"`
把回程数组下标映射回同一物理网格。回归测试
`tests/test_orientation.py::TestFoldBackRegression` 用非对称平顶精确复现
了旧规则在回程选出物理 `z=4`（另一边）而本组件两次都选 `z=1`、物理坐标
`x=103`（`origin=100, spacing=3`）的事实；另有 40 组随机地形（含注入平顶、
缺测、随机 origin/spacing）断言正/反两次调用的 `point_grid/safety/tie/status/
point_x` 完全一致，且反向胜出下标满足 `i = N-1-z`、两处高度相同。

### 1.4 单位置与整批一致、分片一致（要求 2）

- `scan_one()` 与 `scan()` / `scan_queries()` 走**同一个 C++ 例程**
  （Q=1 只是 Q=1 的批量调用），测试对每个感兴趣的位置逐字段比对
  `column_signature`，覆盖多同高点、空范围位置、只有一处有效点三种情形；
- `test_equivalence.py` 还把同一批查询按 1/2/7/64/1000/4096 行切块，
  分块调用后按序拼接，与整算结果七列逐字节相等；
- 查询顺序任意置换后，按 `(tool_id, move)` 对齐的每行结果不变；
- 多线程（`threads=0/2/4/8`）与串行结果完全一致（C++ 测试里 2 万查询 ×
  7 字段共 14 万项比对）。

### 1.5 混合刀具、不规则缺测、图外移动与溢出（要求 3）

- 一次 `scan` 传入刀具 profile 列表即可混任意宽度（基准 8 把宽度
  `(1,17,33,49,65,81,97,129)`）；显式 `scan_queries` 还支持每行指定不同
  刀具；
- 缺测支持 uint8/bool 掩码或哨兵列表；缺测位不读高度，把缺测位高度改成
  任意哨兵值结果不变（有专门测试）；
- 移动坐标按物理网格枚举，`z` 越界的刀档直接跳过，因此移动范围可以延伸到
  图外任意远；左右边缘的部分交叠有手工真值用例；
- 比较键在 C++ 内用 `__int128` 计算，Python 参照用任意精度整数，
  **32 位相减回绕不可能改变极值选择**。测试覆盖
  `INT32_MAX - INT32_MIN = 4294967295`（朴素 int32 回绕成 -1 会选错）与
  反方向回绕两个反例，以及 int64 极值 `INT64_MAX / INT64_MIN` 的选择正确性。
  在题面基准的 int32 高度域内，`safety` 以 int64 精确返回（差值绝对值
  ≤ 2³²−1）。

---

## 2. Python API

只需 NumPy；原生库由 `tools/build_native.py` 用系统 `clang++` 构建
（首次 `import toolscan` 若发现库缺失会自动构建，也可手动
`python3 tools/build_native.py`）。不需要 pybind11、CMake 或 Python 头文件。

```python
import numpy as np
import toolscan as ts

heights = np.array([...], dtype=np.int32)     # 整数高度图 H
valid   = np.array([...], dtype=np.uint8)     # 1=有效, 0=缺测（可省略）
tools   = [np.array([...], dtype=np.int32),   # 刀具 0 的横截面 T[0..W0-1]
           np.array([...], dtype=np.int32)]    # 刀具 1（宽度可不同）
moves   = np.array([...], dtype=np.int64)     # 每个移动位置 p（物理网格）

# 一次调用：8 把刀 × 同一移动范围，行按刀具主序排列
res = ts.scan(heights, tools, moves, valid=valid,
              origin=0, spacing=1,            # 物理坐标 x = origin + spacing*z
              orientation="forward",          # 回程记录用 "reverse"
              threads=0)                      # 0=按核数并行；1=串行

print(res)                # ScanResult(Q=800000, ok=..., empty=..., tied=...)
print(res.safety)         # int64[Q] 安全距离（最严配对间隙）
print(res.point_index)    # int64[Q] 胜出料点在传入数组中的下标（empty=-1）
print(res.point_grid)     # int64[Q] 胜出物理网格 z（empty=-1）
print(res.point_x)        # int64[Q] origin+spacing*z（empty=-1）
print(res.offset)         # int32[Q] 命中的刀档 k
print(res.tie_count)      # int32[Q] 同优候选数
print(res.tie)            # bool[Q] 是否多候选
print(res.row(0))         # ScanRow(...) 标量视图

# 单位置入口（与批量同行完全一致）
one = ts.scan_one(heights, tools[0], p=123, valid=valid)

# 完全显式的混合查询（每行自带刀具 id 与位置；分片/流式/不同刀不同范围用它）
q_tool = np.array([0, 3, 1], dtype=np.int32)
q_pos  = np.array([-5, 12000000, 999], dtype=np.int64)
res2 = ts.scan_queries(heights, tools, q_tool, q_pos, valid=valid)

# moves 也接受半开区间元组：(start, stop) 或 (start, stop, step)
ts.scan(heights, tools, (0, 1_000_000, 10))   # 空区间如 (10,10) 返回 Q=0

# 独立参照（不经过 C++）
oracle = ts.reference_scalar(heights, tools, res.tool_id, res.move, valid=valid)
checker = ts.reference_numpy(heights, tools, res.tool_id, res.move, valid=valid)
```

内存友好的全图扫边写法（20M 点 × 8 刀完整覆盖时不要一次性生成 1.6 亿行
结果；按移动位置分块，每块结果核对后释放）：

```python
sweep_len = N + 128                      # p ∈ [-128, N)，覆盖所有 W<=129 的刀
for j0 in range(0, sweep_len, 50_000):
    mc = np.arange(-128 + j0, -128 + min(j0 + 50_000, sweep_len), dtype=np.int64)
    qt = np.repeat(np.arange(8, dtype=np.int32), mc.size)
    qp = np.tile(mc, 8)
    chunk = ts.scan_queries(H, tools, qt, qp, valid=V, threads=0)
    # ... 与 ts.reference_numpy(...) 逐列核对 / 落盘 / 消费后释放
```

---

## 3. 性能与内存证据（要求 4、5）

### 3.1 验收基准口径

`bench/benchmark.py` 默认运行题面工作量：

- `N = 20,000,000` 个 int32 高度点（调用方持有，约 80 MiB）+ 不规则缺测
  掩码（约 20 MiB，8% 随机缺测 + 300 段聚集缺口，另注入 24 段 2 万–20 万
  点的平顶）；
- 8 把刀，宽度 `(1,17,33,49,65,81,97,129)`，轮廓为多档阶梯并含重复档；
- 每刀 `P = 100,000` 个共享移动位置（含左右各 128 个图外位置），每个验收
  块连续 **10 轮**；门限批次每轮 `Q = 800,000` 行、`47.2M` 个
  「位置×刀档」候选对，10 轮共 `472M` 对；
- 计时边界就是**公开 Python 入口全调用**（数组规范化、ctypes 封送、输出
  数组分配与结果读回都计入；数据生成与进程启动不计）；
- 加速比的对照是 `toolscan.reference_scalar`——**同一份完整门限负载上
  逐位置、逐料点的纯 Python 嵌套循环**，10 轮全部实跑并逐字段比对，
  不做子样本外推；
- 此外把**完整扫边**（每把刀所有能碰到图的放置，`8 × (N+128) =
  160,001,024` 行，含图外与全部缺测）按 5 万移动位置分块，与独立的 NumPy
  向量化对账器逐块七列核对；
- 内存由 `bench/memory_probe.py` 在**全新子进程**里测量（RSS /
  `ru_maxrss` 高水位增量 + 分片对齐），门限 120 MiB，任一失败基准以非零码
  退出，JSON 写到 `build/benchmark_result.json` 与
  `build/memory_probe.json`。

### 3.2 本机实测

本次交付机（Apple M4 / macOS 27 / Python 3.12.14 / NumPy 2.5.5 /
Apple Clang 21，默认 10 线程）以 `bash scripts/verify.sh` 一键全流程
（含 `--force` 重建、全部测试、ASan/UBSan 与全量基准）最近一次完整记录
为准（原始 JSON：`build/benchmark_result.json`、`build/memory_probe.json`；
完整控制台：`build/verify.log`）：

| 指标 | 实测值 |
|---|---|
| 工作量 | N=20,000,000 int32 高度点 + uint8 缺测掩码；8 把刀宽度 `(1,17,33,49,65,81,97,129)`；每刀 P=100,000 移动位（含图外边缘）；连续 10 轮 |
| 每轮候选对 | 47.2M（门限批 Q=800,000 行）；10 轮共 472M 个「位置×刀档」配对 |
| C++ 组件公开入口 10 轮合计 | **0.269 s**（单轮 0.025–0.028 s，含规范化/封送/输出读回） |
| 纯 Python 逐位置逐料点参照 10 轮合计 | **29.953 s**（单轮约 3.0 s，完整实跑，无外推） |
| **端到端加速比（同一完整负载、同一计时边界）** | **111.49×**（另一次独立运行 114.87×，逐轮 98.5–125.5×；要求 ≥15×）→ PASS |
| 门限正确性 | 10/10 轮七列结果与标量 oracle **逐字段精确一致**；10 轮原生结果彼此完全相同 |
| 全量扫边完整核对 | `8×(N+128)=160,001,024` 行、201 个分块，42.89 s，与独立 NumPy 对账器**全部一致**（覆盖所有图外放置与不规则缺测） |
| 额外内存（全新子进程探针，cap 120 MiB） | 当前 RSS 增量峰值 **80.8 MiB**；`ru_maxrss` 高水位增长 **81.1 MiB** → PASS |
| 内存构成 | 最坏时刻共存结果/查询缓冲约 70.2 MiB；扣除必需结果缓冲后引擎与运行时额外约 **10.7 MiB**（C++ 热路径零堆分配） |
| 分片对齐 | 查询块 50,000 行切块结果与整算一致；探针同时完成 160M 行流式扫边（401 块，原生约 6.5 s） |
| 小尺度逐点对照 `bench/literal_compare.py` | N=200k、P=20k、3 轮：合计 93.2×；原生约 1.3–1.8 G 对/s，标量 Python 约 15.7 M 对/s |
| 正确性验证 | 41 项 Python unittest 全过；C ABI 直测 140,070 项全过；ASan+UBSan 构建全过；`tools/independently_check.py` 24 组随机正反方向 + 200k×8 中等规模三方一致；`scripts/verify.sh` 退出码 0 |

> 说明：基准机上可能有其他任务代理并行造成 CPU 噪声，但加速比门限有近
> 7 倍余量（最差单轮也有 98×）；即使把原生固定为单线程（`threads=1`），
> 同口径单轮约 0.14 s 对参照约 3.0 s，仍有约 21×。内存数字按「调用方输入
> 数组之后的进程增量」计，输入 H/V 约 95 MiB 由调用方持有、不计入组件预算。

### 3.3 复现命令

```bash
# 一键：构建 -> 41 项 Python 测试 -> C ABI 测试 -> ASan/UBSan ->
#       三方独立核对 -> 全量验收基准（含内存子进程与全量对账）
bash scripts/verify.sh

# 或分步
python3 tools/build_native.py --force
python3 tools/run_tests.py
make test-cpp && make test-cpp-asan
python3 tools/independently_check.py
python3 bench/benchmark.py --json build/benchmark_result.json     # 全量
python3 bench/benchmark.py --quick                                # 2M 冒烟
python3 bench/memory_probe.py                                     # 仅内存探针
python3 bench/literal_compare.py --n 200000 --p 20000 --rounds 3  # 小尺度逐点对照
```

---

## 4. 为什么能快 15 倍以上、内存为什么够

1. **一次调用算完 8 把刀 × 全部位置**：消除了「每个位置/每把刀从 Python
   反复进入 C」的封送与重复整理；472M 候选对在紧凑整数循环里完成，
   基准中默认 10 线程约 0.02–0.03 s/轮，串行也仅约 0.14 s/轮
   （约 340M 对/s），而纯 Python 逐点参照约 15–20M 对/s。
2. **零拷贝传入、调用方持有输出**：NumPy 数组直接给指针；C++ 内核热路径
   不做任何堆分配、不生成 float 数组、不保存候选；结果直接写 Python 预分配
   的七个数组。Python 包装层对已是 uint8/bool 的掩码和同 dtype 连续高度图
   不产生副本。
3. **并行只按查询行切分**：每个查询只写自己的输出行，无共享写；原子游标
   动态分块，`threads=1` 与多线程结果逐字段相同；小批次（Q<256）自动走
   同一串行内核，单位置调用没有线程创建开销。
4. **内存有界且可流式**：引擎自有额外内存约 0；一次 80 万行门限调用的结果
   缓冲约 27–35 MiB；全量 1.6 亿行扫边按块执行时，探针实测 RSS 增量峰值
   约 81 MiB、高水位增长约 81 MiB（< 120 MiB），扣除共存结果缓冲后引擎/
   运行时额外约 11 MiB。

---

## 5. 测试与自检清单

| 验证 | 命令 | 内容 |
|---|---|---|
| Python 单测 | `python3 tools/run_tests.py` | 41 项 `unittest`：手工真值、并列/镜像/空/单点、缺测与哨兵、图外边缘、7 种 dtype、坐标映射、参数错误、int32/int64 溢出、60 组随机三方对拍、单批一致、分片拼接、查询置换、线程一致、内存探针冒烟 |
| C ABI 直测 | `make test-cpp` | 140,070 项检查：与 Python 同口径的手工用例 + 2 万查询 × 7 字段串/并行一致性 |
|  sanitizer | `make test-cpp-asan` | ASan + UBSan 构建并运行同一 C++ 测试（修复了测试 LCG 自身的 int 溢出后全绿） |
| 独立三方核对 | `python3 tools/independently_check.py` | 24 组随机正反方向用例 + 200k×8 宽度中等规模，C++ / 标量 / NumPy 七列全一致 |
| 全量验收 | `python3 bench/benchmark.py` | 20M×8×10 加速门限（≥15×）、每轮与标量参照精确一致、160,001,024 行全扫边对账、120 MiB 内存子进程 |

---

## 6. 目录结构

```
repo/
├── cpp/
│   ├── tool_core.h          # 稳定 extern "C" ABI、dtype/状态/方向枚举、导出宏
│   ├── tool_core.cpp        # 模板化 dtype 读取、__int128 比较、物理坐标并列、线程池
│   └── test_core.cpp        # 直接针对 C ABI 的 14 万项检查
├── toolscan/
│   ├── __init__.py          # 公开导出
│   ├── _native.py           # ctypes 加载/自动构建/ABI 签名/输出数组
│   ├── api.py               # scan / scan_one / scan_queries / ScanResult / 参数规范化
│   ├── reference.py         # reference_scalar（逐点 oracle）与 reference_numpy（对账器）
│   ├── synth.py             # 20M 工作量与刀具/移动数据的确定性生成
│   └── native/             # 构建产物 libtoolscan.dylib / .so（构建脚本生成）
├── tests/                   # 41 项 unittest（semantics/equivalence/orientation/memory）
├── tools/
│   ├── build_native.py      # 仅需 clang++ 的构建脚本（含 --asan/--force）
│   ├── run_tests.py         # 无 pytest 的测试入口
│   └── independently_check.py# 三方独立核对
├── bench/
│   ├── benchmark.py        # 题面全量验收基准（加速门限+完整对账+内存子进程）
│   ├── memory_probe.py      # 120 MiB RSS/高水位探针与分片对齐
│   └── literal_compare.py  # 小尺度完整逐点对照
├── scripts/verify.sh        # 一键全流程验证
├── Makefile
└── requirements.txt         # numpy
```

## 7. 支持范围与约定

- 平台：macOS（Apple Silicon/Intel，已在 arm64 macOS 27 验证）与 Linux
  （`clang++`/`g++`，构建脚本自动加 `-shared -pthread`）；Windows 可按
  同一 ABI 用 MSVC 编译 `cpp/tool_core.cpp`（头文件已含 `dllexport` 宏）。
- 高度/刀具元素为整数；高度图支持 1/2/4/8 字节有符号与无符号及 bool。
  比较始终按宽整数/128 位进行；`safety` 的 int64 精确输出域为
  signed-32-bit 记录（题面与基准口径），int64 极端值下选择仍精确，
   clearance 超出 int64 时报告饱和值（有测试覆盖选择正确性）。
- 宽度 `W ≥ 1`，描述表要求密集有序；查询数 Q 与 N 用 int64 索引；
  移动坐标按 128 位参与 `z=p+k` 越界判断。
- 内核无全局可变状态、无锁外共享，重复调用、并发/分片调用结果相同；
  环境变量 `TOOLSCAN_LIB` 可指定自定义库路径，`TOOLSCAN_NO_NATIVE_ARCH=1`
  可关闭 `-march=native`。

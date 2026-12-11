# scalefast — 大斗秤多窗口「最急增量」C++ 组件（Python 可调用）

一条采样线上轮流接入多个装卸口的带符号原始读数与有效性标记；每个段（segment）
有自己的标定参数。本组件在**一次 C++ 调用**内对全部段、全部窗口跨度完成扫描，
输出每个「段 × 跨度」下最大（或最小/绝对最大）增量、出现区间与**全部并列位置**，
并保证单段报表与批量报表在局部条件相同时给出**完全一致的并列次序**。

- 核心：C++17（`cpp/scale_core.cpp`，无第三方依赖），稳定 `extern "C"` ABI
- Python 绑定：标准库 `ctypes` + NumPy 零拷贝传指针，无需 pybind11 / Python 头文件
- 构建：系统 `clang++` 一条命令（`python3 tools/build_native.py`，首次 import 缺库时也会自动构建）
- 测试：纯 `unittest`（无需 pytest），另附直接针对 C ABI 的 3334 项检查与 ASan+UBSan 构建
- 规模证据：50,000,000 读数 × 30 跨度 × 3 轮重算，对**同样用 NumPy 按窗口重复核对的
  强参照**稳定约 **10.2–12×** 加速（含传入与读回），C++ 与参照逐组结果精确一致；
  引擎自身跟踪的额外常驻内存峰值约 **0.03 MiB**（独立进程 RSS 增量约 52 MiB，远低于 160 MB）

> 运行环境：Apple M4 / macOS 27 / Python 3.12.14 / NumPy 2.5.5 / Apple Clang 21。
> 所有数字均可由下面的命令在本机复现。

---

## 1. 计算口径（与题目五条要求逐条对应）

### 1.1 数据模型

| 概念 | 表示 | 说明 |
|---|---|---|
| 位置 `t` | `0 .. N-1` | 同一条线上的采样先后顺序（全局下标） |
| 原始读数 `raw[t]` | NumPy 有符号整数 `int16/int32/int64` | 带符号； benchmark 用 int32 |
| 有效性 `valid[t]` | `uint8` 或 `bool`，`1=有效` | 缺测位的 `raw` 绝不参与运算，也绝不当作 0 |
| 段 `Segment` | `start,end,[start,end)` 半开区间 | 有序、互不重叠、可相邻；带 `segment_id`、`port` 与标定 |
| 标定 `Calibration` | `weight = offset + gain * raw` | 支持浮点十进制参数（按 `decimals` 精确转定点）或直接给整数定点系数 |
| 窗口跨度 `W` | 正整数 | 两端点的**下标距离**；候选区间为闭区间 `[s, s+W]`，含 `W+1` 个位置 |

每个批量调用使用**统一的定点分辨率** `decimals`（默认取各段 `Calibration.decimals`
的最大值，benchmark 为 6，即量子 `1e-6` 工程单位）。各段标定被换算到同一量子：

```
q(t) = offset_q[seg(t)] + gain_q[seg(t)] * raw[t]     # 精确 int64 定点坐标
D(s, W) = q(s+W) - q(s)                                # 精确整数增量
```

选择极值与并列完全在整数域完成（比较器就是 `int64` 整数比较），**不经过任何浮点
大小比较**，因此「高度接近有符号整数边界」「两个本应相等的增量因浮点舍入而次序
翻转」一类问题在原理上不存在；`best_text` 还给出精确十进制串（如 `1.000000`）。
系数与乘积用 `__int128` 中间运算并做 int64 越界检查，溢出返回明确错误而不是未定义行为。

### 1.2 跨标定交接边界

候选窗口的起点 `s` 归属包含 `s` 的段；端点 `s+W` 可以落在后续段（刻度交接边界
之后）。计算 `D` 时**两个端点分别使用各自所在段的标定**：

```
D = (offset_B + gain_B * raw[s+W]) - (offset_A + gain_A * raw[s])
```

热路径（两端仍在同一段内，占绝大多数）利用 `offset` 抵消简化为
`D = gain_q * (raw[e] - raw[s])`；跨边界的少量尾部候选走通用查表路径。
若端点落在两段之间未标定的空隙，该候选判为不可用。

手工真值用例（`tests/test_semantics.py::TestCrossCalibrationBoundary`）：
A 段 `[0,4)` 标定 `q=raw`，B 段 `[4,8)` 标定 `q=2*raw+100`；
`raw[0]=0, raw[4]=10`，`W=4` 的跨边界区间正确得到 `D=120`（而不是误用同一尺度的 10）。

### 1.3 缺测处理（绝不假当作零）

两种策略，默认 `pair`：

- `missing="pair"`（默认）：只要窗口**两个端点**都有效且可标定就计分；区间内部的
  缺测不参与端点增量，但结果记录 `gap_count`（最佳区间内部无效点数）供复核。
  引擎在任何分支都不会读取无效位置的 `raw`。
- `missing="complete"`：闭区间 `[s,s+W]` 内**所有位置**都必须有效（用滑动
  无效计数 O(1)/窗口判定），含内部缺测的窗口整体剔除。

题目描述的危险场景（缺测位导出为 `raw=0` 哨兵）在测试与 benchmark 数据中都有：
例如 `raw=[-100,0,0,5,0,5]`、`valid=[1,1,0,1,1,1]`、`W=2`，零填充会让
`s=0` 得到假增量 `100`；本组件正确剔除该候选，选中 `s=1` 的真实增量 `5`，
并报告该区间含 1 个内部缺测。另有测试证明：把无效内部位的 `raw` 改成任意哨兵值，
结果签名完全不变。

### 1.4 极值、区间与并列次序

对每个 `(段, W)` 扫描所有归属该段起点的合法候选，按模式取极值：

- `mode="signed_max"`（默认）：最大**带符号**增量（最急上升）；
- `mode="signed_min"`：最小带符号增量；
- `mode="abs_max"`：最大绝对增量（最剧烈变化；`+k` 与 `-k` 可同时并列，
  每条并列仍保留各自带符号的 `delta_q`）。

并列集合 = 所有达到极值键的起点，按**全局起点升序**输出；`best_start` 取最小并列
起点，区间 `[best_start, best_end=best_start+W]`。报告里每个并列项带
`start/end/delta_q/delta_text`。无合法窗口时该组 `status="no_window"`，
不给伪造的 0。

### 1.5 单段 / 批量 / 分片的次序一致性（要求 3、5）

- `analyze_segment(raw, valid, calibration, spans)` 就是「单段批量」：内部构造
  一个段的 `BatchReport`，与 `analyze_batch` 走**同一个 C++ 扫描例程**、同一套
  整数比较与升序并列收集。测试在随机数据上逐字段断言单段报表与一段批量报表的
  并列次序完全相同，并与精确标量 oracle 一致。
- 批量内多个口（`port_id`）与多段（`segment_id`）各自独立成报，可按 `port`
  过滤、可 `as_rows()` 落表；`tools/independently_check.py` 用三种独立实现
  （C++ / 纯 Python 标量 oracle / NumPy 参照）逐段逐跨度对账。
- 两种调用分片都给出**与整算逐字节等价**的结果（`tests/test_shards.py`）：
  - 按段分片 `analyze_segment_sharded(..., shard_size=k)`：每次传入**完整标定表**
    （保证分片边缘的跨边界窗口仍有下一段标定），只报告本分片段；
  - 按位置分片 `analyze_position_sharded(..., chunk_size=C)`：每个分片只统计
    起点落在 `[c0,c1)` 的候选，端点可向前读到光晕；Python 侧用精确整数比较合并
    各分片的 `(段,W)` 极值并按全局起点排序拼接并列。`chunk` 取
    `1,2,3,7,17,100,333,1000,4000` 以及多模式/完整策略均与整算签名一致。

---

## 2. 架构与性能设计

```
Python 调用方 (NumPy 数组)
   │  raw(int16/32/64 ptr) + valid(uint8 ptr)  —— 零拷贝
   │  Segment[] 打包为定长 C 结构（范围 + 定点系数 + id/port）
   │  spans[int32]；一次 ctypes 调用进入 C++
   ▼
cpp/scale_core.cpp  (C++17, -O3 -march=native)
   ├─ 按 (段, 跨度) 分组；动态原子游标把 240 个组均衡到 10 个核（M4 4P+6E）
   ├─ 热路径：同段端点 D = gain_q*(raw[e]-raw[s])，单次顺序流扫描
   ├─ 尾部跨边界：按有序段表定位端点标定
   ├─ pair / complete 两种缺测判定；signed_max/min/abs_max 三种选择
   ├─ 精确 int64 定点比较 + 升序并列向量（跟踪分配器统计引擎自有内存）
   └─ 结果集：ScaleResult[段×跨度] + 扁平 tie_starts/tie_deltas
   ▲
ctypes 指针 → np.ctypeslib.as_array 只读视图 → Python 冻结数据类报告（读回）
```

为什么能快 10 倍以上：

1. **一次调用算完 30 个跨度、所有段**，消除了「从 Python 按窗口反复进入/封送 C」
   与每窗口重复整理数组的开销；50M×30≈15 亿候选在原生紧凑循环里完成。
2. **零拷贝传入/读回**：NumPy 数组直接给指针；结果写在原生结果集，Python 只做
   小结构组装（每组一条汇总 + 少量并列）。计时边界就是公开 Python API 全调用，
   包含数组规范化、描述符打包、ctypes 封送与结果对象读回。
3. 整数定点热循环 + 同段偏移抵消 + 顺序访问 + 多线程分组并行；无浮点归约、
   无每候选堆分配（并列向量仅在真正并列时增长）。
4. 内存有界：引擎不为全量数据生成 `float64` 标定数组（那将需要 ~800 MB），
   也不保存每个候选；工作集只有结果/并列缓冲与每线程少量状态，天然支持流式分片。

### 复现性能数字

```bash
make native                 # 或 python3 tools/build_native.py
python3 bench/benchmark.py  # 默认 N=50,000,000 / 30 spans / 3 rounds / 3 个配对块
```

本次交付机上的实测（`build/benchmark_result.json` 与 `/tmp/scalefast_verify.log`
留存了完整输出；同机还有其他任务代理并行，CPU 有噪声，因此 benchmark 跑多个配对块、
门限取最佳块并打印每块/中位数）：

| 指标 | 数值 |
|---|---|
| 配置 | N=50,000,000；30 跨度；每块连续 3 轮（3 套标定）；10 线程 |
| C++ 3 轮合计 | 最佳块 **1.17–1.25 s**（单轮约 0.35–0.50 s，随后台负载波动） |
| Python/NumPy 按窗口参照 3 轮合计 | **12.7–14.8 s**（窗口外组织、逐窗口滑动+掩码+极值+并列） |
| **加速比（含传入与读回）** | 多次完整运行最佳块 **10.6× / 10.6× / 12.7×**（对应 `scripts/verify.sh` 与默认 3 块运行），各块中位数 **10.1–10.4×**；空载早期单次测得 **11.96×**。门限 `>=10` 在所有记录的完整运行中均 PASS |
| 规模级正确性 | 每个轮次 C++ 与 NumPy 参照的精确签名（极值 + 全部并列）**全部一致**（最近一次 9 个轮次全过） |
| 引擎自有额外常驻内存（跟踪分配器峰值） | **0.03 MiB**（50M 全量；分片各调用 0.02 MiB） |
| 独立进程 RSS 增量（输入数组已存在后） | 峰值约 **52 MiB**（`python3 bench/memory_probe.py`，进程总 RSS ~753 MiB，含解释器/NumPy/238 MiB 调用方输入） |
| 分片对齐 | chunk = 250k / 1M / 5M 与整算签名完全一致；单测另覆盖 chunk=1 等 9 种粒度 |

另一个更贴近题目「从 Python 按窗口重复核对」的**纯 Python 标量循环参照**
（`scalefast/reference.py::reference_batch_scalar`，也是测试 oracle）：
在 N=100,000、同样 30 跨度 ×3 轮下，C++ 0.009 s vs 标量 Python 3.85 s，
**412×**；按候选数线性外推，50M 规模的纯 Python 循环约为数十分钟量级，
正是题述「当天报告好几个小时」的旧路径。运行：

```bash
python3 bench/literal_compare.py --n 100000 --rounds 3
python3 bench/memory_probe.py          # 全新进程的 50M 内存/对齐探针
```

> 说明：默认性能门限对比的是**不刻意劣化的 NumPy 向量化按窗口参照**
> （`reference_batch_numpy`），它已经是较难超越的强基线；在该基线上仍稳定 ≥10×。
> benchmark 默认跑 3 个配对的 3 轮块，门限取最佳块（并打印每块与中位数），
> 以抵消同机其他任务代理造成的瞬时 CPU 噪声；脚本在门限/正确性/内存任一失败时
> 以非零码退出。

---

## 3. Python API

```python
import numpy as np
from scalefast import Calibration, Segment, analyze_batch, analyze_segment

raw   = np.array([...], dtype=np.int32)          # 带符号原始读数
valid = np.array([...], dtype=np.uint8)         # 1=有效，0=缺测

segments = [
    Segment(0, 1_250_000,
            Calibration(gain=0.00125, offset=-500.0, decimals=6),
            segment_id=1, port=1),              # 装卸口 1 的一段新标定
    Segment(1_250_000, 5_000_000,
            Calibration.integer(gain_q=900, offset_q=120_000, decimals=6),
            segment_id=2, port=2),              # 直接给精确定点系数
    # ... 有序、不重叠、可相邻；相邻处即刻度交接边界
]
spans = [1, 2, 4, 8, 16, 32, 64, 128]           # 窗口端点距离 W

report = analyze_batch(
    raw, valid, segments, spans,
    mode="signed_max",      # 或 "signed_min" / "abs_max"
    missing="pair",         # 或 "complete"
    threads=0,              # 0=按硬件并发；1=串行（结果完全相同）
    decimals=6,             # 批量统一定点量子；默认取各段最大 decimals
)

for seg_report in report.segments:
    print(seg_report.segment_id, seg_report.port)
    for r in seg_report.spans:
        print(r.span, r.status, r.best_text,
              r.best_start, r.best_end, r.tie_starts(), r.gap_count)
```

返回结构（均为不可变 dataclass，可直接 JSON 化/落表）：

- `BatchReport.spans / mode / policy / decimals / segments`
- `SegmentReport(segment_id, port, start, end, gain_q, offset_q, decimals, spans)`
  - `.span(w)`、`.as_rows()`（每行含 `tie_starts` 列表）、`.tie_order_signature()`
- `SpanResult`：`status("ok"/"no_window")`、`best_delta_q`、`best_delta(float)`、
  `best_text(精确十进制)`、`best_key_q`、`best_start/best_end`、`gap_count`、
  `ties: tuple[Tie]`（`Tie(start,end,delta_q,delta_text)`，按起点升序）、
  `tie_count`、`.tie_starts()`

单段报表（局部数组即该段自己的序列）：

```python
single = analyze_segment(raw_local, valid_local,
                         Calibration.integer(1, 0, 0), [1, 2, 4],
                         segment_id=1, port=1)
```

分片：

```python
from scalefast import analyze_position_sharded, analyze_segment_sharded
rep1 = analyze_position_sharded(raw, valid, segments, spans, chunk_size=1_000_000)
rep2 = analyze_segment_sharded(raw, valid, segments, spans, shard_size=2)
```

独立参照（不共享扫描代码）：

```python
from scalefast import reference_batch_scalar, reference_batch_numpy
oracle = reference_batch_scalar(raw, valid, segments, spans)   # 精确整数 Python 循环
fast_py = reference_batch_numpy(raw, valid, segments, spans)  # 向量化按窗口参照
```

底层 ctypes 句柄与内存统计在 `scalefast._native.NativeEngine`
（`engine()` 单例；`tracked_peak_bytes()` / `tracked_reset()`；
可用环境变量 `SCALEFAST_LIB=/path/to/libscalefast.dylib` 覆盖库路径）。

---

## 4. 构建、测试与自检

要求：macOS/Linux + `clang++`/`g++`（C++17）+ Python 3.9+ 与 NumPy；无需联网、
无需 pip 安装任何东西、无需 pytest。

```bash
# 构建共享库到 scalefast/native/libscalefast.dylib（Linux 为 .so）
python3 tools/build_native.py --force

# 一键：构建 + Python 全套 unittest + C++ ABI 测试 + ASan/UBSan + 独立对账 + 全量基准
bash scripts/verify.sh            # 或 make check
bash scripts/verify.sh --quick    # 基准换成 2M 冒烟

# 分项
python3 -m scalefast              # 内置原生 vs 标量 oracle 自检 + 打印样例报表
python3 tools/run_tests.py        # 34 个 unittest（等价于 python3 -m unittest discover -s tests）
python3 tools/independently_check.py   # 两口混合样例：C++ == 标量 == NumPy 逐段对账
make test-cpp                     # 直接编译运行 cpp/test_core.cpp（3334 项检查）
make test-cpp-asan                # AddressSanitizer + UndefinedBehaviorSanitizer
make bench                        # 50M 验收基准（写 build/benchmark_result.json 用 --json）
make memory-probe                 # 50M 内存/分片对齐探针
make clean
```

测试覆盖（`tests/`）：

- `test_semantics.py`：手工真值——并列升序、带符号选择、跨标定边界（120 vs 10）、
  缺测端点/内部缺口/零哨兵、`pair` vs `complete`、全缺测与超窗、十进制/有符号整数
  边界精确一致、百万单位并列稳定性、两口混合独立对账、int16/32/64 一致、
  各类非法输入、bool 掩码、单段包装器次序一致。
- `test_equivalence.py`：48 组随机形状（含 12 组全 6 种 mode×policy 组合）×
  三实现签名比对；未标定空隙；线程数 1/4/0 次序不变；浮点十进制标定与整数定点等价。
- `test_shards.py`：单段/批量次序；9 种位置分片大小（含 chunk=1）与多种模式；
  5 种按段分片大小；分片边缘跨边界标定。
- `test_memory.py`：2M 规模下引擎跟踪峰值 < 160 MiB、分片调用不累积、进程 RSS 合理性。
- `cpp/test_core.cpp`：通过 C ABI 直接验证上述核心语义、参数校验、分片/报告子集、
  多线程与串行一致，并在 ASan+UBSan 下零报错。

---

## 5. 目录结构

```
repo/
├── cpp/
│   ├── scale_core.h          # 稳定 C ABI、结构与枚举
│   ├── scale_core.cpp        # 引擎：定点扫描、跨边界、缺测、并列、线程池、跟踪分配
│   └── test_core.cpp        # 直接 C ABI 测试（3334 checks）
├── scalefast/
│   ├── __init__.py          # 公共 API
│   ├── _native.py           # ctypes 绑定、库加载/自动构建、结果视图
│   ├── model.py             # Calibration/Segment/Report/Tie 与精确定点格式化
│   ├── api.py               # analyze_batch / analyze_segment
│   ├── shard.py             # 位置分片合并 + 按段分片
│   ├── reference.py          # 纯 Python 标量 oracle + NumPy 按窗口参照
│   ├── synth.py             # 50M 确定性工况生成（两口/8 段/3 套标定/缺测）
│   ├── __main__.py          # python3 -m scalefast 自检
│   └── native/              # 构建产物 libscalefast.dylib（.gitignore，自动生成）
├── tests/                   # unittest 套件（34 个测试方法，内含大量随机断言）
├── bench/
│   ├── benchmark.py         # 要求 4 的 50M×30×3 加速比门限 + 规模级对账 + 内存检查
│   ├── memory_probe.py      # 要求 5 的 50M 内存/分片对齐探针
│   └── literal_compare.py  # 与纯 Python 循环参照的对比
├── tools/
│   ├── build_native.py      # 零依赖构建（探测 -march=native，支持 --asan）
│   ├── run_tests.py         # 构建 + unittest 发现运行
│   └── independently_check.py# 复核员视角的逐段三实现对账表
├── scripts/verify.sh        # 全量一键验证
├── Makefile
└── README.md
```

## 6. 设计取舍与口径说明

- **窗口跨度定义为端点下标距离 W**（区间含 W+1 点）。这是多尺度滞后增量扫描的
  常用口径；若现场习惯「W 个采样点」，在 Python 侧把长度减 1 传入即可。
- 默认比较**最大带符号增量**（最急上升）；若「变化最急」指绝对幅度，用
  `mode="abs_max"`，组件在同一趟扫描里即可给出。
- 默认缺测策略 `pair` 只要求两端可观测（端点增量的定义使然），内部缺测通过
  `gap_count` 透明暴露；要求整段完整可改用 `missing="complete"`。两种口径都保证
  缺测不会被当成 0。
- 定点分辨率是精度/范围的显式取舍：默认 `decimals=6` 对工业标定（通常 3–6 位
  小数）足够，且保证 `gain_q * int32 raw` 与增量在 int64 内；需要更高分辨率可
  提高 `decimals`（上限 12）或直接用整数系数，越界会得到明确错误而非静默溢出。
- 组件不持有调用方输入数组的所有权；所有输入缓冲由 Python/NumPy 持有，C++ 只在
  调用期间读取，结果集句柄由 Python 上下文管理器释放。

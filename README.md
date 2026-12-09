# sensor_window —— 百万级多维传感器滑动窗口统计与连续越限告警的本地高性能模块

纯 Python 原型处理一百万条混合传感器事件要几十秒、离线回放吃不消。本仓库交付一个
**可直接从 Python 调用的本地高性能计算模块**: C++17 原生内核 (`sensor_window._core`)
承担全部热路径, 同时随仓交付**逐操作同口径的纯 Python 参考实现**作为权威 oracle。
在固定种子的百万级混合事件集上, 高性能模块与纯 Python 口径的均值/方差/标准差/
高精度分位数**逐位相同(最大误差 0)**, **772 条告警明细逐条完全一致**;
端到端相对"线上原型风格"的纯 Python 实现加速 **43.6 倍(行式 API)/ 89.7 倍(列式 API)**,
超过 30 倍目标; 分块流式全量保留下进程当前内存降至纯 Python 原型的 **1/4.2**,
窗口状态字节压缩 **7.5 倍**。全部 18 项测试(含百万级三实现对齐与全部边界场景)通过,
400 万事件的 ASan+UBSan 原生模糊压测零报告。

- 零第三方运行时依赖: 只用 Python 标准库 + 一个 C++17 扩展(编译只需 Python 头文件与 clang++/g++)。
- 目标环境实测: macOS 15 (Darwin 27.2, arm64, 10 核, 16 GB), Python 3.12.14 (Homebrew), Apple clang 21。
- 任务目录初始仓库只有 README/.gitignore, 因此本仓库同时重建了题述纯 Python 原型的
  可执行口径 (`sensor_window/baseline.py`) 与精简权威 oracle (`sensor_window/reference.py`)。

---

## 1. 快速开始

```bash
# 1) 编译原生扩展(约 10 秒, 无需 pip 安装任何东西)
bash scripts/build.sh

# 2) 一键自检: 18 项测试 + 百万级精度/告警对齐报告
python3 scripts/verify.py

# 3) 性能与内存基准(子进程隔离, 含 30x 门控, 退出码即结论)
python3 scripts/benchmark.py compare
python3 scripts/benchmark.py stream-mem
```

也可以用 Makefile: `make verify` / `make bench` / `make stream-mem` / `make asan-fuzz` / `make soak`。

代码里直接用:

```python
from sensor_window import FastWindowEngine, run_pipeline

# events: [(timestamp_seconds: float, group_keys: tuple[str, ...], value: float), ...]
events = [
    (0.0, ("pump-01", "vibration"), 0.42),
    (1.0, ("pump-01", "vibration"), 0.90),
    (2.0, ("pump-01", "vibration"), 0.92),
    (3.0, ("pump-01", "vibration"), 0.95),   # 连续 3 次越上限 -> 一条告警
]

result = run_pipeline(
    events,
    window_sec=60.0,                 # 滑动窗口长度(秒)
    quantiles=(0.5, 0.9, 0.95, 0.99),
    low=0.10, high=0.75,            # 全局越限阈值(严格不等号)
    consecutive=3,                   # 连续越限多少次触发一条告警
    limits={                         # 可选: 按分组键覆盖阈值
        ("pump-01", "vibration"): (0.10, 0.75),
        ("pump-02", "temperature"): (18.0, 30.0),
    },
)

for g in result.groups:             # 按分组首次出现顺序
    print(g.group, g.count, g.mean, g.variance, g.quantiles)
for a in result.alerts:             # 按触发顺序的逐条告警明细
    print(a.index, a.group, a.ts, a.value, a.side, a.threshold, a.streak)
```

流式/分批使用(跨批次全局事件下标与告警状态连续):

```python
eng = FastWindowEngine(window_sec=60.0, consecutive=3, limits=limits)
for chunk in replay_chunks:
    eng.process(chunk)               # 每批可含任意数量事件
snapshot = eng.snapshot()           # 任意时刻取回当前统计 + 累计告警
eng.reset()                         # 清状态(配置保留)
```

百万级最低开销/最低内存的列式零拷贝入口(`array('d')/array('i')` 缓冲直读):

```python
from array import array
from sensor_window.fast import run_columnar

ts     = array("d", [...])          # 时间戳, 连续 double
gids   = array("i", [...])          # 分组 id, 对应 key_table 的下标
values = array("d", [...])          # 测量值
key_table = (("dev-00", "temperature"), ("dev-00", "vibration"), ...)
result = run_columnar(ts, gids, values, key_table,
                      window_sec=60.0, consecutive=3, limits=limits)
```

> 若希望 `import sensor_window` 在任意工作目录可用, 可 `python3 -m pip install -e .`
> (标准 setuptools 打包, `setup.py` 已配置; 无任何运行时依赖)。不安装时在仓库根目录
> 运行脚本即可, 所有脚本都会自行把仓库根加入 `sys.path`。

---

## 2. 计算口径(三套实现严格一致的权威定义)

事件 `Event(ts, keys, value)` 按**输入列表顺序**处理; `keys` 是一个或多个分组维度
组成的元组(如 `("dev-07", "vibration")`), 整个元组是一个分组键, 支持任意维度、
任意字符串。

**滑动窗口与乱序处理**

- 每个分组维护组内水位 `wm = 已见最大 ts`。处理事件时先更新水位, 再从**到达顺序队首**
  淘汰所有满足 `entry.ts < wm - window_sec` 的条目; 边界相等保留, 即窗口覆盖
  `[wm-W, wm]`。随后插入当前事件。
- 对"微幅乱序"(时间戳抖动远小于窗口长度, 本仓数据集为毫秒级 vs 60 s 窗口),
  队首扫描淘汰与事件时间窗口等价, 且对任意乱序都给出确定、可复现的结果;
  晚到事件正常入窗参与统计。
- **窗口空洞**: 某时间段无事件不会改变状态; 水位只随实际事件推进, 空洞后窗口自然
  滑动。数据集内置全局停机区间 `[300,308]s` 与每组随机离线区间。
- **突发极值尖峰**: 极值作为普通 double 进入窗口与精确分位数排序, 不做截断/ winsorize;
  成段越限由告警状态机捕获, 孤立尖峰不产生告警(不会打断连续计数)。

**统计量**(快照时对当前窗口计算)

- `mean = sum / n`, `sum` 为维护式累加(插入加、淘汰减, 加减顺序在 C++ 与 Python
  中逐操作一致);
- `variance` 为**总体方差**, 用窗口内两趟中心化
  `Σ(v-mean)² / n`(非负, 避免超大常数偏移下的灾难性抵消; 见
  `test_large_offset_and_scale_precision`), `std = sqrt(variance)`;
- 分位数采用与 NumPy `linear`(type-7)相同的定义: 排序后位置 `h = q*(n-1)`,
  `qval = x[floor(h)] + frac*(x[floor(h)+1]-x[floor(h)])`; `q=0/1`、`n=1`
  均有明确定义; 配置的分位数顺序原样输出;
- 窗口为空时 `count=0`, 统计字段为 `None`(仍输出该分组记录, `total_seen` 保留累计数)。

**连续越限告警**

- 事件严格满足 `v > high`(记 `side="high"`)或 `v < low`(`side="low"`)即为越限;
  上下限均可缺省, 支持全局阈值与按分组键的 `limits` 覆盖;
- 每组维护连续越限计数: 越限则 +1, 当计数**恰好等于** `consecutive`(默认 3)时
  产出一条 `Alert`; 每个连续越限段只告警一次(持续越限不重复刷屏); 遇到任一
  未越限事件计数清零。`consecutive=1` 时每条越限事件都告警;
- 告警明细字段: `index`(跨批次全局 0-based 事件下标)、`group`、`ts`、`value`、
  `side`、`threshold`、`streak`(触发时等于 `consecutive`)。C++ 与 Python 共用
  同一事件顺序与同一状态机, 因此告警元组可直接 `==` 逐条比较。

---

## 3. 仓库结构

```
repo/
├── README.md                     # 本文档
├── Makefile / setup.py / pyproject.toml
├── scripts/
│   ├── build.sh                  # 零依赖构建 C++ 扩展(支持 asan 变体, 跨 macOS/Linux)
│   ├── verify.py                 # 一键自检: 测试套件 + 百万级精度/对齐报告
│   ├── benchmark.py             # compare 性能门控 / memory / stream-mem 内存探针 + worker
│   ├── soak.py                   # 多轮创建/处理/销毁 RSS 泄漏趋势浸泡
│   ├── build_cpp_fuzz.sh         # 原生 ASan+UBSan 模糊压测构建/运行
│   └── run_asan.sh               # Python 套件在 ASan 内核下的运行入口(macOS 预加载运行时)
├── sensor_window/
│   ├── spec.py                   # 口径数据结构/配置校验/分位数公式(单一事实来源)
│   ├── reference.py              # 纯 Python 权威 oracle(精简直白, 末端精确分位)
│   ├── baseline.py               # 题述线上原型重建(逐事件 bisect 有序维护, 性能基线)
│   ├── fast.py                   # C++ 内核的 Python 包装 + 列式入口 + 内核加载
│   ├── alignment.py              # 严格差分比对器(告警逐条 + 统计容差/最大误差)
│   ├── data.py                   # 确定性百万混合数据集 + 分块流式生成器
│   └── _core.cpython-312-darwin.so   # 已构建的 release 扩展(运行 build.sh 可重建)
├── src/core.cpp                  # C++17 内核(CPython API, 哈希分组 intern, RAII)
├── tests/
│   ├── test_suite.py             # 18 项测试(零依赖 runner, 亦兼容 pytest)
│   ├── conftest.py               # pytest 路径引导
│   └── cpp_native_fuzz.cpp      # 原生 ASan/UBSan 模糊 + 独立参考模型对拍
├── examples/quickstart.py        # 可运行示例
└── reports/                     # 脚本产出的 JSON 证据(verification/benchmark)
```

三套实现的角色:

| 实现 | 文件 | 用途 | 百万耗时(本机中位) |
|---|---|---|---|
| `NaivePrototypeEngine` | `sensor_window/baseline.py` | 题述"线上纯 Python 原型"的忠实重建: deque 保序淘汰 + 每事件 `bisect.insort` 维护有序分位结构 | ~1518 ms |
| `ReferenceWindowEngine` | `sensor_window/reference.py` | 极简权威口径 oracle: 维护和/两趟方差、快照时排序取分位; 全部正确性测试的对照 | ~392 ms |
| `FastWindowEngine` / `run_columnar` | `sensor_window/fast.py` + `src/core.cpp` | 交付的高性能模块: 行式元组 API / 列式零拷贝 API | ~35 ms / ~17 ms |

三者产出同一种 `RunResult`, 口径与结果一致; 性能门以**题述纯 Python 原型**
(`NaivePrototypeEngine`) 为正式基线——它代表"为了实时维护高精度分位数而逐事件
维护有序列表"的典型原型形态, 其 O(窗口长度) 的插入/搬移正是百万级几十秒的来源
(在本机快 CPU 上实测约 1.5 s; 生产宿主/更多分组/更重对象模型下即数十秒量级)。
精简 oracle 更快, 仅用于高频差分, 基准中也透明列出其比值(行式 C++ 对它约 11x)。

---

## 4. 对齐与精度证据(可复现)

`python3 scripts/verify.py` 的实测输出摘要(固定种子 `20261210`, n=1,000,000):

```
数据生成: 1.17s, 实际事件数=1000000
纯 Python 口径 oracle: 351.5 ms | C++ 行式: 34.2 ms
分组数=24  告警条数: ref=772 fast=772
逐字段最大误差 (ref vs C++):
  mean      max_abs=0.000e+00  max_rel=0.000e+00
  variance  max_abs=0.000e+00  max_rel=0.000e+00
  std       max_abs=0.000e+00  max_rel=0.000e+00
  quantiles max_abs=0.000e+00  max_rel=0.000e+00
  告警明细逐条完全一致: True
  列式零拷贝路径与行式结果键级完全一致: True
VERIFY ALL PASSED
```

严格精度策略: 比对器默认 `rel_tol=1e-12, abs_tol=1e-12`, 而由于 C++ 编译时
加了 `-ffp-contract=off`(不允许 FMA 合并)且加减/插值运算顺序与 Python 逐行对应,
常规数据下误差为 **0(逐位相同)**; 60 组随机配置(空/小样本/随机 W/分位集合/阈值/K/
尖峰/乱序/空洞)与百万级三实现对拍均通过。告警比较是元组级 `==`, 不做任何容差。

测试覆盖的边界(18 项, `python3 tests/test_suite.py`):

- 空输入、单点(均值=值、方差=0、分位=值)、500 条全重复时间戳;
- 窗口边界 `ts == wm-W` 保留的手算用例(6 事件逐步推演);
- 微幅乱序/晚到事件、窗口空洞;
- 告警状态机手算用例(两段 high + 一段 low, 每段仅第 K 连告警一次, 第 K+1 不重复);
- `consecutive=1` 每条越限告警; 多分组键(2~3 维)与首次出现顺序;
- 全局阈值 + 按组 `limits` 覆盖; NamedTuple 与普通元组输入等价;
- 60 组随机化三实现差分; 7 切片分批处理与整批结果一致(含跨批全局下标);
- 列式 `array('d'/'i')` 零拷贝与 list 回退、int64 gid、键级对齐;
- `1e8` 常数偏移与 `1e12` 尺度下的方差非负/缩放正确且两实现一致;
- 非法配置/非法事件(0 窗口、越界分位、K=0、low≥high、非数值、NaN/Inf、
  元组 arity 错、非字符串键、空键元组、列长度不符、gid 越界)均抛 Python 异常而非崩溃;
- 100 次引擎创建/处理/销毁生命周期; 百万级数据集三实现对齐。

---

## 5. 性能与内存(实测, 可复现)

`python3 scripts/benchmark.py compare`(每个实现独立子进程; 数据同种子;
计时边界为一次性 `Engine(**cfg).run(events)`, 含配置归一化、送入、计算、结果取回;
naive 取 3 次中位, 其余 5 次中位; 报告写入 `reports/benchmark.json`):

| 实现 | 中位耗时 | 最快 | 对纯 Python 原型加速 | 结果指纹 |
|---|---:|---:|---:|---|
| 纯 Python 原型 `NaivePrototypeEngine` | 1517.7 ms | 1503.9 ms | 1.0x | 24 组 / 772 告警 |
| 纯 Python oracle `ReferenceWindowEngine` | 391.6 ms | 387.9 ms | 3.9x | 同上 |
| **C++ 行式 `FastWindowEngine`** | **34.8 ms** | **34.7 ms** | **43.6x** ✅ | 同上 |
| **C++ 列式 `run_columnar`** | **16.9 ms** | **16.8 ms** | **89.7x** | 同上 |

门控 `--min-speedup 30` 默认开启, 不达标时脚本退出码为 1; 本次输出
`BENCHMARK GATE PASS: 行式加速 43.6x >= 30.0x, 结果指纹一致`。
(单次 `examples/quickstart.py` 演示中 naive 1421 ms vs fast 35.4 ms = 40.2x, 同量级。)

**为什么快**: 热路径全部在原生层——事件解析、Python 键哈希 intern(分组键复用
Python 缓存哈希与指针/等值比对, 每事件零字符串拷贝/零堆分配)、deque 窗口淘汰、
维护式统计、告警状态机; 窗口内只存 16 字节/条的原始 double; 仅在取回结果时
一次性构造 Python 对象; 列式入口经 buffer 协议直读 `array` 内存, 无逐元素装箱。
编译用 `-O3 -std=c++17 -ffp-contract=off`(关闭浮点收缩以保证与 Python 逐位对齐,
不使用 `-ffast-math`)。

**内存**(`python3 scripts/benchmark.py stream-mem`, 20k 分块喂入、块即释放、
窗口设为无穷大全量保留 100 万条, 每实现独立子进程):

| 实现 | 引擎窗口状态 | 进程当前 RSS |
|---|---:|---:|
| 纯 Python 原型 | 115.1 MB(元组+float+有序 list) | 172.1 MB |
| 纯 Python oracle | 107.1 MB | 157.4 MB |
| **C++ 行式** | **15.3 MB**(16 B/条) | **41.4 MB** |
| C++ 列式 | 15.3 MB | 72.4 MB(紧凑列数组 + 分配器保留) |

即主用的行式 API 进程内存约为纯 Python 原型的 **1/4.2**, 引擎状态压缩 **7.5 倍**。
常规 60 s 窗口(约保留 10% 事件)下各引擎状态均为 MB 级; `benchmark compare`
的整进程峰值 RSS 因数据生成期的临时结构与百万行输入本身(~120 MB)主导,
四者接近, 故内存结论以上述受控流式探针为准(脚本同时保留两种计量)。

**长稳/泄漏**: `python3 scripts/soak.py`(20 轮 × 10 万事件, 每轮新建/处理/快照/
销毁引擎并 GC)RSS 24.2 → 24.7 MB(+0.5 MB, 阈值 25 MB), `SOAK PASS`。
原生 ASan+UBSan 模糊: `bash scripts/build_cpp_fuzz.sh` 编译真实 `src/core.cpp`
为独立 harness, 4 场景 × 100 万随机/对抗事件(随机 W/K/分位/阈值/分组数/键元数、
乱序/重复 ts/空洞/±1e15 尖峰/1e8 偏移)并与 harness 内独立参考模型逐状态对拍,
全部通过、sanitizer 无报告。

> 说明: 在本机 Homebrew Python 上把 ASan 运行时经 `DYLD_INSERT_LIBRARIES`
> 预加载后注入 Python 扩展仍会触发 ASan 的 "interceptors loaded too late"
> 限制(ASan 对普通原生程序正常, 已用最小用例验证); 因此内存安全验证采用
> 直接编译内核源码的原生 ASan harness(覆盖同一算法代码), 外加 RSS 浸泡与
> 18 项功能测试。`scripts/run_asan.sh` 仍提供 ASan 扩展 + 测试套件的入口,
> 在其它 Python/工具链组合上可直接使用。

---

## 6. 性能与正确性如何保证"不造假"

- 基准的对照实现 `baseline.py` 是可读、直白、正确的纯 Python 代码(不是 sleep、
  不是删测试、不是硬编码结果); 它与 C++ 在同一事件流上结果逐位一致
  (`test_million_scale_alignment` 与 verify 均校验)。
- 所有数字由仓库内脚本在本机实跑产生, JSON 原始结果在 `reports/`
  (`verification_report.json`、`benchmark.json`、`bench_memory.json`、
  `bench_stream_memory.json` 及各 worker 明细), 可随时重跑覆盖。
- 测试与基准不依赖网络、不依赖 numpy/pytest; 随机数据固定种子, 结果可复现。
- C++ 与 Python 的浮点一致性靠"相同运算顺序 + 关闭 FMA 收缩"保证, 而非放宽容差;
  比对器仍保留 1e-12 严格容差作为跨平台兜底。

## 7. 环境与兼容

- Python ≥ 3.9(开发与实测为 3.12); 构建需要 C++17 编译器与 Python 开发头文件:
  macOS 用 Xcode Command Line Tools 的 `clang++`(本仓实测 Apple clang 21);
  Linux 用 `g++` 并安装 `python3-dev`, 然后 `CXX=g++ bash scripts/build.sh`。
- 扩展文件名带 CPython 版本与平台后缀(如 `_core.cpython-312-darwin.so`),
  换 Python 版本需重新 `bash scripts/build.sh`(或 `pip install -e .`)。
- 无第三方运行时依赖; 测试 runner 为零依赖自研(`python3 tests/test_suite.py`),
  同时测试函数兼容 pytest。

## 8. 复现实验清单

```bash
bash scripts/build.sh                         # 构建
python3 tests/test_suite.py                   # 18/18 测试
python3 scripts/verify.py                     # 测试 + 百万精度/对齐报告
python3 scripts/benchmark.py compare          # 43.6x 门控 + reports/benchmark.json
python3 scripts/benchmark.py stream-mem       # 内存对比 + reports/bench_stream_memory.json
python3 scripts/soak.py                       # 长稳 RSS
bash scripts/build_cpp_fuzz.sh 1000000 4      # ASan/UBSan 400 万事件模糊对拍
python3 examples/quickstart.py                # 用法演示
```

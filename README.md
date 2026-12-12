# chainopt · 焊接工序链最低成本比较工具

给定一张焊接工艺的工序链（每道工序有若干机台备选、每台机台的班次可用时段、
每段工序的时长与成本、相邻工序之间允许的衔接与最小冷却/转运间隔），对每一组
**交付时限**回答：在时限内能做完的工序链中，**最低总成本**是多少、对应哪一条
工序链。输入一次构建，之后可并发回答任意多组 `(起始时间, 交付时限)` 查询。

C++17 实现，无第三方依赖；Python 通过 ctypes 直接调用同一份 C ABI 共享库，
不复制一份算法。

## 30 秒上手

```sh
./build.sh                    # 编译并放到 python/chainopt/_lib/
PYTHONPATH=python python3 - <<'EOF'
from chainopt import ProblemBuilder, Option, Transition, Solver

b = ProblemBuilder()
# 三班倒：00:00-07:40 / 08:30-15:40 / 16:30-23:20，每天重复
m0 = b.add_machine(period=1440, intervals=[(0, 460), (510, 940), (990, 1400)])
m1 = b.add_machine(period=1440, intervals=[(0, 460), (510, 940), (990, 1400)])
# 每道工序：在 m0 上做 40 分钟花 160；在 m1 上做 30 分钟花 180
b.add_op([Option(m0, 40, 160), Option(m1, 30, 180)])
b.add_op([Option(m0, 35, 140), Option(m1, 25, 150)])
b.add_op([Option(m0, 50, 200), Option(m1, 45, 240)])

solver = Solver(b.to_bytes())
print(solver.query(start=0, deadline=200))
# QueryResult(ok, cost=500, finish=125, first=0, last=4)
print(solver.query_batch([0, 0, 600], [200, 300, 900]))   # 批量，结果顺序 = 输入顺序
# [QueryResult(ok, cost=500, finish=125, ...), 同左,
#  QueryResult(ok, cost=500, finish=725, ...)]   # 600 起会等到下一个班次
print(solver.explain(start=0, deadline=200))   # 一条最低成本工序链
# [0, 2, 4]
EOF
```

这里三道工序都选 `m1`（更便宜也更快：500 元、125 分钟完成）。起点 600 时 `m1` 在当前
班次里放不下，于是整体顺延到下一个班次，成本不变、完成时间变成 725——等待与跨班
就是这样参与比较的。

## 输入模型

### 机台可用时段

每台机台声明一个重复周期与若干半开窗口 `[start, end)`：

| `period` | `intervals` | 含义 |
| --- | --- | --- |
| `> 0` | 非空 | 每 `period` 分钟重复。窗口必须落在 `[0, period)` 内、互不重叠 |
| `> 0` | 空 | 永远不可用 |
| `0` | 空 | 永远可用 |
| `0` | 一个窗口 | 仅在绝对区间 `[a, b)` 内可用（不重复） |

一道工序的某个备选若时长超过该机台**任一**窗口长度，就永远排不进去，构建时即
判定为不可用。

### 工序与备选

每道工序至少一个备选 `Option(machine, duration, cost)`。同一道工序内机器可重复
出现（同机不同时长/成本）。备选在构建时按 `(machine, cost, duration, 原编号)`
稳定排序，**查询结果与排序无关、可稳定复现**。

### 相邻工序的衔接

默认（`transitions_explicit = False`）任意机台都能接任意机台，间隔为 0。
若用 `Transition(from_machine, to_machine, gap)` 显式列出，则**只允许列出的机台
对**，且上游结束到下游开始至少间隔 `gap` 分钟——这就是"换班当口要重新等预约"
"冷却/转运"，也是"依赖冲突"的表达方式（某个边界上没有任何合法机台对，
查询返回 `no_feasible_chain / dependency_conflict`）。

### 等待与跨班

等待是一等公民：工序在机台上只要求 *开始时间不早于上游结束 + 间隔*，若窗口已关
则自动等到下一个窗口。所以跨班次、跨休息、机台排队都会进入比较，不是被裁掉的
边角情况。

## 结果语义

每条查询返回一个 `QueryResult`：

| `status` | 含义 | `cost` / `finish` |
| --- | --- | --- |
| `ok` | 存在时限内可行的完整工序链 | 最低成本；对应的完成时间 |
| `empty_chain` | 工单没有工序（空链） | `0`；`finish = start` |
| `no_feasible_chain` | 对**任何**起始时间都无链（结构性冲突） | `-1` |
| `no_path_in_window` | 有链，但该起始/时限放不下 | `-1` |
| `resource_limit` | 精确解超出 DP 内存预算（明确报错，不猜） | `-1` |

`reason` 进一步区分 `dependency_conflict` / `no_usable_option` /
`start_constraint` / `deadline_constraint`，`conflict_op` 给出冲突发生的工序
下标。时限不足时 `best_finish` 给出"不考虑时限时最早能几点做完"，方便判断还差
多久。空工单、结构性冲突、时限不足三类结果**互不混淆**，批量结果与单条完全一致。

**等价选择排序稳定**：同一层内两条链若 `(完成时间, 成本)` 相同，保留全局备选
编号序列字典序最小者；最终答案按 `(成本, 完成时间, 该字典序)` 取最优。因此相同
输入永远得到同一条链，与线程数、查询次序、批量拆分无关。

## Python API

```python
from chainopt import (
    Machine, Option, Transition, ProblemBuilder, Solver,
    QueryResult, ChainOptError,
)

b = ProblemBuilder()
m = b.add_machine(period=1440, intervals=[(0, 460), (510, 940), (990, 1400)])
b.add_op([Option(m, 30, 120)])
blob = b.to_bytes()

solver = Solver(blob, threads=8, memory_budget=128 << 20)

r = solver.query(start=0, deadline=1000)          # QueryResult
rs, stats = solver.query_batch(starts, deadlines, stats=True)
chain = solver.explain(start=0, deadline=1000)    # list[int] 全局备选编号
```

- `Solver(blob, threads=0)`：`threads=0` 用全部逻辑核；引擎不可变，可多线程共享。
- `query_batch(starts, deadlines, stats=True)` 返回 `(results, BatchStats)`；
  `BatchStats` 含 `groups / layers / labels_kept / max_frontier / table_bytes`。
- `explain` 在无可行链时抛 `ChainOptError`；`resource_limit` 时亦然。
- 损坏/截断的 blob、负数时间、越界机台编号都会在构建或查询时明确报错。

### 批量与并发的复用

同一份输入回答多组时限时，引擎按 `start mod period`（日历周期的相位）分组：
同相位的查询共享一次动态规划，时限只影响最终前沿上的二分选择。因此"同一时限会
选中两条结果相同但次序不同的链""连着查几十种时限结果互相矛盾"这类问题不会出现：
**所有查询走同一份前沿、同一套 tie-break**。

## C++ API

`include/chainopt/chainopt.h` 是稳定的 C ABI（可直接从 C、Rust、Go 等调用）：

```c
co_options opt = { .threads = 8, .memory_budget = 128 << 20 };
char err[256];
co_handle *h = co_build(blob, blob_len, &opt, err, sizeof err);
co_query_batch(h, starts, deadlines, n,
               status, reason, cost, finish, first, last, conflict_op, stats);
co_free(h);
```

`co_explain` 按需重建一条链；`co_earliest_finish` / `co_min_cost` 给出与时限
无关的下界。`src/` 中的 `Engine` 是内部 C++ 接口，不作为稳定 API。

## 算法

逐道工序做标签（label）动态规划。一个标签记录某条部分链的 `(完成时间, 成本)`：

1. **状态**：第 `i` 层存所有 Pareto 最优的"做完前 `i` 道工序"的标签。
2. **支配剪枝**：若链 A 完成不晚于 B 且成本不高于 B，B 被丢弃。无显式衔接约束
   时，上一道用哪台机台不影响未来（任何机台都能接），所以**整层**做一次剪枝；
   有显式约束时按"当前所在机台"分组剪枝（间隔取决于机台对）。
3. **过渡**：每个备选只需扫描上一层中可衔接的标签，`nextStart` 在 `O(log)` 内
   算出"不早于上游结束、且落在某个可用窗口内"的最早开始时间；超过时限的候选直接
   丢弃（时限是单调的，故可安全剪掉）。
4. **确定性**：每层按父标签的字典序排名排序，标签下标即名次；等价链因此只保留
   字典序最小者。
5. **查询**：同相位的查询复用一次 DP，对最终前沿按完成时间二分，即得该时限下的
   最低成本；`explain` 沿 `parent` 回溯得到链。

复杂度约为 `O(工序数 × 机台数 × 每层前沿 × 每道备选)`，前沿由 Pareto 最优标签
数决定；在"每道工序各机台共用同一段时长"的常见工艺数据上前沿极小（通常 1–3），
300k 道工序的单次 DP 约 30 ms。

## 内存

- 输入、索引、每层前沿与可选的回溯历史都在构建时一次性分配。
- `memory_budget`（默认 128 MiB）按工作线程数切分；前沿或历史超限时返回
  `resource_limit`，**不会**返回一条可能非最优的链。
- 验收规模（300k 工序 × 2000 查询）端到端额外内存约 30 MB，远低于 192 MB。

## 目录结构

```
include/chainopt/chainopt.h   C ABI
src/blob.{h,cpp}              blob 编解码与校验
src/engine.{h,cpp}            标签 DP 引擎
src/chainopt.cpp              C ABI 实现
python/chainopt/              ctypes 绑定（_abi / _blob / Solver）
tests/                        差分测试、边界测试、并发测试、Python 参照实现
tools/workload.py             可复现验收工作负载
acceptance/                   基准、正确性验收、报告渲染
```

## 验收与复现

```sh
./build.sh                 # 编译共享库
./run_tests.sh             # C++ 原生 + Python 全部测试
bash acceptance/run.sh     # 300k × 2000 基准 + 正确性验收 + 生成 REPORT.md
```

验收负载刻意做成"等质量选择很多"：每道工序的三种机台备选来自两个班次相位与
两组费率，因此经常出现 `(时长, 成本)` 完全相同的备选——正是题目里"同一时限会
选中两种次序不同但结果本应一样的链"的场景。引擎对这些等价选择只保留全局编号
字典序最小的一条，所有查询共用同一套 tie-break，所以单查、批量、并发、更换线程数
的结果逐字段一致。

另外还做了两组"前沿必须真的铺开"的验证：

- **成本/时间权衡**场景（快机更贵、慢机更便宜）与 Python 参照逐字段比对，0 不一致；
- **Pareto 前沿压测**：2 万道工序、单层前沿最多 217 个标签（等质量场景只有 1 个），
  回溯出的工序链按 blob 独立重放，成本与完成时间 0 不一致。前沿超过内存预算时，
  重建会明确返回 `resource_limit`，不会给出一条无法回溯或可能次优的链。

本机（10 核 macOS）实测：端到端含 I/O **约 10 s**，比 Python 逐条参照快
**200× 以上**（门槛 12×）；独立干净进程中的额外内存 **约 91 MB**（上限
192 MB，含 16 MB 输入 blob 与解释器基线）；参照逐字段比对 **0 不一致**。
具体数字以 `acceptance/results/REPORT.md` 为准。

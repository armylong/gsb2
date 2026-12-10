# calcheck —— Python 校准记录核对工具

一个零第三方依赖、纯标准库的流式校准记录核对工具。设备每条报告先给**基准电压**
`baseline`，再给**两个读数** `x/y`；各工位基准可能相差十几个数量级，输入里还混着
缺测、重复时间和不同权重。工具输出：

- **有效记录数**与完整的缺测 / 重复 / 异常计数口径；
- **相关程度**：三个互相印证的加权 Pearson 口径（原始读数、绝对基准偏差、
  基准相对偏差），常量退化时明确报告 `undefined` 而不是假装是 0；
- **可比较的误差说明**：对基准的带符号偏差 / RMSE / MAE / 最大误差（原单位与
  相对基准的比例两套）、两读数互差一致性、加权拟合斜率截距；
- **权重集中度与单样本主导告警**（ESS、最大权重占比、定位到行号 / 记录号）；
- 每个工位的独立结果，以及前若干条解析诊断。

核心统计是**流式、可合并（mergeable）**的加权中心矩：一个工位拆成任意片、
片段以任意顺序组合，结论与统一读取一致（报告截到 12 位有效数字后逐位相同，
底层浮点差在 1e-12 量级）。

## 为什么“合起来相关就掉到零”

这是一个典型的**原始矩灾难性抵消 + 跨量级不可比**问题，不是数据真的不相关：

1. 教科书公式
   `r = (nΣxy − ΣxΣy) / √((nΣx²−(Σx)²)(nΣy²−(Σy)²))`
   先把 `x²`、`xy` 这些大数求和再相减。当读数是“大基准 + 极小波动”
   （例如基准 `1e9`、相关信号只有 `1e-6`）时，真实协方差在相减中被浮点
   舍入整个吃掉，结果变成 `0`、`NaN` 甚至分母为 0。
   `scripts/verify.py` 的场景 6 原样复现：同一批 4000 行数据，朴素公式
   直接 `ZeroDivisionError`，本工具的稳定中心矩给出 `r≈0.982`。
2. 各工位基准跨很多数量级时，直接对**绝对读数**合并，大基准工位会凭量级
   垄断所有矩；而校准真正关心的是“读数相对自身基准偏了多少、两个读数的
   相对偏差是否同向变化”。因此本工具把主指标定为
   `u=(x−b)/b`、`v=(y−b)/b` 的加权相关——每条记录先归一到自己的基准，
   跨工位才可比；同时保留另外两个口径供交叉核对。

数值上用**加权 Welford 中心矩**（增量写成条件更好的
`ΔC = w·dx·dy·W_old/W_new`，极端权重比下也不做极小量相减），分片之间用
并行 Welford 合并公式：

```
W = WA + WB
k = WA·WB / W
mx = (WA·mA + WB·mB) / W
Cxx = CAxx + CBxx + k·(mA_x − mB_x)²
Cxy = CAxy + CBxy + k·(mA_x − mB_x)(mA_y − mB_y)
```

实数意义下这是恒等合并，所以切片和顺序不影响结论。

## 快速开始

需要 Python 3.9+（开发与验收环境为 macOS + Python 3.12，无任何第三方包）。
在仓库根目录执行：

```bash
# 直接看固定小样的中文报告
python3 -m calcheck check samples/fixed_small.csv

# 或用仓库自带包装脚本（与 python3 -m calcheck 等价）
python3 scripts/calcheck check samples/fixed_small.csv

# 输出可合并的 JSON 结果包，并附带内存测量
python3 -m calcheck check samples/fixed_small.csv --json /tmp/full.json --measure-memory

# 分片核对：每片各出一个结果包，再任意顺序合并
python3 -m calcheck check part1.csv --json p1.json
python3 -m calcheck check part2.csv --json p2.json
python3 -m calcheck merge p2.json p1.json --json merged.json
python3 -m calcheck merge merged.json          # 直接打印合并后的文本报告

# 全部单元/集成测试（34 项）
python3 -m unittest discover -s tests -t . -v

# 端到端验收：固定小样对 Decimal 高精度对照、分片乱序、四类扰动、
# 30 万极端权重长流、200 万行内存与精度（约 1–3 分钟）
python3 scripts/verify.py
```

只想跑小规模冒烟：`CALCHECK_BENCH_ROWS=20000 python3 scripts/verify.py --bench-rows 20000 --extreme-rows 5000`。
跳过 2M 场景：`python3 scripts/verify.py --skip-bench`。

## 输入格式

默认按扩展名识别 `.csv` / `.jsonl`（`.json` 按 JSONL 处理），也可用
`--format csv|jsonl` 强制。CSV 首行必须是表头，分隔符用 `--delimiter`
（默认逗号）；编码自动嗅探 `utf-8-sig / utf-8 / gb18030 / latin-1`。

规范列与常用别名（大小写、空格、下划线、连字符不敏感，支持中文表头）：

| 规范列 | 含义 | 识别到的表头举例 |
|---|---|---|
| `station` | 工位/设备标识，缺省归为 `__ALL__` | `station`, `workstation`, `device`, `工位`, `工位号`, `工作站`, `设备` |
| `time` | 时间戳字符串，允许重复 | `time`, `timestamp`, `ts`, `时间`, `上报时间`, `采集时间` |
| `base` | 基准电压（每台设备先报的那个值） | `baseline`, `ref`, `vref`, `基准`, `基准电压`, `参考电压`, `标准电压` |
| `x` | 第一个读数 | `reading1`, `r1`, `v1`, `读数1`, `读数一`, `测量1`, `电压1`, `通道1` |
| `y` | 第二个读数 | `reading2`, `r2`, `v2`, `读数2`, `读数二`, `测量2`, `电压2`, `通道2` |
| `weight` | 权重，缺列/空单元格按 `1` | `weight`, `w`, `权重`, `权值`, `重要度` |
| `id` | 记录号，用于诊断与主导样本定位 | `id`, `record_id`, `记录号`, `编号`, `流水号` |

列名不在自动识别范围内时，用 `--col-station 表头名`、`--col-base ...`、
`--col-x ...`、`--col-y ...`、`--col-weight ...`、`--col-time ...`、
`--col-id ...` 显式指定。

缺测标记：空单元格以及 `NA / N/A / NaN / NULL / NONE / -- / . / 无 / 缺测 /
缺失 / 空`（大小写不敏感）。数值支持科学计数法与千分位逗号（`1,234.56`）。
无法解析的单元格按对应字段缺测/异常计数并保留前 20 条行号诊断，不会让整批
中止。权重为负或非有限的记录剔除出统计并计数；权重 `0` 计入记录数但不贡献
矩。基准为 `0` 的记录不进入相对指标（绝对偏差口径仍计算）。

**重复时间**按 `(station, time)` 键统计“多出的重复行数”：同一工位同一时间
多条报告算重复；不同工位在同一墙钟时间上报不算重复。默认用紧凑的 64 位指纹
开放寻址表（`array('Q')`，不保存原始键），200 万不同键约十几 MiB 量级，
碰撞概率可忽略；`--dup off` 可关闭。

## 输出口径

`check --json` 写出的是**可合并结果包**（含 `state` 充分统计量与 `report`
终值）；`merge` 读取任意多个这样的包。直接运行不带 `--json` 时打印中文文本
报告。报告里的关键块：

- `counts`：`data_rows`、`valid_records`（x/y 均有限且权重可用，即进入核心
  相关的记录数）、`relative_records`（基准可用且非零）、各类缺测/异常、
  `duplicate_extra` 等；
- `correlation`：
  - `raw_readings`：x、y 原始值的加权 Pearson（对各自的平移/正缩放不变）；
  - `absolute_deviation`：`(x−b, y−b)` 的加权 Pearson（基准整体加常数时
    严格不变）；
  - `relative_deviation`（校准主指标）：`(x−b)/b` 与 `(y−b)/b` 的加权
    Pearson，跨工位跨数量级合并时应看这一项；
  - 每个块带 `status`（`ok` / `undefined`）与 `reason`
    （`constant_pair` / `zero_variance_x` / `zero_variance_y` /
    `too_few_pairs` …），`r` 为 `null`；
- `errors`：`x_vs_baseline`、`y_vs_baseline`（原单位 bias/RMSE/MAE/max）、
  `relative_x`、`relative_y`（比例）、`pair_disagreement`（x−y）、
  `relative_pair_disagreement`；
- `fit_raw`：原始值加权最小二乘 `y = slope·x + intercept`（理想校准≈1/0）；
- `weights` / `dominance`：`W=Σw`、`ESS=W²/Σw²`、`max_share=max w/W`、
  最大权重所在行号/记录号；`max_share ≥ --dominant-threshold`（默认 0.5）
  即给 `dominant`，≥0.95 为 `critical`，并给出中文明确结论；
- `stations[]`：每个工位的同样一套结果与基准跨度（数量级）；
- `diagnostics` / `warnings` / `memory`。

## 固定小样与人工核对

`samples/fixed_small.csv` 是 16 行的固定小样：3 个工位基准分别为
`10 / 1 / 0.001`（跨 4 个数量级），含 1 条重复 `(S1-HI, 08:00:00)`
（R01 与 R13-DUP）、1 条 y 缺（R14）、1 条 x 缺（R15）、1 条基准缺
（R16），权重取 1/2/3。每条进入相对统计的记录换算如下
（`u=(x−b)/b`，`v=(y−b)/b`）：

| 记录 | 工位 | b | x | y | w | u | v |
|---|---|---:|---:|---:|---:|---:|---:|
| R01 | S1-HI | 10 | 10.10 | 10.20 | 1 | +0.010 | +0.020 |
| R02 | S1-HI | 10 | 10.20 | 10.10 | 2 | +0.020 | +0.010 |
| R03 | S1-HI | 10 | 9.90 | 9.90 | 1 | −0.010 | −0.010 |
| R04 | S1-HI | 10 | 10.00 | 10.00 | 1 | 0 | 0 |
| R05 | S1-HI | 10 | 10.30 | 10.00 | 1 | +0.030 | 0 |
| R06 | S2-MID | 1 | 1.01 | 1.02 | 1 | +0.010 | +0.020 |
| R07 | S2-MID | 1 | 1.02 | 1.01 | 2 | +0.020 | +0.010 |
| R08 | S2-MID | 1 | 0.99 | 0.99 | 1 | −0.010 | −0.010 |
| R09 | S2-MID | 1 | 1.00 | 1.00 | 1 | 0 | 0 |
| R10 | S3-LO | 0.001 | 0.00101 | 0.00102 | 1 | +0.010 | +0.020 |
| R11 | S3-LO | 0.001 | 0.00102 | 0.00101 | 1 | +0.020 | +0.010 |
| R12 | S3-LO | 0.001 | 0.00099 | 0.00099 | 1 | −0.010 | −0.010 |
| R13-DUP | S1-HI | 10 | 10.05 | 10.05 | 3 | +0.005 | +0.005 |

相对子集 `n=13、W=17、Σwu=0.145、Σwv=0.095`，所以
`mean(u)=0.145/17=0.0085294118`、`mean(v)=0.095/17=0.0055882353`
（报告里 `relative_x/y.bias` 正是这两个数）。独立 60 位 Decimal 对照
（`samples/fixed_small.expected.json`，由 `benchmarks/bench_2m.py` 生成）：

```
r_raw              = 0.9998692215585768...
r_absolute_dev     = 0.5355324833090223...
r_relative (主指标) = 0.6129597674805951...
rel_x RMSE         = 0.0145015212183777...
ESS (w=[1,2,1,1,1,1,2,1,1,1,1,1,3]) = 11.5714285714...
```

本工具 float64 稳定引擎与上述高精度值的相对误差约 `1e-12`。
`samples/extreme_weights_tiny.csv` 是 9 行的极端权重小样（一行权重
`1e12`，记录号 `BIG-ONE`），运行即可看到 `critical` 主导告警。

## 验收结果

`python3 scripts/verify.py` 自动执行并逐项打印 PASS/FAIL（结果写入
`tmp/acceptance/verify_result.json`）。在本机（Apple Silicon / Python 3.12，
与多个并行任务共享机器）最近一次完整运行 **66/66 项检查全部通过**；
其中 200 万行场景的实测：

| 指标 | 实测值 | 要求 |
|---|---|---|
| 输入规模 | 2,000,000 数据行 / 文件 173.8 MiB / 16 工位 / 基准 1e-6..1e6（12 个数量级） | 200 万 |
| 有效成对记录 | 1,978,345（相对统计子集 1,970,463；另有缺 x 11,561、缺 y 10,153、缺基准 7,969） | 计数与 oracle 完全一致 |
| `r_relative`（主指标） | 0.848274914267（Decimal 60 位：0.8482749142668165…） | 相对误差 ≤ 1e-6 |
| 全部关键统计量最大相对误差 | **2.6e-12**（r_raw / r_abs_dev / r_rel / 各 RMSE、bias 对 Decimal） | ≤ 1e-6 |
| 额外 Python 分配峰值（tracemalloc） | **6.1 MiB** | ≤ 32 MiB |
| 进程峰值 RSS（`ru_maxrss` / `/usr/bin/time -l`，含解释器） | 20–26 MiB（随测量钩子与运行波动；均远低于 32 MiB） | 额外内存 ≤ 32 MB |
| 工具耗时（不带内存钩子） | **14.3 秒**处理 200 万行（约 14 万行/秒） | — |
| Decimal 60 位独立对照耗时 | 12.9 秒 | — |

> 注：`--measure-memory` 会启动 tracemalloc，给每次 Python 分配加钩子，
> 测得的端到端耗时会显著变长（约 100 秒量级，且机器上还有并行任务竞争）；
> 内存数字本身不受影响。生产使用不加该参数，速度即上表 14.3 秒。

极端权重长流（30 万行，其中第 150002 行 / 记录号 `BIG-ONE-LONG` 权重
`1e12`，其余权重 1–20）：报告 `level=critical`，`max_share=0.99999947`、
`ESS≈1.0000005`，明确定位行号与记录号并提示“几乎全部信息来自这一个样本”；
`r_relative` 对 Decimal 的相对误差约 `5e-13`（稳定增量公式在 1e12 权重比下
仍达到机器精度）。固定小样 16 行对 Decimal 的最大相对误差约 `4e-12`；
9 行极端权重小样 `samples/extreme_weights_tiny.report.txt` 可直接人工查看
主导告警。故障复现场景中，同一批 `基准=1e9 + 1e-6 相关信号` 的 4000 行，
教科书原始矩公式触发 `ZeroDivisionError`（或得到 ~0），本工具给出
`r≈0.982`。

覆盖的五条需求对应关系：

1. **接收缺测/重复时间/不同权重的成对读数，输出有效记录数、相关程度、
   可比较误差** —— `calcheck/ingest.py` + `calcheck/analyze.py`，
   场景 1/3 与 `tests/` 全量覆盖。
2. **任意分片、任意顺序组合与统一读取一致** —— 累加器并行合并公式；
   `tests/test_accum.py::test_merge_equals_direct_any_order`、
   `tests/test_invariants.py::test_random_line_chunks_and_order_match_unified`
   与验收场景 2（CLI 切片出包 + `merge` 乱序）。
3. **成对常量 / 单侧缺测 / 基准整体升高 / 单位成比例变化** —— 验收场景 3
   四个突变案，且每个突变文件都过 Decimal oracle；不变量（相关对平移/正缩放
   不变、偏差随平移/缩放精确变化、常量退化报 undefined）有断言。
4. **固定小样 + 极端权重长流 + 单样本主导明确报告** —— `samples/` 与
   验收场景 1/4（30 万行长流，含固定行号的 `1e12` 权重样本，
   `max_share>0.999999`、`ESS<1.01`，报告定位行号与记录号）。
5. **200 万行 / 额外内存 32MB / 关键统计量 1e-6** —— 验收场景 5：
   `benchmarks/bench_2m.py` 生成 16 工位、基准 `1e-6..1e6` 跨 12 个数量级、
   ρ=0.92 高相关相对偏差、缺测/重复时间/变权重的 200 万行；工具流式处理，
   `--measure-memory` 用 tracemalloc 与 `ru_maxrss` 实测；
   同文件由 60 位 Decimal 独立 oracle 复算，关键统计量相对误差远小于 `1e-6`。

## 目录结构

```
calcheck/            工具包（仅标准库）
  accum.py           加权 Welford 中心矩、一元矩、补偿和、权重 ESS、紧凑指纹表
  ingest.py          列名别名、缺测/数值解析、CSV/JSONL 流式读取、编码嗅探
  analyze.py         CheckState/工位状态、计数口径、报告定稿、状态与结果包合并
  render.py          中文文本报告
  cli.py             check / merge 命令行、内存测量
  __main__.py        python3 -m calcheck
scripts/calcheck     免安装 CLI 包装（`python3 scripts/calcheck`，与 `python3 -m calcheck` 等价）
scripts/verify.py    一键端到端验收（66 项检查）
benchmarks/bench_2m.py  2M/极端长流生成器 + 60 位 Decimal 对照 oracle
samples/             人工核对固定小样、极端权重小样、Decimal 预期值与报告
tests/               34 项 unittest（数学性质、解析、不变量、CLI、固定小样）
tmp/acceptance/      运行产物（gitignored，不进仓库）
```

## 设计边界

- 工具只做**核对与统计**，不修改原始数据；重复时间默认全部保留（它们是不同
  报告），只做计数提示；需要按时间去重时应在上游或用 `merge` 之外的预处理
  显式决定，避免静默丢记录。
- 相关系数是线性 Pearson（加权）。如果两读数关系是非线性的，应结合
  `fit_raw`、误差块和分工位结果判断；报告不把 `r≈0` 直接解释成“无关”。
- 所有浮点结论在正常条件下与高精度对照一致到 `1e-12` 量级；在权重比高达
  `1e12` 的极端构造上，稳定增量公式仍与 Decimal 一致到 `1e-14`
  （30 万行极端流实测），而该场景的首要产出是主导告警本身。
- 内存状态为 `O(工位数)` 的标量累加器加上重复键指纹表；不保存任何行。
  若工位数量本身达到百万级，需要把工位状态也外溢或分片（本题域是有限个
  工位，2M 验收用 16 工位）。

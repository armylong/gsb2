# 防振包装跌落试验复核 (rdreview)

一次复核，用于回答"两种防振包装哪一款更能减少返检"。原先的分析把同一盒子在两个面
上摔的几遍**当成了相互独立的良品**，从而高估了样本量。本工具把重复试验折算回箱，
并让**生产批**成为推断单位，从而把"同一盒的几次"和"同一生产批上的共同变化"都算进去。

只用标准库（Python 3.10+），无第三方依赖。

## 一、模型：为什么这样算

### 1. 一条记录 = 一次跌落试验

| 字段 | 含义 |
| --- | --- |
| `batch` | 生产批号 |
| `box` | 箱号（在本批内唯一） |
| `face` | 试验面（底面/顶面/侧面/棱…） |
| `packaging` | 实际包装（`A` / `B`） |
| `reinspected` | 这次试验后该面是否返检 |

### 2. 箱是分析单位，面是重复的粒度

同一箱在同一面上的多次试验**合并为一个面结果**：只要有一次返检，该面就算损坏。
一箱的严重度是

```
severity(box) = 损坏面数 / 实际试验过的面数
```

因此"同一盒正反两面各摔几遍"只会得到一箱的一条严重度，不会被算成多只良品；
某一面集中损坏时，重复该面也不会把它的权重稀释掉。另给出一个更保守的终点
`any = 该箱是否任一返检`，用于敏感性对照。

### 3. 生产批是推断单位

对同时做过两种包装的生产批 `j`，计算批内差值

```
D_j = mean severity(A, 批 j) - mean severity(B, 批 j)
```

目标总体是**所有配对生产批上 D_j 的无加权均值**。区间为

```
D_bar ± t_{k-1, 0.975} · sqrt( s² / k )
```

`k` 是配对批数，`s²` 是 `D_j` 的无偏样本方差。批间共同变化因此进入 `s²`：
若某生产批整体偏坏，它只轻微移动该批的 `D_j`，却会**加宽**批间方差，
不会被更多箱数平均掉。置信水平随 `k` 增大而收紧（df = k−1），批少时区间足够宽。

### 4. 何时才给出"有数据支持"的结论

每个终点都会给出 `status`：

| status | 含义 |
| --- | --- |
| `supported` | ≥2 个配对生产批，批间总体差值可估，给出 95% 区间 |
| `descriptive` | 只有 1 个配对批（或该批两侧箱数不足）：只有批内区间，不能外推到批总体 |
| `insufficient` | 没有配对批，或配对批内一侧不足 2 箱：不给区间 |
| `single_arm` | 该生产批只做过一款包装：只进入单臂描述，不参与差值 |
| `not_estimable` | 该批一侧完全没有数据 |

`targets` 字段会逐终点写明"目标总体是否有数据支持"。只做过一款包装的生产批会列入
`single_arm_batches`（同时汇总在 `excluded_batches`），并在 `arm_rates_descriptive`
中单独给出单臂均值，而不是被悄悄丢掉。

## 二、快速开始

```bash
# 复核（可一次给多个 CSV，任意切分；结果与切法无关）
python3 -m rdreview review records.csv --output report.json

# 附带可重现的覆盖模拟摘要
python3 -m rdreview review records.csv --attach-simulation

# 单独跑模拟
python3 -m rdreview simulate --replicates 400 --seed 20261212 --output simulation.json
```

自定义列名与包装别名（例如甲/乙、新版/旧版）：

```bash
python3 -m rdreview review data.csv \
  --column batch=生产批号 --column box=箱号 --column face=试验面 \
  --column packaging=包装 --column reinspected=返检 \
  --arm-alias 甲=A --arm-alias 乙=B \
  --output report.json
```

`--manifest` 可接受 `{"files":[{"path":"a.csv"}, ...]}` 形式的批次清单；
清单里的相对路径按清单文件所在目录解析。

## 三、输出

`report.json` 结构（节选）：

```json
{
  "method": {"analysis_unit": "box", "inference_unit": "production batch", "...": "..."},
  "ingestion": {"records": 500000, "boxes": 86131, "batches": 3887, "...": "..."},
  "targets": {
    "severity": {"status": "supported", "supported_target": "paired production batches", "n_units": 3291}
  },
  "endpoints": {
    "severity": {
      "estimate_a_minus_b": 0.06996,
      "se": 0.00121,
      "df": 3290,
      "ci95_low": 0.06759,
      "ci95_high": 0.07232,
      "status": "supported",
      "batches": [{"batch": "PB00001", "mean_a": 0.18, "mean_b": 0.11, "...": "..."}],
      "influence": [
        {"batch": "PB02404", "contrast_a_minus_b": 0.3125,
         "estimate_without_batch": 0.0699, "shift_if_removed": -0.0001,
         "studentized_residual": 3.1, "flagged_outlier": false}
      ],
      "sensitivity_excluding_flagged": {"estimate_a_minus_b": 0.0703, "ci95_low": 0.0681, "ci95_high": 0.0725},
      "flagged_batches": [],
      "single_arm_batches": ["PB00002", "..."],
      "excluded_batches": ["PB00002", "..."],
      "arm_rates_descriptive": {"A": 0.1734, "B": 0.1041}
    }
  },
  "simulation": {"seed": 20261212, "acceptance_band": [0.92, 0.98], "scenarios": ["..."]}
}
```

`influence` 按"剔除后估计移动多少"排序，`shift_if_removed` 越大越能看出离群生产批
的影响；`sensitivity_excluding_flagged` 给出剔除全部被标记离群批后的估计和区间。
离群批因此是**显示出来**的，而不是被平均隐藏。头部估计始终使用全部配对批，
被标记的批次只影响 `flagged_batches` 与敏感性对照。

离群筛查用 Bonferroni 校正的 t 阈值（族错误率≈α），因此在"两包装相同"的数据上
平均每 10 次复核大约才有 1 次产生标记；离群批的真实影响仍由 `influence` 的
`shift_if_removed` 直接给出，不依赖是否越过筛查阈值。

## 四、可复现的模拟摘要

`python3 -m rdreview simulate` 用固定种子模拟本问题真实的数据形状：

- 共享的生产批水平（批间共同变化）；
- 每箱的损坏倾向；
- 多个面 + 同面重复 + 疑似坏箱提前停止；
- 少数箱的损坏集中在某一个面（`one-face-concentration-null`）。

每个"两包装确实相同"的场景验证标称 95% 区间的经验覆盖率，验收带 92%–98%。
摘要会写明种子、每场景重复次数和复现命令，因此"本次区间是否可信"可用同一命令复算。

参考结果（`--replicates 1000 --seed 20261212`）：

| 场景 | 覆盖率 | 平均区间宽度 | 是否在验收带 |
| --- | --- | --- | --- |
| baseline-null | 96.6% | 0.213 | 是 |
| batch-common-variation-null | 96.0% | 0.262 | 是 |
| one-face-concentration-null | 94.9% | 0.206 | 是 |
| small-k-null（k=6） | 94.8% | 0.672 | 是 |
| single-arm-batches-null | 94.8% | 0.284 | 是 |
| known-effect-power（功效对照） | — | — | 拒绝零假设 28% |

两个关键性质可直接复算：

- **重复试验不改变结论**：同一批数据把每条记录再复制 5 遍，估计与区间逐位相同
  （重复在面内合并，不进入方差）。
- **单面集中损坏不被稀释**：`one-face-concentration-null` 中 25% 的箱损坏集中在
  单个面，且该面被反复试验；覆盖率仍在验收带内。

## 五、稳定性与可复现性

- **精确算术**：所有批内求和与方差用 `fractions.Fraction`，与输入顺序、文件切分、
  箱号/批号取值无关，只受最后一步浮点开方影响。
- **外部归并**：记录以 `(batch, box, face)` 为键流式写入临时 SQLite（`WITHOUT ROWID`），
  面结果用 `MAX`（逻辑或）合并、记录数相加；内存只与批数和 SQLite 缓存有关。
  同一箱被标成两种包装会直接报错，不会静默选一个。
- **`tools/invariance_check.py`** 可以自动比较"原样/文件逆序/分 N 段两种顺序/箱批重命名"
  四种读法的结果：

  ```bash
  python3 tools/invariance_check.py records.csv --json
  ```

## 六、内存与性能

`tools/memory_bench.py` 在子进程里跑与 CLI 相同的完整链路（入库 → 估计 → 报告 → 流式写 JSON），
报告子进程的 `ru_maxrss`（已处理 macOS 的字节 / Linux 的 KiB 差异），并按 192 MB 预算给出
`within_budget`。

本机实测（500,000 条记录）：

| 数据形状 | 峰值 RSS | 报告大小 | 是否在 192 MB 内 |
| --- | --- | --- | --- |
| 常规（约 3.9 千批 / 8.6 万箱） | **41 MB** | 4.2 MB | 是 |
| 批数偏多（约 2.8 万批 / 16.7 万箱） | **107 MB** | 30 MB | 是 |
| 批数极端（约 8.3 万批，默认逐批明细） | 236 MB | 82 MB | 否，用 `--brief` |
| 批数极端（约 8.3 万批，`--brief`） | **144 MB** | 0.1 MB | 是 |

峰值与**记录条数基本无关**（SQLite 外部归并，见下），主要随“生产批数 × 是否输出逐批明细”增长。
因此：

- 常规复核直接跑，500k 记录约 40 MB；
- 生产批数以万计时，加 `--brief`：估计与区间逐位相同，只是不内嵌逐批列表
  （`batches`、`paired_batch_intervals` 为空，仍保留前 200 条影响度表和全部被标记批）；
- 仍需要逐批明细且批数极大时，用 `--output` 流式写出，内存只需容纳一个顶级小节。

复算命令：

```bash
python3 -m tools.memory_bench --records 500000 --budget-mb 192
python3 tools/gen_records.py /tmp/records.csv --records 500000
```

## 七、测试

```bash
python3 -m unittest discover -s tests -t . -v
```

覆盖：t 分位数、重复试验折叠、箱/批/面单位、顺序与切分不变性、单臂批与
不足两批的处理、零方差护栏、离群批可见性、报告结构与模拟摘要。

## 八、目录

```
rdreview/
  records.py     # 流式读入 + 按箱折叠 + SQLite 外部归并
  estimator.py   # 批级对比、t 区间、影响诊断、支持度判定
  tdist.py       # Student-t 分布（无第三方依赖）
  simulation.py  # 可重现的覆盖模拟
  report.py      # JSON 报告与中文摘要
  __main__.py    # 命令行
tools/
  gen_records.py     # 生成 50 万级测试记录
  memory_bench.py    # 192 MB 预算下的峰值内存基准
  invariance_check.py# 顺序/切分/标签不变性检查
tests/             # unittest 测试
```

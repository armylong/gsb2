# 检验报告复核工具（inspection_review）

本地、零依赖（仅 Python 标准库）的标定/检验报告复核工具。它回答一个很具体的问题：
**这份报告的“合格率”和“偏差”，究竟是真实偏差，还是汇总口径造成的假象？**

原始事故有两个特征：

1. 仪器分批标定，合并时被“按批取平均”。批样本量极不均衡时，一个只有 6 条读数的小批，
   在批平均里和 900 条读数的大批分量完全相同，于是小批把整份报告的结论带偏。
2. 同一组数据换成另一计量单位后（例如 kPa → MPa、% → ppm、degC → degF），
   数字完全相同，结论却从合格变成不合格。

本工具的核心保证是：**切分/合并方式不改变结论，单位不改变结论。**

---

## 快速开始

```bash
# 查看内置示例报告（固定数据，可重复）
python3 -m inspection_review demo > demo.json
python3 -m inspection_review review demo.json
python3 -m inspection_review review demo.json --format json

# 用固定输入复算 200 万条读数，并检查内存与单位对照
python3 -m inspection_review selfcheck --readings 2000000

# 运行测试
python3 -m unittest discover -s tests -v
```

要求 Python 3.8+（已在 3.12 上验证），无第三方依赖。

---

## 输入格式

两种导入方式，结论完全一致：

### 逐条记录

```json
{
  "report": {
    "unit": "kPa",
    "reference": 100.0,
    "tolerance": 0.05
  },
  "records": [
    {"kind": "record", "station": "P01", "value": 100.02},
    {"kind": "record", "station": "P01", "value": 99.98},
    {"kind": "record", "station": "P02", "unit": "Pa", "value": 100010.0}
  ]
}
```

### 按批导入

```json
{
  "report": {"unit": "kPa", "reference": 100.0, "tolerance": 0.05},
  "batches": [
    {"kind": "batch", "station": "P01", "n": 900, "mean": 100.021, "variance": 6.4e-5},
    {"kind": "batch", "station": "P01", "n": 6,   "mean": 100.003, "variance": 5.7e-5, "min": 99.99, "max": 100.02},
    {"kind": "batch", "station": "P02", "n": 500, "mean": 100.004}
  ]
}
```

批行也可以写成 `m2`（偏差平方和）、`sd`（标准差）或 `sum`（总和）代替
`variance`/`mean`；缺少方差信息的批会被**照常导入**，报告会说明能判定到哪一步（见下）。

其它受支持的变体：

| 形式 | 说明 |
| --- | --- |
| `records` / `batches` / `rows` / `data` | 同一个顶层对象里可以同时出现，按顺序连接 |
| JSON Lines（`.jsonl`） | 每行一个对象；`review --stream` 可强制流式读取 |
| `report` / `meta` / `metadata` / `报告` | 元数据信封：`unit`、`tolerance`、`reference`、`tolerance_unit`、`reference_unit` |
| `station` / `工位` / `site` / `channel` | 工位名（缺省归入全局） |
| `kind` / `type` | 显式标记 `record` 与 `batch`；缺省按字段推断 |
| `stations: {name: {...}}` | 一个批行内按工位拆分汇总，递归展开 |

单位名称大小写不敏感，中英文别名均可（`kPa`、`kpa`、`degC`、`°F`、`percent`、`%`、
`ppm`、`ppb`、`kPa`/`Pa`/`bar`/`psi`、`mm`/`um`/`nm`、`V`/`mV`/`uV`/`nV`、`s`/`ms` 等）。

---

## 命令行

```
python3 -m inspection_review review [路径|-] [选项]
    --format text|json        输出格式（默认 text）
    --confidence 0.95         区间置信水平
    --tolerance 数值          覆盖报告容差（配 --tolerance-unit）
    --tolerance-unit 单位
    --reference 数值          覆盖标称值（配 --reference-unit）
    --reference-unit 单位
    --unit 单位               输出展示单位（数据自动换算）
    --stream                  强制按 JSON Lines 流式读取

python3 -m inspection_review demo [--out 文件]
python3 -m inspection_review selfcheck [--readings N]
```

退出码：`0` 成功；`2` 输入/参数错误（错误信息写到 stderr）；自检失败 `1`。

---

## 输出说明

每个工位（以及 `global`）给出：

| 字段 | 含义 |
| --- | --- |
| `n` | 有效样本数（批导入时按 `n` 累加） |
| `batches` | 参与的批次数（逐条记录时每条算 1） |
| `mean` / `deviation` | 均值与相对 `reference` 的偏差（标准单位下计算，按展示单位输出） |
| `sd` | 样本标准差（只统计方差已知的部分） |
| `variance` | `complete` / `partial` / `none`：方差信息是否完整 |
| `interval` | 均值的置信区间；`method` 为 `t` / `constant` / `point` / `unavailable` |
| `verdict` | `pass` / `fail` / `indeterminate` / `no-tolerance` / `no-data` |
| `pass_rate` / `pass_rate_bounds` | 通过率，或在信息不足时其可判定上下界 |
| `range` | 观察到的极值 |
| `batch_comparison` | 合并估计 vs “按批平均”的对照（见下） |
| `notes` | 针对该组的口径说明 |

### 判定规则

- 有完整方差且 `n >= 2`：用 t 区间（默认 95%）判定。
  - 区间整体在容差内 → `pass`；整体在容差外 → `fail`；跨越容差边界 → `indeterminate`
    （说明“数据不足以判定”，而不是硬给一个结论）。
- 完全恒定（方差恰为 0）：区间退化为该点，报告注明“任何真实离散度都低于报告分辨率”。
- 只有 1 条读数：`point` 区间，报告注明“无法给出区间”。
- 缺少方差信息的批：
  - 若均值本身已超出容差 → 可以确定 `fail`（均值是精确的）；
  - 若含 `min`/`max` 且全部落在容差内 → 可以确定 `pass`；
  - 否则 → `indeterminate`，并明确写出“区间无法确定”。
- 通过率：逐条记录给精确比率与 Wilson 区间；批汇总缺个别值时不臆造比率，
  而是给出 `[确定在容差内条数/n, 可能在内/n]` 的可判定上下界。

### 批平均陷阱（`batch_comparison`）

工具同时计算两种估计：

- `pooled_deviation`：每条读数等权（**报告采用的结论**）；
- `equal_batch_deviation`：批均值再取平均（事故报告的口径）。

当两者跨越容差边界时，`verdict_differs` 为 `true`，文本输出会单独提示。
`imbalance_ratio = 最大批 / 最小批`，且只有真正的多读数批（`n > 1`）才参与比较。

---

## 关键保证与验证方式

### 1. 切分/合并不变

统计核心是 Welford/Chan 可合并矩量（`n`、`mean`、`M2`）。任意数量分片的合并与整体
计算在数学上相同；输出按 10 位有效数字归一，抵消浮点求和顺序的末位差异。
`ReviewBuilder.merge()` 还要求各分片解析出的 reference/tolerance 一致，否则报错。

对应测试：`tests/test_split_merge.py`（1/2/3/5/8/13/64 个分片、树形合并、记录顺序反转）。

### 2. 单位不变

所有数据先换算到所属量纲的标准单位再做算术；容差是“差值”，只按比例换算、绝不加偏移。
因此 `kPa ↔ MPa ↔ bar ↔ psi`、`% ↔ ppm ↔ ppb`（1e7 跨度）、
`degC ↔ degF ↔ K ↔ degR` 下，判定与偏差都不变，只有展示数字变化。

对应测试：`tests/test_units.py`。

### 3. 规模与内存

`selfcheck` 用固定 LCG 输入（结果与 Python 版本无关）跑完整流程：
单流、7 分片合并、以及 1e9 倍单位跨度（V ↔ nV）对照，并用 `tracemalloc` 计量峰值额外内存。

实测（本机 Python 3.12，macOS）：

| 读数 | 单流耗时 | 峰值额外内存 | 分片一致 | 单位一致 |
| --- | --- | --- | --- | --- |
| 2,000,000 | 12.0 s | 0.014 MB | 是 | 是 |

内存与读数条数无关（引擎只保留每个工位的矩量，不保留读数），远低于 48 MB 上限。

---

## 作为库使用

```python
from inspection_review.schema import parse_dataset
from inspection_review.engine import ReviewBuilder, review_dataset

ds = parse_dataset(payload)                 # 已解码的 JSON
review = review_dataset(ds)                 # 一次性
print(review.to_dict())

# 流式 + 分片合并
builder = ReviewBuilder(confidence=0.95, tolerance=0.05, tolerance_unit="kPa")
for row in rows:                            # 任意来源
    builder.load_rows([row])
merged = ReviewBuilder().merge(builder)     # 可与其它分片合并
print(merged.finalize().to_dict())
```

关键类：`ReviewBuilder`（流式累加、可合并）、`Review`/`GroupResult`
（结果与 `to_dict()`）、`Context`（单位/基准/容差解析结果）。

---

## 已知边界

- 只做区间判定，不做测量不确定度（GUM）合成；若需要请把不确定度并入容差。
- 缺少方差的批若同时缺少 `min`/`max`，其个别值通过与否只能给出上下界，
  工具不会用均值替代方差。
- 单位表覆盖常见工程量纲；未知单位会明确报错（`unknown unit ...`），不会静默按无量纲处理。
- `m2`/`variance` 的语义按“样本（n-1）口径”解释，与常见的检验报告一致。

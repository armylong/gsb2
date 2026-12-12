# 粉末配料班报：湿度–落料偏差与温度的无关性分析（统计不变量交付）

一车车称的粉末配料记录里，想回答：**湿度与落料偏差的关系，有多少是剔除共同温度影响之后仍然存在的？**
旧报表的两个异常——给整批秤读数统一加临时配重后关系反向、合并两份班报后又变成另一个值——
本质是大整数刻度下的浮点抵消与分片合并口径问题。本仓库交付一套纯 Python 标准库的
流式分析器，并自带**带真值的本地班报数据、独立高精度参考和一键验收**，所有题目要求
都有可复跑的证据。

- 语言：Python 3.10+（开发验证 3.12），**零第三方依赖**
- 规模：200 万行记录 / 128 组配方 / 16 份班报，分析进程峰值 RSS ≈ 21 MiB（预算 96 MiB）
- 精度：与 80 位 Decimal 独立参考相比，2690 个结果最大相对误差 ≈ 4e-60；严格零真值绝对误差 = 0
- 测试：19 个 unittest；验收 23 项检查（`bash run_checks.sh` 全绿）

完整业务结论与数字见 **[`REPORT.md`](REPORT.md)**（由 `python3 -m powder_audit.cli report` 生成）；
逐项检查证据见 [`verification/acceptance_report.json`](verification/acceptance_report.json)。

---

## 1. 一分钟跑起来

```bash
cd tasks/71333/repo

# 跑全部单元测试 + 全量验收（自动生成 200 万行基准，约 1~3 分钟）+ 生成 REPORT.md
bash run_checks.sh

# 或者分步：
python3 -m unittest discover -s tests -v                 # 19 个测试
python3 -m powder_audit.cli verify                       # 场景/不变量/拆合（秒级）
python3 -m powder_audit.cli verify --full               # 加 200 万行精度/内存/拆合
python3 -m powder_audit.cli report                      # 重新生成 REPORT.md
```

只看四套真值场景的分析结果（数据已随仓库提交，无需生成）：

```bash
for c in case_const_temp case_temp_explains_all \
         case_temp_most_independent case_negative_signal; do
  python3 -m powder_audit.cli analyze data/scenarios/$c \
      --out verification/runs/$c.json --markdown verification/runs/$c.md
done
```

分析任意真实班报目录（CSV/JSONL，支持 gzip，中文表头也可识别）：

```bash
python3 -m powder_audit.cli analyze /path/to/班报目录 --out report.json
# 只看某配方 / 某班次 / 某份班报：
python3 -m powder_audit.cli analyze data/scenarios/case_temp_most_independent \
    --recipe R001 --shift 早班
```

## 2. 数据长什么样

数据集目录约定（生成器产物与真实数据都遵循同一契约）：

```
<dataset>/
├── dataset.json          # 通道定义：单位、每 tick 的工程倍率、默认原点
├── recipes.json          # 配方表：recipe_id、名称、目标刻度、配方级零点覆盖
├── reports/              # 一份份班报文件（*.csv / *.jsonl[.gz]）
│   ├── report_01_早班.csv
│   └── report_02_夜班.csv
└── truth/
    ├── design.json       # 生成结构、种子、各类别期望判定（人工可核对的真值）
    └── reference.json    # tools/highprec_reference.py 独立实算的 80 位高精度真值
```

班报 CSV 列（规范名；也接受 `配方/班次/班报/湿度/温度/配料秤读数/落料秤读数` 等中文表头）：

```
id,recipe,shift,report,ts,humidity,temperature,reading_a,reading_b
```

四个测量通道在记录里一律是**整数刻度**（允许极大原点，例如临时配重
`10_000_000_000_000_000`）。工程单位换算 `eng = (raw − origin) × tick`
在 `dataset.json` / `recipes.json` 中声明；相关计算只碰整数原始刻度，
因此原点和倍率不影响方向。落料偏差按行派生 `deviation = reading_b − reading_a`。

仓库初始没有业务数据，因此 `powder_audit/generate.py` 提供确定性的数据构建器，
产出题目第 3、4、5 条需要的全部情形（固定种子，重复生成一致）：

| 数据集 | 内容 | 嵌入真值 |
|---|---|---|
| `data/scenarios/case_const_temp` | 4 配方 × 1800 行，温度严格相同 | 温度零方差分支；r(A,B)≈+0.82、r(H,偏差)≈+0.69，判正 |
| `data/scenarios/case_temp_explains_all` | 4 配方 × 2000 行，4 行正交对比块构造 | 剔除温度后两组偏相关**严格为 0**；原始 r≈0.997（假象很强） |
| `data/scenarios/case_temp_most_independent` | 4 配方 × 2400 行，温度强负载 + 独立共享信号 | r(A,B\|T)≈+0.63、r(H,偏差\|T)≈+0.48，判正 |
| `data/scenarios/case_negative_signal` | 3 配方 × 2400 行，B 的独立负载取反 | 两组偏相关≈−0.61/−0.74，判负 |
| `data/benchmark_2m`（不入库，命令重建，152 MiB） | 128 配方共 200 万行、16 份班报 | 64 正 / 32 负 / 31 严格零（含 R126 极端原点+3 温级）/ 1 极端非零 R127 |

## 3. 方法：为什么旧报表会反方向、会“另一个值”

所有累加只保留 Python 任意精度整数充分统计量，逐行流式更新，内存与行数无关：

```
n, Σz, Σz², Σzw
C(a,b) = n·Σaᵢbᵢ − (Σaᵢ)(Σbᵢ)          # 精确整数中心化交叉量
r(X,Y|T) = (Cxy·Ctt − Cxt·Cyt)
         / √[(Cxx·Ctt − Cxt²)(Cyy·Ctt − Cyt²)]
```

- **加临时配重（常数平移）/ 换单位（正倍率）**：相关与偏相关是仿射不变量；
  整数行列式在任何原点下给出同一个精确有理数结果，报告的均值/波动/总权重
  还能用仿射参数精确反演回原尺度。验收里 4 种变换 × 4 场景全部一致。
- **大整数刻度相差一格**：`1e16` 已超过 2^53，float64 的 ULP=2，
  `float(1e16+1)==float(1e16)`；本管线用整数矩，两个只差一格的数据集
  精确均值相差 `1/8`，验收专门断言了这一分水岭。
- **合并两份班报**：每份班报一个 `MomentAccumulator`，合并就是整数矩相加
  （结合律），与读取顺序、切分方式无关；不是把两份报告的相关系数平均。
  200 万行下“16 份班报目录”与“拼接成全批单文件（同配方表口径）”的
  `r_hp / mean_exact / variance_exact / total_ticks` 逐字段相等。
- **温度完全相同**：`Ctt==0` 时明确标记 `constant_control_raw`，退化为普通相关，
  不崩溃、不造 NaN；**残差被温度完全解释**时返回 `undefined_residual`，
  判定“现有数据无法判断方向”。
- **方向判定**：Fisher z 95% 置信区间（`tanh(atanh(r) ± 1.96/√(n−3))`）
  完全在 0 上/下分别判正/负，跨 0 判无法判断；严格零分子直接判零信号。
- **高精度核对**：包内结果由精确有理数转 60 位 Decimal；
  `tools/highprec_reference.py` 是**不导入包代码**的独立实现（独立读文件、
  独立矩累加、80 位 Decimal 推导），`verify` 以子进程运行它并按
  非零相对 ≤ 1e-6、零值绝对 ≤ 1e-9 比对（实测误差低约 50 个数量级）。

## 4. 要求 ↔ 交付证据对照

| 题目要求 | 交付位置 / 证据 |
|---|---|
| 1. 按配方和班次读本地记录；有效样本数、总权重、两种读数均值与波动、剔除共同温度后的相关程度、正/负/无法判断 | `powder_audit/pipeline.py`、`cli.py analyze`；报告 `by_recipe`（128 组）、`by_report`、`by_shift`；`REPORT.md` 第 1、4 节；`verification/runs/*.json` |
| 2. 改原点/换单位后方向、可判定性、换回原尺度不变；大整数一格可分 | `verify.py::_check_invariance`（4 变换×4 场景）、`_check_tick_separation`；`tests/test_end_to_end.py::test_affine_transform_invariance_and_scale_back`、`tests/test_moments.py::test_huge_integer_ticks_one_tick_separable` |
| 3. 三种温度情形分别有合理报告，交付含真值可单独核对 | `data/scenarios/case_*`（班报 + `truth/design.json` + `truth/reference.json`）；`verify` 的 `semantics::*` 与 `truth_verdict::*` 检查；`tests/test_end_to_end.py` |
| 4. 拆班报合并 == 全批；对高精度参考非零相对 ≤1e-6、零绝对 ≤1e-9 | `verify.py::compare_reports`、`split_merge_small`、`split_merge_2m`、`precision_2m_128`；`tools/highprec_reference.py`；`verification/acceptance_report.json` |
| 5. 200 万行、128 配方、额外峰值 ≤96 MiB；极高权重+短温区达标 | `generate.build_benchmark_recipes`（R126/R127 极端组）；`memory_96mib_2m`（实测 ≈20.8 MiB）；`precision_2m_128`（max rel ≈4e-60）；`tests/test_end_to_end.py::test_extreme_huge_origin_short_span` |

## 5. 代码地图

```
powder_audit/
  moments.py      整数充分统计量 MomentAccumulator（流式、可合并）、ChannelScale
  partial.py      Pearson / 偏相关行列式、Decimal 高精度值、Fisher CI 与三态判定
  readers.py      CSV/JSONL/gzip 流式读取、中英文表头别名、整数刻度严格解析
  dataset.py      dataset.json / recipes.json 清单与配方级原点
  pipeline.py     analyze_path：计数、有效性、按配方/班报/班次汇总、报告 JSON
  generate.py     确定性场景与 200 万/128 基准生成器（含真值类别）
  verify.py       23 项验收编排（误差阈值、不变量矩阵、拆合、内存、单测）
  report_md.py    从产物生成 REPORT.md
  cli.py          generate / analyze / reference / verify / report
tools/highprec_reference.py   独立 80 位高精度参考（可单独运行）
tests/            test_moments / test_partial（Fraction  oracle 对拍）/ test_end_to_end / test_readers
run_checks.sh     一键：单测 + verify --full + report
verification/     验收 JSON、基准报告、测试日志、各场景运行报告（证据）
data/scenarios/   随仓库提交的小数据集与真值（约数 MB）
data/benchmark_2m/  200 万行基准（gitignore，命令重建）
```

## 6. 接入真实车间记录

把真实班报放到任意目录，保证列名能被别名识别（或在 `dataset.json` 的通道
约定里直接使用规范名），配方表给出 `recipe_id` 与可选零点；运行
`python3 -m powder_audit.cli analyze <目录> --out report.json --markdown report.md`。
无效行（缺列、非整数刻度、未知配方）会被计数并给出原因与样例，不会中断整批分析。
若真实数据的刻度不是整数（例如传感器直接给浮点），建议在采集侧保存原始计数
（整数 tick + `tick` 倍率），这正是本方案能在极端原点下保持精度的前提。

## 7. 备注

- 本仓库任务开始时只有 README 与 .gitignore，没有随题提供数据文件；
  因此数据构建器与三套真值场景是交付的一部分，用于自证口径正确。
  分析器本身不依赖这些合成数据，可直接读取符合契约的真实本地记录。
- 所有随机数来自固定种子的 `random.Random`，重复生成的班报内容确定
  （时间戳由行序号推导）；验收不依赖网络。

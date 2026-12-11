# 陶瓷色差多检台复核程序（ceramic_review）

几个验片台对同一批陶瓷色差不多片各自判「合格 / 退回」。真实色差非常稀有，
于是会出现两个典型误读：

1. 两台在正常批次上「几乎全一致」，只是因为绝大多数片本来就合格——高一致率
   主要来自双方都判合格，并不说明它们都能抓住稀有色差；
2. 换成人工挑过、难色富集的一批后，某台在特定颜色（如霁蓝）上的盲区被放大，
   分歧集中到该颜色，但只看整体一致率仍可能被 99% 的表面一致掩盖。

本程序用纯 Python 标准库实现一套可复核的统计复核流水线：

- 保留每片上各检台判断的**配对关系**，按 `颜色 × 检台对 × 2×2 列联表` 流式累计；
- 用**抽查方案记录的分层抽样比例**做逆概率加权，估计全批缺陷率与各台漏报率，
  并给分层自助区间 / Beta 精确区间（概率接近 0、1 也有有限解释）；
- 把各颜色指标统一到**原始批次构成** `composition_q`，让多台在同一生产分布下比较；
- 把每个颜色的一致性质分成 `无数据 / 真实一致 / 多数合格造成的一致 / 争议集中`
  （另有保守的「证据有限」），每条结论都带计数证据；
- 定位不一致集中的颜色与检台焦点；
- 在**有完整真值的高/低色差比例场景**上拟合检台×颜色漏报模型，独立校验
  预测漏报率与真实率误差 ≤ 2 个百分点，并量化抽查样本不足带来的不确定性；
- 百万片 × 二十台、20 个分批分片顺序录入时，进程峰值 RSS 实测约 **92 MB**
  （预算 160 MB）；跨进程分批续录（每片分片一个进程、共享状态文件）最差约 **118 MB**。

无第三方依赖，Python ≥ 3.10（开发与实测环境为 Python 3.12 / macOS）。

## 一分钟复现

```bash
# 1) 生成与题目故事同构的演示数据 + 拟合校准 + 出完整中文报告 + 2pp 真值对照
python3 review.py demo --out tmp/demo --pieces 20000

# 2) 跑全部单元/不变量测试（兼容 python3 -I 隔离模式）
python3 -I run_tests.py

# 3) 运行完整保证性自检（标签不变量 + 4 个随机世界的 2pp 蒙特卡洛 + 端到端）
python3 review.py verify

# 4) 百万片 × 二十台内存基准（约 40 秒，输出 BENCH_RESULT JSON）
python3 review.py bench-memory --pieces 1000000 --shards 20
```

`python3 -I run_tests.py --all` 会额外以独立子进程执行百万片内存测试，
并断言峰值 RSS < 160 MB（默认快速套件里的百万用例自动 skip）。

演示产物：

- `tmp/demo/review/report.md` —— 中文复核报告（结论、分解、颜色状态、集中度、
  检台表、抽查权重、不确定性、校准校验）；
- `tmp/demo/review/report.json` —— 全部结构化结果；
- `tmp/demo/review/*.csv` —— `pair_agreement / station_metrics / color_breakdown /
  audit_sampling / dispute_concentration / station_dispute_focus`；
- `tmp/demo/review/paired_review.csv` —— 人工复核片的逐台配对明细；
- `tmp/demo/calibration/` —— 校准模型 `calibration_model.json`、验证误差、
  抽查深度不确定性与 `calibration_report.md`；
- `tmp/demo/bundle/` —— 生成的输入包（含 `ground_truth.csv`，仅用于核验，
  复核程序本身不读取它）。

固定种子下的典型实测数字（种子见命令默认值，可复现）：

| 检查项 | 结果 |
|---|---|
| 校准 held-out 40 个检台×场景最大误差 | 0.85 pp（门槛 ≤ 2 pp） |
| 原始生产构成 q 标准化预测 vs 机制真值（20 台） | 最大 0.51 pp |
| `verify` 4 个随机世界对机制真值总体最大误差 | 0.44 pp |
| 标签/颜色/检台重命名 + 列顺序颠倒后数值差异 | 0.0（900 项对齐比较） |
| 百万片基准峰值 RSS（单进程顺序吃 20 分片） | 92.0 MB |
| 百万片跨进程分批录入最差单进程 RSS | 118.4 MB |
| 故事结论 | `检台07` 本批加权漏报 ≈ 59.6%（真值 ≈ 58%），分歧 66.6% 集中在 `霁蓝`；`酱釉` 无数据；`茶叶末` 为多数合格假象（普通抽查发现 7 片一致漏检）；白/青等色为真实一致 |

## 输入文件格式

所有 CSV 均为 UTF-8（带 BOM 也可），列名宽松匹配：忽略大小写、空格、下划线，
并接受常见中文列名。也支持 JSONL（每行一个对象）与 `.csv.gz`。

### 1. 逐片检台判断 `judgments`（必需）

推荐**宽表**：一片一行，`piece_id / color / batch_id` 之后每一列是一个检台，
单元格是该台对该片的判断。这是百万片规模的推荐格式（天然保留配对、流式友好）。

```csv
piece_id,batch_id,color,检台01,检台02,检台07
P0000001,B01,霁蓝,0,0,1
P0000002,B01,甜白,合格,合格,合格
```

判断词接受 `0/1、合格/退回、通过/不合格、pass/reject、OK/NG` 等别名；
空单元格表示该台缺测（该检台对的分母自动剔除该片）。检台列的顺序就是
配对索引顺序；调换列顺序或重命名检台只改变输出标签，数值不变
（有测试锁定）。

也支持**长表**（一片一台一行），列需含 `piece_id, color, station, decision`，
读取时按片分组还原配对；长表建议按片号连续排列以便流式及时释放分组：

```csv
piece_id,color,batch_id,station,decision
P0000001,霁蓝,B01,检台01,合格
P0000001,霁蓝,B01,检台07,退回
```

`review --judgments a.csv b.csv ...` 或 `--judgments 某目录`（递归收集
`.csv/.tsv/.jsonl/.json/.gz`）；多个分片即「分批录入」。

### 2. 人工确认结果 `manual_review.csv`（必需，至少含复核片）

```csv
piece_id,color,manual_truth,review_class,reviewer
P0000123,霁蓝,色差,争议,人工复核员
P0000456,茶叶末,正常,普通,人工复核员
```

真值词接受 `0/1、正常/无色差/合格 ↔ 色差/真色差/缺陷、good/defect` 等；
`review_class` 接受 `争议/disputed` 与 `普通/ordinary`（可空，空时按各台
判断是否全一致自动归类）。人工表只需要包含被复核的片。

### 3. 原始批次构成 `composition.csv`（用于同分布标准化）

```csv
color,count,batch
甜白,28000,原始批次
月白,24000,原始批次
...
```

同色多行按颜色求和；标准化权重 `q_c = count_c / Σ count`。若不提供构成，
则退化为按判片流中的实际颜色占比标准化，并在警告中说明。

### 4. 抽查方案 `sampling_plan.csv`（记录每类抽取比例，强烈建议）

```csv
color,review_class,population_n,sampled_n,inclusion_prob
霁蓝,争议,617,617,1.0000
霁蓝,普通,3717,78,0.0200
酱釉,普通,1006,0,0.0000
```

- `review_class` 用中文「争议/普通」或英文均可；
- 入样概率优先取 `inclusion_prob`（支持百分数 `2%`），否则用 `sampled_n/population_n`；
- 权重 `w = 1/π`。争议层通常全检（w=1），普通层按颜色小比例抽样（w 可达几十）；
- 某颜色所有层 `sampled_n=0` 或方案未覆盖且无复核记录 → 报告明确标 **无数据**；
- 方案缺失的层按等权处理并在报告「数据质量提示」中警告。

## 命令行用法

### 一次性复核

```bash
python3 -m ceramic_review review \
  --bundle tmp/demo/bundle \
  --out tmp/report \
  --calibration tmp/demo/calibration/calibration_model.json \
  --bootstrap 400
```

或显式给各输入：

```bash
python3 -m ceramic_review review \
  --judgments data/judgments/batch_001.csv data/judgments/batch_002.csv \
  --manual data/manual_review.csv \
  --composition data/composition.csv \
  --plan data/sampling_plan.csv \
  --baseline data/old_batch/judgments \
  --out tmp/report
```

`--baseline` 可选：给旧正常批次判片目录/文件，报告会增加「焦点两台在新旧
批次、难色上的一致率对照」。

### 分批录入 + 跨进程续录（状态文件）

```bash
# 第一批（状态不存在时自动发现检台）
python3 -m ceramic_review ingest \
  --judgments data/judgments/batch_001.csv \
  --manual data/manual_review.csv \
  --state tmp/state.json

# 后续每批：同一 state，自动加载累计计数与已复核配对
for f in data/judgments/batch_0*.csv; do
  python3 -m ceramic_review ingest --judgments "$f" \
    --manual data/manual_review.csv --state tmp/state.json
done

# 全部录完后出报告
python3 -m ceramic_review report --state tmp/state.json \
  --composition data/composition.csv --plan data/sampling_plan.csv \
  --calibration tmp/calibration/calibration_model.json \
  --out tmp/report
```

状态文件是原子替换写的 JSON（计数为紧凑数组，复核片为紧凑位掩码记录），
中断不会写坏；也可用 Python API `Accumulator.load_state / save_state / merge`。

### 校准与自检

```bash
python3 -m ceramic_review calibrate --out tmp/calib          # 内置高/低比例已知真值场景
python3 -m ceramic_review verify                            # 全部保证性检查
python3 -m ceramic_review generate --out tmp/data --pieces 20000
python3 -m ceramic_review generate --scale --out tmp/big    # 百万片规模包
```

也可在 Python 中直接调用：

```python
from ceramic_review import (
    discover_and_accumulate, SamplingDesign, run_analysis,
    fit_calibration, validate_model,
)
acc = discover_and_accumulate(["data/judgments"], manual="data/manual.csv")
design = SamplingDesign.from_file("data/sampling_plan.csv")
result = run_analysis(acc, read_composition("data/composition.csv"), design,
                      calib=model, bootstrap_reps=400)
```

## 统计口径与方法

- **配对同意分解**：每对检台、每个颜色累计 2×2 表 `[双方合格, A合B退, A退B合, 双方退回]`。
  报告原始一致率、共同合格/共同退回占比、按边际独立的期望一致率
  `p₀ᵢp₀ⱼ+(1-p₀ᵢ)(1-p₀ⱼ)` 与 Cohen κ。边际近乎全合格时 κ 分母退化，
  程序输出 `κ=None` 并注明「无定义」，改看分解计数与加权漏报，不输出误导性数字。
- **抽查加权估计**：复核片按 `(颜色, 复核类别)` 分层，HT/Hájek 比率估计
  缺陷率 `ρ̂_c = ΣwT / Σw` 与检台漏报率
  `MR_s = Σ w·T·1(判合格) / Σ w·T·有读数`。未加权的复核计数只作证据展示
  （争议层被过度抽样，不能直接当全批率）。
- **不确定性**：分层自助（层内有放回、默认 400 次、固定种子）给批次与 q 标准化
  漏报率的 95% 区间；零事件用 Clopper-Pearson / Jeffreys Beta 区间给有限上界
  （如 0/12 的 95% 上界约 30.9%，rule-of-three 约 25%）。
- **同分布标准化**：`MR_s^q = Σ_c q_c · MR_{s,c}`（证据不足的颜色格用校准模型
  收缩估计补齐并在 CSV 标注 `direct/calibrated/na` 与覆盖率）；同意率同样按 q
  标准化。本批加权口径回答「挑过的这批谁最差」，q 口径回答「在原始生产分布下
  各台相对水平」，两者差异本身就是颜色结构效应。
- **一致状态分类**（规则见 `analysis.py::_classify_color`，阈值均可参数化）：
  1. 该色无任何人工复核 → `no_data`；
  2. 片级分歧率 ≥ 8%（高于 20 台随机误退的背景）→ `disputed_reviewed`，
     并给最多卷入检台与事件占比；
  3. 普通一致层复核 ≥ 10 片、未发现一致放过的真色差、加权正确率 ≥ 98% →
     `verified_agreement`；
  4. 高一致由主导合格边际解释（全合格片 ≥ 80% 或原始/独立期望一致均 ≥ 90%），
     且普通抽查发现漏检或证据不足 → `majority_pass_agreement`；
  5. 其余有复核但量小的颜色 → `insufficient_evidence`，不强行下结论。
- **校准模型**：在高色差（22%）与极低色差（0.5%）已知真值场景上汇总混淆计数，
  先用 IRLS 拟合可加 logistic `logit Se[s,c]=μ+a_s+b_c`（检台效应+颜色难度），
  再对每个 `(检台,颜色)` 格做 Beta 收缩
  `Se̅=(TP+κ·p_add)/(TP+FN+κ)`（κ=12）。数据多的格几乎不动，零事件/极端格
  仍有有限概率与区间。`validate_model` 在独立种子、不同比例的验证场景上
  逐台比较预测与真实漏报率，门槛 `max|pred−true| ≤ 0.02`；`profile_truth_gate`
  另对生成机制真值按生产构成 q 做稳定核对。`audit_depth_study` 给出不同确认
  缺陷数下区间宽度的蒙特卡洛对照。
- **标签不变量**：所有统计只用归一化 0/1 码与整数下标；颜色名、检台名是不透明
  字符串。`tests/test_symmetry.py` 把整套标签重命名（`甜白→Color_00`、
  `检台07→Station_06`）并颠倒宽表检台列顺序后重跑，按映射对齐全部指标，
  最大数值差异为 0；输出报告只更换显示标签。

## 内存与性能设计

- 不保存全量判片矩阵：宽表逐行读取，每片立即折算进 `array('Q')` 紧凑计数；
  二十台只有 190 个检台对，每色列联表 4×uint64（8 色时整表 48,640 字节；
  1000 色也仅约 6 MB）。
- 只保留人工复核片的紧凑配对记录（每片一个位掩码 + 元组）；分析阶段把复核记录
  压成 `namedtuple` 数组，录入结束即释放完整人工 dict。
- 报告/CSV/配对明细均流式写出；状态文件原子替换。
- 实测（Apple Silicon / Python 3.12，100 万片 × 20 台 × 20 分片，含 12.3 万
  复核片与 120 次自助）：端到端约 41 秒，进程峰值 RSS **92.0 MB**
  （`tmp/bench1m2/bench_result.json`）；20 个独立进程逐分片续录时最差
  **124,108,800 字节 ≈ 118.4 MB**。`run_tests.py --all` 的百万子进程用
  `resource.ru_maxrss`（macOS 字节）自动断言 < 160 MB。

## 目录结构

```
ceramic_review/
  labels.py       词表归一化（中英文/数字标签、0/1 语义、抽查类别）
  mathutil.py     Beta CDF/分位数、Wilson/Clopper-Pearson/Jeffreys 区间、分位数
  io.py           CSV/TSV/JSONL/GZ 流式读取，宽表/长表自动识别，列名别名
  accum.py        流式充分统计量引擎、复核配对位掩码、状态落盘/恢复/合并
  sampling.py     分层抽查方案、入样概率与逆概率权重
  analysis.py     同意分解、加权漏报、自助区间、颜色三分类、集中度
  calibrate.py    已知真值场景拟合、2pp 校验、抽查深度不确定性
  synthetic.py    故事化演示包与高低比例校准场景生成器（固定种子）
  report.py       Markdown/JSON/CSV 报告渲染
  verification.py 流水线编排、真值对照、标签不变量检查、内存基准
  cli.py          命令行（generate/ingest/report/review/calibrate/demo/verify/bench-memory）
review.py         根目录 CLI 垫片（兼容 python3 -I review.py ...）
run_tests.py      测试入口（--all 含百万内存子进程）
tests/            unittest 套件（math/accumulator/analysis/symmetry/calibration/cli/scale）
```

## 给复核/质检的快速核对清单

```bash
cd tasks/71145/repo
python3 -I run_tests.py                 # 预期 OK（33 个用例，百万内存用例默认 skip）
python3 review.py demo --out tmp/demo   # 预期末尾 DEMO_OK，两个 2pp 门槛通过
python3 review.py verify                # 预期末尾 VERIFY_PASS
python3 -I run_tests.py --all           # 含百万片 <160MB 子进程断言
```

演示数据与所有运行产物都写在 `tmp/`（已被 `.gitignore` 忽略），不会进入仓库。

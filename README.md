# 口试抽签记录精确复核工具 `draw_audit`

复核“各科到场人数固定、每位考官容量与可接科目事先固定、剩余搭配抽签”的
口试分配记录。核心问题：在**所有满足容量与科目约束的具体人员分配等概率**
的模型下，指定考官接到指定科目 `k` 人的精确概率分布，以及
`P(X ≥ 实测值)` 的累计尾概率。

纯 Python 标准库实现（Python 3.10+，开发与验证使用 3.12），无需安装
任何第三方包。所有概率以**精确整数计数 / `Fraction`** 计算，再给出
高精度十进制与 `log10`；极小众结果不会因浮点下溢被报成 0。

## 一句话结论（随仓库数据的实测）

- 小规模 `data/small_case.json`（12 人）：可疑考官**考官丁 / 英语**实测
  `k=3`（全场 3 名英语考生都分给丁），精确尾概率
  `P(X≥3) = 400/8000 = 1/20 = 0.05`；该结果与 8000 个逐考生区分的
  合法分配枚举**完全一致**。
- 大规模 `data/large_case.json`（480 人 / 4 科 / 12 考官，含跨类容量）：
  可疑考官**沈雪 / 综合**实测 `k=22`，精确尾概率

  ```
  P(X ≥ 22) = 6340704668475954178751881456
              / 81639725000797168252348605000790643
            ≈ 7.766690380711156 × 10⁻⁸   (log10 ≈ -7.10976)
  ```

  即约 **1/1288 万** 的偶然概率；尾部分配数是上千位的精确正整数，绝非 0。
- 把考官列任意重排、交换同容量考官、把科目重排并改名后，两个案例全部
  12 + 48 个单元格的精确分布**逐项相等**（见 `outputs/invariance_check.json`）。
- 大组独立进程峰值常驻内存 **≈ 41 MiB**（`/usr/bin/time -l`：
  43,057,152 字节），远低于 192 MiB 限制；DP 峰值状态 55,986，耗时约 1.5 秒。

详细复核过程见 [`REVIEW_REPORT.md`](REVIEW_REPORT.md)。

## 目录结构

```
draw_audit/                 包：模型/加载/校验、精确引擎、枚举金标准、置换不变性、CLI
  model.py                  输入 schema、校验实测记录、最大流全局可行性
  engine.py                 稀疏整数 DP、分布/尾概率、Fraction/Decimal 精确输出、多观测比较
  enumerate.py              逐个可区分考生枚举全部合法分配（小规模金标准）
  invariance.py             考官列置换/科目改名/同容量交换的不变性核查
  cli.py                    audit / enumerate / compare / verify 子命令
tests/test_audit.py         18 个 unittest 验收测试（对拍、不变性、精度、内存、边界）
tools/make_cases.py         确定性生成 data/ 下四个夹具（含边距/资格断言）
tools/generate_outputs.py   一次性生成 outputs/ 全部报告与验证摘要
data/
  small_case.json           类型一：12 人、3 科、4 考官（可全量枚举，8000 个分配）
  large_case.json           类型二：480 人、4 科、12 考官（含跨类容量限制）
  infeasible_record.json    边界：实测记录违反资格/边距（排不出来的记录）
  infeasible_constraints.json 边界：约束本身无解（数学科目无人可接）
outputs/                    运行产物（报告 JSON、8000 行枚举 JSONL、对拍/不变性/摘要）
```

## 快速开始

在仓库根目录执行：

```bash
# 1) 运行全部验收测试（18 个，约 3 秒）
python3 -m unittest discover -s tests -t . -v

# 2) 直接复核默认案例（目标取文件中的 query）
python3 -m draw_audit.cli audit data/small_case.json
python3 -m draw_audit.cli audit data/large_case.json --out outputs/large_report.json

# 3) 小规模：列出全部逐考生区分的合法分配（JSONL，每行一个分配）
python3 -m draw_audit.cli enumerate data/small_case.json \
    --out outputs/small_enumeration.jsonl

# 4) 同一抽签条件下多个观测的精确尾概率比较
python3 -m draw_audit.cli compare data/large_case.json \
    --query 沈雪:综合:22 --query 沈雪:综合:20 \
    --query 沈雪:综合:18 --query 蒋涛:综合:6 \
    --out outputs/comparison_large.json

# 5) 单案例自检（归一、全量 DP 总数互验；≤20 人自动枚举对拍）
python3 -m draw_audit.cli verify data/small_case.json
```

一键重建全部数据与产物：

```bash
python3 tools/make_cases.py      # 重新生成 data/*.json（确定性）
python3 tools/generate_outputs.py
```

> 注：请在仓库根目录用 `python3 -m draw_audit.cli ...` 运行（常规模式下
> 当前目录在 `sys.path` 上）。`python3 -I` 隔离模式不会把当前目录加入
> 路径，如需在隔离模式运行可先 `pip install -e .` 或设置 `PYTHONPATH`
> （`-I` 下 `PYTHONPATH` 也会被忽略）；本工具处理的是自有数据，无需 `-I`。

## 输入格式

输入是“考官列”形态的 JSON（与旧报告的列排列同构，列顺序即 `examiners`
数组顺序；调换数组顺序就是调换报告列顺序）：

```json
{
  "schema": "draw-audit/case-v1",
  "case_id": "small-12",
  "subjects": [
    {"name": "语文", "attendance": 6},
    {"name": "数学", "attendance": 3},
    {"name": "英语", "attendance": 3}
  ],
  "examinees": [{"id": "语文01", "subject": "语文"}],
  "examiners": [
    {
      "name": "考官丁",
      "capacity": 3,
      "allowed_subjects": ["数学", "英语"],
      "observed": {"语文": 0, "数学": 0, "英语": 3}
    }
  ],
  "query": {"examiner": "考官丁", "subject": "英语", "observed_count": 3}
}
```

要点：

- `subjects[].attendance`：各科到场人数（固定）。可选顶层 `examinees`
  给出逐人名单，其各科人数必须与 `attendance` 一致；缺省时按
  `科目名#01…` 生成稳定的可区分考生 ID。
- `examiners[].capacity`：该考官**恰好接收**的人数配额；
  `allowed_subjects`：事先允许接的科目；`observed`：实测计数
  （科目名→人数），也支持与科目顺序对齐的 `observed_counts` 向量。
- 加载器兼容旧报告式的 `columns`、`examiner`、`counts` 列名，以及
  `subjects: ["语文", ...]` + 平行 `attendance: [...]` 数组。
- 完整分配要求 `Σ attendance == Σ capacity`；否则判为
  `infeasible_instance`。

## 判定状态（区分“排不出来”与“少见”）

`audit` 返回的 `status`：

| 状态 | 含义 |
|---|---|
| `feasible` | 记录通过全部硬约束，且实测读数在精确分布支撑内；给出分布与尾概率 |
| `infeasible_record` | 实测记录本身与约束冲突（如接了不允许的科目、行/列和不符），即“这批约束里排不出来的结果”；同时仍返回同约束空间的理论分布供对照 |
| `observation_out_of_support` | 整张矩阵边距/资格都合法，但该读数不在可行支撑上（约束耦合下不可能出现） |
| `infeasible_instance` | 约束本身无解（人数/容量不平衡，或最大流 < 总人数，如某科没有任何考官可接） |
| `no_observation` | 未给实测值，只返回分布 |

全局可行性用源点→科目（容量=到场数）→考官（资格边）→汇点（容量=
考官容量）的 Dinic 最大流独立判定。

## 算法与精确性

设科目 `j` 人数 `n_j`，考官 `i` 容量 `c_i`、允许集 `A_i`。计数矩阵
`x` 对应的**具体分配数**为 `∏_j n_j! / ∏_{i,j} x_ij!`——这正是
“具体人员分配等概率”下每个计数结果的权重。

引擎不直接处理阶乘分数，而是在可区分考生上做整数稀疏 DP：

1. 把目标考官 `t` 固定到处理顺序最后；其余考官按“可行行向量数”升序
   处理（单科目专职考官只有 1 个行向量，最先被确定性消掉）。
2. 状态 `u` = 各科已用人数；处理考官 `i` 的合法行向量 `x`（行和
   `c_i`、仅允许科目、不超过剩余人数）时，转移权值为
   `∏_j C(n_j - u_j, x_j)`——从剩余的可区分考生中选出本考官的人。
3. 处理完其余考官后，目标考官拿走全部剩余考生 `x_t = n - u`
   （人数自动等于 `c_t`），核对资格后按 `k = x_t[s]` 累加，得到
   `T_k = #(目标考官接到所选科目 k 人的合法具体分配)`。
4. `P(X=k)=T_k/T`、`P(X≥m)=Σ_{k≥m}T_k/T`，`T=ΣT_k`；全部用 Python
   任意精度整数与 `Fraction` 表示，十进制/对数用 `Decimal`（60 位）输出。

正确性的三重独立证据：

- **枚举金标准**：小案例枚举全部 8000 个具体分配，12 个单元格的
  `k→计数` 与 DP 逐一相等（`outputs/small_crosscheck.json`）。
- **双 DP 互验**：目标置后分布总数与“所有考官参与、终点为完整列和”
  的全量 DP 总数完全相等；分布概率和精确为 1、残差为 0。
- **置换不变性**：考官列任意重排、交换同容量考官、科目重排+改名后，
  小案例 12 格、大案例 48 格的精确计数分布全部相等
  （`outputs/invariance_check.json`，并由 `tests/test_audit.py` 锁定）。

性能/内存：大案例 DP 峰值状态 55,986（元组键稀疏字典），单分布约 1 秒；
整个 `generate_outputs.py`（含两个案例全部单元格的置换核查）约 14 秒；
大组 CLI 独立进程峰值 RSS ≈ 41 MiB（限制 192 MiB）。

## 旧报告“换列顺序机会就变”的问题

概率是约束空间的函数，与报告里考官列怎么排、科目叫什么名字无关。
本工具的结果在任意列/类别置换下逐整数相等，测试与
`outputs/invariance_check.json` 可直接复核。旧报告若换列后数值变化，
说明其计算过程混入了**顺序相关的近似或截断**，典型来源：

- 按列顺序做顺序抽样/蒙特卡洛，固定随机种子下换列改变随机数消耗与
  条件池，估计值随之漂移（样本不足时尤其明显）；
- 按列递归枚举时对“小概率分支”设了读数/概率阈值并提前剪枝或清零，
  换列改变剪枝时机，稀有组合被不同程度丢弃；
- 把条件概率按列顺序连乘时错误地把各考官当作独立/无条件抽取，
  列顺序决定了谁被先条件化；
- 浮点累加/下溢使极小尾概率变成 0 或量级错误。

复核一份真实旧报告时：把它的表格整理成上述 JSON（或直接用兼容的
`columns` 形态），运行 `audit`；再把 `examiners` 数组置换后重跑
（或运行测试中的置换用例）。正确答案应当原样不变；若旧报告数字与
本工具的精确尾概率不一致，应以本工具的精确计数为准。

## 复现实验产物

```bash
python3 -m unittest discover -s tests -t . -v   # 18 tests OK
python3 tools/generate_outputs.py                # 重建 outputs/
```

`outputs/verification_summary.json` 是机器可读的总验收摘要
（`all_checks_passed: true`）。

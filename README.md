# abstats —— 纯标准库的本地在线实验分析引擎

针对在线 A/B 分流实验中三类典型失真而设计的统计严谨分析模块：

1. **空对照反复偷看报显著**：朴素做法在每个查看时点重复跑固定样本 z 检验，
   看 10 次时整体假阳性可膨胀到 17%~21%（本仓库 `scripts/validate.py` 实测）。
   引擎提供**任意时刻有效（anytime-valid）的序贯检验**：基于有界投注鞅与
   Ville 不等式，无论一天看几次、何时停止，空对照下整体误报率严格不超过
   预设名义水平 α；检验状态可 JSON 序列化、暂停后恢复。
2. **稀有事件 / 悬殊流量 / 全零转化下置信区间越界或除零**：默认不使用会越界的
   Wald 区间，而是 Wilson、Jeffreys、Clopper–Pearson 精确区间与 Newcombe
   差值混合区间；所有区间在任意边界输入下都严格落在 `[0,1]`（差值在 `[-1,1]`），
   全零、全转化、百万级悬殊比例均无异常，覆盖率经蒙特卡洛验证。
3. **同一用户多次触发的关联事件被当成独立样本**：提供按用户/集群聚合、
   聚类稳健（sandwich）方差、集群级置换检验、集群 bootstrap、ICC 与设计效应；
   并提供分层（CMH / Mantel–Haenszel / 直接标准化）汇总，避免相关性与
   分层权重导致的误判和 Simpson 悖论。

**仅依赖 Python 3 标准库**（`math / random / json / csv / dataclasses /
fractions / itertools` 等），无第三方包；所有随机过程使用显式种子，结果可复现；
核心聚合为单遍 O(n)，百万级记录秒级完成。

## 目录结构

```
abstats/
  mathx.py        正态/卡方/t/Beta 分布、不完全 Beta 与分位数、logsumexp
  intervals.py    Wilson / Jeffreys / Clopper-Pearson / Newcombe / 风险比区间
  imbalance.py    分流比例失衡（SRM）卡方拟合优度 + 双臂精确二项校验
  fixed.py        固定样本两比例 pooled score z 检验 + Fisher 精确检验
  sequential.py   AnyTimeValidSequential（投注鞅 e-process + Ville）
                  GroupSequentialTest（Lan-DeMets α 消耗 + Brownian 递推求界）
  cluster.py      集群聚合、聚类稳健检验、集群置换、bootstrap、ICC/DEFF
  stratified.py   CMH、Mantel-Haenszel+RBG 区间、标准化加权差值、Cochran Q
  engine.py       analyze_experiment 一键管线、CSV 读取、JSON 报告
  common.py       臂标签归一化、JSON 安全序列化
  __main__.py     命令行：python3 -m abstats selftest|demo|analyze
tests/            92 个 unittest 用例（python3 -m unittest discover -s tests）
scripts/validate.py  蒙特卡洛不变量验证战役（python3 scripts/validate.py）
```

## 快速开始

### 1. 聚合计数：失衡检测 + 固定样本检验 + 有界区间

```python
from abstats import analyze_experiment

report = analyze_experiment(
    control=(10000, 120),      # (样本量, 转化数)
    treatment=(10000, 145),
    expected_ratio=(0.5, 0.5), # 设计分流比；None 表示等比
    alpha=0.05,
)
print(report.summary["conclusion"])
print(report.allocation.srm_detected, report.allocation.p_value)
print(report.fixed.p_value, report.fixed.direction)
print(report.fixed.diff_ci)      # Newcombe 差值 95% CI，必在 [-1,1]
report.write_json("report.json") # 全量结果 JSON 落盘
```

也可以直接用底层 API：

```python
from abstats import check_split_ratio, compare_proportions, proportion_ci

srm = check_split_ratio(9000, 1000, expected_control_share=0.5)  # 严重失衡
res = compare_proportions(control=(1_000_000, 1000),
                          treatment=(10_000, 20), method="auto")
ci = proportion_ci(0, 100_000, method="jeffreys")  # 全零：[~5e-7, 0.0025]，不越界
```

### 2. 随时查看、多次偷看仍严格控误报的序贯检验

```python
from abstats import AlwaysValidSequential

seq = AlwaysValidSequential(alpha=0.05, side="two-sided", ratio=(0.5, 0.5))
# 按用户级事件流喂入（同一用户多次事件应先聚合成一个转化指示）
for arm, converted in user_stream:          # arm: 'control'/'treatment' 或 0/1
    seq.observe(arm, converted)
    verdict = seq.verdict()                  # 想什么时候看就什么时候看
    if verdict.reject:                       # peak E >= 1/alpha（Ville 界）
        ...                                  # 整体 FPR <= alpha，任意查看 schedule
state = seq.to_json()                        # 序列化状态（含每档 λ 的累计财富）
seq2 = AlwaysValidSequential.from_json(state) # 重启/跨进程恢复后继续
```

原理一句话：把数据切成最小整数配比的对比块，块内臂率差 `d ∈ [-1,1]` 在
`H0: p_c = p_t` 下条件均值为 0；对固定的 `λ ∈ [-1,1]`，财富
`M_n(λ)=∏(1+λ d_k)` 是非负鞅，固定 λ 网格混合后的 `E_n` 仍是鞅，
由 Ville 不等式 `P_H0(∃n: E_n ≥ 1/α) ≤ α`。因此**不需要预先登记查看时间表**，
提前查看、反复查看、甚至自适应停止都不破坏总误报率。单侧场景用
`side="greater"` / `"less"`（λ 只取对应符号）。

若实验预先登记了固定查看节奏（如每天一个累计快照、共 5 次），也可用经典
成组序贯 α 消耗设计：

```python
from abstats import group_sequential
out = group_sequential(
    [(1000, 80, 1000, 80), (2000, 170, 2000, 180),   # (n_c,x_c,n_t,x_t) 累计快照
     (3000, 260, 3000, 290), (4000, 360, 4000, 380),
     (5000, 470, 5000, 520)],
    alpha=0.05, spending="obf")          # obf（O'Brien-Fleming 风格）/ pocock / linear
for look in out["looks"]:
    print(look["index"], look["z"], look["boundary_z"], look["crossed"])
```

### 3. 稀有事件置信区间

```python
from abstats import wilson_ci, jeffreys_ci, clopper_pearson_ci, newcombe_diff_ci
wilson_ci(0, 100)             # [0, 0.03699]  闭式，天然有界
jeffreys_ci(0, 1000)          # Beta(0.5,1000.5) 分位，覆盖率接近名义
clopper_pearson_ci(0, 100)   # [0, 0.03622]  精确二项，覆盖率 >= 95%（保守）
newcombe_diff_ci(0, 100000, 0, 100000)  # 双零差值区间，始终在 [-1,1]
```

`proportion_ci(x, n, method="auto")` 在稀疏计数（`x≤20` 或边界）时自动选
Jeffreys，否则选 Wilson。

### 4. 关联事件 / 按用户或集群聚合

输入带 `user_id`（或 `cluster_id`）的事件行时，引擎自动识别重复集群并给出
全套集群校正结果：

```python
from abstats import analyze_experiment
records = [
    {"user_id": "u1", "arm": "control", "converted": 0, "stratum": "mobile"},
    {"user_id": "u1", "arm": "control", "converted": 1, "stratum": "mobile"},
    # ... 同一用户的多次触发事件
]
rep = analyze_experiment(records=records, alpha=0.05, seed=20261210)
c = rep.cluster
print(c.naive_event_test.p_value)   # 错误的“事件独立”口径（诊断对照）
print(c.robust_test.p_value)        # 集群稳健三明治检验（主结论）
print(c.permutation.p_value)        # 集群级标签置换（固定种子，可复现）
print(c.bootstrap.ci_lower, c.bootstrap.ci_upper)
print(c.icc.icc, c.icc.design_effect)
```

也可以直接用 `clusters_from_records(..., aggregate="any")` 先把每个用户聚合成
一个转化指示（用户级转化指标的正确口径），或 `aggregate="sum"` 保留事件计数
配合集群稳健方差分析事件率。

### 5. 分层汇总

```python
from abstats import stratified_analysis
r = stratified_analysis([
    {"name": "mobile", "n_control": 900, "x_control": 450,
     "n_treatment": 100, "x_treatment": 60},
    {"name": "web",    "n_control": 100, "x_control": 10,
     "n_treatment": 900, "x_treatment": 120},
], alpha=0.05)
print(r.cmh_p)                 # Cochran-Mantel-Haenszel 检验（调整分层）
print(r.mh_or, r.mh_or_ci_lower, r.mh_or_ci_upper)  # MH 合并 OR + RBG 区间
print(r.std_diff, r.std_ci_lower, r.std_ci_upper)   # 直接标准化加权差值（有界）
print(r.heterogeneity_p)       # Cochran Q 层间异质性
print(r.warnings)              # Simpson 符号反转、零单元格、异质性等提醒
```

权重默认为各层样本占比（标准化到实验自身的人群结构），也可传
`weights=[...]` 指定目标人群分布。

### 6. 命令行与 CSV

```bash
python3 -m abstats selftest                     # 快速不变量自检（秒级）
python3 -m abstats demo --users-per-arm-stratum 400 --output demo_report.json
python3 -m abstats analyze experiment.csv --cluster-key user_id \
        --stratum-key stratum --output report.json
```

CSV 表头识别 `arm/group/variant`、`converted/conversion/y/event`、
`user_id/uid/cluster_id/device_id`、`stratum/segment/layer/country/device`
等常见列名。

## 失真 → 对策对照

| 业务投诉的失真 | 根因 | 本引擎对策 | 验证证据（`scripts/validation_report.txt`，R=1000/1500/300 固定种子） |
|---|---|---|---|
| 空对照连看几天频繁显著 | 重复查看未做多重性/序贯校正 | AnyTimeValid 投注鞅 + Ville 界（任意查看 schedule，FPR≤α）；另提供 α 消耗成组序贯 | 战役 1：6 个空对照场景（p=0.5/0.1/0.01/0.002、9:1、99:1）实测 FPR=0%~3.8%，单侧 95% 上界最高 0.0495；朴素 10 次偷看 FPR=18.3%/21.1%；成组序贯 OBF/Pocock 5 次查看 FPR=4.8%~6.0% |
| 悬殊流量/极低转化 CI 跑出 [0,1] | Wald 正态近似在边界失效、除零 | Wilson/Jeffreys/CP/Newcombe，公式天然有界 + 全边界防御；RR 零格 Haldane 校正 | 战役 2：数千次随机 + 边界 fuzz **零越界、零异常**；覆盖率 Wilson 0.936~0.968、Jeffreys 0.933~0.969、CP 0.950~0.983；Newcombe 差值在 10:1 悬殊、p=0.2% 下覆盖 0.935~0.957 |
| 同用户多次事件当独立样本 | 忽略集群内相关，SE 被低估 | 用户级 any 聚合；集群稳健三明治、集群置换、集群 bootstrap、ICC/DEFF | 战役 3：强相关空对照（R=300）朴素事件检验 FPR=0.233，集群稳健=0.047、置换=0.040；真实效应（10%→18%）方向准确率 100%、功效 0.99；冻结夹具 seed=30：朴素 p=4.8e-3 而稳健 p=0.068、置换 p=0.082 |
| 分层/权重造成误判或方向反转 | 粗合并受层间结构混杂（Simpson） | CMH、MH OR、直接标准化加权差值、Cochran Q、Simpson 警告 | 战役 4：经典 Simpson 夹具粗差 -0.280 而标准化差 +0.0667（CMH p=0.036，MH OR=1.465）；分层空对照 CMH FPR=0.043；已知 3pp 效应估计 2.88pp 且 CI 覆盖 |
| 大样本慢、结果不可复现 | 第三方重依赖/随机不可控 | 纯标准库单遍 O(n)；显式种子；无全局随机状态 | 92 个 unittest 全绿（约 5 秒）；100 万行全管线（聚合+SRM+固定+序贯）5.2s、约 19 万行/s；种子一致时置换/bootstrap 结果逐位相同；JSON 状态往返一致 |

完整战役共 **41 项不变量检查全部通过**（`python3 scripts/validate.py`，约 5 分钟；
`--quick` 约 90 秒），原始输出见 `scripts/validation_report.txt`。

## 测试与验证

```bash
python3 -m unittest discover -s tests -p 'test_*.py'   # 92 个用例，约 5 秒
python3 scripts/validate.py --quick                    # 快速蒙特卡洛 (~90s)
python3 scripts/validate.py                           # 全量战役 (R=1000 等)
```

`scripts/validate.py` 会把每一项不变量的实测 FPR / 覆盖率 / 功效 / 性能
打印并写入 `scripts/validation_report.txt`（可用 `--output` 改路径），
任一硬不变量被破坏时进程返回非零。所有蒙特卡洛种子固定，可重复运行。
最近一次全量运行（2026-12-10，Python 3.12）：**41/41 检查通过，退出码 0**。

## 统计实现要点与边界说明

- 正态分位数用 Acklam 有理近似 + Newton 精修（常用 α 分位点误差 ~1e-15）；
  卡方/不完全 Gamma、不完全 Beta 用 Numerical Recipes 连分式 + 级数；
  Beta 分位数用单调二分，极端参数（如 `Beta(0.5, 1e6)`）稳定。
- 固定样本检验默认在总转化数 ≤40 或出现零单元格时自动改用 Fisher 精确检验
  （超几何概率序双侧定义），其余用 pooled score z；单侧/双侧均可。
- AnyTimeValid 检验的严格性是**有限样本、对任意基线率 p 成立**的（鞅论证
  不依赖正态近似）；代价是比固定样本检验保守，适合“允许随时看、要求绝不
  误报”的监控场景；最终 horizon 的功效判断请结合 `compare_proportions`
  固定样本结果与置信区间。
- GroupSequential 的边界基于 Brownian 信息过程的一维网格递推，是经典
  α 消耗设计的数值实现；信息分数默认按累计样本占比，也可显式传入。
- 集群稳健方差是比率估计量的三明治影响和（含 `K/(K-1)` CR1 小集群校正）；
  置换/ bootstrap 为固定种子蒙特卡洛，集群数很大时引擎自动跳过 MC 以保证
  速度，仅保留 O(K) 的稳健检验与 ICC/DEFF。
- 本引擎面向**二值转化指标**与计数/比率型分层汇总；不替代实验设计阶段的
  样本量计算，也不处理多指标多重比较（可在调用层对多个指标分别使用
  Bonferroni 等校正后再传入 α）。

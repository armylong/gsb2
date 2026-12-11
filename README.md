# crosscal — 交叉测温记录的加权最小二乘校准

两层（多层）展柜恒温试验中，多台仪表轮流放在不同位置、跨多个夜晚（窗口）
测量。仪表之间的慢漂和柜内层间温差量级相当，简单地"每晚归零再平均"会在
测段不平衡时把位置温差错误地算到某台表头上。本包用一个显式的加权最小二乘
模型把**表偏移、位置效应、表漂移、窗口共同均值**分开估计，并对数据无法支撑
的量明确标注"不可估"，而不是硬给一个数字。

## 模型

每条读数 r（表 m、位置 p、窗口 w、时刻 t、读数 y、精度 σ）：

```
y_r = α + b_m + c_p + d_m·(t − t0) + g_w + ε_r,   权重 W_r = 1/σ_r²
```

| 量 | 含义 |
|---|---|
| α | 共同温度基准（与所有"差"无关的规范自由度） |
| b_m | 表 m 的相对偏移 |
| c_p | 位置 p 的温度效应（层间温差即 c_p − c_q） |
| d_m | 表 m 的线性慢漂率 |
| g_w | 窗口 w 的共同均值（夜间柜温水平），自由估计 |

### 估计方法

- **窗口块消元（Schur 补）**：g_w 在法方程里成对角块，逐窗口消元等价于
  "窗口内加权中心化"。无论多少窗口，核心法方程只含 α/表/位置/漂移这些
  小参数，规模与读数条数无关。
- **两遍扫描**：窗口消元必须对整个窗口一次完成。第一遍聚合每个窗口的
  权重和、加权和与核心设计列加权和；第二遍用全局窗口均值中心化累计残差。
  分块切到同一窗口也不影响结果。
- **秩揭示与可估性**：对核心法方程做对称特征值分解，落在零空间里的线性
  对比判为不可估，返回 NaN 并列出它与哪些参数混淆（`confounded_with`）。
  所有对外结果都以**对比**（差）形式给出，天然不依赖 α 这类基准选择。
- **锚定求解**：当某个量只欠一个基准（规范自由度）时，可用外部已知值
  （如参考表漂移率为 0）`anchored_solution` 沿零空间补出绝对解；对本就
  可估的参数施加不相容锚定会报错，不会扭曲数据决定的对比。

## 安装与依赖

仅依赖 numpy。Python ≥ 3.10。

## 快速上手

```python
from crosscal import solve_arrays

res = solve_arrays(meters, positions, windows, times, values, sigma=sigmas)

for c in res.position_diffs():      # 位置之间的差（层间温差）
    print(c.name, c.estimate, c.se, c.estimable, c.confounded_with)
for c in res.meter_offsets():       # 各台表相对参考表的偏移
    print(c.name, c.estimate, c.ci_low, c.ci_high)
for d in res.drifts():              # 漂移率与观测时段内累计漂移不确定度
    print(d.meter, d.rate, d.rate_se, d.span_drift_se, d.estimable)
```

CSV 文件（百万级、内存受限）走流式入口，三次顺序扫描、读数不驻留内存：

```bash
python -m crosscal.cli readings.csv -o summary.json
python -m crosscal.cli readings.csv --no-drift        # 单时刻/静态校准
```

```python
from crosscal.io_csv import solve_csv
res = solve_csv("readings.csv", chunk_bytes=8*1024*1024)
```

### 内存受限的整数快速路径

字符串标签的 `np.unique` 在百万级有固有开销。生产管线通常先把标签编码成
整数 ID，此时传 `encoded=True` 跳过字符串建表，额外峰值内存仅几十 MB：

```python
res = solve_arrays(mi, pi, wi, times, values, sigma=sigmas, encoded=True)
```

## 各项需求的落实

1. **输出位置差、表相对偏移、漂移不确定度** — `position_diffs()`、
   `meter_offsets([t])`、`drifts()`（含率标准误与时段累计漂移标准误），
   每个对比带估计、标准误、95% 区间、可估标志与混淆说明。
2. **缺轮 / 单边窗口 / 中途换位** — 模型按 (表, 位置, 窗口) 分别建模，
   天然容纳；连通性诊断（`components`）+ 零空间判定区分"仍能比较的差"与
   "当前记录无法定出的量"。见 `tests/test_designs.py`。
3. **不变量** — 共同温度偏移不改变任何差/率；时间原点平移不改变漂移率与
   静态对比；单位整体缩放后对比按同比例缩放、换回即对上；权重同乘常数
   不改变点估计。见 `tests/test_invariants.py`。
4. **可逐条核对的已知真值与高度不均衡测段、近零位置差** —
   `make_readings` 生成带完整真值的合成数据；`tests/test_basic.py` 为
   手算小样，`test_designs.py` 覆盖近零与 1e-4 度微小位置效应。
5. **百万级、高权重、极短窗口、192MB 内存、1e-5 度精度** —
   流式分块 + 整数快速路径，100 万读数额外峰值约 38MB、耗时约 3.6s；
   规定小样绝对误差 ≤ 1e-5。见 `examples/benchmark_scale.py` 与
   `tests/test_scale_csv.py`。

## 旧方法为什么会错

`crosscal.nightly_zeroing` 保留"每晚归零再平均"仅作对照。它假设每个窗口内
各位置出现次数相同；一旦出现单边窗口，位置效应就按摆放比例泄漏进表残差。
`examples/demo_legacy_vs_wls.py` 用一个单边窗口复现：旧法把表偏移估成
−0.0417（真值 −0.05）、位置温差估成 +0.0167（真值 +0.02），而全局 WLS
精确恢复两者。

## 可估性的两个关键边界

- **单时刻测段**（每个窗口每台表只有一个时刻）：表偏移、位置效应、漂移率
  三者互相共线，所有跨类对比都不可估，结果显式标 NaN。锚定只能固定基准，
  无法还原数据本就不含的漂移率。
- **每窗多个时刻**：窗内时间斜率可直接观测，绝对漂移率与各对比均可估。

## 测试

```bash
python -m unittest discover -s tests -v
```

## 目录

```
crosscal/
  engine.py      模型、两遍扫描、Schur 补、秩揭示、锚定、连通性诊断
  io_csv.py      流式 CSV 入口
  synthetic.py   已知真值合成数据 / 随机交叉设计
  legacy.py      旧"每晚归零"对照方法
  cli.py         命令行
examples/        旧法对照演示、百万级基准
tests/           32 个测试
```

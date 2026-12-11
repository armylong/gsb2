# fanlife — 通风机两批耐用性对比（左截断/右删失/竞争风险）

日常报告里"早期几乎不坏，混进在役设备就反过来"的根源是**延迟纳入（左截断）**：
新批的机器是中途才录进系统的，如果按"从批次开始就在役"去算，它们没进系统的那段
时间被当成了"肯定没坏"（不死时间 / immortal time），把早期故障率稀释到接近 0。
本工具把首次纳入时刻作为每个个体的**进入时间**，只用进入之后的风险集，按
Kaplan–Meier（全因）+ Aalen–Johansen（分原因）重新计算。

## 快速开始

```bash
python -m fanlife records.csv            # JSON 摘要
python -m fanlife records.csv --series series.csv --ticks all
python -m fanlife records.csv --at 365 730 1095
python -m fanlife records.csv --transfer-as-event   # 转移单独作为竞争原因
python -m fanlife records.csv --no-left-truncation  # 复现旧口径（诊断用）
python -m fanlife records.csv --t0 2015-01-01        # 指定全局 tick 原点（可选）
python -m fanlife --conventions
```

Python 里：

```python
from fanlife import analyze, Record

rows = [
    Record("f1", "old", 0,   730, "failure", "bearing"),
    Record("f2", "old", 0,  1200, "censored"),
    Record("f3", "new", 400, 900, "failure", "motor"),
    Record("f4", "new", 500, 800, "transfer"),
]
res = analyze(rows)
print(res.common_support)          # 两批都能比较的时间区间
print(res.horizon(600))            # 各批 survival / 各原因 CIF / 是否可比
for row in res.batch("new").series("all"):
    print(row)                     # 逐时刻的风险集与结局数（可核对）
```

输入列（中英文别名均可）：`unit_id/设备`、`batch/批次`、`entry/首次纳入`、
`exit/最后确认`、`outcome/是否故障`（failure/censored/transfer 或
是/否/转出 等）、`cause/故障类别`。

## 口径（逐条对应要求）

1. **输出**：各批未故障概率 `S(t)`、各类别累计概率 `CIF_k(t)`，以及
   `support` / `common_support` 给出每批可识别区间与两批可比区间。
2. **晚纳入不影响之前**：`y(t)=#{entry<=t<=exit}`，`entry` 之前的时刻该机
   根本不在风险集里。转移默认按右删失处理（只影响之后的集合），也可
   `--transfer-as-event` 让其成为独立原因；两类原因累计概率分开报告。
3. **同一天并列事件**：所有记录先按 tick 聚合再算；tick `t` 上纳入的设备
   计入、当天故障/结束的设备也计入，之后才移出。只有这一条规则，与行序无关
   （测试用随机重排验证结果逐位一致）。时间带小数的，先落到 `floor(value-t0)`
   的同一个 tick 上，`t0` 是**全局**参数（不能按批次或按行变化），所以同一
   时段的记录永远只按一条规则处理，也不会因为换原点把结论翻转（整数原点
   平移完全不变，非整数原点只整体平移标签）。
4. **单位与平移**：时间先换算成所选单位的 tick，映射是固定递增的，所以换单位
   或整体挪日期只改标签。随访不足的 tick 返回 `null` 加 `status`
   （`before_first_entry` / `no_at_risk` / `beyond_last_followup`），绝不写 0。
5. **可核对/内存**：`series("all")` 流式逐时刻给出 `at_risk`、各原因故障数、
   删失数、转移数；短表 `keep_ids=True` 还给出具体设备编号。每个可识别时刻
   满足 `S(t)+ΣCIF=1`。百万台、4 类结局混合时增量内存 < 160 MB（见
   `tests/test_memory.py`）。

## 测试

```bash
pytest            # 语义 + 网格交叉验证 + IO
pytest -m memory  # 百万台内存
```

## 示例

`examples/fans.csv`：老批 40 台从第 0 天就在册（11 台故障、29 台跟踪到
期）；新批 40 台是第 280–330 天才补录进来的（28 台故障、9 台中途转出、
3 台跟踪到期）。直接跑：

```bash
python -m fanlife examples/fans.csv --at 365 730
python -m fanlife examples/fans.csv --at 365 730 --transfer-as-event  # 转移单独算一类
python -m fanlife examples/fans.csv --at 365 730 --no-left-truncation  # 旧口径对照
```

| 时刻 | 批 | 在册数 | 未故障概率（正确口径） | 旧口径 |
|---|---|---|---|---|
| 150 天 | 老 | 39 | 0.975 | 0.975 |
| 150 天 | 新 | 0 | **未知**（尚未入册） | **1.000**（被当成不死） |
| 365 天 | 老 | 38 | 0.950 | 0.950 |
| 365 天 | 新 | 38 | 0.974 | 0.974 |
| 730 天 | 老 | 21 | 0.778 | 0.778 |
| 730 天 | 新 | 8 | 0.315 | 0.315 |

差别就出在"新批还没入册的那些天"：正确口径返回 `null` + `status`，两批的
可比区间由 `common_support` 给出（这里是第 280–817 天）；旧口径把补录前的
时间当成"肯定没坏"，早期自然"几乎不坏"，等新批真正进入在役集合，
故障集中暴露，结论就翻过来了——而这段"早期"其实根本没被观测到。

转移与故障也可以分开核对：`--transfer-as-event` 会把 9 台转出单独算成
`transfer` 类（730 天累计 0.179），默认可比口径里它们只按右删失处理、
只影响之后的在册数。

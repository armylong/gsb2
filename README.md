# colorbatch —— 印色检测离线批处理（确定性数值对齐）

用 Python 标准库实现的工厂印色读数离线批处理工具。输入多段**不等长**颜色
读数、参考值、缺测标记和稳定样本编号，输出每段误差、校准后序列和**一次**
更新后的校准参数；并保证长短样本混批、批次切分变化、样本乱序、重复/晚到
回执、多进程拆分、中途停止与崩溃恢复之后，同一批数据的结果可以逐项对齐。

只依赖 Python 3.10+ 标准库（开发与验证环境为 Python 3.12.14 / macOS /
SQLite 3.54），不需要 numpy、pytest 或任何第三方包。

---

## 1. 它解决了题目里的三类事故

| 现场现象 | 根因模式（本方案的对应机制） |
|---|---|
| 长短样本混批后，短样本校准值跟单独算差一大截 | 定长填充/把缺测位当 0 参与统计、或让每段结果依赖批次里其他段。本方案中**每段结果只由固定初始参数 θ0 和本段有效位置决定**，缺测位输出 `null` 且不进任何累加；混批/拆批/单算得到的同一条结果**逐位相等**（测试用 `assertEqual` 验证，见 `tests/test_invariants.py`）。 |
| 换提交顺序、改批次划分、换进程数后参数/误差对不上 | 在线状态依赖顺序、累加顺序不稳定、分块统计不能合并。本方案整批只做**一次**最小二乘更新，用可合并的稳定矩（并行 Welford/Chan 公式）汇总充分统计量；任意分块、`imap_unordered` 返回顺序、进程数只带来 ~1e-12 量级舍入，验收阈值 1e-5 有四个数量级以上余量。 |
| 跑完一个班次重开，损失对不上；重复回执被计两次 | 检查点非原子、重跑重复入账、回执没有稳定编号去重。本方案用单个 SQLite 台账，**每批一个原子事务**提交“结果+批日志+累计统计”；样本以稳定编号为主键 exactly-once；重复回执按内容指纹合并计数并出诊断；支持暂停续跑、故障硬退出恢复、运行中 `kill -9` 恢复、晚到文件追加与 `reconcile` 重算对账。 |

## 2. 校准口径（题目未指定公式，这里给出唯一、可独立核对的口径）

每个位置 `j` 有仪器读数 `x_j` 与参考值 `y_j`（同一颜色坐标/密度通道）。
初始校准参数 θ0 = `(gain0, offset0)`（即“上次拟合保存的参数”）：

```
校准值   c_j = gain0 * x_j + offset0          # 仅对有效位置；缺测位置为 null
段误差   e_j = c_j - y_j
         bias   = mean(e_j)
         mae    = mean(|e_j|)
         rmse   = sqrt(mean(e_j^2))
         max_abs= max(|e_j|)
```

整批结束后，用**全部去重后样本的全部有效位置**做一次一元最小二乘
`y ≈ gain·x + offset`：

```
n, mx, my, cxx = Σ(x-mx)², cxy = Σ(x-mx)(y-my)
gain   = cxy / cxx
offset = my - gain * mx
```

矩统计用可合并的中心化形式累积（`colorbatch/core.py:Moments`），避免
`n·Σx²−(Σx)²` 类抵消；读数近似常数导致 `cxx` 退化时不更新、保留 θ0 并在
`update.reason` 中显式说明（`constant_reading_keep_initial` /
`no_valid_points`）。完全缺测的记录保留编号与 `no_valid_measurements`
状态，误差字段为 `null`，不贡献任何统计。

> 独立参考实现 `colorbatch/reference.py` 刻意用最朴素的逐行循环、普通累加
> 和原始五和闭式公式重写同一口径，作为验收 oracle；`run_verify.py` 把
> 所有批量路径与它比较。

## 3. 数据契约（JSONL，一行一条回执）

```json
{"sample_id": "INK-SH001-00007",
 "readings":  [54.96, 57.39, null, 62.69],
 "references":[55.54, 58.08, 60.65, 63.38],
 "missing":   [false, false, true, false]}
```

- `sample_id` / `id` / `sid`：稳定样本编号；整数编号会规范化为字符串，
  输出与台账中保留该编号。
- `readings`（别名 `reading`/`x`/`values`）与 `references`
  （别名 `refs`/`ref`/`y`/`target`）：等长序列，长度即段长，**段间不等长
  是正常输入**。参考值给单个数值时广播到整段。
- 缺测标记三选一或组合：
  - `missing`：与段等长的布尔/0-1 序列，`true/1` 表示该位置缺测；
  - `missing_indices`：缺测位置下标列表；
  - `mask` / `valid_mask`：与段等长，`true/1` 表示**有效**（numpy 惯例）。
- 读数或参考为 `null`、`NaN/Inf`、不可解析字符串的位置自动按缺测处理。
- 同编号多条回执：内容指纹 = 规范化 JSON 的 sha256。指纹相同计为
  **完全重复回执**；指纹不同计为**冲突重复**并保留各变体指纹与份数。
  默认 `fingerprint` 策略选指纹字典序最小的变体为规范副本（结果与到达
  顺序无关）；也支持 `first`（最早到达）/`last`（最晚到达，模拟更正）。

## 4. 目录结构

```
cbatch.py               根启动器（python3 -I cbatch.py ...，兼容隔离模式）
run_tests.py            30 个 unittest 的一键入口
run_verify.py           需求 4/5 的端到端验收（44 项检查，退出码即结论）
VERIFICATION.md         最近一次验收的实测数字与复现记录
examples/sample_shift.jsonl   可直接跑的 24 样本演示数据（含 5 条重复、2 条全缺测）
colorbatch/
  core.py               类型、记录适配、补偿求和、可合并矩、单段评估
  reference.py          独立逐条参考 oracle（朴素实现）
  engine.py             去重诊断、分块、单/多进程执行、分片合并、内存管道
  store.py              SQLite 班次台账：原子检查点、续跑、晚到追加、对账、流式导出
  io.py                 JSONL/JSON 读写、原子落盘
  synthetic.py          确定性工况生成器（长短混杂/缺测/全缺/重复/冲突/乱序）
  cli.py                gen-synthetic / run / resume / ingest / status / export / reconcile
tests/                  core / equivalence / invariants / resume 子进程 / memory
work/                   运行期产物（gitignore；验收脚本自动重建）
```

## 5. 快速开始

```bash
# 0) 环境：Python 3.10+，仅标准库。以下命令都在仓库根目录执行。

# 1) 用内置生成器造一份含重复回执/全缺测的演示数据（仓库也自带 examples/）
python3 -I cbatch.py gen-synthetic --out work/shift.jsonl \
    --n 60 --seed 50229 --duplicates 10 --conflicts 0 --all-missing 3

# 2) 跑一个班次：批大小 8、2 个本地进程；结束后产物在 work/shift_run/
python3 -I cbatch.py run --input work/shift.jsonl --run-dir work/shift_run \
    --batch-size 8 --workers 2 --mem-report

# 3) 中途停在第 3 批（干净暂停，检查点已提交），随后换批大小和进程数续跑
python3 -I cbatch.py run  --input examples/sample_shift.jsonl \
    --run-dir work/demo_stop --batch-size 7 --stop-after-batches 3
python3 -I cbatch.py resume --run-dir work/demo_stop \
    --batch-size 11 --workers 2

# 4) 晚到回执追加（新编号入队；旧样本的重复只刷新诊断，不改已确认结果）
python3 -I cbatch.py ingest --run-dir work/shift_run --input work/late.jsonl
python3 -I cbatch.py resume --run-dir work/shift_run --batch-size 6

# 5) 查看进度/诊断计数；用台账载荷重算对账；重新导出产物
python3 -I cbatch.py status    --run-dir work/shift_run
python3 -I cbatch.py reconcile  --run-dir work/shift_run   # ok=true 且退出码 0
python3 -I cbatch.py export    --run-dir work/shift_run
```

产物（`<run-dir>/`）：

| 文件 | 内容 |
|---|---|
| `report.json` | 初始/更新参数、一次更新的拟合诊断（n、矩、R²、SSE、退化原因）、计数、θ0 口径的批汇总损失、拟合后损失 |
| `results_by_id.json` | 稳定编号 → 每段 `calibrated`（缺测位 null）、四类误差、有效/缺测计数、状态、所用参数 |
| `results.jsonl` | 同上，一行一条（按编号排序，便于流式消费） |
| `diagnostics.jsonl` | 重复/冲突回执的指纹与份数、全缺测记录、参数更新事件 |
| `batch.db` | SQLite 台账（receipts/samples/batch_commits/run_state/meta），即检查点 |
| `run_config.json` | 本次运行的批大小、进程数、初始参数等配置 |

故障恢复还有两个验证开关（也是验收脚本使用的）：`run --crash-after-batch N`
在第 N 批事务提交后立即以退出码 70 硬退出（模拟 kill -9/掉电）；验收脚本
另外会对真实运行中的进程发 `SIGKILL`。之后一律用 `resume` 接续。

## 6. 作为库使用

```python
import random
from colorbatch import Calibration, run_pipeline, reference_batch, merge_outcomes

theta0 = Calibration(0.9875, 0.18)          # 上次拟合保存的初始参数
receipts = [ ... ]                            # 任意顺序的回执 dict 列表

# 单进程分块（rng 只影响块执行/归并顺序，不影响逐项结果）
out = run_pipeline(receipts, theta0, batch_size=16, rng=random.Random(1))

# 多进程（spawn 池 + imap_unordered，返回顺序任意）
out = run_pipeline(receipts, theta0, batch_size=9, workers=2,
                    rng=random.Random(2))

print(out.theta_after)                        # 一次更新后的参数
print(out.results_by_id["INK-..."].metrics)   # 每段误差
print(out.results_by_id["INK-..."].calibrated)

# 与独立逐条参考比较
ref = reference_batch(canonical_records, *theta0.pair())

# 拆给多个本地进程/多台机器各跑一个分片，再汇总（编号互不重叠）
parts = [run_pipeline(shard, theta0, batch_size=b) for shard, b in zip(shards, bs)]
merged = merge_outcomes(parts)
```

持久化班次的流式 API 是 `colorbatch.store.ShiftStore`（CLI 即它的薄封装）。

## 7. 验证与验收

```bash
python3 -I run_tests.py     # 30 个 unittest：手算例、掩码等价、契约、矩合并、
                            # 参考对齐、长短不变量、重复/冲突、子进程停续/崩溃/
                            # 晚到、128MB 内存实测
python3 -I run_verify.py    # 44 项端到端检查，约 1 分钟，退出码 0 即全过；
                            # 明细写 work/verify_result.json，场景产物在 work/acceptance/
```

也可以用 QC 惯用方式跑测试（仓库根目录）：

```bash
PYTHONPATH="$PWD" python3 -m unittest discover -s tests
```

最近一次完整验收的实测结果见 **[VERIFICATION.md](VERIFICATION.md)**。关键数字：

- 100 轮随机（提交顺序、批大小 1~80、块返回顺序，含 6 轮真实 2~3 进程
  `imap_unordered`）：全部误差与最终参数相对独立参考的**最大绝对偏差**
  gain `9.9e-14`、offset `7.0e-12`、各类误差 ≤ `1.3e-15`、校准序列差
  `0`；`42000/42000` 样本项次与规范一次运行**完全相等**。验收线 1e-5。
- 批量矩阵覆盖 13 种批大小（含 B=1 与大于样本数）、末批不足（240 条 /
  B=7 → 末块 2）、6 条全缺测、空批次、含重复回执流，全部对齐。
- CLI 停→换 B=11/workers=2 续、故障注入（rc=70）→换 B=4/workers=2 恢复、
  运行中 `SIGKILL`（第 69 批）→B=13/workers=2 恢复、晚到 ingest→续跑、
  重复 resume 幂等：产物对参考偏差 ≤ 3.4e-11，`reconcile.ok=true`；
  干净停续与硬崩溃恢复两条历史的最终参数在规范顺序重折后**逐位相同**。
- 内存：12000 样本、1,534,196 个有效位置的流式班次，全新子进程实测
  额外峰值 RSS ≈ **28 MiB**（预算 128 MiB）；处理循环本身 tracemalloc
  峰值仅数 MB，导出/对账均为游标流式。

## 8. 设计要点与边界约定

- **为什么换顺序/换划分结果稳定**：段级计算是纯函数且按固定下标顺序；
  跨块归并的是满足结合律的矩概要与可加误差总量；最终 OLS 只依赖这些
  统计。持久化报告在导出时再按 `canonical_seq`（编号确定序）流式重折
  一次作为报告口径，使不同中断/续跑历史的落盘参数也逐位一致；台账内
  按批累积的检查点统计仍保留，`reconcile` 同时审计两者差异。
- ** exactly-once 与崩溃**：样本以 `sample_id` 为主键；每批结果回写、
  `batch_commits` 日志、`run_state` 累计在同一个 SQLite 事务提交。
  崩溃在提交前 → 事务回滚，续跑重算该批；崩溃在提交后 → 已提交批不
  重放。重复 `resume` 不重新入账输入文件，计数不会膨胀。
- **重复 vs 冲突**：完全相同回执是至少一次投递的正常现象，去重后只算
  一次并计数诊断；同编号不同载荷不静默覆盖，输出双指纹诊断，规范副本
  选择策略可配置且默认与顺序无关。
- **内存边界**：输入 JSONL 逐行读；处理按批；结果在持久化路径直接写库、
  导出流式拼 JSON；SQLite 页缓存默认约 2MB；不在引擎里保留全量原始
  数组（内存 API 的 `BatchOutcome` 按调用方要求持有结果，属于输出本身）。
- **失败语义**：记录缺编号/数组不等长/标记长度不符会抛 `RecordError`
  并让当前批事务回滚（不产生半批检查点）；单条回执级适配错误在
  `deduplicate_receipts` 收集为 `rejected` 诊断而不拖垮整批；CLI 对
  用法/IO 错误返回非零码，`reconcile` 不通过返回 3。

## 9. 清理与复现

```bash
# 清理所有运行期产物（代码与 examples 不受影响）
rm -rf work

# 完整复现验收（约 1 分钟，会重建 work/acceptance 与 work/verify_result.json）
python3 -I run_verify.py
```

Git 工作区只提交源码、测试、本说明与 `examples/sample_shift.jsonl`；
`work/`、`*.db`、`__pycache__/` 等已在 `.gitignore`。

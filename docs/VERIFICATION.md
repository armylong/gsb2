# 验证记录（sev_rank / 任务 71127）

所有结果均在本机实际运行得到，原始机器可读报告见
[`acceptance_report.json`](./acceptance_report.json)（由 `scripts/acceptance.py`
生成并归档），运行日志在仓库外的 `work/acceptance_final.log`
（`work/` 已被 `.gitignore` 忽略，是本地运行产物目录）。

## 环境

- macOS 27.2（Darwin 27.2.0），arm64（Apple Silicon），10 核
- Python 3.12.14（Homebrew），NumPy 2.5.5，BLAS = Apple Accelerate
- 仅依赖 NumPy；未使用 pytest（标准库 `unittest` 即可）
- 验证期间该机同时有其他任务的 CPU 密集进程（同机并行的 gsb2 任务
  benchmark、`coldbench`、`probe*` 等），`loadavg` 常在 4.5~11，
  性能数字是在**共享竞争环境**下测得；低竞争时段另有对照数据。

## 复现命令

```bash
cd tasks/71127/repo
python3 -m unittest discover -s tests -v     # 13 个用例
python3 -m sev_rank selftest                 # 梯度有限差分 + 1/2/3/4 对齐 + 空轮
python3 scripts/acceptance.py                # 18 项端到端检查（含恢复与 10 万性能）
# 单独的性能基准（可重复）：
python3 -m sev_rank bench --photos 100000 --dim 32 --workers 4 --out work/bench.json
```

最近一次 `bash scripts/run_checks.sh`（单元测试 + `scripts/acceptance.py`）
退出码为 0，**18/18 项检查全部 PASS**；归档报告记录验收段耗时 5.25 秒
（稀疏口径、共享机 `loadavg≈4.1~6.0`），w4 加速比 1.930×。

## 1. 单元测试：13/13 通过

`python3 -m unittest discover -s tests` → `OK (13 tests)`，覆盖：

- 刁钻拓扑加载：96 照片 / 6 轮，每轮比较数 `[52, 0, 3, 136, 58, 28]`，
  长组（102 对）与短组（1 对）混合、权重 0 组、高权重缺标组、空轮；
- 打乱文件内组块/组内行序后，整库**规范哈希不变**，打包后的逐组索引完全一致；
- 特征矩阵行顺序被重排时，按照片 ID 重新对齐，训练索引不变；
- 三类数据错误（照片不存在、`cmp_id` 重复、组未声明）均抛 `DataError`，
  `--auto-register-groups` 可自动注册；
- 连续区间分片对任意 G∈[1,24]、P∈{1,2,3,4,8} 恰好覆盖全部组、段数正确；
- 分段核解析梯度与中心有限差分一致（最大误差 ~4.5e-10，阈值 1e-7）；
- 激活函数在 ±1000 下稳定；
- 库 API 驱动的 workers=1/2/3/4 训练逐轮对齐、空轮不变参、
  2000 对 vs 1 对的极端组长对齐；
- worker 崩溃恢复、协调进程 137 硬退出 + 行序打乱重放 + 重复恢复幂等。

## 2. 跨进程数对齐（要求 2、3）

`scripts/acceptance.py` 用**独立 CLI 子进程**、同一数据、同一 seed
（20260711）分别跑 `--workers 1/2/3/4`，逐轮比对 `updates.jsonl`
与最终 `scores.npy`：

| 对比 | loss 最大绝对差 | grad_norm 差 | update_norm 差 | 10 万? 否（小数据集）分数差 | 参数哈希不一致轮数 |
| --- | --- | --- | --- | --- | --- |
| w2 vs w1 | 0.0 | 0.0 | 0.0 | 0.0 | 0 |
| w3 vs w1 | 0.0 | 0.0 | 0.0 | 0.0 | 0 |
| w4 vs w1 | 0.0 | 0.0 | 0.0 | 0.0 | 0 |

全部远优于要求的 `1e-9` 绝对误差，且达到浮点逐位一致（参数 SHA-256
逐轮相同）。小数据集包含 3 对的极小轮与 136 对的大轮（样本量相差约
45 倍；单元测试另有 2000 对 vs 1 对的用例），组不等长不影响对齐。

10 万张特征磁盘数据集（`make-data --kind bench --rounds 2`，
100,000 照片 × 32 维、5,644 组、每轮 94,156 对）上，CLI `train`
`--workers 1` 与 `--workers 4` 同样：两轮 loss/update 差均为 0、
参数哈希相同、100,000 个最终分数最大差 **0.0**，
`reconcile --recompute` 全部差值 0。

过程中实测并修掉了两个会破坏对齐/恢复的真实坑（已在代码注释与
README“关键设计”中记录）：

1. **BLAS 形状相关 1-ulp 漂移**：打包热路径最初用 `D @ w` 算行点积，
   Accelerate 会按批行数选择不同归约内核，同一行在“整轮打包”与“分片
   打包”下差 1 ulp（~1e-16），累积后参数哈希不一致。改为沿固定维度 d
   的 `sum(D * w)`，归约顺序只依赖 d，跨进程数恢复逐位一致。
2. **裸 Pool 对 worker  abrupt 死亡挂起**：本机 Python 3.12 下最小复现
   （worker 内 `os._exit(2)`）中 `multiprocessing.Pool.map` 永久等待，
   不会抛 `BrokenProcessPool`。改用 `concurrent.futures.ProcessPoolExecutor`
   （fork）后，worker 退出 0.02s 内即抛出 `BrokenProcessPool`，训练得以
   落 `interrupted` 状态并恢复。

## 3. 空轮语义（要求 3）

固定数据第 2 轮 `01_r1_empty.jsonl` 是空文件。验收确认该轮记录
`status=empty`、`loss=null`、`update_norm=0.0`、
`params_before_sha256 == params_after_sha256`。另把空轮文件删除生成
`data_noempty` 变体重新单进程训练，按 `round_id` 与原轨迹逐轮比对：
所有有效轮的参数哈希全同、loss 最大差 0.0——空轮对下一轮零影响。

## 4. 崩溃恢复与行序无关重放（要求 4）

验收中的两条真实子进程链路（报告 `recovery` 段）：

- **worker 中途退出**：`train --workers 4 --fault-round 3
  --fault-group g_long` → 进程退出码 **2**，`run.json` 为
  `state=interrupted, reason=worker_exited, committed_rounds=3, at_round=3`；
  `updates.jsonl` 恰有第 0/1/2 轮 3 条记录（含空轮），第 3 轮未提交。
  随后 `train --resume --run-dir … --workers 3`（省略 `--data`，沿用
  `config.json` 路径）→ 补跑第 3~5 轮。最终记录 workers 段为
  `[4,4,4,3,3,3]`，与全程 w1 参照逐轮比对所有数值差为 0、参数哈希
  0 处不一致，`seq/round_index` 连续无重复；`reconcile --recompute`
  10/10 检查通过。
- **协调进程硬退出 + 重放乱序**：在数据副本上 `--workers 2
  --crash-after-committed 2` → 退出码 **137**，提交 2 轮后硬退出，
  `run.json` 停在 `running`（符合硬杀语义，恢复以记录链为准）。随后
  把每个轮次文件内的比较行与组块顺序随机打乱（轮次文件名顺序不变）：
  整库规范哈希保持 `707dcb85…` 不变。`train --resume --workers 4`
  从游标 2 续跑，workers 段 `[2,2,4,4,4,4]`，与**原始行序**的 w1 参照
  逐位一致；`reconcile --recompute` 全绿。对已完成运行再次 `--resume`，
  记录数 6 → 6，输出“未重复任何更新”，幂等。

`reconcile` 还校验：哈希链（每条记录含前一条哈希与自身哈希）、
seq/round_index 连续、参数哈希逐轮衔接、空轮不变参、checkpoint 游标/
末记录/参数哈希与日志一致、`scores.npy` 与 checkpoint 模型推断一致；
`--recompute` 从原始数据按 config 重放并逐条比对 loss/grad/update 与
参数哈希。

## 5. 十万特征吞吐（要求 5）

基准口径：100,000 张照片 × 32 维、5,644/5,805 个不等长组（种子不同）、
每轮 93,995~94,156 对“成员 vs 本组对照”比较（最贴合题意的稀疏标注；
另测了每组追加 3 倍组内密集对、共 352,035 对/轮的重负载）。池在计时前
创建并 warmup 2 轮；每个配置 3 个计时窗口 × 12 轮，取窗口耗时中位数；
包含逐组计算、跨进程回传、规范归约与更新，不含数据生成与池启动。

最终代码（fork 继承只读打包数据、任务只传区间与权重）在**共享竞争
主机**上的实测：

| 运行 | workers | 中位加速比（时间/吞吐） | 最小窗口加速比 | w1 vs P 参数哈希 |
| --- | --- | --- | --- | --- |
| `run_checks.sh` 归档当次（loadavg≈4.1~6.0） | 4 | **1.930×** | — | 一致 |
| 前一次 `acceptance.py`（loadavg≈5.4） | 4 | 1.923× | — | 一致 |
| `final_bench_w4_1`（loadavg≈5.3） | 4 | 1.810× | 1.864× | 一致 |
| `final_bench_w4_2` | 4 | 1.881× | 1.969× | 一致 |
| `final_bench_w4_3` | 4 | 1.952× | 1.974× | 一致 |
| 共享路径首次稀疏复测 | 4 | 1.965× | — | 一致 |
| 密集 352k 对/轮（loadavg≈4.5） | 4 | 1.721× | — | 一致 |
| 低竞争时段、同一规范归约/区间分片设计（`work/bench_range.json`，10 单窗口） | 4 | **2.693×** | — | 一致 |

w=2/3 在同一竞争时段的单次记录（不作为验收硬门槛；对齐由第 2 节保证）：
最新归档验收当次 w2=1.217×、w3=1.599×；此前共享路径稀疏复测
w2=1.30×、w3=1.45×，另一次验收 w2=1.17×、w3=1.65×。短轮（单轮计算
仅十几毫秒）下固定的进程调度/回传开销与外部抢核占比高，比值随主机负载
波动；w=4 主口径在**所有**最终代码复测中均 ≥1.6（最低 1.81×），低竞争
时约 2.7×。若需在评机器上取得稳定数字，建议关闭其他 CPU 任务后运行
`python3 -m sev_rank bench --workers 4`（可加 `--repeats 5 --rounds 20`）。

恢复点可核对性由 `updates.jsonl` 哈希链 + `checkpoint/checkpoint.json`
+ `reconcile --recompute` 提供，验收中两个恢复运行与参照运行的
reconcile 均为 10/10 通过。

## 交付物清单

- `sev_rank/`：程序包（数据规范、模型/损失、并行引擎、记录与核对、
  基准、合成数据、自检、CLI）。
- `tests/`：13 个 unittest 用例（`python3 -m unittest discover -s tests`）。
- `scripts/acceptance.py`：五条需求的子进程级端到端验收，产出
  `work/acceptance/acceptance_report.json`（归档副本
  `docs/acceptance_report.json`）。
- `scripts/run_checks.sh`：单元测试 + 验收一键脚本。
- `README.md`：数据格式、用法、设计与复现说明。
- `requirements.txt`：仅依赖 NumPy。

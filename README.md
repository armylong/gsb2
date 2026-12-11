# retest_flow —— 工单复测步骤预测的本地分块训练框架

一个只依赖 numpy + SQLite 标准库的本机小训练框架。各站数据以分块形式
分批送达，训练过程可随时中止、精确接续，并能审计每一次参数更新与
外部阶段边界的对应关系。

## 需求对应关系

| # | 需求 | 实现位置 |
|---|------|----------|
| 1 | 任意分块、确认后确定归属 | `schema.py` 流式分块（.rtfl/.jsonl）；`journal.py` 的 `seal_stage` 按工单 ID 字节序赋 `confirmed_seq`，归属与分块/进程数无关 |
| 2 | 参数组冻结/训练、无标签不产生更新 | `stages.py` 阶段策略；`model.py` 分组 SGD 与 sha256 校验和；`trainer.py` 每步复核冻结组；零标签阶段只落 `no_update` 事件 |
| 3 | 进程数/分段变化与单进程参照 ≤1e-7 | `trainer.py` 固定分片序合并、float64 累积、无随机优化器；`tests/test_determinism.py` 容差校验 |
| 4 | 中止接续、exactly-once、冻结历史同阶段解释 | 检查点先于台账的两阶段崩溃协议 + `reconcile_checkpoint` 补登；`(stage_id, ticket_id)` 复合主键保证跨阶段归属独立 |
| 5 | 百万回放 <220MB、可审计 | 全程游标流式（ingest 2 万行/事务、训练按批取数）；`diagnostics.py` 事件日志与 `reconcile` 对账；`tests/test_million_replay.py` 实测峰值 RSS |

## 目录结构

```
retest_flow/
  schema.py      分块契约与流式读写（二进制 .rtfl / JSONL）
  journal.py     SQLite 台账：暂存、确认、封存、消费序号、阶段状态机
  model.py       单隐藏层 MLP：具名参数组、确定性初始化、冻结校验和
  stages.py      阶段策略（冻结/训练、学习率、批大小、换列投影）
  checkpoint.py  检查点原子写（临时文件 + os.replace + sha256 sidecar）
  diagnostics.py 事件 JSONL 与 reconcile 审计
  trainer.py     单/多进程同构的小批 SGD、崩溃接续、流式预测
  cli.py         命令行实现
rtflow.py        CLI 启动器（兼容 python -I）
run_tests.py     测试入口
tests/           20 个核心用例 + 百万回放内存用例
```

## 数据契约

二进制分块 `.rtfl`（定长记录、顺序解析，整文件不入内存）：

```
magic=b'RTFL' | version(u16) | header_len(u32) | JSON 头
重复记录: id_len(u32) | ticket_id(UTF-8) | f32[n_features] | label(i32, -1=缺标签)
```

头中固定 `schema_version / n_features / n_classes`。阶段内契约不一致
的分块直接拒收；换特征列必须开启新阶段并给出列投影（`-1` 表示补零列），
模型输入层按确定性零扩列升级，旧参数逐字节保留。

## 阶段状态机

```
begin_stage   ingest/attach_labels   confirm      seal_stage                 train_stage            close_stage
 ─────────►  collecting ───────────────────────────────────►  sealed ───────────────────────────►  closed
             （可反复分批送达）                               归属确定/冻结快照                     训练完成才能交接
```

- `collecting`：暂存工单，迟到标签可补录；同工单重复导入会重置确认状态
- `sealed`：按工单 ID 字节序确定 `confirmed_seq`，留存冻结组 sha256
- `closed`：本阶段确认工单全部训练完成，才能开启下一阶段
- 未确认且无标签的工单在开新阶段时自动结转（清空历史归属/消费标记）

## 崩溃协议

每个小批严格按「先检查点、后台账」两步提交：

1. 检查点原子落盘，内含本批 `pending_updates`（更新日志行 + 参数校验和）
2. 台账事务提交 `update_log` 与工单消费标记

- 崩在两步之间：接续时 `reconcile_checkpoint` 幂等补登台账，优化步不重放
- 崩在台账之后：检查点与台账一致，正常从水位之后继续
- 事件日志按 `update_seq` 幂等补发，`reconcile` 可逐条核对

## 快速上手

```bash
# 造数（也可以用自己的 .rtfl/.jsonl 分块）
python3 -I rtflow.py gen-synthetic --out data/a.rtfl --n 5000 \
    --n-features 16 --n-classes 5

# 初始化
python3 -I rtflow.py init-run --db run/train.db --events run/events.jsonl \
    --n-features 16 --n-classes 5 --n-hidden 32

# 开阶段（只训练 hidden 组，input 组冻结）
python3 -I rtflow.py begin-stage --db run/train.db --events run/events.jsonl \
    --name s1 --schema-version 1 --trainable hidden --lr 0.05 --batch-size 64

# 分块送达 → 确认 → 封存 → 训练（可反复 train 接续，--workers 可调）
python3 -I rtflow.py ingest  --db run/train.db --events run/events.jsonl --chunk data/a.rtfl
python3 -I rtflow.py confirm --db run/train.db --events run/events.jsonl
python3 -I rtflow.py seal    --db run/train.db --events run/events.jsonl --ckpt run/model.npz
python3 -I rtflow.py train   --db run/train.db --events run/events.jsonl --ckpt run/model.npz --workers 4
python3 -I rtflow.py close-stage --db run/train.db --events run/events.jsonl

# 预测与审计
python3 -I rtflow.py predict   --ckpt run/model.npz --chunk data/a.rtfl --out run/pred.jsonl
python3 -I rtflow.py reconcile --db run/train.db --events run/events.jsonl --ckpt run/model.npz
python3 -I rtflow.py status    --db run/train.db
```

## 测试

```bash
python3 -I run_tests.py          # 20 个核心用例（秒级）
python3 -I run_tests.py --all    # 额外跑百万回放内存用例（分钟级）
```

百万回放用例断言父进程峰值 RSS < 220MB，并核对：更新序号连续覆盖
1..N、事件与台账 `update_seq` 一一对应、阶段边界事件齐全、损失确实下降。

本机实测（100 万工单、12 特征、6 类、batch=256、单进程）：

| 指标 | 实测值 |
|------|--------|
| 父进程峰值 RSS | **191MB**（限制 220MB） |
| ingest 100 万行 | ~3s |
| seal 封存排序 | ~2s |
| 训练 3907 步 | ~52s（13ms/步） |
| 全流程（含百万预测+审计） | ~67s |
| reconcile | `ok=true`，更新/事件/阶段边界全部对齐 |

## 确定性边界说明

- 同一调度（同 batch size、同样本顺序）下，改变进程数或分块方式：
  数学同构，差异仅来自浮点结合律（实测 ~1e-16），保证 ≤1e-7
- 改变 batch size 属于改变训练调度，小批边界不同会产生不同（但各自
  仍然确定、可复现）的优化轨迹；测试为每种 batch size 单独建参照
- 参数 float64、无动量/无随机采样，初始化由固定 seed 决定

# sev_rank —— 工艺照片严重程度成对排序：确定性并行训练与核对程序

实验室退回的工艺照片要按严重程度排序，每组照片有自己的对照样本，标注是
**组内成对比较**。本程序用一个线性排序小模型（照片数值特征 → 一个严重度
分数）学习组内成对偏好，并解决多进程训练时“同一批复盘、严重程度次序变了”
的根因：**归约顺序不确定、分片与长短组混合、进程死亡后状态不可核对**。

程序只依赖 Python 3.10+ 与 NumPy，全部在本机运行，不联网、不依赖 GPU。

## 它保证什么（对应任务五条要求）

1. **成组数据完整建模**：特征表 + 组权重 + 组内成对比较；每组一个权重
   （可设 0），组可以完全没有标注（缺标），某一轮可以没有任何有效比较
   （空轮）。一个组的全部比较始终作为一个连续段计算，不会被拆散或抽样。
2. **跨进程数逐更新对齐**：相同初始权重与同一轮业务样本下，`--workers 1`
   与 `--workers 2/3/4` 的每一次有效参数更新走同一条规范归约路径（按
   稳定 ID 排序后的组序累加逐组贡献），与分组方式、组长度、两批之间分片
   样本量相差十倍无关。
3. **数值对齐到 1e-9**：标量损失、梯度范数、更新量、最终每张照片分数在
   不同进程数下最大绝对误差实测为 **0**（浮点逐位一致，远严于 1e-9）；
   空轮不产生梯度、不改参数，对下一轮无任何影响。
4. **中途退出可恢复、不重复、重放与行序无关**：每轮提交一条哈希链记录并
   原子写 checkpoint；worker 硬退出会被立即识别（`BrokenProcessPool`），
   协调进程硬退出也能从记录链重建游标；`train --resume` 跳过已提交轮次；
   所有对应关系以稳定 ID 为准，重放时打乱文件内组/行顺序不改变结果。
5. **10 万特征规模并行加速 ≥1.6×，恢复点可从输出记录核对**：`bench` 在
   10 万张特征上对比单进程与 2/3/4 进程稳态吞吐（实测 4 进程约 2.7×）；
   `reconcile --recompute` 从原始数据重放全部轮次，逐条核对损失/更新/
   参数哈希与记录是否一致。

## 安装

```bash
cd <repo>
python3 -m pip install -r requirements.txt   # 仅需 numpy
python3 -m sev_rank --help
```

本机已验证：Python 3.12 + NumPy 2.5（Accelerate BLAS），macOS arm64，
10 核。也可以不安装，直接在仓库根目录用 `python3 -m sev_rank ...` 运行。

## 数据格式

`--data` 指向一个目录：

```
my_data/
├── features.npz        # 必需：数组 photo_id（字符串）与 X（float64 [N, d]）
├── groups.jsonl        # 可选：每组一行 {"group_id": "G1", "weight": 1.0}
└── rounds/              # 推荐：每轮一个 .jsonl 文件，文件名即轮次顺序
    ├── 00_r0.jsonl
    ├── 01_r1_empty.jsonl   # 空文件 = 本轮没有任何有效比较
    └── 02_r2.jsonl
```

`features.npz` 也支持键名 `ids/photo_ids` 与 `X/features/vectors`；
特征也可以是 `features.csv`（首列 `photo_id`，其余列为数值特征）或
`features.npy` + `photo_ids.txt`。

每个比较行的规范字段：

```json
{"cmp_id": "c-0001", "group_id": "G1", "higher": "photo_007", "lower": "photo_012"}
```

- `higher`：更严重的照片（期望得分更高）；`lower`：较轻的照片（常为组内对照）。
- `cmp_id`：比较记录的稳定唯一 ID（恢复与重放对应关系的基础，不能缺、不能重复）。
- `group_id` 必须出现在 `groups.jsonl`（除非加 `--auto-register-groups`，
  未声明组按权重 1 处理）；端点照片必须存在于特征表。
- 也兼容 `a/b + winner/label` 这类写法（`winner` 取 `a`/`b`/`photo_a`/
  `1`/`a>b` 等）。
- 另支持单文件布局 `rounds.jsonl`（每行带 `round_id`，可用
  `rounds_manifest.json` 声明空轮与顺序）或单个 `comparisons.jsonl`
  （视为唯一一轮）。

**顺序无关**：载入后照片按 ID 字典序、组按 `group_id`、组内比较按
`cmp_id` 规范排序；文件里行的排列、组块的排列都不影响计算与哈希。
轮次之间的业务先后由 `rounds/` 文件名排序（或 `rounds.jsonl` 中
`round_id` 首次出现顺序）决定，这是训练序列的一部分。

把你们自己的特征接进来时，只需把特征提取结果存成上面的 `features.npz`，
把标注整理成 `rounds/*.jsonl`；照片 ID 用你们台账里的稳定编号即可。

## 快速开始

```bash
# 1) 生成一份刻意包含长组/短组/零权重组/缺标组/空轮/大小批差异的演示数据
python3 -m sev_rank make-data --out work/demo --kind small

# 2) 校验数据并查看每轮比较计数
python3 -m sev_rank check-data --data work/demo

# 3) 单进程参照训练
python3 -m sev_rank train --data work/demo --run-dir work/runs/w1 --workers 1

# 4) 2/3/4 进程并行训练（相同 seed，数值与 w1 逐位一致）
python3 -m sev_rank train --data work/demo --run-dir work/runs/w4 --workers 4

# 5) 核对运行记录，并用原始数据重放全部轮次
python3 -m sev_rank reconcile --run-dir work/runs/w4 --recompute

# 6) 内置快速自检（梯度有限差分 + 1/2/3/4 对齐 + 空轮）
python3 -m sev_rank selftest

# 7) 10 万张特征稳态吞吐基准（同时跑 w=1 基线与 w=4 并行）
python3 -m sev_rank bench --photos 100000 --dim 32 --workers 4 --out work/bench.json

# 8) 一键端到端验收（上述全部，含崩溃恢复与行序重放，产出 JSON 报告）
python3 scripts/acceptance.py
```

训练参数：`--seed`（初始权重种子，默认固定）、`--lr`（每轮一次全量更新的
学习率，默认 0.2）、`--l2`（权重衰减，默认 0）、`--init-file`（指定初始
权重 `model.npz`，保证“相同初始状态”）、`--max-rounds`（调试用）。

## 输出产物与恢复点

`--run-dir` 目录：

| 文件 | 内容 |
| --- | --- |
| `config.json` | 全部超参、数据目录、特征/标注/整库的**规范哈希**、版本信息 |
| `updates.jsonl` | 每轮一条记录（含空轮），哈希链（`prev_record_sha256`/`record_hash`），逐轮损失、梯度范数、更新量、前后参数哈希、每组 `n_pairs/loss/grad_sha256`、耗时 |
| `checkpoint/model.npz` | 最近已提交轮次后的模型参数 |
| `checkpoint/checkpoint.json` | 游标、末轮 ID、末条记录哈希、参数哈希 |
| `run.json` | `running/completed/interrupted` 状态、pid、workers、提交进度 |
| `scores.npy` + `photo_ids.json` | 最终每张照片分数（行与 ID 对齐） |
| `scores.jsonl` | 便于肉眼核对的 `photo_id -> score` |

提交协议：先 append + flush + fsync 记录，再原子替换 checkpoint。恢复时以
`updates.jsonl` 的连续记录数为游标，checkpoint 仅作交叉校验；两者不一致时
以记录链为准。

### 中断恢复演练

```bash
# 工作进程在第 3 轮计算 g_long 时硬退出（退出码 2，run.json=interrupted）
python3 -m sev_rank train --data work/demo --run-dir work/runs/rec \
    --workers 4 --fault-round 3 --fault-group g_long
# 换 2 个进程从第 3 轮之后继续（已提交的 0~2 轮不重复；可省略 --data）
python3 -m sev_rank train --resume --run-dir work/runs/rec --workers 2

# 协调进程提交 2 轮后模拟被 kill（退出码 137）
python3 -m sev_rank train --data work/demo --run-dir work/runs/rec2 \
    --workers 2 --crash-after-committed 2
# 此时可以打乱 rounds/*.jsonl 里的行/组块顺序（规范哈希不变），再：
python3 -m sev_rank train --resume --run-dir work/runs/rec2 --workers 4
```

`reconcile --recompute` 会用 `config.json` 的初始状态与超参从数据重放所有
轮次，逐条比对记录中的标量与参数哈希——这就是“恢复点能从输出记录核对”。

## 模型与目标函数

线性打分 `s(x) = x·w + b`（bias 在成对差值中抵消，仅用于出分）。对组内
更严重照片 `h` 与较轻照片 `l`，令 `Δ = s(h) − s(l)`，使用成对 logistic
损失 `softplus(-Δ) = log(1+e^{-Δ})`，梯度 `(sigmoid(Δ)−1)(x_h−x_l)`
（解析梯度已用中心有限差分验证，误差 ~1e-10）。

一轮目标量：

```
L = Σ_g  weight_g · (1 / n_g) · Σ_{c∈g} softplus(-Δ_c)
w ← w − lr · (Σ_g ∇L_g + l2·w)
```

即**先在组内对成对损失取均值、再乘组权重、最后按规范组序求和**。这样长组
不会因为比较对数多而淹没短组，组权重表达业务优先级；`weight=0` 的组保留
全部比较记录但不贡献梯度。每一轮业务样本对应一次确定性全量更新（无随机
shuffle、无采样），因此同一输入序列的训练轨迹可复现。

## 为什么跨进程数能逐位对齐（关键设计）

- **规范顺序唯一**：所有归约顺序由 ID 排序决定，不依赖文件行序、字典序
  遍历或进程返回顺序。
- **进程只算逐组贡献**：每个工作进程对自己负责的连续组区间调用同一个
  向量化核，回传每组的 `loss_g/grad_g`；协调进程按规范组位置回填后做
  唯一一次归约。2/3/4 进程与单进程执行的每组运算完全相同。
- **避开形状相关的 BLAS 归约**：行点积没有用 `D @ w`（Accelerate 会按
  批行数选择不同内核，同一行在整轮/分片形状下可能差 1 ulp），而是沿固定
  维度 d 做 `sum(D * w)`，归约顺序只取决于 d。这是本项目实测中抓到并
  修掉的第一个“跨进程数 1e-16 漂移”。
- **进程池选型**：使用 `ProcessPoolExecutor`（fork）而非裸
  `multiprocessing.Pool`——本机 Python 3.12 下 worker 被 `os._exit`/
  信号 abrupt 终止时，裸 `Pool.map` 会永久等待；`ProcessPoolExecutor`
  会立即抛 `BrokenProcessPool`，使训练能落 `interrupted` 状态并恢复。
- **稳态性能**：进程池跨轮复用；BLAS/OpenMP 线程数在导入 NumPy 前固定为
  1，避免“进程 × BLAS 线程”超订；热路径用分段 `reduceat` 与大数组切片
  传参，避免几千个小组的 Python 调用和小数组 IPC。

## 测试

```bash
python3 -m unittest discover -s tests -v     # 13 个用例
python3 -m sev_rank selftest                  # 快速自检
python3 scripts/acceptance.py                 # 全链路验收（含性能与恢复演练）
```

最近一次完整验收与基准数字见 `docs/VERIFICATION.md`。

## 目录结构

```
sev_rank/
  canonical.py    数据布局加载、ID 校验、规范排序/哈希、PackedRound 分段打包
  model.py        线性排序模型、成对 logistic 损失、逐组/分段贡献核
  parallel.py     连续区间确定性分片、ProcessPoolExecutor 池、故障注入
  engine.py       单轮更新、Trainer 主循环、提交/检查点/恢复
  records.py      哈希链记录、原子 checkpoint、scores、reconcile 重放核对
  bench.py        10 万特征稳态吞吐基准（多窗口中位数）
  synthesize.py   演示/基准合成数据（刁钻拓扑与 10 万规模）
  selftest.py     内置自检
  cli.py          命令行入口
scripts/
  acceptance.py    五条需求的端到端验收（子进程级，产出 JSON 报告）
tests/            unittest 套件
docs/VERIFICATION.md  实测证据
```

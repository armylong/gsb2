# 纸带烘干线 · 轴序列批训练 / 批推断的确定性数值对齐

题目场景: 纸带烘干线上每根轴只留下一小串温度、速度观测, 要用它预测下一个调节量。
以前一根轴一根轴核对; 把长短不一的轴拼成批一起练时, 空位置被填了数、padding
污染了序列状态, 实际调节量跟着变; 中途中断后也找不到当时处理到哪根轴。

本仓库用 **纯 CPU + NumPy 的小模型模拟** 给出一套可核对的实现与证据:

- 掩码变长打包: padding 步直接 carry 状态, 占位填什么都不影响输出和梯度;
  通道级缺测用均值填补 + 实测位; 无监督点只作上下文、不进损失。
- 周期梯度累积 + 周期末一次确定性 SGD: 同一更新周期内任意分组、任意到达顺序,
  参数更新一致; 全空批不更新; 空段混入不改变有效样本的更新。
- 原编号 `rid` 贯穿输出映射、去重集合与检查点: 乱序到达按原编号核对;
  周期中途可快照落盘、新实例恢复继续; 同一根轴重送只计一次。
- 独立的逐根确定参考 (一维显式循环前向/反向) 与有限差分梯度校验;
  批路径与参考的最大绝对误差在 **1e-16 量级**, 远严于 1e-6 门限。
- 5 万根轴一轮 (每根 0–512 个有效位置, 含恰好 512 的长轴与 400 个空段),
  本框架额外工作内存峰值 **27.4 MiB**, 低于 160 MiB 预算。

无第三方依赖 (只需 `numpy>=1.24`), 不需要 pytest / torch / GPU。

## 快速复现

```bash
cd tasks/71337/repo
bash run_checks.sh
```

`run_checks.sh` 会:

1. 运行 `tests/test_core.py` 的 26 项核对 (梯度有限差分、单根/混批/乱序/占位、
   7 种分组更新一致性、全空批、暂停恢复与重送去重、确定性复现);
2. 运行 `python -m dryer_batch.cli records` 重新生成 `records/` 下全部证据
   (含 5 万根规模与 tracemalloc 内存测量, 约 2–4 分钟, 主要是内存插桩开销)。

也可以分步:

```bash
PYTHONPATH=src python3 tests/test_core.py            # 只跑测试, 约 10 秒
PYTHONPATH=src python3 -m dryer_batch.cli test      # 同上 (CLI 入口)
PYTHONPATH=src python3 -m dryer_batch.cli records   # 生成 records/ 全部 JSON/NPZ/MD
PYTHONPATH=src python3 -m dryer_batch.cli scale    # 只跑 5 万规模/内存记录
```

建议单线程 BLAS (`run_checks.sh` 已设置 `OMP/OPENBLAS/MKL_NUM_THREADS=1`)
以获得逐位可复现的求和次序; 即使多线程, 1e-6 的对齐门限也有十几个数量级余量。

## 目录结构

```
repo/
├── run_checks.sh                # 一键自查 + 证据再生
├── requirements.txt            # 仅 numpy
├── tests/
│   └── test_core.py             # 26 项核对的入口 (无 pytest 依赖)
├── src/dryer_batch/
│   ├── config.py                # 模型/训练超参、归一化常数、1e-6 与 160MiB 口径
│   ├── data.py                  # Roller、确定性模拟数据、掩码打包、有界分块
│   ├── model.py                 # 向量化掩码 GRU: 前向 / 手工反向 / 推断
│   ├── reference.py             # 逐根处理的独立确定参考 (oracle)
│   ├── trainer.py               # CycleTrainer: 周期累积、去重、快照/落盘/恢复
│   ├── infer.py                 # 按原编号输出的批推断
│   ├── naive.py                 # 刻意保留的无掩码朴素拼接反面对照
│   ├── scale.py                 # 5 万根规模 + 内存峰值 benchmark
│   ├── records.py               # records/ 证据生成器与 SUMMARY.md
│   ├── selftest.py              # 全部核对用例
│   ├── metrics.py               # 最大误差/指纹/JSON 工具
│   └── cli.py / __main__.py     # 命令行
└── records/                     # 已生成的模拟记录 (核对证据)
    ├── SUMMARY.md               # 五条要求 → 证据 → 实测数值总表
    ├── manifest.json            # 清单、环境、8 组核对判定
    ├── 01_inference_alignment.json
    ├── 02_grouping_update.json
    ├── 03_pause_resume.json
    ├── 04_reference_scenarios.json
    ├── 05_scale_50k_memory.json
    ├── 07_training_curve.json
    ├── reference_artifacts.npz  # 三个场景的 W0/W1 与逐编号输出数组
    └── checkpoint_example.npz    # 暂停点检查点实物 (可被 CycleTrainer.load_checkpoint 读回)
```

## 口径约定 (批路径与参考共用的唯一数学定义)

### 数据与掩码

每根轴 `Roller` 持有原编号 `rid`、长度 `L` 的归一化温/速序列、两通道实测位、
监督目标与监督位。每个时间位置的模型输入是 4 维:

```
[x_t] = [温度归一化值, 速度归一化值, 温度实测位, 速度实测位]
```

- 缺测通道的值槽填归一化均值 0, 实测位为 0; 模型可区分 "真实均值" 与 "缺测"。
- 打包成 `(B, Tmax, 4)` 稠密批时, padding 槽的值由 `pad_value` 任意填充
  (测试用 0 / 1234.5 / -999 / 0.777), 但 `pos_mask=False`。
- GRU 在 padding 步执行恒等 carry `h_t = h_{t-1}`, 反向时该步门控梯度按掩码清零。
- 损失只在 `sup_mask` 位置求和: `L = 0.5 Σ sup·(q−y)²`;
  有特征但无监督的真实位置仍参与序列递推 (上下文), 只是不产生损失。
- `L=0` 的空段没有观测, 输出初始零状态经线性头的值 `bo`, 确定且单根/混批一致。

### 小模型

隐藏维 8 的掩码 GRU + 线性头, 共 345 个 float64 参数; 固定种子 71337 初始化。
前向公式与反向推导在 `model.py` / `reference.py` 中各自独立实现,
并由 `selftest.A1` 用 113 个坐标的中心有限差分验证反向正确
(实测最大梯度误差 1.3e-10)。

### 更新周期 (分组/到达不变性的关键)

一个更新周期 = 对本轮全部**唯一**轴记录做一次掩码损失梯度累积:

1. 周期内所有权重固定在周期起始 `W0`; 每个分组前向+反向得到**求和**梯度并累加;
2. `finish_cycle` 时 `W1 = W0 − lr · G_sum / S`, `S` 为周期内监督点总数, `lr=0.1`;
3. `S=0` (一批全空或整轮无监督) 时不更新, 权重原样保留。

因为归约是可交换的求和 (float64 下仅有舍入次序差异), 把同一周期的数据切成
1/2/3/5/64 根的组、整批一块、或任意乱序到达, 周期末参数一致
(24 根核对语料上 7 种方案两两最大差 5.6e-17; 5 万规模 A/B 两种口径差 1.4e-16)。

> 这与 "每个分组各自 optimizer.step()" 的做法有本质区别: 后者的更新轨迹
> 会随分组大小/顺序变化, 无法满足 "同一更新周期无论怎么分组到达结果一致"。

### 原编号、去重与断点恢复

- 所有输出是 `{rid: 调节量}` 字典, 与输入顺序无关; `predict_rollers` 内部分块打包。
- `CycleTrainer` 维护周期内 `seen: set[rid]` 与 `seen_order`;
  `add_group/add_rollers` 先去重 (含同一次调用内的重复), 重送直接计入
  `duplicate_skipped`; 同号不同内容会记录到 `id_conflicts` 且仍按第一次为准。
- `snapshot()` 保存: 周期起始权重 `params_start`、暂停时刻权重 `params`
  (周期中途二者都等于 `W0`)、累计梯度 `grad_sum`、监督点数、已见编号顺序、
  分组台账与去重计数; `save_checkpoint` 写成单个压缩 `.npz` (元数据为 JSON),
  `CycleTrainer.load_checkpoint` 可在全新实例中无损恢复后继续。
- 核对场景 (`records/03_pause_resume.json`): 处理前 10 根后暂停;
  暂停权重与 W0 差为 0; 累计梯度与逐根参考前缀差 4.4e-16; 落盘往返梯度差为 0;
  恢复时重送 2 根前缀轴 + 整根重送 1 根均被拦截; 最终参数/输出与未中断完整轮
  及逐根参考的误差均 ≤ 1.1e-16。

## 记录怎么读

- `records/SUMMARY.md`: 五条具体要求与证据文件、实测数值的总表。
- `records/04_reference_scenarios.json` + `reference_artifacts.npz`:
  题目要求的三类逐根确定参考 —— **单步更新** (4 根, 含 L=1 与 L=512)、
  **完整一轮** (24 根长短不均语料)、**中断恢复**; 每个场景都有参考/批两条
  逐编号输出表与参数误差; npz 里保存 `w0_*`、`single_ref_*`/`single_batch_*`、
  `round_ref_*`/`round_batch_*`、`resume_*` 的实际参数数组和预测向量。
- `records/05_scale_50k_memory.json`: 50,000 根的长度直方图
  (400 空 / 40,000 短 / 8,000 中 / 1,600 长, 含 12 根恰好 512),
  调用方数组 36.95 MiB 与模型 2,568 B 均排除在预算外;
  tracemalloc 在调用方数据与初始模型创建后才启动, 测得额外峰值 27.412 MiB。
- `records/01_inference_alignment.json` 的 `naive_unmasked_baseline`:
  刻意保留的无掩码朴素拼接。同一组参数下, padding 填 0 与填 1234.5 时
  朴素输出最大漂移 **0.178**, 相对逐根参考最大偏差 **0.581**;
  掩码主路径对四种占位值的差异为 **0**。这正是题目描述的旧坑的可复现量化。
- `records/07_training_curve.json`: 24 根语料 25 个累积周期 (lr=0.6),
  平均 MSE 0.275 → 0.097, 说明掩码小模型与更新管线确实能学习。

## 作为库使用

```python
import sys; sys.path.insert(0, "src")
from dryer_batch import (
    ModelConfig, TrainConfig, generate_round_dataset,
    CycleTrainer, predict_rollers, init_params,
    reference_cycle,
)

cfg = ModelConfig(seed=71337)
data = generate_round_dataset(n=50_000, seed=71337)      # 调用方持有的原始轴数组

trainer = CycleTrainer(cfg, TrainConfig(lr=0.1))
report = trainer.add_rollers(data[:25_000])             # 乱序到达的前半批
ckpt = trainer.snapshot(); ckpt.save("cycle.npz")       # 中途暂停落盘

trainer2 = CycleTrainer.load_checkpoint("cycle.npz")    # 新进程/新实例恢复
trainer2.add_rollers(data[25_000:])                     # 继续; 重送旧 rid 自动忽略
result = trainer2.finish_cycle()                        # 周期末一次确定性 SGD

outputs = predict_rollers(result.params, data)          # {rid: 下一调节量}
ref = reference_cycle(sorted(data, key=lambda r: r.rid), init_params(cfg))
```

## 设计取舍说明

- 选择 **周期内梯度累积、周期末单次更新** 而不是每组一次优化器步:
  只有前者能在数学上保证 "同一更新周期的有效数据如何分组、如何到达, 更新结果一致",
  也让暂停点可以分别核对 "此前权重 (W0) / 尚未更新的累计量 / 已完成进度"。
- 批路径与逐根参考共用同一套公式定义但代码独立 (向量化 `(B,T,H)` 与一维显式循环),
  配合有限差分梯度校验, 避免 "测试和实现是同一段代码" 的自证问题。
- 内存不靠 "5 万根一次性张量化": 打包与 GRU 缓存都按 `B*Tmax` 有界分块
  (默认 64 根/块且稠密槽位 ≤ 65536), 最大单块打包缓冲约 1.3 MiB,
  全周期额外峰值实测 27.4 MiB。

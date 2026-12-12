# 任务 71337 模拟核对记录 — 纸带烘干线轴序列批训练/批推断

- 生成时间(UTC): 2026-12-12T00:33:24Z  
- 环境: Python 3.12.14 / NumPy 2.5.5 / macOS-27.2.1-arm64-arm-64bit  
- 数值口径: 全程 float64, 固定种子确定性随机; 对齐门限 **1e-06** (实际误差普遍 ~1e-16)  
- 生成耗时: 126.2s; 总判定: **全部通过 ✅**

## 五条要求 → 证据

| 要求 | 证据文件 | 关键实测 | 判定 |
|---|---|---|---|
| 1 确定性批训练/批推断, 原编号核对, 单根=混批 | `01_inference_alignment.json, 04_reference_scenarios.json` | 混批 vs 逐根参考 maxErr=5.55e-17; 乱序分块=5.55e-17 | PASS |
| 2 占位不污染; 无监督点/空段不改更新; 分组到达一致; 全空批 | `02_grouping_update.json, 01 (padding 对照)` | 7 种分组方案两两最大差=5.55e-17; 全空批权重差=0; 空段混入最差=2.78e-17; 朴素无掩码占位漂移=1.782e-01 | PASS |
| 3 周期中暂停/恢复; 重送只计一次; 权重/累计/进度分别核对 | `03_pause_resume.json, checkpoint_example.npz` | 暂停权重 vs W0=0; 前缀梯度 err=4.44e-16; 重复拦截=3 次; 恢复参数 err=5.55e-17 | PASS |
| 4 逐根确定参考: 单步/完整一轮/中断恢复 参数与输出 ≤1e-6 | `04_reference_scenarios.json, reference_artifacts.npz, tests/test_core.py` | single_step: 参数err=2.08e-17/输出err=5.55e-17; full_round: 参数err=2.78e-17/输出err=1.11e-16; interrupt_resume: 参数err=5.55e-17/输出err=1.11e-16 | PASS |
| 5 一轮 5 万根, 1..512 位+长轴+空段, 额外峰值 ≤160MiB | `05_scale_50k_memory.json` | 长度分布={'empty': 400, 'len_1_16': 40000, 'len_17_128': 8000, 'len_129_512': 1600, 'exact_512': 12, 'max_len': 512, 'total_positions': 1435123, 'total_supervised': 466202} | PASS |

## 内存与规模 (50,000 根)

- 长度桶: 空段 400 / 1-16 40000 / 17-128 8000 / 129-512 1600 (其中恰好 512 位 12); 总位置 1435123; 监督点 466202
- 调用方原始数组 36.95 MiB 与最终模型 2568 B 均按要求排除在预算外
- **本框架额外峰值 (tracemalloc, 调用方数据与模型建好后才开始计数): 27.407 MiB ≤ 160 MiB** (余量 132.59 MiB)
- 单块最大打包缓冲 1.313 MiB; 进程 ru_maxrss 205.62 MiB (含调用方数据/解释器, 仅旁证)
- A(到达序,64/块) 无插桩干净周期约 20s 量级; 本次 tracemalloc(栈深1) 测量下耗时 97.717s, 差值是内存追踪的插桩开销而非算法耗时; B(独立打乱) 干净周期 20.9s
- A vs B(独立打乱): 参数最大差 5.55e-17, 300 根分层探针输出最大差 1.67e-16

## 训练可学性

- 24 根语料 25 个累积更新周期 (lr=0.6): 起始平均 MSE 0.27468 -> 末轮 0.09748 (比值 0.355)。

## 产物文件

- `records/01_inference_alignment.json`
- `records/02_grouping_update.json`
- `records/03_pause_resume.json`
- `records/04_reference_scenarios.json`
- `records/05_scale_50k_memory.json`
- `records/07_training_curve.json`
- `records/SUMMARY.md`
- `records/checkpoint_example.npz`
- `records/manifest.json`
- `records/records_output.txt`
- `records/reference_artifacts.npz`
- `records/test_output.txt`

## 复现

```bash
cd tasks/71337/repo
bash run_checks.sh                 # 26 项自检 + 重新生成全部 records (含 5 万规模)
# 或分步:
PYTHONPATH=src python3 tests/test_core.py
PYTHONPATH=src python3 -m dryer_batch.cli test
PYTHONPATH=src python3 -m dryer_batch.cli records
PYTHONPATH=src python3 -m dryer_batch.cli scale
```

说明: `01` 中的 `naive_unmasked_baseline` 是刻意保留的无掩码反面对照, 用于量化 '空位置填数且不掩码' 对调节量的污染; 主路径全部使用掩码 carry。

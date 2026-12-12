"""纸带烘干线轴序列: 确定性批训练 / 批推断 / 断点恢复 (纯 CPU + NumPy)。

模块划分
--------
config      模型与训练的固定超参、物理量归一化常数
data        轴记录、确定性模拟数据生成、带掩码的变长打包
model       向量化掩码 GRU 小模型的前向 / 反向 (批路径)
reference   逐根处理的独立确定参考 (一维显式循环 oracle)
trainer     周期梯度累积训练器: 乱序到达、幂等去重、暂停/恢复检查点
infer       按原编号输出的批推断 (单根与混批等价)
selftest    全部对齐 / 边界 / 恢复测试 (不依赖 pytest)
records     生成 records/ 下的模拟核对记录与 SUMMARY.md
scale       5 万根轴规模与 160MiB 内存预算 benchmark
"""

from .config import ModelConfig, TrainConfig, NORM
from .data import Roller, PackedBatch, generate_round_dataset, generate_small_dataset, pack_rollers, chunk_groups, roller_fingerprint
from .model import init_params, batched_forward, batched_gradients, batched_predict, sgd_step, grad_like
from .reference import reference_cycle, reference_accumulate, reference_predict_all, apply_update
from .trainer import CycleTrainer, CycleCheckpoint, IngestReport, CycleResult
from .infer import predict_rollers
from .selftest import run_all as run_selftest

__all__ = [
    "ModelConfig",
    "TrainConfig",
    "NORM",
    "Roller",
    "PackedBatch",
    "generate_round_dataset",
    "generate_small_dataset",
    "pack_rollers",
    "chunk_groups",
    "roller_fingerprint",
    "init_params",
    "batched_forward",
    "batched_gradients",
    "batched_predict",
    "sgd_step",
    "grad_like",
    "reference_cycle",
    "reference_accumulate",
    "reference_predict_all",
    "apply_update",
    "CycleTrainer",
    "CycleCheckpoint",
    "IngestReport",
    "CycleResult",
    "predict_rollers",
    "run_selftest",
]

__version__ = "1.0.0"

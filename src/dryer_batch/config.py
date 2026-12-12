"""固定超参与物理量归一化常数。

所有随机性都由显式传入的 ``numpy.random.Generator`` 产生; 这里的常数是
整个模拟的唯一口径, 批路径与逐根参考必须共用同一套定义。
"""

from __future__ import annotations

from dataclasses import dataclass

# 温度(摄氏度)与速度(米/分)的固定归一化口径。
# 缺测通道以归一化后的 0 (即均值) 填补, 并通过 ok 位告知模型该值是填补的。
NORM = {
    "temp_mean": 85.0,
    "temp_scale": 20.0,
    "speed_mean": 40.0,
    "speed_scale": 10.0,
}

# 数值对齐门限 (任务要求: 与逐根参考最大绝对误差不超过百万分之一)。
ALIGN_TOL = 1e-6

# 内存预算: 不含调用方原始数组与最终模型的额外峰值 160 MiB。
MEMORY_BUDGET_MIB = 160.0
MEMORY_BUDGET_BYTES = int(MEMORY_BUDGET_MIB * 1024 * 1024)


@dataclass(frozen=True)
class ModelConfig:
    """小模型结构。

    每个时间位置 4 个输入:
        [温度归一化值, 速度归一化值, 温度实测位, 速度实测位]
    一个掩码 GRU (隐藏维 8), 末端线性头输出该位置的调节量预测。
    """

    feature_dim: int = 4
    hidden: int = 8
    seed: int = 71337

    def as_dict(self) -> dict:
        return {"feature_dim": self.feature_dim, "hidden": self.hidden, "seed": self.seed}


@dataclass(frozen=True)
class TrainConfig:
    """更新周期与打包预算。

    一个更新周期 = 对本轮全部唯一轴记录做一次掩码损失梯度累积,
    周期末用累计梯度 / 监督点数做一次确定性 SGD。周期内权重保持不变,
    所以数据如何分组、以什么顺序到达都不改变周期末参数。
    """

    lr: float = 0.1
    # 自动分块时每块最多多少根轴
    chunk_rollers: int = 64
    # 每块稠密槽位 B*Tmax 的上限 (控制前向缓存峰值)
    dense_slot_cap: int = 65536
    # padding 槽位填入的占位数值 (掩码路径必须对它完全不敏感)
    pad_value: float = 0.0
    cycle_id: str = "cycle-71337"

    def as_dict(self) -> dict:
        return {
            "lr": self.lr,
            "chunk_rollers": self.chunk_rollers,
            "dense_slot_cap": self.dense_slot_cap,
            "pad_value": self.pad_value,
            "cycle_id": self.cycle_id,
        }

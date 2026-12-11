"""阶段策略：声明每个参数组在本阶段冻结还是训练。

阶段（stage）是「冻结语义」和「数据归属」的共同边界：
- 策略与阶段绑定并持久化，接续训练时按同一策略解释冻结历史；
- 阶段内拒绝换特征列（schema_version 不一致直接报错），换列必须开新阶段；
- frozen 组在阶段入口留存参数校验和，训练期间反复复核，未更新部分数值不变。
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from enum import Enum

from .model import PARAM_GROUPS


class StagePhase(str, Enum):
    COLLECTING = "collecting"  # 可继续 ingest/confirm
    SEALED = "sealed"          # 已封存归属（confirmed_seq 已定），可训练
    CLOSED = "closed"          # 训练结束并交接，只读


@dataclass(frozen=True)
class StagePolicy:
    """一个阶段的训练约定。

    trainable_groups: 允许 SGD 更新的参数组；其余组必须保持冻结。
    lr / batch_size:  阶段内固定，写入台账，接续后不可改（改了就破坏复现）。
    feature_projection: 换列时从上一阶段 schema 投影到本阶段的列索引列表，
                        例如 [0, 2, -1] 表示新列 0/1 来自旧列 0/2，-1 表示补零列；
                        同一 schema 版本时为 None。
    """

    name: str
    schema_version: int
    trainable_groups: tuple[str, ...]
    lr: float
    batch_size: int
    feature_projection: tuple[int, ...] | None = None
    n_features: int | None = None  # 换列后的新维度；None 表示沿用当前契约

    def __post_init__(self):
        bad = [g for g in self.trainable_groups if g not in PARAM_GROUPS]
        if bad:
            raise ValueError(f"未知参数组 {bad}，合法组: {PARAM_GROUPS}")
        if len(set(self.trainable_groups)) != len(self.trainable_groups):
            raise ValueError("trainable_groups 存在重复")
        if self.lr <= 0 or self.batch_size <= 0:
            raise ValueError("lr 与 batch_size 必须为正数")
        if not self.trainable_groups:
            raise ValueError("至少需要一个训练组；整模型冻结没有意义")
        object.__setattr__(self, "trainable_groups", tuple(self.trainable_groups))

    @property
    def frozen_groups(self) -> tuple[str, ...]:
        return tuple(g for g in PARAM_GROUPS if g not in self.trainable_groups)

    def to_json(self) -> str:
        return json.dumps(
            {
                "name": self.name,
                "schema_version": self.schema_version,
                "trainable_groups": list(self.trainable_groups),
                "lr": self.lr,
                "batch_size": self.batch_size,
                "feature_projection": (
                    list(self.feature_projection)
                    if self.feature_projection is not None
                    else None
                ),
                "n_features": self.n_features,
            },
            ensure_ascii=False,
            sort_keys=True,
        )

    @classmethod
    def from_json(cls, raw: str) -> "StagePolicy":
        d = json.loads(raw)
        return cls(
            name=d["name"],
            schema_version=int(d["schema_version"]),
            trainable_groups=tuple(d["trainable_groups"]),
            lr=float(d["lr"]),
            batch_size=int(d["batch_size"]),
            feature_projection=(
                tuple(d["feature_projection"]) if d.get("feature_projection") is not None else None
            ),
            n_features=d.get("n_features"),
        )


def project_features(X, projection: tuple[int, ...] | None):
    """按阶段投影把旧 schema 特征映射到新 schema（-1 列补零）。"""
    import numpy as np

    if projection is None:
        return X
    out = np.zeros((X.shape[0], len(projection)), dtype=np.float64)
    for j, src in enumerate(projection):
        if src >= 0:
            out[:, j] = np.asarray(X, dtype=np.float64)[:, src]
    return out

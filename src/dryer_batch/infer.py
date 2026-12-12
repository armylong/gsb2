"""批推断入口: 任意乱序的轴记录 -> 按原编号取回预测调节量。

内部按有界预算分块打包, 所以 5 万根长轴也不会一次性构造稠密大张量。
单根调用与混批调用走的是同一个 :func:`batched_predict`, 数值一致。
"""

from __future__ import annotations

import numpy as np

from .config import TrainConfig
from .data import Roller, PackedBatch, chunk_groups, pack_rollers
from .model import batched_predict


def predict_rollers(
    params: dict[str, np.ndarray],
    rollers: list[Roller],
    *,
    config: TrainConfig | None = None,
    pad_value: float | None = None,
) -> dict[int, float]:
    """返回 ``{rid: 下一个调节量预测}``; 与输入顺序无关, 按原编号索引。"""
    cfg = config or TrainConfig()
    pv = cfg.pad_value if pad_value is None else pad_value
    out: dict[int, float] = {}
    for group in chunk_groups(rollers, cfg.chunk_rollers, cfg.dense_slot_cap):
        batch = pack_rollers(group, pad_value=pv)
        vals = batched_predict(params, batch)
        for rid, val in zip(batch.rids.tolist(), vals.tolist()):
            out[int(rid)] = float(val)
    if len(out) != len(rollers):
        seen = {r.rid for r in rollers}
        raise RuntimeError(f"推断输出数量 {len(out)} 与输入轴数 {len(rollers)} 不一致 "
                           f"(唯一编号 {len(seen)})")
    return out


def predict_packed(params: dict[str, np.ndarray], batch: PackedBatch) -> dict[int, float]:
    """对一个已经打包好的批推断, 返回按原编号的字典。"""
    vals = batched_predict(params, batch)
    return {int(rid): float(v) for rid, v in zip(batch.rids.tolist(), vals.tolist())}

"""刻意保留的 "朴素拼接" 反面对照 (仅用于演示 padding 污染, 不参与交付主路径)。

它模拟题目描述的旧坑: 把长短不一的轴拼成稠密批, 空位置填了数,
却不用 pos_mask 跳过 padding 步, 并且直接读最后一个时间槽的状态。
于是 padding 槽里填什么 (0、均值、任意数) 都会改变GRU状态与调节量。

``records/padding_demo.json`` 用它给出污染幅度的实测证据;
正式训练/推断路径一律走 :mod:`dryer_batch.model` 的掩码实现。
"""

from __future__ import annotations

import numpy as np

from .data import PackedBatch
from .model import sigmoid


def naive_batched_predict(params: dict[str, np.ndarray], batch: PackedBatch) -> np.ndarray:
    """无掩码 GRU: 对全部 Tmax 个槽位 (含 padding) 递推, 读最后一步。"""
    x = batch.x.transpose(1, 0, 2)          # (T,B,D)
    t_len, b_size, _ = x.shape
    h_dim = params["Wh"].shape[0]
    hh = 2 * h_dim
    wx, wh, b = params["Wx"], params["Wh"], params["b"]
    wo_vec = params["wo"][:, 0]
    h = np.zeros((b_size, h_dim), dtype=np.float64)
    for t in range(t_len):
        xt = x[t]
        pre_rz = xt @ wx[:, :hh] + h @ wh[:, :hh] + b[:hh]
        r = sigmoid(pre_rz[:, :h_dim])
        z = sigmoid(pre_rz[:, h_dim:hh])
        pre_n = xt @ wx[:, hh:] + (r * h) @ wh[:, hh:] + b[hh:]
        n = np.tanh(pre_n)
        h = (1.0 - z) * h + z * n
    return h @ wo_vec + float(params["bo"][0])

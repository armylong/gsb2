"""逐根处理的确定性参考实现 (oracle)。

这是任务要求的 "逐根处理确定参考": 一次只处理一根轴, 时间维用
一维向量显式循环, 前向/反向公式与 :mod:`dryer_batch.model` 相同但
代码路径独立 (不经过任何打包/批矩阵运算)。所有对齐核对都以它为准,
门限 ``ALIGN_TOL = 1e-6``。

周期语义与批训练一致: 周期内各轴都在周期起始权重上求梯度并累加,
周期末统一除以监督点总数做一次 SGD。
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from .data import Roller
from .model import sigmoid, grad_like, add_grads, sgd_step


@dataclass
class ReferenceCycle:
    params_start: dict[str, np.ndarray]
    params_end: dict[str, np.ndarray]
    grad_sum: dict[str, np.ndarray]
    point_count: int
    predictions_at_start: dict[int, float]
    predictions_at_end: dict[int, float]
    updated: bool
    order: list[int] = field(default_factory=list)


def _feature_matrix(r: Roller) -> np.ndarray:
    """构造与打包口径一致的 (L,4) 特征矩阵 (缺测通道值置 0)。"""
    L = r.length
    temp = np.where(r.temp_ok, np.asarray(r.temp, dtype=np.float64), 0.0)
    speed = np.where(r.speed_ok, np.asarray(r.speed, dtype=np.float64), 0.0)
    return np.stack(
        [temp, speed, r.temp_ok.astype(np.float64), r.speed_ok.astype(np.float64)],
        axis=1,
    )


def reference_predict_roller(params: dict[str, np.ndarray], r: Roller) -> float:
    """逐根前向推断; 空段返回初始零状态的线性头值 bo。"""
    if r.length == 0:
        return float(params["bo"][0])
    wx, wh, b = params["Wx"], params["Wh"], params["b"]
    wo = params["wo"][:, 0]
    h = np.zeros(wh.shape[0], dtype=np.float64)
    xmat = _feature_matrix(r)
    hh = wh.shape[1] // 3
    for t in range(r.length):
        x = xmat[t]
        pre_rz = x @ wx[:, : 2 * hh] + h @ wh[:, : 2 * hh] + b[: 2 * hh]
        r_gate = sigmoid(pre_rz[:hh])
        z_gate = sigmoid(pre_rz[hh : 2 * hh])
        pre_n = x @ wx[:, 2 * hh :] + (r_gate * h) @ wh[:, 2 * hh :] + b[2 * hh :]
        n_cand = np.tanh(pre_n)
        h = (1.0 - z_gate) * h + z_gate * n_cand
    return float(h @ wo + params["bo"][0])


def reference_predict_all(
    params: dict[str, np.ndarray], rollers: list[Roller]
) -> dict[int, float]:
    return {r.rid: reference_predict_roller(params, r) for r in rollers}


def roller_reference_grad(
    params: dict[str, np.ndarray], r: Roller
) -> tuple[dict[str, np.ndarray], int, float]:
    """单根轴的前向 + 手工反向, 返回 (该轴求和梯度, 监督点数, 末端预测)。"""
    grad = grad_like(params)
    if r.length == 0:
        # 空段: 无任何位置, 不产生梯度; 输出口径见 reference_predict_roller。
        return grad, 0, float(params["bo"][0])

    wx, wh, b = params["Wx"], params["Wh"], params["b"]
    wo = params["wo"][:, 0]
    h_dim = wh.shape[0]
    hh = 2 * h_dim

    xmat = _feature_matrix(r)
    sup = np.asarray(r.sup, dtype=bool)
    target = np.asarray(r.target, dtype=np.float64)

    h_after = np.zeros((r.length, h_dim), dtype=np.float64)
    r_store = np.zeros((r.length, h_dim), dtype=np.float64)
    z_store = np.zeros((r.length, h_dim), dtype=np.float64)
    n_store = np.zeros((r.length, h_dim), dtype=np.float64)
    q_store = np.zeros(r.length, dtype=np.float64)

    h = np.zeros(h_dim, dtype=np.float64)
    for t in range(r.length):
        x = xmat[t]
        pre_rz = x @ wx[:, :hh] + h @ wh[:, :hh] + b[:hh]
        r_gate = sigmoid(pre_rz[:h_dim])
        z_gate = sigmoid(pre_rz[h_dim:hh])
        pre_n = x @ wx[:, hh:] + (r_gate * h) @ wh[:, hh:] + b[hh:]
        n_cand = np.tanh(pre_n)
        h = (1.0 - z_gate) * h + z_gate * n_cand
        h_after[t] = h
        r_store[t] = r_gate
        z_store[t] = z_gate
        n_store[t] = n_cand
        q_store[t] = h @ wo + params["bo"][0]

    # 反向 (一维向量口径)
    dh_state = np.zeros(h_dim, dtype=np.float64)
    for t in range(r.length - 1, -1, -1):
        dq = float(sup[t]) * (q_store[t] - target[t])
        h_cur = h_after[t]
        h_prev = h_after[t - 1] if t > 0 else np.zeros(h_dim, dtype=np.float64)
        x = xmat[t]
        r_gate, z_gate, n_cand = r_store[t], z_store[t], n_store[t]

        grad["wo"][:, 0] += h_cur * dq
        grad["bo"][0] += dq

        dh_out = dq * wo + dh_state

        dz = dh_out * (n_cand - h_prev)
        dn = dh_out * z_gate
        dpn = dn * (1.0 - n_cand * n_cand)
        dr_out = (dpn @ wh[:, hh:].T) * h_prev
        dpr = dr_out * r_gate * (1.0 - r_gate)
        dpz = dz * z_gate * (1.0 - z_gate)

        grad["Wx"][:, :h_dim] += np.outer(x, dpr)
        grad["Wx"][:, h_dim:hh] += np.outer(x, dpz)
        grad["Wx"][:, hh:] += np.outer(x, dpn)
        grad["b"][:h_dim] += dpr
        grad["b"][h_dim:hh] += dpz
        grad["b"][hh:] += dpn

        grad["Wh"][:, :h_dim] += np.outer(h_prev, dpr)
        grad["Wh"][:, h_dim:hh] += np.outer(h_prev, dpz)
        grad["Wh"][:, hh:] += np.outer(r_gate * h_prev, dpn)

        dh_prev = (
            dh_out * (1.0 - z_gate)
            + (dpn @ wh[:, hh:].T) * r_gate
            + dpr @ wh[:, :h_dim].T
            + dpz @ wh[:, h_dim:hh].T
        )
        dh_state = dh_prev

    return grad, int(sup.sum()), float(q_store[-1])


def reference_accumulate(
    rollers: list[Roller], params: dict[str, np.ndarray]
) -> tuple[dict[str, np.ndarray], int, dict[int, float]]:
    """按给定顺序逐根累加周期梯度 (不做参数更新)。"""
    grad_sum = grad_like(params)
    point_count = 0
    predictions: dict[int, float] = {}
    for r in rollers:
        g_i, s_i, pred = roller_reference_grad(params, r)
        add_grads(grad_sum, g_i)
        point_count += s_i
        predictions[r.rid] = pred
    return grad_sum, point_count, predictions


def canonical_order(rollers: list[Roller]) -> list[Roller]:
    """完整一轮的确定参考顺序: 按原编号升序。"""
    return sorted(rollers, key=lambda r: r.rid)


def apply_update(
    params_start: dict[str, np.ndarray],
    grad_sum: dict[str, np.ndarray],
    point_count: int,
    lr: float = 0.1,
) -> dict[str, np.ndarray]:
    """逐根参考口径的周期末 SGD (与训练器共用同一更新定义)。"""
    return sgd_step(params_start, grad_sum, point_count, lr)


def reference_cycle(
    rollers: list[Roller],
    params_start: dict[str, np.ndarray],
    lr: float = 0.1,
    *,
    canonical: bool = True,
) -> ReferenceCycle:
    """完整一个更新周期的逐根参考: 累加 -> 一次 SGD -> 更新后输出。"""
    ordered = canonical_order(rollers) if canonical else list(rollers)
    grad_sum, point_count, preds_start = reference_accumulate(ordered, params_start)
    params_end = sgd_step(params_start, grad_sum, point_count, lr)
    preds_end = reference_predict_all(params_end, ordered)
    return ReferenceCycle(
        params_start={k: v.copy() for k, v in params_start.items()},
        params_end=params_end,
        grad_sum=grad_sum,
        point_count=point_count,
        predictions_at_start=preds_start,
        predictions_at_end=preds_end,
        updated=point_count > 0,
        order=[r.rid for r in ordered],
    )

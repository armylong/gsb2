"""向量化的掩码 GRU 小模型 (NumPy, float64, CPU)。

参数口径 (与 :mod:`dryer_batch.reference` 的逐根实现完全一致):

    r_t = sigmoid(x_t Wx_r + h_{t-1} Wh_r + b_r)
    z_t = sigmoid(x_t Wx_z + h_{t-1} Wh_z + b_z)
    n_t = tanh(x_t Wx_n + (r_t * h_{t-1}) Wh_n + b_n)
    h_t = (1 - z_t) h_{t-1} + z_t n_t

打包批里 ``pos_mask=False`` 的 padding 时间步执行恒等 carry
(``h_t = h_{t-1}``), 且反向时该步门控梯度按掩码清零, 所以占位数值
(调用方在 padding 槽里填什么) 既不影响输出也不影响梯度。

损失只在 ``sup_mask`` 位置求和:
    L = 0.5 * sum_{b,t: sup} (q_{b,t} - y_{b,t})^2
本模块返回的梯度是**求和**梯度; 周期末由训练器除以监督点总数做均值化。
"""

from __future__ import annotations

import numpy as np

from .config import ModelConfig
from .data import PackedBatch


def sigmoid(x: np.ndarray) -> np.ndarray:
    # 稳定 sigmoid; 输入尺度很小, 仍用分段写法避免任何溢出路径。
    out = np.empty_like(x, dtype=np.float64)
    pos = x >= 0
    out[pos] = 1.0 / (1.0 + np.exp(-x[pos]))
    ex = np.exp(x[~pos])
    out[~pos] = ex / (1.0 + ex)
    return out


def init_params(cfg: ModelConfig | None = None) -> dict[str, np.ndarray]:
    """确定性初始化; 批路径与逐根参考用同一 cfg.seed 得到同一组初值。"""
    cfg = cfg or ModelConfig()
    rng = np.random.default_rng(cfg.seed)
    d, h = cfg.feature_dim, cfg.hidden
    params = {
        "Wx": rng.standard_normal((d, 3 * h)).astype(np.float64) * np.sqrt(1.0 / d),
        "Wh": rng.standard_normal((h, 3 * h)).astype(np.float64) * np.sqrt(1.0 / h),
        "b": np.zeros(3 * h, dtype=np.float64),
        "wo": (rng.standard_normal((h, 1)) * np.sqrt(1.0 / h)).astype(np.float64),
        "bo": np.zeros((1,), dtype=np.float64),
    }
    return params


def grad_like(params: dict[str, np.ndarray]) -> dict[str, np.ndarray]:
    return {k: np.zeros_like(v) for k, v in params.items()}


def add_grads(acc: dict[str, np.ndarray], grad: dict[str, np.ndarray]) -> None:
    for k in acc:
        acc[k] += grad[k]


def sgd_step(
    params: dict[str, np.ndarray],
    grad_sum: dict[str, np.ndarray],
    point_count: int,
    lr: float,
) -> dict[str, np.ndarray]:
    """用周期累计的求和梯度做一次确定性 SGD (除以监督点总数)。"""
    if point_count <= 0:
        return {k: v.copy() for k, v in params.items()}
    scale = lr / float(point_count)
    return {k: v - scale * grad_sum[k] for k, v in params.items()}


def batched_forward(
    params: dict[str, np.ndarray], batch: PackedBatch
) -> tuple[np.ndarray, dict]:
    """掩码 GRU 前向。

    返回 ``Q`` 形状 ``(T, B)`` (每个时间位置的调节量预测) 与反向所需缓存。
    """
    x = batch.x.transpose(1, 0, 2)          # (T, B, D)
    pos = batch.pos_mask.T                    # (T, B)
    sup = batch.sup_mask.T                    # (T, B)
    y = batch.y.T                             # (T, B)

    t_len, b_size, _ = x.shape
    h_dim = params["Wh"].shape[0]
    wx, wh, b = params["Wx"], params["Wh"], params["b"]
    wo_vec = params["wo"][:, 0]
    bo_val = float(params["bo"][0])
    hh = 2 * h_dim

    h_traj = np.zeros((t_len + 1, b_size, h_dim), dtype=np.float64)
    r_traj = np.zeros((t_len, b_size, h_dim), dtype=np.float64)
    z_traj = np.zeros((t_len, b_size, h_dim), dtype=np.float64)
    n_traj = np.zeros((t_len, b_size, h_dim), dtype=np.float64)

    for t in range(t_len):
        xt = x[t]                              # (B, D)
        h_prev = h_traj[t]                     # (B, H)

        pre_rz = xt @ wx[:, :hh] + h_prev @ wh[:, :hh] + b[:hh]
        r = sigmoid(pre_rz[:, :h_dim])
        z = sigmoid(pre_rz[:, h_dim:hh])

        pre_n = xt @ wx[:, hh:] + (r * h_prev) @ wh[:, hh:] + b[hh:]
        n = np.tanh(pre_n)

        h_new = (1.0 - z) * h_prev + z * n
        active = pos[t][:, None]               # (B,1)
        h_cur = np.where(active, h_new, h_prev)

        h_traj[t + 1] = h_cur
        r_traj[t] = r
        z_traj[t] = z
        n_traj[t] = n

    q = np.einsum("tbh,h->tb", h_traj[1:], wo_vec) + bo_val
    cache = {
        "x": x, "pos": pos, "sup": sup, "y": y,
        "Ht": h_traj, "R": r_traj, "Z": z_traj, "N": n_traj, "Q": q,
    }
    return q, cache


def batched_loss_sum(params: dict[str, np.ndarray], batch: PackedBatch) -> float:
    q, cache = batched_forward(params, batch)
    err = q - cache["y"]
    return 0.5 * float(np.sum(cache["sup"] * err * err))


def batched_gradients(
    params: dict[str, np.ndarray], batch: PackedBatch
) -> dict[str, np.ndarray]:
    """计算整个分组在掩码损失上的**求和**梯度 (对 B 与 T 全部求和)。"""
    _, c = batched_forward(params, batch)
    x = c["x"]            # (T,B,D)
    pos = c["pos"]        # (T,B)
    sup = c["sup"]        # (T,B)
    y = c["y"]            # (T,B)
    h_traj, r_traj, z_traj, n_traj, q = c["Ht"], c["R"], c["Z"], c["N"], c["Q"]

    t_len, b_size, _ = x.shape
    h_dim = params["Wh"].shape[0]
    hh = 2 * h_dim
    wx, wh = params["Wx"], params["Wh"]
    wo_vec = params["wo"][:, 0]

    grad = grad_like(params)

    d_q = sup * (q - y)                     # 0.5 e^2 -> e; 无监督点自动为 0
    grad["wo"] = np.einsum("tb,tbh->h", d_q, h_traj[1:]).reshape(h_dim, 1)
    grad["bo"][0] = float(d_q.sum())

    d_h_head = d_q[:, :, None] * wo_vec[None, None, :]   # (T,B,H)
    dh_state = np.zeros((b_size, h_dim), dtype=np.float64)

    for t in range(t_len - 1, -1, -1):
        dh_out = d_h_head[t] + dh_state      # 对 Ht[t+1] 的梯度
        h_prev = h_traj[t]
        r, z, n = r_traj[t], z_traj[t], n_traj[t]
        active = pos[t][:, None].astype(np.float64)   # (B,1)

        # --- GRU 各门反向 (先按全部行算, 再用 active 屏蔽 padding 行) ---
        dz = dh_out * (n - h_prev)
        dn = dh_out * z
        dpn = dn * (1.0 - n * n)

        # r 只通过候选态的 r*h_prev 进入; 先得到对 r 输出的梯度, 再过 sigmoid。
        dr_out = dpn @ wh[:, hh:].T * h_prev
        dpr = dr_out * r * (1.0 - r)
        dpz = dz * z * (1.0 - z)

        dpr_m = dpr * active
        dpz_m = dpz * active
        dpn_m = dpn * active

        xt = x[t]                           # (B,D)
        grad["Wx"][:, :h_dim] += xt.T @ dpr_m
        grad["Wx"][:, h_dim:hh] += xt.T @ dpz_m
        grad["Wx"][:, hh:] += xt.T @ dpn_m
        grad["b"][:h_dim] += dpr_m.sum(axis=0)
        grad["b"][h_dim:hh] += dpz_m.sum(axis=0)
        grad["b"][hh:] += dpn_m.sum(axis=0)

        grad["Wh"][:, :h_dim] += h_prev.T @ dpr_m
        grad["Wh"][:, h_dim:hh] += h_prev.T @ dpz_m
        u_cand = r * h_prev
        grad["Wh"][:, hh:] += u_cand.T @ dpn_m

        # 传到 Ht[t] 的梯度: 活跃行走完整 GRU 反向; padding 步是恒等 carry。
        dh_gru = (
            dh_out * (1.0 - z)
            + (dpn @ wh[:, hh:].T) * r
            + dpr @ wh[:, :h_dim].T
            + dpz @ wh[:, h_dim:hh].T
        )
        dh_prev = active * dh_gru + (1.0 - active) * dh_out
        dh_state = dh_prev

    return grad


def batched_predict(params: dict[str, np.ndarray], batch: PackedBatch) -> np.ndarray:
    """返回批内每根轴在其最后一个有效位置的调节量预测, 形状 (B,)。

    空段 (L=0) 没有观测, 输出初始零状态经线性头的值 ``bo``,
    这是掩码口径下唯一确定且与逐根参考一致的空段输出。
    """
    _, cache = batched_forward(params, batch)
    h_traj = cache["Ht"]
    wo_vec = params["wo"][:, 0]
    bo_val = float(params["bo"][0])
    out = np.empty(batch.batch_size, dtype=np.float64)
    for b, length in enumerate(batch.lengths):
        L = int(length)
        if L == 0:
            out[b] = bo_val
        else:
            out[b] = float(h_traj[L, b] @ wo_vec + bo_val)
    return out

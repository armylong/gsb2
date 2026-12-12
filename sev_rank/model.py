"""线性排序小模型与逐组数值贡献。

模型对每张照片给一个分数::

    score(x) = x · w + b

标注是组内成对比较：``higher`` 比 ``lower`` 更严重，令
``Δ = score(higher) - score(lower)``，使用 RankNet / Bradley-Terry 式
成对 logistic 损失::

    L_pair = softplus(-Δ) = log(1 + exp(-Δ))

其对 Δ 的导数为 ``sigmoid(Δ) - 1``（稳定实现，无溢出）。

一轮的目标量按“组权重 × 组内成对均值”累加：长组不会因为对数多而天然
压过短组，组权重再决定组间优先级。所有浮点归约都在 ``float64`` 下按
固定规范顺序进行，保证不同进程数下逐次更新可对齐。
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass

import numpy as np

from .canonical import PreparedGroup, PackedRound, hash_float_array
from . import MODEL_KIND


def stable_softplus_neg(x: np.ndarray) -> np.ndarray:
    """softplus(-x) = max(-x, 0) + log(1 + exp(-|-x|))，对任意有限 x 稳定。"""
    return np.maximum(-x, 0.0) + np.log1p(np.exp(-np.abs(x)))


def stable_sigmoid(x: np.ndarray) -> np.ndarray:
    return 0.5 * (1.0 + np.tanh(0.5 * x))


@dataclass
class GroupResult:
    """一个组在一轮中的贡献（计算结果，跨进程回传的最小单位）。"""

    group_id: str
    weight: float
    n_pairs: int
    loss: float          # 已乘组权重的组内平均损失（标量）
    grad: np.ndarray     # 已乘组权重的组内平均梯度，shape=[d]，float64

    def grad_hash(self) -> str:
        return hash_float_array(self.grad)


def compute_group_contribution(
    group: PreparedGroup,
    X: np.ndarray,
    w: np.ndarray,
) -> GroupResult:
    """计算单个组的损失与对 w 的梯度（纯函数，单进程/工作进程走同一代码）。"""
    if group.n_pairs == 0:
        return GroupResult(group.group_id, group.weight, 0, 0.0, np.zeros_like(w))

    x_higher = X[group.hi]          # [m, d]
    x_lower = X[group.lo]          # [m, d]
    delta_x = x_higher - x_lower   # [m, d] 特征差

    delta = delta_x @ w             # [m] 分数差（bias 在差值中抵消）

    pair_loss = stable_softplus_neg(delta)
    # d L / d delta = sigmoid(delta) - 1
    coef = stable_sigmoid(delta) - 1.0

    pair_grad = coef[:, None] * delta_x          # [m, d]
    mean_grad = pair_grad.sum(axis=0, dtype=np.float64) / group.n_pairs
    mean_loss = float(pair_loss.sum(dtype=np.float64) / group.n_pairs)

    grad = group.weight * mean_grad
    loss = float(group.weight * mean_loss)
    return GroupResult(
        group_id=group.group_id,
        weight=float(group.weight),
        n_pairs=group.n_pairs,
        loss=loss,
        grad=np.ascontiguousarray(grad, dtype=np.float64),
    )


def contributions_core(
    hi: np.ndarray,
    lo: np.ndarray,
    weights: np.ndarray,
    counts: np.ndarray,
    offsets: np.ndarray,
    X: np.ndarray,
    w: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """分段向量化逐组贡献核（单进程与每个工作进程调用同一个函数）。

    ``offsets`` 为 [G+1] 段偏移（本调用内第一段从 0 开始）；返回
    ``(losses[G], grads[G, d])``，行顺序与传入的组顺序一致。
    """
    g = len(counts)
    d = w.shape[0]
    if g == 0:
        return (
            np.zeros(0, dtype=np.float64),
            np.zeros((0, d), dtype=np.float64),
        )

    delta_x = X[hi] - X[lo]                      # [M, d]
    # 行点积沿固定维度 d 归约：顺序只取决于 d，与当前打包批的行数 M 无关。
    # 不能直接用 ``delta_x @ w``：BLAS gemv 会按 M 选择不同内核，同一行在
    # “整轮打包”和“分片打包”下可能差 1 ulp，破坏跨进程数的逐位对齐。
    delta = np.sum(delta_x * w[None, :], axis=1, dtype=np.float64)
    pair_loss = stable_softplus_neg(delta)
    coef = stable_sigmoid(delta) - 1.0

    pair_grad = coef[:, None] * delta_x          # [M, d]

    starts = offsets[:-1]
    seg_grad = np.add.reduceat(pair_grad, starts, axis=0, dtype=np.float64)
    seg_loss = np.add.reduceat(pair_loss, starts, dtype=np.float64)

    counts_f = counts.astype(np.float64)
    mean_grad = seg_grad / counts_f[:, None]
    mean_loss = seg_loss / counts_f

    grads = weights[:, None] * mean_grad
    losses = weights * mean_loss
    return (
        np.ascontiguousarray(losses, dtype=np.float64),
        np.ascontiguousarray(grads, dtype=np.float64),
    )


def packed_group_contributions(
    pack: PackedRound,
    X: np.ndarray,
    w: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """整轮打包的逐组贡献，行顺序与 ``pack.group_ids`` 一致。"""
    return contributions_core(
        pack.hi, pack.lo, pack.weights, pack.counts, pack.offsets, X, w
    )


class LinearRankModel:
    """``score = X @ w + b`` 的线性排序模型（b 不参与成对损失，仅用于出分）。"""

    kind = MODEL_KIND

    def __init__(self, dim: int, w: np.ndarray | None = None, bias: float = 0.0):
        self.dim = int(dim)
        if w is None:
            self.w = np.zeros(self.dim, dtype=np.float64)
        else:
            self.w = np.asarray(w, dtype=np.float64).copy()
            if self.w.shape != (self.dim,):
                raise ValueError(f"权重形状应为 ({self.dim},)，得到 {self.w.shape}")
        self.b = float(bias)

    @classmethod
    def seeded(cls, dim: int, seed: int, init_scale: float = 0.05) -> "LinearRankModel":
        rng = np.random.default_rng(int(seed))
        w = rng.normal(0.0, float(init_scale), size=dim)
        return cls(dim=dim, w=w, bias=0.0)

    def scores(self, X: np.ndarray) -> np.ndarray:
        return np.asarray(X @ self.w + self.b, dtype=np.float64)

    def params_hash(self) -> str:
        h = hashlib.sha256()
        h.update(hash_float_array(self.w).encode("ascii"))
        h.update(b"|bias|")
        h.update(np.asarray([self.b], dtype=np.float64).tobytes())
        return h.hexdigest()

    def save(self, path) -> None:
        # 用文件对象交给 np.savez，避免它自动追加 .npz 后缀破坏原子替换路径。
        with open(path, "wb") as f:
            np.savez(f, w=self.w, bias=np.asarray([self.b], dtype=np.float64),
                     dim=np.asarray([self.dim], dtype=np.int64))

    @classmethod
    def load(cls, path) -> "LinearRankModel":
        with np.load(path, allow_pickle=False) as z:
            dim = int(z["dim"][0]) if "dim" in z.files else int(z["w"].shape[0])
            bias = float(z["bias"][0]) if "bias" in z.files else 0.0
            return cls(dim=dim, w=z["w"], bias=bias)

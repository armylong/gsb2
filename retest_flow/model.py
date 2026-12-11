"""小型 MLP：具名参数组、确定性初始化、冻结校验和。

结构固定为一层隐藏层的多分类网络（float64 参数）::

    z1 = X @ W1 + b1 ; a1 = tanh(z1)
    z2 = a1 @ W2 + b2 ; p  = softmax(z2)
    loss = 平均交叉熵

参数组（stage 策略按组名声明冻结/训练）：
    input  : W1, b1
    hidden : W2, b2
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from typing import Iterable

import numpy as np

PARAM_GROUPS = ("input", "hidden")
GROUP_PARAMS = {
    "input": ("W1", "b1"),
    "hidden": ("W2", "b2"),
}


def group_checksum(params: dict[str, np.ndarray], group: str) -> str:
    """对一个参数组做确定性指纹（字节序固定，结果跨进程一致）。"""
    h = hashlib.sha256()
    h.update(group.encode("utf-8"))
    for name in GROUP_PARAMS[group]:
        arr = np.ascontiguousarray(params[name], dtype="<f8")
        h.update(name.encode("utf-8"))
        h.update(str(arr.shape).encode("ascii"))
        h.update(arr.tobytes())
    return h.hexdigest()


def all_checksums(params: dict[str, np.ndarray]) -> dict[str, str]:
    return {g: group_checksum(params, g) for g in PARAM_GROUPS}


def init_params(n_features: int, n_hidden: int, n_classes: int, seed: int) -> dict[str, np.ndarray]:
    """确定性初始化：同 seed / 同维度逐字节一致，全部 float64。

    b1 取小区间非零值而非全零——否则 tanh(0)=0 使第一步 W2 梯度为零，
    只训练 hidden 组时该组永远收不到更新。
    """
    rng = np.random.default_rng(seed)
    scale1 = np.sqrt(1.0 / n_features)
    scale2 = np.sqrt(1.0 / n_hidden)
    params = {
        "W1": rng.uniform(-scale1, scale1, size=(n_features, n_hidden)).astype(np.float64),
        "b1": rng.uniform(-0.1, 0.1, size=n_hidden).astype(np.float64),
        "W2": rng.uniform(-scale2, scale2, size=(n_hidden, n_classes)).astype(np.float64),
        "b2": np.zeros(n_classes, dtype=np.float64),
    }
    return params


def forward(params: dict[str, np.ndarray], X: np.ndarray):
    """float64 前向，返回 (probs, a1)。X 会被转 float64。"""
    X64 = np.asarray(X, dtype=np.float64)
    z1 = X64 @ params["W1"] + params["b1"]
    a1 = np.tanh(z1)
    z2 = a1 @ params["W2"] + params["b2"]
    z2 -= z2.max(axis=1, keepdims=True)
    e = np.exp(z2)
    probs = e / e.sum(axis=1, keepdims=True)
    return probs, a1


def loss_for_batch(params: dict[str, np.ndarray], X: np.ndarray, y: np.ndarray) -> float:
    """批内平均交叉熵（求和后一次除法，保证规约顺序固定）。"""
    probs, _ = forward(params, X)
    n = X.shape[0]
    total = float(-np.log(probs[np.arange(n), y]).sum())
    return total / n


def backward(params: dict[str, np.ndarray], X: np.ndarray, y: np.ndarray,
             probs: np.ndarray, a1: np.ndarray) -> dict[str, np.ndarray]:
    """整批反向，返回按组组织的梯度（已是批平均，float64）。

    规约顺序与数据行序一致；多进程切分后由驱动按相同行序合并，
    因此单/多进程数学同构，只差浮点结合律的末位舍入。
    """
    n = X.shape[0]
    X64 = np.asarray(X, dtype=np.float64)
    dz2 = probs.copy()
    dz2[np.arange(n), y] -= 1.0
    dz2 /= n
    dW2 = a1.T @ dz2
    db2 = dz2.sum(axis=0)
    da1 = dz2 @ params["W2"].T
    dz1 = da1 * (1.0 - a1 * a1)
    dW1 = X64.T @ dz1
    db1 = dz1.sum(axis=0)
    return {"W1": dW1, "b1": db1, "W2": dW2, "b2": db2}


def sgd_step(params: dict[str, np.ndarray], grads: dict[str, np.ndarray],
             trainable_groups: Iterable[str], lr: float) -> None:
    """原地 SGD 更新；非训练组参数不触碰（用于冻结保证）。"""
    trainable = set(trainable_groups)
    for group in PARAM_GROUPS:
        if group not in trainable:
            continue
        for name in GROUP_PARAMS[group]:
            params[name] -= lr * grads[name]


@dataclass(frozen=True)
class ModelSpec:
    schema_version: int
    n_features: int
    n_hidden: int
    n_classes: int
    init_seed: int

    def as_dict(self) -> dict:
        return {
            "schema_version": self.schema_version,
            "n_features": self.n_features,
            "n_hidden": self.n_hidden,
            "n_classes": self.n_classes,
            "init_seed": self.init_seed,
        }

    @classmethod
    def from_dict(cls, d: dict) -> "ModelSpec":
        return cls(
            schema_version=int(d["schema_version"]),
            n_features=int(d["n_features"]),
            n_hidden=int(d["n_hidden"]),
            n_classes=int(d["n_classes"]),
            init_seed=int(d["init_seed"]),
        )


def predict(params: dict[str, np.ndarray], X: np.ndarray) -> np.ndarray:
    """返回 argmax 复测步骤标签（int64 向量）。"""
    probs, _ = forward(params, X)
    return probs.argmax(axis=1)


def expand_input(params: dict[str, np.ndarray], new_n_features: int) -> dict[str, np.ndarray]:
    """换列时确定性扩列：W1 新增的输入行补零，旧参数逐字节保留。

    零行意味着新列在被投影赋实值前对输出毫无贡献，且该操作结果唯一、
    与执行进程无关；其余参数原样返回（同一对象，冻结组校验和不变）。
    """
    old_k = params["W1"].shape[0]
    if new_n_features == old_k:
        return params
    if new_n_features < old_k:
        raise ValueError("扩列只支持增加特征维度")
    new_W1 = np.zeros((new_n_features, params["W1"].shape[1]), dtype=np.float64)
    new_W1[:old_k, :] = params["W1"]
    out = dict(params)
    out["W1"] = new_W1
    return out

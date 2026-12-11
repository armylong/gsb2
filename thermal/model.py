"""热加工台工序判断的共享概率模型。

模型是一个离散隐状态(工序)的一阶马尔可夫链:

* 每一小段作品有一个特征向量 ``x``, 它对各工序产生发射概率
  ``emission(x) = softmax(W x + b)``。
* 相邻小段之间按转移矩阵 ``A`` 传播: 给定上一段的后验信念 ``alpha``,
  先做预测 ``alpha @ A``, 再用本段发射概率加权并归一化, 得到本段后验。

本模块只包含与数据组织方式无关的纯数值原语。参考路径(逐工位顺序处理)与
批量路径(多工位向量化处理)都调用这里的同一组函数, 因此两条路径在同一输入
序列上的浮点运算顺序完全一致, 结果按位相同。

所有计算统一使用 ``float64``, 概率绝对误差可稳定控制在 1e-7 以内。
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

DEFAULT_K = 6  # 默认工序(隐状态)种类数
DEFAULT_F = 6  # 默认每小段特征维度


def _softmax(z: np.ndarray) -> np.ndarray:
    """数值稳定的 softmax, 支持一维向量和二维批量(按最后一维归一化)。"""
    z = z - np.max(z, axis=-1, keepdims=True)
    e = np.exp(z)
    return e / np.sum(e, axis=-1, keepdims=True)


@dataclass(frozen=True)
class ProcessModel:
    """一个固定的工序概率模型, 可被任意工位、任意路径共享。"""

    pi: np.ndarray  # (K,) 初始信念(未见任何小段时的先验)
    A: np.ndarray  # (K, K) 行转移矩阵, A[i, j] = 工序 i -> j 的概率
    W: np.ndarray  # (F, K) 发射线性层权重
    b: np.ndarray  # (K,) 发射偏置

    @property
    def K(self) -> int:
        return int(self.A.shape[0])

    @property
    def F(self) -> int:
        return int(self.W.shape[0])

    # ------------------------------------------------------------------ #
    # 构造 / 持久化
    # ------------------------------------------------------------------ #
    @staticmethod
    def random(
        seed: int = 0,
        K: int = DEFAULT_K,
        F: int = DEFAULT_F,
    ) -> "ProcessModel":
        """生成一个可复现的随机模型(测试与基准用)。"""
        rng = np.random.default_rng(seed)
        pi = rng.dirichlet(np.ones(K) * 2.0)
        # 让转移矩阵适度偏向相邻工序, 更像真实的热加工流程
        raw = rng.gamma(shape=1.0, scale=1.0, size=(K, K)) + np.eye(K) * 3.0
        A = raw / raw.sum(axis=1, keepdims=True)
        W = rng.normal(scale=0.7, size=(F, K))
        b = rng.normal(scale=0.3, size=K)
        return ProcessModel(pi=pi, A=A, W=W, b=b)

    def to_npz(self, path: str) -> None:
        np.savez(path, pi=self.pi, A=self.A, W=self.W, b=self.b)

    @staticmethod
    def from_npz(path: str) -> "ProcessModel":
        with np.load(path) as data:
            return ProcessModel(
                pi=np.asarray(data["pi"], dtype=np.float64),
                A=np.asarray(data["A"], dtype=np.float64),
                W=np.asarray(data["W"], dtype=np.float64),
                b=np.asarray(data["b"], dtype=np.float64),
            )

    # ------------------------------------------------------------------ #
    # 发射概率
    # ------------------------------------------------------------------ #
    def emission(self, x: np.ndarray) -> np.ndarray:
        """单段或批量小段的发射概率。

        ``x`` 形状 (F,) 或 (N, F), 返回 (K,) 或 (N, K), 每行和为 1。
        """
        x = np.asarray(x, dtype=np.float64)
        return _softmax(x @ self.W + self.b)

    # ------------------------------------------------------------------ #
    # 滤波原语(参考路径与批量路径的共同根基)
    # ------------------------------------------------------------------ #
    def initial_belief(self) -> np.ndarray:
        """链起点的信念: 归一化的先验 pi。"""
        return self.pi / np.sum(self.pi)

    def filter_step(self, belief: np.ndarray, emit: np.ndarray) -> np.ndarray:
        """一个普通小段的贝叶斯滤波更新(单工位, 单段)。

        ``belief`` 是上一段的后验 (K,), ``emit`` 是本段发射概率 (K,)。
        预测-加权-归一化, 返回本段后验 (K,)。
        """
        predicted = belief @ self.A
        weighted = predicted * emit
        return weighted / np.sum(weighted)

    def filter_batch(
        self, belief: np.ndarray, emit: np.ndarray
    ) -> np.ndarray:
        """一批工位同一相对深度上的滤波更新(批量路径向量化用)。

        ``belief`` 形状 (B, K), ``emit`` 形状 (B, K), 返回 (B, K)。
        运算分解与 :meth:`filter_step` 完全相同, 只是沿第 0 维并行;
        每行独立做点积与归一化, 求和顺序与单工位版本一致。
        """
        predicted = belief @ self.A  # (B, K)
        weighted = predicted * emit  # (B, K)
        return weighted / np.sum(weighted, axis=1, keepdims=True)

"""加权 Kaplan-Meier 与受限均值（restricted mean）及其 Greenwood 方差。

模型口径：
- 击穿值 T 为正值随机变量，"到上限才停"为右删失。
- 组内权重为可靠性权重；加权 KM 中风险集与事件数均按权重求和。
- 两厂商共同可比范围 [L, U]：L = 两厂商各自最小观测值的较大者，
  U = 两厂商各自最大观测值的较小者。比较量取条件受限均值
      mu = L + ∫_L^U S(t)/S(L-) dt ，即 E[min(T,U) | T >= L]，
  对仿射变换等变（换单位、加/减零点偏移后差与区间随之仿射变换）。
- 方差用 Greenwood 型公式：var = Σ_k A_k^2 * d_k / (n_k (n_k - d_k))，
  其中 A_k = ∫_{t_k}^U S(t)/S(L-) dt。权重极端不均导致 n_k - d_k 趋零时
  方差发散为 inf，区间随之变宽并在报告中标记证据不足——不会从少量
  命中给出确定结论。
- 数值尺度：比较前按该等级共同尺度（两厂商合并最大 |值|）归一化，
  读数尺度相差百万倍时方向与区间不受影响；报告时换回原单位。
"""

from __future__ import annotations

import math
from array import array
from typing import List, Sequence, Tuple

Z_95 = 1.959963984540054  # 正态 97.5% 分位

# 判定"证据充分"所需的各厂商最少击穿数（在共同可比范围内）
MIN_EVENTS = 5


class KMCurve:
    """加权 KM 曲线：事件时刻表 + 对应生存率与 Greenwood 项。"""

    __slots__ = ("t", "s", "g", "n_events", "n_total", "w_events", "w_total")

    def __init__(
        self,
        t: List[float],
        s: List[float],
        g: List[float],
        n_events: int,
        n_total: int,
        w_events: float,
        w_total: float,
    ) -> None:
        self.t = t  # 事件时刻（升序）
        self.s = s  # S(t_k+)：该时刻事件之后的生存率
        self.g = g  # Greenwood 项 d/(n(n-d))，n<=d 时为 inf
        self.n_events = n_events
        self.n_total = n_total
        self.w_events = w_events
        self.w_total = w_total

    def surv(self, x: float) -> float:
        """S(x-)：x 之前（不含 x 处事件）的生存率。"""
        # 事件时刻个数很少时线性扫描即可；此处用二分
        lo, hi = 0, len(self.t)
        while lo < hi:
            mid = (lo + hi) // 2
            if self.t[mid] < x:
                lo = mid + 1
            else:
                hi = mid
        return 1.0 if lo == 0 else self.s[lo - 1]


def weighted_km(values: Sequence[float], weights: Sequence[float], censored: Sequence[int]) -> KMCurve:
    """由一组 (值, 权重, 删失标记) 计算加权 KM 曲线。"""
    n = len(values)
    order = sorted(range(n), key=values.__getitem__)
    t: List[float] = []
    s: List[float] = []
    g: List[float] = []
    surv = 1.0
    w_total = 0.0
    for i in range(n):
        w_total += weights[order[i]]
    at_risk = w_total
    w_events = 0.0
    n_events = 0
    i = 0
    while i < n:
        v = values[order[i]]
        d = 0.0  # 该时刻事件权重和
        wsum = 0.0  # 该时刻总权重（事件+删失）
        j = i
        while j < n and values[order[j]] == v:
            k = order[j]
            wsum += weights[k]
            if not censored[k]:
                d += weights[k]
                w_events += weights[k]
                n_events += 1
            j += 1
        if d > 0.0:
            denom = at_risk
            if denom > 0.0:
                surv *= 1.0 - d / denom
            if denom > d:
                gk = d / (denom * (denom - d))
            else:
                gk = math.inf  # 权重极端集中：方差发散，区间必须变宽
            t.append(v)
            s.append(surv)
            g.append(gk)
        at_risk -= wsum
        i = j
    return KMCurve(t, s, g, n_events, n, w_events, w_total)


def restricted_mean(km: KMCurve, lo: float, hi: float) -> Tuple[float, float]:
    """条件受限均值 mu = lo + ∫_lo^hi S(t)/S(lo-) dt 及其 Greenwood 方差。

    返回 (mu, var)；无法估计时 var 为 inf。
    """
    if not (hi > lo):
        return (lo, math.inf)
    if km.n_events == 0:
        # 全部删失、无一击穿：曲线不可识别，点估计取窗口右端但方差为无穷，
        # 绝不给出零宽度的"确定"区间。
        return (hi, math.inf)
    s_lo = km.surv(lo)
    if s_lo <= 0.0:
        return (lo, math.inf)
    inv = 1.0 / s_lo
    t, s, g = km.t, km.s, km.g
    m = len(t)
    # 区间内事件下标范围 [idx_lo, idx_hi]（lo <= t_k <= hi）
    idx_lo = 0
    while idx_lo < m and t[idx_lo] < lo:
        idx_lo += 1
    idx_hi = m - 1
    while idx_hi >= 0 and t[idx_hi] > hi:
        idx_hi -= 1
    # 正向积分 I = ∫_lo^hi S(t) dt：S 在事件时刻之间为常数
    integral = 0.0
    x = lo
    s_cur = s_lo  # S 在 [lo, 第一个 >= lo 的事件) 上取 S(lo-)
    for k in range(idx_lo, idx_hi + 1):
        integral += s_cur * (t[k] - x)
        x = t[k]
        s_cur = s[k]
    integral += s_cur * (hi - x)
    # Greenwood 型方差：var = Σ_k A_k^2 g_k，A_k = ∫_{t_k}^{hi} S(t)/S(lo-) dt。
    # 从区间尾端向前累积后缀积分。
    var = 0.0
    if idx_hi >= idx_lo:
        acc = s[idx_hi] * (hi - t[idx_hi])  # A_{idx_hi}（未归一化）
        a = acc * inv
        var += a * a * g[idx_hi]
        for k in range(idx_hi - 1, idx_lo - 1, -1):
            acc += s[k] * (t[k + 1] - t[k])
            a = acc * inv
            var += a * a * g[k]
    mu = lo + integral * inv
    return (mu, var)


def mean_ci(mu: float, var: float, z: float = Z_95) -> Tuple[float, float]:
    """正态近似置信区间；方差非有限时返回 (-inf, inf)。"""
    if not math.isfinite(var) or var < 0.0:
        return (-math.inf, math.inf)
    half = z * math.sqrt(var)
    return (mu - half, mu + half)

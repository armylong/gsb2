"""纯标准库数值工具：不完全 Beta 函数、概率区间、分位数与随机抽样。

概率贴近 0/1 时也不返回 NaN/Inf：区间用 Beta 分位数（零事件有明确上界），
自助法分位数在样本不足时退化为可用的端点。
"""

from __future__ import annotations

import math
import random
from typing import Sequence

__all__ = [
    "clamp01",
    "logit",
    "sigmoid",
    "betacf",
    "betainc",
    "beta_ppf",
    "beta_mean",
    "wilson_interval",
    "clopper_pearson_interval",
    "beta_posterior_interval",
    "quantile",
    "stratified_bootstrap",
    "new_rng",
]

_EPS = 1.0e-14


def clamp01(x: float) -> float:
    if x < 0.0:
        return 0.0
    if x > 1.0:
        return 1.0
    return x


def logit(p: float) -> float:
    p = clamp01(p)
    if p == 0.0:
        return -37.0  # log(1e-16) 附近，避免 -inf
    if p == 1.0:
        return 37.0
    return math.log(p / (1.0 - p))


def sigmoid(x: float) -> float:
    if x >= 0.0:
        z = math.exp(-min(x, 700.0))
        return 1.0 / (1.0 + z)
    z = math.exp(max(x, -700.0))
    return z / (1.0 + z)


def betacf(a: float, b: float, x: float, itmax: int = 300, eps: float = 3e-14) -> float:
    """连分式计算不完全 Beta 的连分式部分（Numerical Recipes 算法）。"""
    fpmin = 1.0e-300
    qab = a + b
    qap = a + 1.0
    qam = a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < fpmin:
        d = fpmin
    d = 1.0 / d
    h = d
    for m in range(1, itmax + 1):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < eps:
            break
    return h


def betainc(a: float, b: float, x: float) -> float:
    """正则化不完全 Beta 函数 I_x(a,b)，即 Beta(a,b) 的 CDF。"""
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    if a <= 0.0 or b <= 0.0:
        # 调用方保证 a,b>0；这里兜底，避免除零
        return 0.0 if x < 0.5 else 1.0
    lbeta = math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b)
    front = math.exp(lbeta + a * math.log(x) + b * math.log1p(-x))
    if x < (a + 1.0) / (a + b + 2.0):
        return front * betacf(a, b, x) / a
    return 1.0 - front * betacf(b, a, 1.0 - x) / b


def beta_ppf(p: float, a: float, b: float, tol: float = 1e-12, max_iter: int = 120) -> float:
    """Beta(a,b) 分位数（CDF 反演，二分法，对极端参数稳定）。"""
    if p <= 0.0:
        return 0.0
    if p >= 1.0:
        return 1.0
    if a <= 0.0 or b <= 0.0:
        raise ValueError(f"Beta 参数必须为正: a={a}, b={b}")
    lo, hi = 0.0, 1.0
    for _ in range(max_iter):
        mid = (lo + hi) * 0.5
        if betainc(a, b, mid) < p:
            lo = mid
        else:
            hi = mid
        if hi - lo < tol:
            break
    return (lo + hi) * 0.5


def beta_mean(a: float, b: float) -> float:
    return a / (a + b)


def wilson_interval(k: int, n: int, conf: float = 0.95) -> tuple[float, float]:
    """Wilson 得分区间；n=0 时返回 (0,1)（完全无信息）。"""
    if n <= 0:
        return 0.0, 1.0
    z = _norm_ppf(1.0 - (1.0 - conf) / 2.0)
    p = k / n
    denom = 1.0 + z * z / n
    center = (p + z * z / (2 * n)) / denom
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom
    return clamp01(center - half), clamp01(center + half)


def clopper_pearson_interval(k: int, n: int, conf: float = 0.95) -> tuple[float, float]:
    """精确二项区间。k=0 时下界为 0，零事件上界约 3/n（rule of three）。"""
    if n <= 0:
        return 0.0, 1.0
    tail = (1.0 - conf) / 2.0
    lo = 0.0 if k == 0 else beta_ppf(tail, k, n - k + 1.0)
    hi = 1.0 if k == n else beta_ppf(1.0 - tail, k + 1.0, n - k)
    return lo, hi


def beta_posterior_interval(
    k: int, n: int, prior: float = 0.5, conf: float = 0.95
) -> tuple[float, float]:
    """Beta(k+prior, n-k+prior) 后验区间（默认 Jeffreys 先验，极端计数也有限）。"""
    if n <= 0:
        return 0.0, 1.0
    a = k + prior
    b = n - k + prior
    tail = (1.0 - conf) / 2.0
    return beta_ppf(tail, a, b), beta_ppf(1.0 - tail, a, b)


def _norm_ppf(p: float) -> float:
    """标准正态分位数：对 ``0.5*(1+erf(x/sqrt2))`` 二分求逆，精度足够区间用途。"""
    if p <= 0.0:
        return -math.inf
    if p >= 1.0:
        return math.inf
    lo, hi = -12.0, 12.0
    for _ in range(80):
        mid = (lo + hi) * 0.5
        cdf = 0.5 * (1.0 + math.erf(mid / math.sqrt(2.0)))
        if cdf < p:
            lo = mid
        else:
            hi = mid
    return (lo + hi) * 0.5


def quantile(values: Sequence[float], q: float) -> float:
    """线性插值分位数；空序列返回 nan 由调用方处理。"""
    if not values:
        return float("nan")
    if len(values) == 1:
        return float(values[0])
    xs = sorted(values)
    pos = (len(xs) - 1) * clamp01(q)
    lo = math.floor(pos)
    hi = math.ceil(pos)
    if lo == hi:
        return xs[lo]
    frac = pos - lo
    return xs[lo] * (1.0 - frac) + xs[hi] * frac


def new_rng(seed: int) -> random.Random:
    return random.Random(seed)


def stratified_bootstrap_indices(
    strata_sizes: Sequence[int], n_replicates: int, seed: int
) -> list[list[int]]:
    """为每个分层生成一次重采样的下标（层内有放回，样本量不变）。

    返回 ``n_replicates`` 个列表；每个列表把各层的抽样下标首尾拼接，
    下标是“层内记录序号”，调用方按层偏移换算到全局记录。
    """
    rng = random.Random(seed)
    out: list[list[int]] = []
    for _ in range(n_replicates):
        idxs: list[int] = []
        for n in strata_sizes:
            if n <= 0:
                continue
            if n == 1:
                idxs.append(0)
                continue
            # 批量抽取，减少 Python 层调用
            idxs.extend(rng.randrange(n) for _ in range(n))
        out.append(idxs)
    return out

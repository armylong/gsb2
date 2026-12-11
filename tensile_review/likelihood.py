"""对数空间的正态似然：精确值、区间、左右删失统一处理。

所有概率都在对数空间累加，避免大量小概率直接相乘时下溢
（float64 最小正规数约 5e-324，几十条远尾观测的乘积早已为 0）。
"""
from __future__ import annotations

import math

from scipy.special import erf, log_ndtr

from .observations import Observation

_LOG_SQRT_2PI = 0.5 * math.log(2.0 * math.pi)
_SQRT2 = math.sqrt(2.0)


def log_standard_pdf(z: float) -> float:
    """标准正态密度对数 log φ(z)，远尾也精确（二次型）。"""
    return -0.5 * z * z - _LOG_SQRT_2PI


def _log_cdf_diff_lower(a: float, b: float) -> float:
    # log(Φ(b) − Φ(a))，利用 log_ndtr 在下尾的精确表示：
    # Φ(b) − Φ(a) = Φ(b) · (1 − exp(logΦ(a) − logΦ(b)))
    la = log_ndtr(a)
    lb = log_ndtr(b)
    d = la - lb
    if d >= 0.0:
        # 两点在浮点下不可分辨，概率低于可表示范围
        return -math.inf
    # -expm1(d) = 1 - exp(d)，对 d≈0（窄区间）不损失精度
    return lb + math.log(-math.expm1(d))


def log_cdf_diff(a: float, b: float) -> float:
    """log(Φ(b) − Φ(a))，标准正态，a < b，允许 ±inf。

    上尾通过对称性 Φ(b) − Φ(a) = Φ(−a) − Φ(−b) 转到下尾计算，
    避免 1 − exp(≈0) 的灾难性抵消。
    """
    if not a < b:
        return -math.inf
    if -1.0 <= a and b <= 1.0:
        # 原点附近用 erf 直接相减：erf 在 0 附近保持完整相对精度，
        # 而 log_ndtr 的绝对误差会使窄区间概率损失精度
        p = 0.5 * (erf(b / _SQRT2) - erf(a / _SQRT2))
        return math.log(p) if p > 0.0 else -math.inf
    if a >= 0.0:
        return _log_cdf_diff_lower(-b, -a)
    return _log_cdf_diff_lower(a, b)


def observation_loglik(obs: Observation, mu: float, sigma: float) -> float:
    """单条观测在 N(mu, sigma^2) 下的对数似然贡献。

    exact    -> log pdf（密度）
    interval -> log P(lower ≤ X ≤ upper)
    left     -> log P(X < upper)
    right    -> log P(X > lower)
    missing  -> 0（无信息，不进入似然）
    """
    if sigma <= 0.0:
        return -math.inf
    if obs.kind == "missing":
        return 0.0
    if obs.kind == "exact":
        z = (obs.value - mu) / sigma
        return log_standard_pdf(z) - math.log(sigma)
    zlo = (obs.lower - mu) / sigma if math.isfinite(obs.lower) else -math.inf
    zhi = (obs.upper - mu) / sigma if math.isfinite(obs.upper) else math.inf
    return log_cdf_diff(zlo, zhi)


def total_loglik(observations, mu: float, sigma: float) -> float:
    """整组观测的对数似然（对数空间求和，不做概率连乘）。"""
    return math.fsum(observation_loglik(o, mu, sigma) for o in observations)

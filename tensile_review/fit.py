"""正态模型 (mu, sigma) 的最大似然估计与可识别性诊断。

可识别性判据：
- 无有效观测 -> 两个参数都不可识别；
- sigma 优化到下界 -> 离散程度不可识别（如仅一条精确读数）；
- 最优点处负对数似然的 Hessian（在 (mu, log sigma) 的固有尺度下）
  存在近零曲率方向 -> 该方向涉及的参数不可区分
  （典型情形：全部观测在同一上限处右删失，似然只依赖 (U−mu)/sigma，
  mu 与 sigma 不可分别识别）。
"""
from __future__ import annotations

import math
from collections import Counter
from dataclasses import dataclass, field
from statistics import fmean

import numpy as np
from scipy.optimize import minimize

from .likelihood import total_loglik
from .observations import Observation

# Hessian 特征值小于最大特征值的该比例即视为平坦方向
_FLAT_EIGEN_RATIO = 1e-6
# 平坦特征向量中判定参数"涉及"的权重阈值
_DIRECTION_WEIGHT = 0.5


@dataclass
class FitResult:
    mu: float | None
    sigma: float | None
    loglik: float | None
    n_records: int
    n_informative: int
    counts: dict[str, int]
    identifiable: dict[str, bool]
    reasons: list[str] = field(default_factory=list)
    converged: bool = False

    def to_dict(self) -> dict:
        return {
            "mu": self.mu,
            "sigma": self.sigma,
            "loglik": self.loglik,
            "n_records": self.n_records,
            "n_informative": self.n_informative,
            "counts": dict(self.counts),
            "identifiable": dict(self.identifiable),
            "reasons": list(self.reasons),
            "converged": self.converged,
        }


def _pseudo_values(obs: list[Observation]) -> list[float]:
    """用于初值：精确值、区间中点、删失界限本身。"""
    vals = []
    for o in obs:
        if o.kind == "exact":
            vals.append(o.value)
        elif o.kind == "interval":
            vals.append(0.5 * (o.lower + o.upper))
        elif o.kind == "left":
            vals.append(o.upper)
        elif o.kind == "right":
            vals.append(o.lower)
    return vals


def _hessian(f, theta: np.ndarray, scales: tuple[float, float]) -> np.ndarray:
    """中心差分 Hessian（2 维），步长按固有尺度取。"""
    n = len(theta)
    h = [1e-4 * s for s in scales]
    H = np.empty((n, n))
    f0 = f(theta)
    for i in range(n):
        ei = np.zeros(n)
        ei[i] = h[i]
        H[i, i] = (f(theta + ei) - 2.0 * f0 + f(theta - ei)) / (h[i] ** 2)
        for j in range(i + 1, n):
            ej = np.zeros(n)
            ej[j] = h[j]
            H[i, j] = H[j, i] = (
                f(theta + ei + ej) - f(theta + ei - ej)
                - f(theta - ei + ej) + f(theta - ei - ej)
            ) / (4.0 * h[i] * h[j])
    return H


def fit(observations) -> FitResult:
    """对一组观测拟合 N(mu, sigma^2)，并诊断参数可识别性。"""
    observations = list(observations)
    counts = Counter(o.kind for o in observations)
    for k in ("exact", "interval", "left", "right", "missing"):
        counts.setdefault(k, 0)
    base = dict(
        n_records=len(observations),
        n_informative=sum(1 for o in observations if o.is_informative),
        counts=dict(counts),
    )
    inf_obs = [o for o in observations if o.is_informative]
    if not inf_obs:
        return FitResult(
            mu=None, sigma=None, loglik=None,
            identifiable={"mu": False, "sigma": False},
            reasons=["无有效观测：全部记录均为 missing，任何参数都不可识别"],
            converged=False, **base,
        )

    pv = _pseudo_values(inf_obs)
    mu0 = fmean(pv)
    var0 = fmean([(v - mu0) ** 2 for v in pv])
    sd0 = math.sqrt(var0)
    scale = max(sd0, abs(mu0) * 1e-3, 1e-300)
    if sd0 == 0.0:
        sd0 = scale

    # 在标准化坐标 (a, b) 上优化：mu = mu0 + sd0*a, sigma = sd0*exp(b)。
    # 优化问题与数据的绝对尺度无关，换单位（N/kN）后结果一致。
    def nll(theta):
        mu = mu0 + sd0 * theta[0]
        sigma = sd0 * math.exp(theta[1])
        return -total_loglik(inf_obs, mu, sigma)

    best = None
    for b0 in (-2.0, 0.0, 2.0):
        res = minimize(
            nll, np.array([0.0, b0]),
            method="L-BFGS-B", bounds=[(None, None), (-50.0, 50.0)],
            options={"ftol": 1e-15, "gtol": 1e-12},
        )
        if best is None or res.fun < best.fun:
            best = res

    mu_hat = mu0 + sd0 * float(best.x[0])
    sigma_hat = sd0 * math.exp(float(best.x[1]))
    loglik = -float(best.fun)
    identifiable = {"mu": True, "sigma": True}
    reasons: list[str] = []

    saturated = counts["exact"] == 0 and loglik > -1e-6
    if saturated:
        # 无精确观测且联合概率已饱和到 1：似然上确界在 sigma->0 的
        # 边界取得（例如全部观测在同一界限同侧删失），参数不可识别。
        identifiable = {"mu": False, "sigma": False}
        reasons.append(
            "全部有界观测的联合概率已饱和为 1：似然上确界在 sigma→0 的"
            "边界上取得，mu 与 sigma 均不可识别"
        )
    elif best.x[1] <= -50.0 + 1e-9:
        identifiable["sigma"] = False
        reasons.append(
            "sigma 优化到下界（趋于 0）：现有数据无法约束离散程度，"
            "sigma 不可识别（例如仅有单条精确读数或单条区间读数）"
        )
    else:
        H = _hessian(nll, best.x, (1.0, 1.0))
        eigvals, eigvecs = np.linalg.eigh(H)
        lam_max = eigvals[-1]
        if lam_max <= 0.0:
            identifiable = {"mu": False, "sigma": False}
            reasons.append("负对数似然在最优点处无正曲率，参数不可识别")
        else:
            for k in range(len(eigvals)):
                if eigvals[k] < _FLAT_EIGEN_RATIO * lam_max:
                    v = eigvecs[:, k]
                    involved = []
                    if abs(v[0]) > _DIRECTION_WEIGHT:
                        identifiable["mu"] = False
                        involved.append("mu")
                    if abs(v[1]) > _DIRECTION_WEIGHT:
                        identifiable["sigma"] = False
                        involved.append("sigma")
                    if involved:
                        reasons.append(
                            "似然存在平坦方向，参数不可分别识别: "
                            + ", ".join(involved)
                            + "（典型原因：全部观测落在同一删失界限上，"
                            "似然只依赖 (界限−mu)/sigma 的组合）"
                        )

    return FitResult(
        mu=mu_hat, sigma=sigma_hat, loglik=loglik,
        identifiable=identifiable, reasons=reasons,
        converged=bool(best.success), **base,
    )

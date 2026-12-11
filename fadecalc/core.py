"""核心估计：指数倾斜混合重要抽样 + 样板重抽样区间。

记号：周期剂量 D = sum_{t=1..m} Y_t，Y_t iid，支撑 {y_i}、概率 {p_i}。
失色边界 tau_j（J/m2），P = (1/n) sum_j P(D > tau_j)。

对每条待估边界 tau 求指数倾斜参数 theta，使倾斜后单时段均值满足
m * kappa'(theta) = tau，提议 q_theta(y) ∝ p(y) e^{theta y}。
所有待估边界的提议与原始分布组成等权混合提议，一次采样通过
重要性权重复用于全部边界。混合中恒含以该边界自身为目标的组件，
故任何可达边界的命中数几乎必然为正：概率低于 1e-6 仍给出正值，
结构性不可达（tau >= m*y_max）才报告精确 0，绝不用小数垫替。
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from .model import Formula, Period

LOG2PI = math.log(2.0 * math.pi)
Z95 = 1.959963984540054  # 标准正态 97.5% 分位
MIN_DRAWS = 200          # 每个待估边界的最少抽样剂量数
BOOT_REPS = 4000         # 样板重抽样次数


@dataclass
class ThresholdEstimate:
    tau: float
    prob: float
    exact: str  # 'zero' | 'one' | 'estimated'


@dataclass
class FormulaResult:
    name: str
    prob: float
    ci_lo: float
    ci_hi: float
    mc_sd: float          # 蒙特卡洛标准差（不含样板不确定性）
    mc_rse: float         # 相对蒙特卡洛标准误差；P=0 时为 0
    judgments: int        # 样片判定次数（抽样剂量数 × 待估边界数）
    n_panels: int
    n_thresholds_unique: int
    note: str
    exact: bool = False   # True 表示 prob 是结构性精确值（非数值近似）
    per_threshold: list = field(default_factory=list)


# ---------------------------------------------------------------- 倾斜求解

def _log_mgf(logp, y, theta):
    """log M(theta) = logsumexp(logp + theta*y)，数值稳定。"""
    z = logp + theta * y
    c = z.max()
    return c + math.log(float(np.exp(z - c).sum()))


def _tilt_moments(logp, y, theta):
    """返回 (kappa', kappa'')：倾斜分布下 Y 的均值与方差。"""
    z = logp + theta * y
    z = z - z.max()
    w = np.exp(z)
    w /= w.sum()
    mu = float(w @ y)
    var = float(w @ (y - mu) ** 2)
    return mu, var


def solve_tilt(logp, y, target_mean):
    """解 kappa'(theta) = target_mean。target_mean 必须严格位于 (y_min, y_max)。

    二分法：kappa' 关于 theta 严格单调增，theta->-inf 时趋于 y_min，
    theta->+inf 时趋于 y_max。
    """
    y_min, y_max = float(y[0]), float(y[-1])
    assert y_min < target_mean < y_max, (y_min, target_mean, y_max)
    lo, hi = -1.0, 1.0
    # 先扩界
    for _ in range(200):
        mu_lo, _ = _tilt_moments(logp, y, lo)
        if mu_lo > target_mean:
            lo *= 2.0
        else:
            break
    for _ in range(200):
        mu_hi, _ = _tilt_moments(logp, y, hi)
        if mu_hi < target_mean:
            hi *= 2.0
        else:
            break
    for _ in range(200):
        mid = 0.5 * (lo + hi)
        mu, _ = _tilt_moments(logp, y, mid)
        if mu < target_mean:
            lo = mid
        else:
            hi = mid
        if hi - lo <= 1e-13 * max(1.0, abs(lo), abs(hi)):
            break
    return 0.5 * (lo + hi)


# ---------------------------------------------------------------- 区间

def _log_choose(n, k):
    return math.lgamma(n + 1) - math.lgamma(k + 1) - math.lgamma(n - k + 1)


def _binom_cdf_le(k, n, p):
    """P(K <= k)，K ~ Bin(n, p)。"""
    if p <= 0.0:
        return 1.0
    if p >= 1.0:
        return 1.0 if k >= n else 0.0
    if k >= n:
        return 1.0
    logs = [_log_choose(n, j) + j * math.log(p) + (n - j) * math.log1p(-p)
            for j in range(k + 1)]
    c = max(logs)
    return min(1.0, math.exp(c) * sum(math.exp(t - c) for t in logs))


def clopper_pearson(k, n, alpha=0.05):
    """精确 Clopper-Pearson 双侧区间。k=0 时下界恰为 0，不垫小数。"""
    if n <= 0:
        return 0.0, 1.0
    if k == 0:
        lo = 0.0
    else:
        # 下界 p_lo 满足 P(K >= k | p_lo) = alpha/2，即 P(K <= k-1) = alpha/2
        a, b = 0.0, k / n
        for _ in range(100):
            mid = 0.5 * (a + b)
            if _binom_cdf_le(k - 1, n, mid) > alpha / 2:
                a = mid
            else:
                b = mid
        lo = 0.5 * (a + b)
    if k == n:
        hi = 1.0
    else:
        # 上界 p_hi 满足 P(K <= k | p_hi) = alpha/2；cdf 随 p 递减
        a, b = k / n, 1.0
        for _ in range(100):
            mid = 0.5 * (a + b)
            if _binom_cdf_le(k, n, mid) > alpha / 2:
                a = mid
            else:
                b = mid
        hi = 0.5 * (a + b)
    return lo, hi


# ---------------------------------------------------------------- 主估计

def estimate_formula(formula: Formula, period: Period, budget: int,
                     target_rse: float = 0.05, seed: int | None = None):
    """估计单个配方的失色概率。

    budget: 本配方允许的最大样片判定次数（抽样剂量数 × 待估边界数）。
    返回 FormulaResult。
    """
    if seed is None:
        seed = formula.seed(period)
    rng = np.random.default_rng(np.random.PCG64(seed))

    m = period.slots
    y = np.array([pt[0] for pt in formula.support], dtype=float)
    probs = np.array([pt[1] for pt in formula.support], dtype=float)
    logp = np.log(probs)
    n_panels = len(formula.thresholds)

    # 失色边界：排序 + 去重（重复边界即多块样板共享同一边界，按重数计权）
    taus, mult = np.unique(np.asarray(formula.thresholds, dtype=float),
                           return_counts=True)
    K = len(taus)
    n = float(n_panels)

    y_min, y_max = float(y[0]), float(y[-1])
    lo_dose, hi_dose = m * y_min, m * y_max

    # ---- 每条边界的精确情形 ----
    exact_val = np.full(K, np.nan)
    p_min = float(probs[0])  # y_min 的概率
    for k in range(K):
        t = taus[k]
        if t < lo_dose:
            exact_val[k] = 1.0
        elif t == lo_dose:
            # D > t 当且仅当并非全部时段都取最小值
            exact_val[k] = 1.0 - p_min ** m
        elif t >= hi_dose:
            exact_val[k] = 0.0
    est_idx = np.where(np.isnan(exact_val))[0]
    est_set = set(int(k) for k in est_idx)

    per_threshold = []
    const = 0.0
    for k in range(K):
        if k not in est_set:
            v = float(exact_val[k])
            const += mult[k] * v / n
            per_threshold.append(ThresholdEstimate(
                tau=float(taus[k]), prob=v,
                exact='one' if v == 1.0 else 'zero'))

    mc_sd = 0.0
    judgments = 0
    p_hat_est = {}

    if len(est_idx) == 0:
        # 全部边界精确判定
        prob = const
        if prob == 0.0:
            ci_lo = ci_hi = 0.0
            note = ("最大可能剂量低于全部失色边界，失色概率精确为 0"
                    "（非数值下溢，未用任何小数垫替）")
        elif prob == 1.0:
            ci_lo = ci_hi = 1.0
            note = "最小可能剂量高于全部失色边界，失色概率精确为 1"
        elif y_min == y_max:
            # 强度分布退化：剂量确定，失色比例是精确的二项比例
            k_fade = int(round(prob * n_panels))
            ci_lo, ci_hi = clopper_pearson(k_fade, n_panels)
            note = ("强度分布退化为单点，剂量确定；"
                    "区间为精确 Clopper-Pearson 区间")
        else:
            ci_lo = ci_hi = prob
            note = "全部边界位于剂量支撑之外，概率为精确值"
        per_threshold.sort(key=lambda e: e.tau)
        return FormulaResult(
            name=formula.name, prob=prob, ci_lo=ci_lo, ci_hi=ci_hi,
            mc_sd=0.0, mc_rse=0.0, judgments=0, n_panels=n_panels,
            n_thresholds_unique=K, note=note,
            exact=(prob in (0.0, 1.0)), per_threshold=per_threshold)

    # ---- 重要抽样 ----
    K_est = len(est_idx)
    tau_est = taus[est_idx]
    thetas = np.array([solve_tilt(logp, y, t / m) for t in tau_est])

    # 各组件的倾斜对数概率（含原始分布作为组件 0）
    log_pmfs = [logp]
    for th in thetas:
        log_pmfs.append(logp + th * y - _log_mgf(logp, y, th))
    log_pmfs = np.array(log_pmfs)          # (K_est+1, S)
    n_comp = K_est + 1
    log_pi = -math.log(n_comp)

    # 判定预算分配：每个组件的抽样剂量数
    draws_per_comp = max(MIN_DRAWS, budget // (K_est * n_comp))
    judgments = draws_per_comp * n_comp * K_est

    # 逐组件抽样（多项式计数 -> 剂量），并累计对数权重
    all_dose = []
    all_logw = []
    for c in range(n_comp):
        pmf = np.exp(log_pmfs[c])
        counts = rng.multinomial(m, pmf, size=draws_per_comp)   # (N, S)
        dose = counts @ y
        # log f(counts) - log q(counts)；多项式系数在比值中约去
        log_f = counts @ logp
        mix = log_pi + counts @ log_pmfs.T                      # (N, n_comp)
        cmax = mix.max(axis=1, keepdims=True)
        log_q = cmax[:, 0] + np.log(np.exp(mix - cmax).sum(axis=1))
        all_dose.append(dose)
        all_logw.append(log_f - log_q)
    dose = np.concatenate(all_dose)
    logw = np.concatenate(all_logw)
    N = len(dose)

    def _lse(a):
        """logsumexp；空数组返回 -inf。"""
        a = np.asarray(a, dtype=float)
        if a.size == 0:
            return -math.inf
        c = a.max()
        if not np.isfinite(c):
            return c
        return float(c + math.log(float(np.exp(a - c).sum())))

    # 每条待估边界的尾部概率（对数空间累加，权重不做截断/归一化）
    hit = dose[:, None] > tau_est[None, :]                     # (N, K_est)
    p_est = np.empty(K_est)
    for j in range(K_est):
        p_est[j] = math.exp(_lse(logw[hit[:, j]]) - math.log(N))

    # 整体概率的逐样本贡献（含共享样本的相关性）：
    # c_s = w_s * (1/n) * sum_k mult_k * 1[D_s > tau_k]
    mult_est = mult[est_idx].astype(float)
    a_s = (hit @ mult_est) / n                                 # (N,)
    pos = a_s > 0
    log_c = np.where(pos, logw + np.log(np.where(pos, a_s, 1.0)), -math.inf)
    log_mean_c = _lse(log_c) - math.log(N)
    est_part = math.exp(log_mean_c) if np.isfinite(log_mean_c) else 0.0
    prob = const + est_part
    # MC 方差：var(c)/N，E[c]、E[c^2] 均在对数空间求均值
    if pos.any():
        m2 = math.exp(_lse(2.0 * log_c[pos]) - math.log(N))
        m1 = est_part
        mc_var = max(m2 - m1 * m1, 0.0) / N
    else:
        mc_var = 0.0
    mc_sd = math.sqrt(mc_var)
    mc_rse = mc_sd / prob if prob > 0 else 0.0

    for j, k in enumerate(est_idx):
        v = float(p_est[j])
        p_hat_est[int(k)] = v
        per_threshold.append(ThresholdEstimate(
            tau=float(taus[k]), prob=v, exact='estimated'))
    per_threshold.sort(key=lambda e: e.tau)

    # ---- 样板不确定性：重抽样（不新增判定）----
    # 每块样板对应一条边界；对面板索引重抽样，用已估的 p(tau) 重组
    tau_arr = np.asarray(formula.thresholds, dtype=float)
    # 边界值 -> 估计概率 的查表
    tau_to_p = {float(taus[k]): (float(exact_val[k]) if k not in p_hat_est
                                 else p_hat_est[k]) for k in range(K)}
    # 浮点查表用排序插值位置，避免字典键的精度问题
    order = np.clip(np.searchsorted(taus, tau_arr), 0, K - 1)
    panel_p = np.array([tau_to_p[float(taus[i])] for i in order])
    boot_idx = rng.integers(0, n_panels, size=(BOOT_REPS, n_panels))
    boot_p = panel_p[boot_idx].mean(axis=1)
    b_lo = float(np.percentile(boot_p, 2.5))
    b_hi = float(np.percentile(boot_p, 97.5))

    # 合成区间：bootstrap 分位区间向两侧各扩展 1.96 倍 MC 标准差
    ci_lo = max(0.0, b_lo - Z95 * mc_sd)
    ci_hi = min(1.0, b_hi + Z95 * mc_sd)

    if mc_rse <= target_rse:
        note = f"蒙特卡洛相对标准误差 {mc_rse:.2%}，达到 {target_rse:.0%} 目标"
    else:
        note = (f"蒙特卡洛相对标准误差 {mc_rse:.2%}，未达到 {target_rse:.0%} 目标；"
                f"请提高判定预算")
    if prob == 0.0:
        # 重要抽样在每条边界上几乎必然有命中；估计值仍为 0 说明真实概率
        # 已低于双精度浮点下限，而非结构性零
        note += "；估计值低于双精度浮点表示下限（约 1e-308），按 0 显示，并非确定的零"

    return FormulaResult(
        name=formula.name, prob=prob, ci_lo=ci_lo, ci_hi=ci_hi,
        mc_sd=mc_sd, mc_rse=mc_rse, judgments=judgments,
        n_panels=n_panels, n_thresholds_unique=K, note=note,
        per_threshold=per_threshold)


def estimate_all(formulas, period: Period, total_budget: int,
                 target_rse: float = 0.05):
    """比较多个配方：判定预算在配方间均分，总量不超过 total_budget。

    配方按名称排序后依次估计，与录入顺序无关。
    """
    formulas = sorted(formulas, key=lambda f: f.name)
    per = max(1, total_budget // len(formulas))
    results = []
    for f in formulas:
        results.append(estimate_formula(f, period, budget=per,
                                        target_rse=target_rse))
    return results

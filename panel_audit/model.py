"""捕获-再捕获 M_t 模型: 压痕总数与未发现数量的估计。

模型假设 (与任务样例一致):
- 一组内各检台独立检查同一批压痕;
- 同一台对组内每一处压痕的发现机会相同 (概率 p_j), 不同检台 / 不同分组可以不同;
- 每处压痕产生一个发现模式: 哪些台发现了它 (用位掩码表示)。

似然为多元条件似然 (N 个压痕, M 个至少被一台发现):
    L(N, p) ∝ N!/(N-M)! · Π_x n_x!^{-1} · Π_j p_j^{m_j} (1-p_j)^{N-m_j}
其中 n_x 是发现模式 x 的压痕数, m_j 是台 j 的边际发现数。
固定 N 时 p_j 的极大似然为 m_j/N, 代入得到只关于 N 的剖面似然,
对整数 N 做精确一维搜索, 并用剖面似然比 (χ²_1 的 95% 分位 3.841) 构造区间。

仅当存在跨台重合 (Σ_j m_j > M) 时 N 的 MLE 有限; 否则只能确认下界 M。
"""

from __future__ import annotations

import math
from dataclasses import dataclass

CHI2_1_95 = 3.841458820694124  # chi-square(df=1) 的 95% 分位


def _entropy_term(m: int, n: int) -> float:
    """m·ln m + (n-m)·ln(n-m) - n·ln n, 约定 0·ln 0 = 0。"""
    if m <= 0 or m >= n:
        return 0.0
    return (
        m * math.log(m)
        + (n - m) * math.log(n - m)
        - n * math.log(n)
    )


def profile_loglik(n: int, distinct: int, marginals: list[int]) -> float:
    """去掉与 N 无关常数项的剖面对数似然 ℓ_p(N), N 为整数且 N ≥ M。"""
    if n < distinct:
        raise ValueError("N 不能小于已观察到的不同压痕数 M")
    ll = math.lgamma(n + 1) - math.lgamma(n - distinct + 1)
    for m in marginals:
        ll += _entropy_term(m, n)
    return ll


def _g(x: int) -> float:
    """g(x) = (x+1)ln(x+1) - x·ln x, g(0)=0, 即 f 的一阶差分构件。"""
    if x <= 0:
        return math.log(x + 1)
    return (x + 1) * math.log(x + 1) - x * math.log(x)


def profile_delta(n: int, distinct: int, marginals: list[int]) -> float:
    """Δℓ(N) = ℓ_p(N+1) - ℓ_p(N), 精确表达式, 随 N 严格递减。"""
    d = math.log(n + 1) - math.log(n - distinct + 1)
    for m in marginals:
        d += _g(n - m) - _g(n)
    return d


@dataclass
class GroupEstimate:
    """单个分组的复核结果。"""

    group_id: str
    stations: tuple[str, ...]              # 实际参加的检台 (规范顺序)
    patterns: dict[int, int]               # 发现模式掩码 -> 压痕数 (仅非空模式)
    distinct: int                          # M: 实际看到的不同压痕数
    marginals: tuple[int, ...]             # 各台边际发现数, 与 stations 对齐
    estimable: bool                        # 是否能给出有限的总数估计
    total_hat: int | None = None           # N̂ (MLE)
    p_hat: tuple[float, ...] | None = None # 各台发现机会的 MLE
    unseen_hat: int | None = None          # N̂ - M
    ci95_low: int | None = None            # N 的 95% 剖面似然区间 (整数)
    ci95_high: int | None = None
    unseen_ci95_low: int | None = None
    unseen_ci95_high: int | None = None
    note: str = ""

    @property
    def lower_bound(self) -> int:
        """任何情况下都成立的硬下界。"""
        return self.distinct


def estimate_group(
    group_id: str,
    stations: tuple[str, ...],
    patterns: dict[int, int],
) -> GroupEstimate:
    """对一个分组做 M_t 估计。

    stations 为实际参加检台 (去重, 顺序任意, 内部会规范化);
    patterns 的键为检台位掩码 (位 i 对应 stations 规范化后的第 i 台),
    值为该发现模式下的不同压痕数; 空掩码 (没有任何台发现) 不应出现也无法观察。
    """
    stations = tuple(dict.fromkeys(stations))  # 去重保序, 结果不依赖传入顺序
    k = len(stations)
    marginals = [0] * k
    distinct = 0
    for mask, count in patterns.items():
        if count <= 0:
            continue
        if mask == 0 or mask >= (1 << k):
            raise ValueError(f"组 {group_id} 出现越界发现模式 {mask:b}")
        distinct += count
        for j in range(k):
            if mask & (1 << j):
                marginals[j] += count
    incidences = sum(marginals)
    res = GroupEstimate(
        group_id=group_id,
        stations=stations,
        patterns=dict(sorted(patterns.items())),
        distinct=distinct,
        marginals=tuple(marginals),
        estimable=incidences > distinct,
    )

    if k <= 1 or incidences <= distinct:
        # 只有一台参加, 或没有任何跨台重合: N 的 MLE 在无穷远, 只能给硬下界
        if k <= 1:
            res.note = "仅一台检台参加, 无法估计未发现数量, 只能确认至少 M 处"
        else:
            res.note = "发现记录无任何跨台重合, 总数无有限上界, 只能确认至少 M 处"
        return res

    # ---- 离散一维求 MLE: Δℓ(N) 严格递减, 找满足 Δℓ(N) ≥ 0 的最大 N ----
    n_lo = distinct
    if profile_delta(n_lo, distinct, marginals) <= 0.0:  # 理论上不会进此分支
        n_hat = distinct
    else:
        n_hi = max(distinct + 1, 2)
        while profile_delta(n_hi, distinct, marginals) > 0.0:
            n_hi *= 2
            if n_hi > 10 ** 15:
                raise RuntimeError(f"组 {group_id} 似然区间搜索异常, 数据可能有误")
        while n_hi - n_lo > 1:
            mid = (n_lo + n_hi) // 2
            if profile_delta(mid, distinct, marginals) >= 0.0:
                n_lo = mid
            else:
                n_hi = mid
        # 在候选点中取似然最大者, 杜绝平点/舍入误差
        candidates = range(max(distinct, n_lo - 1), n_hi + 2)
        n_hat = max(candidates, key=lambda n: profile_loglik(n, distinct, marginals))

    ll_max = profile_loglik(n_hat, distinct, marginals)

    def accepted(n: int) -> bool:
        return 2.0 * (ll_max - profile_loglik(n, distinct, marginals)) <= CHI2_1_95

    # ---- 95% 剖面似然比区间: 接受域为连续整数区间 ----
    lo = distinct
    if not accepted(lo):
        a, b = distinct, n_hat
        while b - a > 1:
            mid = (a + b) // 2
            if accepted(mid):
                b = mid
            else:
                a = mid
        lo = b
    hi = n_hat
    probe = n_hat + 1
    while accepted(probe):
        hi = probe
        probe *= 2
        if probe > 10 ** 15:
            raise RuntimeError(f"组 {group_id} 置信区间上界搜索异常")
    a, b = hi, probe
    while b - a > 1:
        mid = (a + b) // 2
        if accepted(mid):
            hi = mid
            a = mid
        else:
            b = mid

    res.total_hat = n_hat
    res.p_hat = tuple(m / n_hat for m in marginals)
    res.unseen_hat = n_hat - distinct
    res.ci95_low, res.ci95_high = lo, hi
    res.unseen_ci95_low = lo - distinct
    res.unseen_ci95_high = hi - distinct
    res.note = "M_t 模型 MLE + 95% 剖面似然比区间"
    return res


def expected_pattern_counts(
    total: int, probs: tuple[float, ...]
) -> dict[int, float]:
    """给定真值 (N, p_j), 返回各发现模式 (含空模式 0) 的期望计数。"""
    k = len(probs)
    out: dict[int, float] = {}
    for mask in range(1 << k):
        q = 1.0
        for j, p in enumerate(probs):
            q *= p if mask & (1 << j) else (1.0 - p)
        out[mask] = total * q
    return out

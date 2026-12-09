"""Cluster-aware analysis for correlated / repeated observations.

The original incident: the same user triggers many related events and those
rows were treated as independent samples, which shrinks the standard error
and inflates significance.  This module provides the correct unit-of-analysis
toolkit:

* :func:`clusters_from_records` -- aggregate raw event rows into one summary
  per user/cluster (either an any-conversion user indicator or summed counts);
* :func:`cluster_robust_test` -- cluster-robust (sandwich / delta-method)
  test for the pooled rate difference with CR1 small-cluster correction;
* :func:`cluster_mean_test` -- equal-cluster-weight Welch test on cluster
  rates;
* :func:`cluster_permutation_test` -- permutation of arm labels at the
  cluster level (Monte Carlo with a fixed seed, or exact enumeration);
* :func:`cluster_bootstrap` -- cluster-level bootstrap confidence interval;
* :func:`icc_and_design_effect` -- intraclass correlation and design effect.

Every procedure keeps clusters intact, so within-cluster correlation can
never be mistaken for independent replication.
"""

from __future__ import annotations

import math
import random
from dataclasses import dataclass, asdict, field
from itertools import combinations
from typing import Any, Iterable, Optional, Sequence

from .common import arm_index, check_alpha
from .mathx import norm_sf, t_sf_two_sided

__all__ = [
    "Cluster",
    "ClusterAnalysis",
    "clusters_from_records",
    "cluster_robust_test",
    "cluster_mean_test",
    "cluster_permutation_test",
    "cluster_bootstrap_ci",
    "icc_and_design_effect",
    "analyze_clusters",
]


@dataclass(frozen=True)
class Cluster:
    cluster_id: Any
    arm: int          # 0 control, 1 treatment
    y: int            # summed outcomes (converted events, or any-conversion)
    n: int            # number of elementary units represented (events or 1)

    @property
    def rate(self) -> float:
        return self.y / self.n if self.n > 0 else 0.0


@dataclass(frozen=True)
class ClusterTestResult:
    method: str
    control_clusters: int
    treatment_clusters: int
    control_units: int
    treatment_units: int
    control_rate: float
    treatment_rate: float
    diff: float
    statistic: float
    p_value: float
    alpha: float
    significant: bool
    direction: str
    note: Optional[str] = None

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass(frozen=True)
class PermutationResult:
    n_permutations: int
    observed_diff: float
    p_value: float
    alpha: float
    significant: bool
    direction: str
    seed: Optional[int]
    exact: bool
    null_mean: float
    null_sd: float

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass(frozen=True)
class BootstrapResult:
    n_boot: int
    seed: int
    observed_diff: float
    ci_lower: float
    ci_upper: float
    alpha: float
    excludes_zero: bool

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass(frozen=True)
class ICCResult:
    icc: float
    icc_raw: float
    design_effect: float
    effective_cluster_size: float
    mean_cluster_size: float
    msw: float
    msb: float
    note: str

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass(frozen=True)
class ClusterAnalysis:
    n_clusters_control: int
    n_clusters_treatment: int
    n_units_control: int
    n_units_treatment: int
    control_rate: float
    treatment_rate: float
    diff: float
    naive_event_test: ClusterTestResult
    robust_test: ClusterTestResult
    mean_test: ClusterTestResult
    permutation: Optional[PermutationResult]
    bootstrap: Optional[BootstrapResult]
    icc: ICCResult
    alpha: float
    significant: bool
    direction: str
    warnings: list = field(default_factory=list)

    def to_dict(self) -> dict:
        return asdict(self)


# ---------------------------------------------------------------------------
# Aggregation
# ---------------------------------------------------------------------------

def clusters_from_records(records: Iterable[Any],
                          cluster_key: str = "user_id",
                          arm_key: str = "arm",
                          outcome_key: str = "converted",
                          aggregate: str = "any") -> list[Cluster]:
    """Aggregate event-level records into one :class:`Cluster` per entity.

    Parameters
    ----------
    aggregate:
        ``'any'`` (default) -- one row per cluster with ``y = 1`` if any
        event converted and ``n = 1`` (user-level conversion analysis, the
        correct fix for repeated trigger events);
        ``'sum'`` -- keep event counts: ``y`` = number of converted events,
        ``n`` = number of events;
        ``'mean'`` -- same counts as ``'sum'`` (cluster rate = y/n).
    """
    if aggregate not in ("any", "sum", "mean"):
        raise ValueError(f"aggregate must be 'any','sum','mean', got {aggregate!r}")
    # cluster_id -> [arm, n_events, y_sum, any_y]
    state: dict[Any, list] = {}
    order: list[Any] = []
    for rec in records:
        if isinstance(rec, dict):
            cid = _pick_field(rec, cluster_key,
                              "user_id", "uid", "user", "cluster_id", "cluster",
                              "device_id", "用户id", "用户ID", "用户编号", "用户",
                              "设备id", "设备ID")
            arm = _pick_field(rec, arm_key, "arm", "group", "variant",
                              "分组", "组别", "实验臂", "臂", "组")
            outcome = _pick_field(rec, outcome_key, "converted", "conversion",
                                  "y", "event", "is_conv", "转化", "是否转化",
                                  "转化标记")
            if cid is None or arm is None or outcome is None:
                raise ValueError(f"record missing required keys: {rec!r}")
            y = 1 if outcome else 0
        else:
            # Tuple form: (cluster_id, arm, outcome)
            try:
                cid, arm, outcome = rec
            except (TypeError, ValueError) as exc:
                raise ValueError(
                    "records must be dicts or (cluster_id, arm, outcome) tuples") from exc
            y = 1 if outcome else 0
        aidx = arm_index(arm)
        if cid not in state:
            state[cid] = [aidx, 0, 0, 0]
            order.append(cid)
        st = state[cid]
        if st[0] != aidx:
            raise ValueError(f"cluster {cid!r} appears under multiple arms")
        st[1] += 1
        st[2] += y
        st[3] = 1 if (st[3] or y) else 0

    clusters: list[Cluster] = []
    for cid in order:
        aidx, n_ev, y_sum, any_y = state[cid]
        if aggregate == "any":
            clusters.append(Cluster(cid, aidx, any_y, 1))
        else:
            clusters.append(Cluster(cid, aidx, y_sum, n_ev))
    return clusters


def _split_arms(clusters: Sequence[Cluster]) -> tuple[list[Cluster], list[Cluster]]:
    c = [cl for cl in clusters if cl.arm == 0]
    t = [cl for cl in clusters if cl.arm == 1]
    if not c or not t:
        raise ValueError("cluster analysis requires clusters in both arms")
    return c, t


def _pooled_rate(clusters: Sequence[Cluster]) -> tuple[float, int, int]:
    y = sum(cl.y for cl in clusters)
    n = sum(cl.n for cl in clusters)
    return (y / n if n > 0 else 0.0), y, n


def _direction(diff: float) -> str:
    if diff > 0:
        return "treatment_higher"
    if diff < 0:
        return "treatment_lower"
    return "no_difference"


def _pick_field(rec: dict, *keys: str) -> Any:
    for k in keys:
        if k in rec and rec[k] is not None and str(rec[k]) != "":
            return rec[k]
    return None


# ---------------------------------------------------------------------------
# Cluster-robust sandwich test
# ---------------------------------------------------------------------------

def cluster_robust_test(clusters: Sequence[Cluster], alpha: float = 0.05,
                         alternative: str = "two-sided") -> ClusterTestResult:
    """Cluster-robust test of the pooled rate difference.

    For each arm the rate estimator is ``sum y_i / sum n_i`` (the
    user/event-weighted rate).  Its cluster-robust variance is the sandwich
    influence sum ``K/(K-1) * sum (y_i - r n_i)^2 / M^2``, which remains
    valid when outcomes within a cluster are correlated.
    """
    check_alpha(alpha)
    alt = alternative.lower()
    c_cl, t_cl = _split_arms(clusters)
    r_c, y_c, n_c = _pooled_rate(c_cl)
    r_t, y_t, n_t = _pooled_rate(t_cl)
    diff = r_t - r_c

    def robust_var(group: Sequence[Cluster], r: float, m: int) -> float:
        k = len(group)
        if m <= 0:
            return 0.0
        infl = sum((cl.y - r * cl.n) ** 2 for cl in group) / (m * m)
        cr1 = k / (k - 1.0) if k > 1 else 1.0
        return infl * cr1

    var_c = robust_var(c_cl, r_c, n_c)
    var_t = robust_var(t_cl, r_t, n_t)
    se = math.sqrt(var_c + var_t)
    if se <= 0.0:
        # No residual variation at all (e.g. every cluster perfectly uniform).
        z = 0.0 if diff == 0 else math.inf
        p = 1.0 if diff == 0 else 0.0
        note = "zero cluster-robust variance; deterministic table"
    else:
        z = diff / se
        if alt == "two-sided":
            p = 2.0 * norm_sf(abs(z))
        elif alt == "greater":
            p = norm_sf(z)
        elif alt == "less":
            p = norm_sf(-z)
        else:
            raise ValueError("alternative must be two-sided/greater/less")
        p = min(1.0, max(0.0, p))
        note = None
    return ClusterTestResult(
        method="cluster_robust_sandwich",
        control_clusters=len(c_cl), treatment_clusters=len(t_cl),
        control_units=n_c, treatment_units=n_t,
        control_rate=r_c, treatment_rate=r_t, diff=diff,
        statistic=z, p_value=p, alpha=alpha, significant=p <= alpha,
        direction=_direction(diff), note=note)


def cluster_mean_test(clusters: Sequence[Cluster], alpha: float = 0.05,
                      alternative: str = "two-sided") -> ClusterTestResult:
    """Welch two-sample t-test on equal-weighted cluster rates ``y_i/n_i``."""
    check_alpha(alpha)
    c_cl, t_cl = _split_arms(clusters)
    rc = [cl.rate for cl in c_cl]
    rt = [cl.rate for cl in t_cl]
    mc = sum(rc) / len(rc)
    mt = sum(rt) / len(rt)
    diff = mt - mc

    def var_of(values: Sequence[float]) -> float:
        k = len(values)
        if k < 2:
            return 0.0
        mean = sum(values) / k
        return sum((v - mean) ** 2 for v in values) / (k - 1.0)

    vc = var_of(rc)
    vt = var_of(rt)
    kc, kt = len(rc), len(rt)
    se = math.sqrt(vc / kc + vt / kt)
    if se <= 0:
        z = 0.0 if diff == 0 else math.inf
        p = 1.0 if diff == 0 else 0.0
        df = float(kc + kt - 2)
        note = "zero between-cluster variance"
    else:
        z = diff / se
        denom = (vc / kc) ** 2 / (kc - 1) + (vt / kt) ** 2 / (kt - 1)
        df = ((vc / kc + vt / kt) ** 2) / denom if denom > 0 else float(kc + kt - 2)
        if alternative == "two-sided":
            p = t_sf_two_sided(z, df)
        elif alternative == "greater":
            p = _t_one_sided(z, df, "greater")
        elif alternative == "less":
            p = _t_one_sided(z, df, "less")
        else:
            raise ValueError("alternative must be two-sided/greater/less")
        p = min(1.0, max(0.0, p))
        note = f"Welch df={df:.1f}"
    return ClusterTestResult(
        method="cluster_mean_welch_t",
        control_clusters=kc, treatment_clusters=kt,
        control_units=sum(cl.n for cl in c_cl),
        treatment_units=sum(cl.n for cl in t_cl),
        control_rate=mc, treatment_rate=mt, diff=diff,
        statistic=z, p_value=p, alpha=alpha, significant=p <= alpha,
        direction=_direction(diff), note=note)


def _t_one_sided(z: float, df: float, side: str) -> float:
    """One-sided Student-t p for signed z (z = mean_t - mean_c / SE)."""
    from .mathx import betainc
    two = betainc(df / 2.0, 0.5, df / (df + z * z))
    if side == "greater":
        # P(T_df >= z): for z>0 half of the two-sided tail.
        return 0.5 * two if z >= 0 else 1.0 - 0.5 * two
    return 0.5 * two if z <= 0 else 1.0 - 0.5 * two


# ---------------------------------------------------------------------------
# Cluster permutation test
# ---------------------------------------------------------------------------

def _diff_under_labels(clusters: Sequence[Cluster], labels: Sequence[int]) -> float:
    yc = nc = yt = nt = 0
    for cl, lab in zip(clusters, labels):
        if lab == 0:
            yc += cl.y
            nc += cl.n
        else:
            yt += cl.y
            nt += cl.n
    rc = yc / nc if nc else 0.0
    rt = yt / nt if nt else 0.0
    return rt - rc


def cluster_permutation_test(clusters: Sequence[Cluster], alpha: float = 0.05,
                              n_perm: int = 5000, seed: int = 20261210,
                              exact: bool = False) -> PermutationResult:
    """Randomization test that permutes arm assignment at the cluster level.

    Cluster data (sizes and outcomes) stay intact; only the arm labels are
    reshuffled.  This is the gold-standard robustness check when assignment
    was randomized per cluster/user and observations within clusters are
    correlated.  Monte Carlo p uses the +1 correction so it never returns 0
    and is reproducible via ``seed``; ``exact=True`` enumerates every
    assignment (only feasible for small cluster counts).
    """
    check_alpha(alpha)
    c_cl, t_cl = _split_arms(clusters)
    kc, kt = len(c_cl), len(t_cl)
    ordered = c_cl + t_cl  # first kc are observed-control
    obs_diff = _diff_under_labels(ordered, [0] * kc + [1] * kt)

    null_diffs: list[float] = []
    if exact:
        total_assign = math.comb(kc + kt, kt)
        if total_assign > 2_000_000:
            raise ValueError(
                f"exact enumeration has {total_assign} assignments; use n_perm Monte Carlo")
        for treat_idx in combinations(range(kc + kt), kt):
            labels = [0] * (kc + kt)
            for i in treat_idx:
                labels[i] = 1
            null_diffs.append(_diff_under_labels(ordered, labels))
        used = len(null_diffs)
        is_exact = True
        rng_seed = None
    else:
        if n_perm < 1:
            raise ValueError("n_perm must be >= 1")
        rng = random.Random(seed)
        base = [0] * kc + [1] * kt
        used = n_perm
        is_exact = False
        rng_seed = seed
        for _ in range(n_perm):
            labels = base[:]
            rng.shuffle(labels)
            null_diffs.append(_diff_under_labels(ordered, labels))

    ge = sum(1 for d in null_diffs if abs(d) >= abs(obs_diff) - 1e-15)
    p = (ge + 1) / (used + 1) if not is_exact else (
        sum(1 for d in null_diffs if abs(d) >= abs(obs_diff) - 1e-15) / len(null_diffs))
    mean_null = sum(null_diffs) / len(null_diffs)
    var_null = sum((d - mean_null) ** 2 for d in null_diffs) / max(1, len(null_diffs) - 1)
    return PermutationResult(
        n_permutations=used, observed_diff=obs_diff, p_value=min(1.0, p),
        alpha=alpha, significant=p <= alpha, direction=_direction(obs_diff),
        seed=rng_seed, exact=is_exact, null_mean=mean_null,
        null_sd=math.sqrt(var_null))


# ---------------------------------------------------------------------------
# Cluster bootstrap CI
# ---------------------------------------------------------------------------

def cluster_bootstrap_ci(clusters: Sequence[Cluster], alpha: float = 0.05,
                         n_boot: int = 4000, seed: int = 20261211,
                         estimator: str = "pooled") -> BootstrapResult:
    """Percentile bootstrap resampling clusters within each arm.

    ``estimator='pooled'`` uses the event-weighted rate difference;
    ``'mean'`` uses the equal-cluster mean rate difference.
    """
    check_alpha(alpha)
    c_cl, t_cl = _split_arms(clusters)
    rng = random.Random(seed)

    def stat(sample_c: Sequence[Cluster], sample_t: Sequence[Cluster]) -> float:
        if estimator == "mean":
            mc = sum(cl.rate for cl in sample_c) / len(sample_c)
            mt = sum(cl.rate for cl in sample_t) / len(sample_t)
            return mt - mc
        rc, _, nc = _pooled_rate(sample_c)
        rt, _, nt = _pooled_rate(sample_t)
        return rt - rc

    obs = stat(c_cl, t_cl)
    kc, kt = len(c_cl), len(t_cl)
    boots: list[float] = []
    for _ in range(n_boot):
        sc = [c_cl[rng.randrange(kc)] for _ in range(kc)]
        st = [t_cl[rng.randrange(kt)] for _ in range(kt)]
        boots.append(stat(sc, st))
    boots.sort()
    lo_idx = int(math.floor((alpha / 2.0) * n_boot))
    hi_idx = int(math.ceil((1.0 - alpha / 2.0) * n_boot)) - 1
    lo = boots[max(0, lo_idx)]
    hi = boots[min(n_boot - 1, hi_idx)]
    return BootstrapResult(
        n_boot=n_boot, seed=seed, observed_diff=obs,
        ci_lower=lo, ci_upper=hi, alpha=alpha,
        excludes_zero=lo > 0 or hi < 0)


# ---------------------------------------------------------------------------
# ICC / design effect
# ---------------------------------------------------------------------------

def icc_and_design_effect(clusters: Sequence[Cluster]) -> ICCResult:
    """One-way ANOVA ICC for binary outcomes clustered in groups.

    Uses only cluster sums/sizes (no per-event rows needed).  The ANOVA
    estimator can be slightly negative under under-dispersion; ``icc`` is
    clamped to ``[0, 1]`` while ``icc_raw`` keeps the unclamped value.
    """
    c_cl, t_cl = _split_arms(clusters)
    all_cl = c_cl + t_cl
    k = len(all_cl)
    m_total = sum(cl.n for cl in all_cl)
    y_total = sum(cl.y for cl in all_cl)
    if k < 2 or m_total <= k:
        return ICCResult(0.0, 0.0, 1.0, 1.0, m_total / max(1, k), 0.0, 0.0,
                         note="not enough within-cluster observations for ICC")
    p_grand = y_total / m_total
    ss_between = sum((cl.y ** 2) / cl.n for cl in all_cl if cl.n > 0) - y_total ** 2 / m_total
    ss_within = sum(cl.y - (cl.y ** 2) / cl.n for cl in all_cl if cl.n > 0)
    msb = ss_between / (k - 1)
    msw = ss_within / (m_total - k) if m_total > k else 0.0
    m0 = (m_total - sum(cl.n ** 2 for cl in all_cl) / m_total) / (k - 1)
    denom = msb + (m0 - 1.0) * msw
    icc_raw = (msb - msw) / denom if denom > 0 else 0.0
    icc = max(0.0, min(1.0, icc_raw))
    m_bar = m_total / k
    deff = 1.0 + (m_bar - 1.0) * icc
    note = (f"ICC={icc:.4f}; average cluster size {m_bar:.1f}; design effect "
            f"{deff:.2f} (effective sample ~{m_total / deff:.0f} events)")
    return ICCResult(icc=icc, icc_raw=icc_raw, design_effect=deff,
                     effective_cluster_size=m0, mean_cluster_size=m_bar,
                     msw=msw, msb=msb, note=note)


# ---------------------------------------------------------------------------
# One-stop analysis
# ---------------------------------------------------------------------------

def naive_event_test(clusters: Sequence[Cluster], alpha: float = 0.05) -> ClusterTestResult:
    """The WRONG analysis: treat every elementary event as independent.

    Exposed deliberately so reports can show how much the naive approach
    inflates significance under clustering.
    """
    c_cl, t_cl = _split_arms(clusters)
    # Build pseudo-Clusters as individual events? Reuse robust test with
    # clusters = events is impossible from sums alone; compute pooled z directly.
    from .fixed import two_proportion_z_test
    rc, yc, nc = _pooled_rate(c_cl)
    rt, yt, nt = _pooled_rate(t_cl)
    z, p = two_proportion_z_test(yc, nc, yt, nt, "two-sided")
    return ClusterTestResult(
        method="naive_independent_events",
        control_clusters=len(c_cl), treatment_clusters=len(t_cl),
        control_units=nc, treatment_units=nt,
        control_rate=rc, treatment_rate=rt, diff=rt - rc,
        statistic=z, p_value=p, alpha=alpha, significant=p <= alpha,
        direction=_direction(rt - rc),
        note="events treated as independent; ANTI-CONSERVATIVE under clustering")


def analyze_clusters(records_or_clusters: Iterable[Any] | Sequence[Cluster],
                     alpha: float = 0.05,
                     cluster_key: str = "user_id", arm_key: str = "arm",
                     outcome_key: str = "converted", aggregate: str = "any",
                     n_perm: int = 5000, perm_seed: int = 20261210,
                     n_boot: int = 4000, boot_seed: int = 20261211,
                     exact_perm: bool = False) -> ClusterAnalysis:
    """Run the full cluster-aware analysis suite and return a serializable report."""
    check_alpha(alpha)
    if isinstance(records_or_clusters, Sequence) and len(records_or_clusters) > 0 \
            and isinstance(records_or_clusters[0], Cluster):
        clusters = list(records_or_clusters)
    else:
        clusters = clusters_from_records(
            records_or_clusters, cluster_key=cluster_key, arm_key=arm_key,
            outcome_key=outcome_key, aggregate=aggregate)

    c_cl, t_cl = _split_arms(clusters)
    rc, _, nc = _pooled_rate(c_cl)
    rt, _, nt = _pooled_rate(t_cl)
    diff = rt - rc

    naive = naive_event_test(clusters, alpha)
    robust = cluster_robust_test(clusters, alpha)
    mean_t = cluster_mean_test(clusters, alpha)
    perm = (cluster_permutation_test(clusters, alpha, n_perm=n_perm,
                                     seed=perm_seed, exact=exact_perm)
            if n_perm and n_perm > 0 else None)
    boot = (cluster_bootstrap_ci(clusters, alpha, n_boot=n_boot, seed=boot_seed)
            if n_boot and n_boot > 0 else None)
    icc = icc_and_design_effect(clusters)

    # Significance verdict: the cluster-robust test is the primary
    # correlation-correct inference; permutation corroborates when run.
    significant = robust.significant
    direction = robust.direction
    warnings: list[str] = []
    if icc.icc > 0.05:
        warnings.append(
            f"intraclass correlation ICC={icc.icc:.3f} indicates strong within-cluster "
            f"dependence (DEFF={icc.design_effect:.2f}); naive event-level p="
            f"{naive.p_value:.4g} is unreliable, use cluster-robust/permutation results")
    if naive.significant and not robust.significant:
        warnings.append(
            "naive event-level test flags significance but cluster-aware tests do not: "
            "the apparent effect is driven by correlated repeated events")
    if aggregate == "any":
        warnings.append("metric aggregated to one conversion indicator per cluster/user")
    return ClusterAnalysis(
        n_clusters_control=len(c_cl), n_clusters_treatment=len(t_cl),
        n_units_control=nc, n_units_treatment=nt,
        control_rate=rc, treatment_rate=rt, diff=diff,
        naive_event_test=naive, robust_test=robust, mean_test=mean_t,
        permutation=perm, bootstrap=boot, icc=icc, alpha=alpha,
        significant=significant, direction=direction, warnings=warnings)

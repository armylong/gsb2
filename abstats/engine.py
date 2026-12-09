"""High-level experiment analysis engine.

:func:`analyze_experiment` is the one-call entry point.  It accepts either
pre-aggregated ``(n, x)`` arm counts or user/event-level records and runs
the whole rigor stack:

1. allocation / SRM check against the designed split;
2. fixed-sample two-proportion test with bounded CIs;
3. an anytime-valid sequential test (repeated-peeking safe, state can be
   serialized);
4. cluster-aware analysis when the same user/cluster contributes repeated
   events;
5. stratified (CMH / standardized) analysis when a stratum column exists.

The returned :class:`ExperimentReport` is a plain dataclass that serializes
to JSON.  All random procedures use explicit seeds, so reports are
reproducible.  Only the Python standard library is imported.
"""

from __future__ import annotations

import csv
import math
from dataclasses import dataclass, asdict, field
from typing import Any, Iterable, Optional, Sequence

from .cluster import (
    Cluster, ClusterAnalysis, analyze_clusters,
)
from .common import arm_index, check_alpha, dumps_json
from .fixed import TwoProportionResult, compare_proportions
from .imbalance import ImbalanceResult, check_allocation
from .sequential import AlwaysValidSequential, SequentialVerdict
from .stratified import StratifiedAnalysis, stratified_analysis

__all__ = [
    "ExperimentReport",
    "analyze_experiment",
    "read_csv_records",
    "analyze_csv",
]

ENGINE_VERSION = "1.0.0"


@dataclass
class ExperimentReport:
    engine: str
    version: str
    alpha: float
    title: Optional[str]
    n_users_control: int
    n_users_treatment: int
    n_event_rows_control: int
    n_event_rows_treatment: int
    has_repeated_clusters: bool
    has_strata: bool
    allocation: ImbalanceResult
    fixed: TwoProportionResult
    sequential: Optional[SequentialVerdict]
    cluster: Optional[ClusterAnalysis]
    stratified: Optional[StratifiedAnalysis]
    summary: dict
    warnings: list = field(default_factory=list)

    def to_dict(self) -> dict:
        return asdict(self)

    def to_json(self, indent: Optional[int] = 2) -> str:
        return dumps_json(self.to_dict(), indent=indent)

    def write_json(self, path: str, indent: int = 2) -> None:
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(self.to_json(indent=indent))


def read_csv_records(path: str, encoding: str = "utf-8-sig") -> list[dict]:
    """Read a CSV file into a list of dicts (header row required).

    Expected columns are flexible; see :func:`analyze_experiment` for the
    recognized key names.  Numeric-looking columns are left as strings and
    coerced by the aggregation helpers.
    """
    with open(path, "r", encoding=encoding, newline="") as fh:
        return list(csv.DictReader(fh))


def _truthy(v: Any) -> int:
    if isinstance(v, bool):
        return int(v)
    if isinstance(v, (int, float)):
        return int(v != 0)
    s = str(v).strip().lower()
    return 1 if s in ("1", "true", "yes", "y", "converted", "click", "click_through") else 0


def _pick(d: dict, *keys: str) -> Any:
    for k in keys:
        if k in d and d[k] is not None and str(d[k]) != "":
            return d[k]
    return None


@dataclass
class _Dataset:
    # cluster_id -> [arm_idx, n_events, y_sum, any_y]
    clusters: dict
    cluster_order: list
    # stratum -> {arm_idx: [n_rows, x_rows]}
    strata: dict
    stratum_order: list
    row_counts: dict  # arm_idx -> [n_rows, x_rows]


def _aggregate_records(records: Iterable[Any], cluster_key: str,
                       arm_key: str, outcome_key: str,
                       stratum_key: Optional[str]) -> _Dataset:
    clusters: dict[Any, list] = {}
    cluster_order: list[Any] = []
    strata: dict[Any, dict[int, list[int]]] = {}
    stratum_order: list[Any] = []
    row_counts = {0: [0, 0], 1: [0, 0]}

    for rec in records:
        if isinstance(rec, dict):
            arm_v = _pick(rec, arm_key, "arm", "group", "variant", "bucket",
                          "分组", "组别", "实验臂", "臂", "组")
            out_v = _pick(rec, outcome_key, "converted", "conversion", "y",
                          "event", "is_conv", "转化", "是否转化", "转化标记",
                          "是否成交", "是否下单")
            if arm_v is None or out_v is None:
                raise ValueError(f"record missing arm/outcome fields: {rec!r}")
            aidx = arm_index(arm_v)
            y = _truthy(out_v)
            cid = _pick(rec, cluster_key, "user_id", "uid", "user",
                        "cluster_id", "cluster", "device_id",
                        "用户id", "用户ID", "用户编号", "用户", "设备id", "设备ID")
            sname = None
            if stratum_key:
                sname = _pick(rec, stratum_key, "stratum", "segment", "layer",
                              "country", "device", "分层", "层", "人群",
                              "维度", "城市", "国家", "设备")
        else:
            # Tuple forms: (arm, converted) or (user_id, arm, converted).
            if len(rec) == 2:
                arm_v, out_v = rec
                cid = None
                sname = None
            elif len(rec) == 3:
                cid, arm_v, out_v = rec
                sname = None
            else:
                raise ValueError(f"unsupported record shape: {rec!r}")
            aidx = arm_index(arm_v)
            y = _truthy(out_v)

        row_counts[aidx][0] += 1
        row_counts[aidx][1] += y

        if cid is None:
            cid = f"__row_{row_counts[0][0] + row_counts[1][0]}"
        if cid not in clusters:
            clusters[cid] = [aidx, 0, 0, 0]
            cluster_order.append(cid)
        st = clusters[cid]
        if st[0] != aidx:
            raise ValueError(f"cluster/user {cid!r} assigned to multiple arms")
        st[1] += 1
        st[2] += y
        st[3] = 1 if (st[3] or y) else 0

        if sname is not None:
            if sname not in strata:
                strata[sname] = {0: [0, 0], 1: [0, 0]}
                stratum_order.append(sname)
            cell = strata[sname][aidx]
            cell[0] += 1
            cell[1] += y

    return _Dataset(clusters=clusters, cluster_order=cluster_order,
                    strata=strata, stratum_order=stratum_order,
                    row_counts=row_counts)


def _clusters_from_dataset(ds: _Dataset, aggregate: str) -> list[Cluster]:
    out: list[Cluster] = []
    for cid in ds.cluster_order:
        aidx, n_ev, y_sum, any_y = ds.clusters[cid]
        if aggregate == "any":
            out.append(Cluster(cid, aidx, any_y, 1))
        else:
            out.append(Cluster(cid, aidx, y_sum, n_ev))
    return out


def analyze_experiment(
    control: Optional[tuple[int, int]] = None,
    treatment: Optional[tuple[int, int]] = None,
    records: Optional[Iterable[Any]] = None,
    expected_ratio: Optional[Sequence[float]] = None,
    alpha: float = 0.05,
    title: Optional[str] = None,
    run_sequential: bool = True,
    sequential_side: str = "two-sided",
    sequential_state: Optional[AlwaysValidSequential] = None,
    cluster_key: str = "user_id",
    stratum_key: str = "stratum",
    run_cluster: bool = True,
    run_stratified: bool = True,
    n_perm: int = 2000,
    n_boot: int = 2000,
    seed: int = 20261210,
) -> ExperimentReport:
    """Analyze one experiment.  See module docstring and README for examples."""
    check_alpha(alpha)
    warnings: list[str] = []

    ds: Optional[_Dataset] = None
    if records is not None:
        ds = _aggregate_records(records, cluster_key=cluster_key,
                                arm_key="arm", outcome_key="converted",
                                stratum_key=stratum_key)
        user_clusters = _clusters_from_dataset(ds, "any")
        c_users = [c for c in user_clusters if c.arm == 0]
        t_users = [c for c in user_clusters if c.arm == 1]
        n_c_user = len(c_users)
        x_c_user = sum(c.y for c in c_users)
        n_t_user = len(t_users)
        x_t_user = sum(c.y for c in t_users)
        n_c_rows, x_c_rows = ds.row_counts[0]
        n_t_rows, x_t_rows = ds.row_counts[1]
        has_repeated = any(st[1] > 1 for st in ds.clusters.values())

        if control is None:
            control = (n_c_user, x_c_user)
        if treatment is None:
            treatment = (n_t_user, x_t_user)
        total_users = n_c_user + n_t_user
        # Observed split drives fine-grained block carving for the sequential
        # engine (keeps pending queues bounded even under severe imbalance).
        observed_ratio = ((n_c_user / total_users, n_t_user / total_users)
                          if total_users > 0 else (0.5, 0.5))
    else:
        if control is None or treatment is None:
            raise ValueError("provide either records=... or control=(n,x) and treatment=(n,x)")
        n_c_user, x_c_user = control
        n_t_user, x_t_user = treatment
        n_c_rows, x_c_rows = control
        n_t_rows, x_t_rows = treatment
        has_repeated = False
        tot = n_c_user + n_t_user
        observed_ratio = ((n_c_user / tot, n_t_user / tot) if tot > 0 else (0.5, 0.5))

    # 1) Allocation / SRM.
    alloc_counts = {"control": n_c_user, "treatment": n_t_user}
    alloc_props = None
    if expected_ratio is not None:
        if len(expected_ratio) != 2:
            raise ValueError("expected_ratio must be a pair (control_share, treatment_share)")
        alloc_props = {"control": float(expected_ratio[0]),
                       "treatment": float(expected_ratio[1])}
    allocation = check_allocation(alloc_counts, expected_proportions=alloc_props,
                                  alpha=min(0.001, alpha))

    # 2) Fixed-sample test on the (user-level) conversion counts.
    fixed = compare_proportions(control=control, treatment=treatment, alpha=alpha,
                               alternative="two-sided", method="auto")
    warnings.extend(fixed.warnings)

    # 3) Anytime-valid sequential test on user-level indicators.
    seq_verdict: Optional[SequentialVerdict] = None
    if sequential_state is not None:
        seq_verdict = sequential_state.verdict()
    elif run_sequential and ds is not None and n_c_user > 0 and n_t_user > 0:
        seq = AlwaysValidSequential(alpha=alpha, side=sequential_side,
                                   ratio=observed_ratio, n_lambda_mag=16)
        user_records = [("control" if c.arm == 0 else "treatment", c.y)
                        for c in _clusters_from_dataset(ds, "any")]
        seq.feed_records(user_records)
        seq_verdict = seq.verdict()
        if seq_verdict.reject and not fixed.significant:
            warnings.append(
                "sequential anytime test crossed while the fixed-sample test at "
                "the final snapshot does not (different stopping/evidence rule); "
                "inspect the sequential state and effect trajectory")

    # 4) Cluster-aware analysis (only meaningful with repeated units; still
    #    runnable on user clusters as a permutation/bootstrap cross-check).
    cluster_report: Optional[ClusterAnalysis] = None
    if run_cluster and ds is not None and len(ds.cluster_order) >= 2:
        event_clusters = _clusters_from_dataset(ds, "sum")
        k_total = len(event_clusters)
        # Monte Carlo cost scales with clusters * reps; gate for huge data.
        use_perm = n_perm if k_total <= 6000 else 0
        use_boot = n_boot if k_total <= 6000 else 0
        if k_total > 6000:
            warnings.append(
                f"{k_total} clusters: Monte Carlo permutation/bootstrap skipped for "
                "speed; cluster-robust sandwich and ICC/DEFF are reported")
        cluster_report = analyze_clusters(
            event_clusters, alpha=alpha, aggregate="sum",
            n_perm=use_perm, perm_seed=seed, n_boot=use_boot, boot_seed=seed + 1)
        warnings.extend(cluster_report.warnings)

    # 5) Stratified analysis.
    strat_report: Optional[StratifiedAnalysis] = None
    if run_stratified and ds is not None and len(ds.stratum_order) >= 2:
        rows = []
        for sname in ds.stratum_order:
            c = ds.strata[sname][0]
            t = ds.strata[sname][1]
            if c[0] > 0 and t[0] > 0:
                rows.append({
                    "name": sname,
                    "n_control": c[0], "x_control": c[1],
                    "n_treatment": t[0], "x_treatment": t[1],
                })
        if len(rows) >= 2:
            strat_report = stratified_analysis(rows, alpha=alpha)
            warnings.extend(strat_report.warnings)
        elif ds.stratum_order:
            warnings.append("stratified analysis skipped: some strata lack one arm")

    # Headline summary.
    primary_significant = fixed.significant
    primary_p = fixed.p_value
    if cluster_report is not None and has_repeated:
        # For repeated-event metrics the cluster-robust verdict is the
        # correlation-correct authority; user-conversion fixed test remains
        # the headline for the per-user metric.  We surface both and let the
        # summary state the metric-specific conclusion.
        pass

    if allocation.srm_detected:
        overall = "invalid_allocation"
        conclusion = ("检测到分流比例失衡(SRM)，实验数据不可信，"
                      "请先修复分流/埋点后再解读效果。")
    elif fixed.p_value is None:
        overall = "insufficient_data"
        conclusion = "样本不足（某一组无观测），暂无法给出显著性结论。"
    elif fixed.significant:
        overall = "significant"
        arrow = "提升" if fixed.diff > 0 else "下降"
        lift = fixed.relative_lift
        if isinstance(lift, float) and math.isfinite(lift):
            lift_txt = f"，相对变化 {lift*100:+.2f}%"
        else:
            lift_txt = ""
        conclusion = (f"固定样本检验在 alpha={alpha:g} 下显著：实验组转化率"
                      f"{arrow}（绝对差 {fixed.diff*100:+.3f} 个百分点{lift_txt}，"
                      f"p={fixed.p_value:.4g}）。")
    else:
        overall = "not_significant"
        conclusion = (f"固定样本检验在 alpha={alpha:g} 下不显著（p={fixed.p_value:.4g}）；"
                      f"当前效应估计 {fixed.diff*100:+.3f} 个百分点，"
                      f"差值 95% 区间 [{fixed.diff_ci.lower*100:.3f}, "
                      f"{fixed.diff_ci.upper*100:.3f}] pp。")

    summary = {
        "overall_status": overall,
        "alpha": alpha,
        "conclusion": conclusion,
        "user_conversion": {
            "control": {"n": n_c_user, "conversions": x_c_user,
                        "rate": (x_c_user / n_c_user) if n_c_user else None,
                        "ci": fixed.control_ci.to_dict() if fixed.control_ci else None},
            "treatment": {"n": n_t_user, "conversions": x_t_user,
                           "rate": (x_t_user / n_t_user) if n_t_user else None,
                           "ci": fixed.treatment_ci.to_dict() if fixed.treatment_ci else None},
            "absolute_diff": fixed.diff,
            "diff_ci": fixed.diff_ci.to_dict() if fixed.diff_ci else None,
            "relative_lift": fixed.relative_lift,
            "p_value": fixed.p_value,
            "method": fixed.method,
            "significant": fixed.significant,
            "direction": fixed.direction,
        },
        "allocation": {"srm_detected": allocation.srm_detected,
                       "p_value": allocation.p_value, "chi2": allocation.chi2,
                       "alpha": allocation.alpha,
                       "recommendation": allocation.recommendation},
        "sequential": seq_verdict.to_dict() if seq_verdict else None,
        "cluster": _cluster_headline(cluster_report) if cluster_report else None,
        "stratified": _stratified_headline(strat_report) if strat_report else None,
        "warnings": sorted(set(warnings)),
    }

    return ExperimentReport(
        engine="abstats", version=ENGINE_VERSION, alpha=alpha, title=title,
        n_users_control=n_c_user, n_users_treatment=n_t_user,
        n_event_rows_control=n_c_rows, n_event_rows_treatment=n_t_rows,
        has_repeated_clusters=has_repeated, has_strata=strat_report is not None,
        allocation=allocation, fixed=fixed, sequential=seq_verdict,
        cluster=cluster_report, stratified=strat_report,
        summary=summary, warnings=sorted(set(warnings)))


def _cluster_headline(c: ClusterAnalysis) -> dict:
    return {
        "n_clusters": [c.n_clusters_control, c.n_clusters_treatment],
        "n_units": [c.n_units_control, c.n_units_treatment],
        "rates": [c.control_rate, c.treatment_rate],
        "diff": c.diff,
        "naive_event_p": c.naive_event_test.p_value,
        "robust_p": c.robust_test.p_value,
        "robust_significant": c.robust_test.significant,
        "permutation_p": c.permutation.p_value if c.permutation else None,
        "permutation_significant": c.permutation.significant if c.permutation else None,
        "bootstrap_ci": [c.bootstrap.ci_lower, c.bootstrap.ci_upper] if c.bootstrap else None,
        "icc": c.icc.icc, "design_effect": c.icc.design_effect,
        "significant": c.significant, "direction": c.direction,
    }


def _stratified_headline(s: StratifiedAnalysis) -> dict:
    return {
        "k_strata": s.k_strata,
        "crude_diff": s.crude_diff, "crude_p": s.crude_p,
        "std_diff": s.std_diff, "std_ci": [s.std_ci_lower, s.std_ci_upper],
        "std_p": s.std_p,
        "cmh_p": s.cmh_p, "cmh_chi2": s.cmh_chi2,
        "mh_or": s.mh_or, "mh_or_ci": [s.mh_or_ci_lower, s.mh_or_ci_upper],
        "heterogeneity_p": s.heterogeneity_p,
        "significant": s.significant, "direction": s.direction,
        "primary_test": s.primary_test,
    }


def analyze_csv(path: str, alpha: float = 0.05, **kwargs: Any) -> ExperimentReport:
    """Read a CSV file and run :func:`analyze_experiment` on its rows."""
    records = read_csv_records(path)
    return analyze_experiment(records=records, alpha=alpha, **kwargs)

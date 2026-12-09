"""Stratified analysis: adjust for strata (country/device/cohort/...).

Pooling strata can produce Simpson's paradox (the pooled effect flips or
is distorted by different stratum mixes).  This module provides:

* :func:`stratified_analysis` -- per-stratum rates/effects, the
  Cochran-Mantel-Haenszel (CMH) test of the common association, the
  Mantel-Haenszel pooled odds ratio with the Robins-Breslow-Greenland
  variance CI, direct-standardization weighted risk difference with a
  bounded hybrid Wilson interval, and a Cochran-Q heterogeneity check;
* :func:`strata_from_records` -- aggregate event records carrying a stratum
  column into :class:`Stratum` rows.

Weights default to each stratum's share of the total sample (standardizing
to the observed experiment mix); any target weight vector can be supplied
(e.g. uniform or an external population).
"""

from __future__ import annotations

import math
from dataclasses import dataclass, asdict, field
from typing import Any, Iterable, Optional, Sequence

from .common import arm_index, check_alpha
from .intervals import wilson_ci
from .mathx import chi2_sf, norm_ppf, norm_sf

__all__ = [
    "Stratum",
    "StratumDetail",
    "StratifiedResult",
    "StratifiedAnalysis",
    "strata_from_records",
    "stratified_analysis",
]


@dataclass(frozen=True)
class Stratum:
    name: Any
    n_control: int
    x_control: int
    n_treatment: int
    x_treatment: int
    weight: Optional[float] = None  # target standardization weight; None -> sample share


@dataclass(frozen=True)
class StratumDetail:
    name: str
    n: int
    n_control: int
    x_control: int
    n_treatment: int
    x_treatment: int
    control_rate: float
    treatment_rate: float
    diff: float
    weight: float
    mh_r: float
    mh_s: float
    log_or: Optional[float]
    log_or_se: Optional[float]
    cmh_expected_a: float
    cmh_var_a: float

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass(frozen=True)
class StratifiedAnalysis:
    k_strata: int
    alpha: float
    weights: list
    crude_diff: float
    crude_z: float
    crude_p: float
    std_diff: float
    std_ci_lower: float
    std_ci_upper: float
    std_z: float
    std_p: float
    cmh_chi2: Optional[float]
    cmh_chi2_cc: Optional[float]
    cmh_p: Optional[float]
    mh_or: Optional[float]
    mh_or_ci_lower: Optional[float]
    mh_or_ci_upper: Optional[float]
    heterogeneity_q: Optional[float]
    heterogeneity_df: Optional[int]
    heterogeneity_p: Optional[float]
    significant: bool
    direction: str
    primary_test: str
    strata: list
    warnings: list = field(default_factory=list)

    def to_dict(self) -> dict:
        return asdict(self)


def strata_from_records(records: Iterable[Any], stratum_key: str = "stratum",
                        arm_key: str = "arm", outcome_key: str = "converted"
                        ) -> list[Stratum]:
    """Aggregate ``(stratum, arm, converted)`` records into Stratum rows."""
    # strata[name] = {arm: [n, x]}
    table: dict[Any, dict[int, list[int]]] = {}
    order: list[Any] = []
    for rec in records:
        if isinstance(rec, dict):
            sname = _pick_field(rec, stratum_key, "stratum", "segment", "layer",
                                "country", "device", "分层", "层", "人群",
                                "维度", "城市", "国家", "设备")
            arm = _pick_field(rec, arm_key, "arm", "group", "variant",
                              "分组", "组别", "实验臂", "臂", "组")
            outcome = _pick_field(rec, outcome_key, "converted", "conversion",
                                  "y", "event", "转化", "是否转化", "转化标记")
            if sname is None or arm is None or outcome is None:
                raise ValueError(f"record missing stratum/arm/outcome: {rec!r}")
            y = 1 if outcome else 0
        else:
            try:
                sname, arm, outcome = rec
            except (TypeError, ValueError) as exc:
                raise ValueError(
                    "records must be dicts or (stratum, arm, outcome) tuples") from exc
            y = 1 if outcome else 0
        aidx = arm_index(arm)
        if sname not in table:
            table[sname] = {0: [0, 0], 1: [0, 0]}
            order.append(sname)
        cell = table[sname][aidx]
        cell[0] += 1
        cell[1] += y
    strata = []
    for name in order:
        c = table[name][0]
        t = table[name][1]
        strata.append(Stratum(name=name, n_control=c[0], x_control=c[1],
                              n_treatment=t[0], x_treatment=t[1]))
    return strata


def _pick_field(rec: dict, *keys: str) -> Any:
    for k in keys:
        if k in rec and rec[k] is not None and str(rec[k]) != "":
            return rec[k]
    return None


def _first_int(row: dict, *keys: str, default: int = 0) -> int:
    for k in keys:
        if k in row and row[k] is not None and str(row[k]) != "":
            return int(row[k])
    return default


def _coerce_stratum(row: Any) -> Stratum:
    if isinstance(row, Stratum):
        return row
    if isinstance(row, dict):
        name = row.get("name", row.get("stratum", row.get("segment", "?")))
        return Stratum(
            name=name,
            n_control=_first_int(row, "n_control", "control_n", "n_c"),
            x_control=_first_int(row, "x_control", "control_x", "x_c",
                                 "control_conversions"),
            n_treatment=_first_int(row, "n_treatment", "treatment_n", "n_t"),
            x_treatment=_first_int(row, "x_treatment", "treatment_x", "x_t",
                                   "treatment_conversions"),
            weight=row.get("weight"),
        )
    raise ValueError(f"cannot coerce stratum row: {row!r}")


def stratified_analysis(rows: Iterable[Any], alpha: float = 0.05,
                        weights: Optional[Sequence[float]] = None,
                        cmh_continuity_correction: bool = True
                        ) -> StratifiedAnalysis:
    """Run the full stratified analysis.  See module docstring for methods."""
    check_alpha(alpha)
    strata = [_coerce_stratum(r) for r in rows]
    if len(strata) < 1:
        raise ValueError("stratified analysis requires at least one stratum")
    for s in strata:
        if s.n_control < 0 or s.n_treatment < 0 or s.x_control < 0 or s.x_treatment < 0:
            raise ValueError(f"negative counts in stratum {s.name!r}")
        if s.x_control > s.n_control or s.x_treatment > s.n_treatment:
            raise ValueError(f"conversions exceed sample size in stratum {s.name!r}")
        if s.n_control == 0 or s.n_treatment == 0:
            raise ValueError(
                f"stratum {s.name!r} must contain both arms (got n_c={s.n_control}, n_t={s.n_treatment})")

    total_n = sum(s.n_control + s.n_treatment for s in strata)
    # Resolve weights: explicit vector, per-row weights, or sample shares.
    w: list[float] = []
    if weights is not None:
        if len(weights) != len(strata):
            raise ValueError("weights length must match number of strata")
        w = [float(x) for x in weights]
    elif any(s.weight is not None for s in strata):
        w = [float(s.weight if s.weight is not None else
                   (s.n_control + s.n_treatment) / total_n) for s in strata]
    else:
        w = [(s.n_control + s.n_treatment) / total_n for s in strata]
    wsum = sum(w)
    if wsum <= 0:
        raise ValueError("stratum weights must be positive and sum to > 0")
    w = [x / wsum for x in w]

    z_crit = norm_ppf(1.0 - alpha / 2.0)
    details: list[StratumDetail] = []
    sum_a = sum_e = sum_var = 0.0
    R_total = S_total = 0.0
    # RBG variance accumulators: Sigma R*P, Sigma S*Q, Sigma R*Q, Sigma S*P
    rbg_rp = rbg_sq = rbg_rq = rbg_sp = 0.0
    std_diff = 0.0
    var_score = 0.0
    hybrid_lo_sq = 0.0
    hybrid_hi_sq = 0.0
    # Heterogeneity accumulators
    q_num = 0.0
    q_den = 0.0
    q_terms: list[tuple[float, float]] = []
    warnings: list[str] = []

    for s, wi in zip(strata, w):
        nc, xc = s.n_control, s.x_control
        nt, xt = s.n_treatment, s.x_treatment
        n_s = nc + nt
        pc = xc / nc
        pt = xt / nt
        d_s = pt - pc

        a, b = xt, xc            # treated / control successes
        c_, d_ = nt - xt, nc - xc
        k_s = a + b
        exp_a = nt * k_s / n_s
        if n_s > 1:
            var_a = nt * nc * k_s * (n_s - k_s) / (n_s * n_s * (n_s - 1))
        else:
            var_a = 0.0
        sum_a += a
        sum_e += exp_a
        sum_var += var_a

        r_s = a * d_ / n_s
        s_s = b * c_ / n_s
        R_total += r_s
        S_total += s_s
        p_ps = (a + d_) / n_s
        q_ps = (b + c_) / n_s
        rbg_rp += r_s * p_ps
        rbg_sq += s_s * q_ps
        rbg_rq += r_s * q_ps
        rbg_sp += s_s * p_ps

        # Standardized effect and score variance (pooled within stratum).
        std_diff += wi * d_s
        p_pool_s = k_s / n_s
        var_score += wi * wi * p_pool_s * (1.0 - p_pool_s) * (1.0 / nt + 1.0 / nc)

        # Bounded hybrid Wilson combination for the standardized CI.
        wt = wilson_ci(xt, nt, alpha)
        wc = wilson_ci(xc, nc, alpha)
        l_def = math.sqrt((pt - wt.lower) ** 2 + (wc.upper - pc) ** 2)
        u_def = math.sqrt((wt.upper - pt) ** 2 + (pc - wc.lower) ** 2)
        hybrid_lo_sq += (wi * l_def) ** 2
        hybrid_hi_sq += (wi * u_def) ** 2

        log_or = log_or_se = None
        if a > 0 and b > 0 and c_ > 0 and d_ > 0:
            log_or = math.log((a * d_) / (b * c_))
            log_or_se = math.sqrt(1.0 / a + 1.0 / b + 1.0 / c_ + 1.0 / d_)
            q_terms.append((log_or, 1.0 / (log_or_se ** 2)))
        else:
            # Continuity-corrected Woolf estimate only for heterogeneity.
            ac, bc, cc, dc = a + 0.5, b + 0.5, c_ + 0.5, d_ + 0.5
            lor = math.log((ac * dc) / (bc * cc))
            se = math.sqrt(1.0 / ac + 1.0 / bc + 1.0 / cc + 1.0 / dc)
            q_terms.append((lor, 1.0 / (se ** 2)))
            warnings.append(
                f"stratum {s.name!r} has a zero cell; OR/heterogeneity use "
                "0.5 continuity correction for that stratum")

        details.append(StratumDetail(
            name=str(s.name), n=n_s, n_control=nc, x_control=xc,
            n_treatment=nt, x_treatment=xt, control_rate=pc, treatment_rate=pt,
            diff=d_s, weight=wi, mh_r=r_s, mh_s=s_s,
            log_or=log_or, log_or_se=log_or_se,
            cmh_expected_a=exp_a, cmh_var_a=var_a))

    # Crude (unstratified) pooled contrast.
    tot_c_n = sum(s.n_control for s in strata)
    tot_c_x = sum(s.x_control for s in strata)
    tot_t_n = sum(s.n_treatment for s in strata)
    tot_t_x = sum(s.x_treatment for s in strata)
    crude_diff = tot_t_x / tot_t_n - tot_c_x / tot_c_n
    p_pool_all = (tot_c_x + tot_t_x) / total_n
    if 0.0 < p_pool_all < 1.0:
        crude_se = math.sqrt(p_pool_all * (1 - p_pool_all)
                             * (1 / tot_t_n + 1 / tot_c_n))
        crude_z = crude_diff / crude_se if crude_se > 0 else 0.0
        crude_p = 2 * norm_sf(abs(crude_z))
    else:
        crude_z = 0.0
        crude_p = 1.0

    # Standardized z and bounded CI.
    std_z = std_diff / math.sqrt(var_score) if var_score > 0 else 0.0
    std_p = 2 * norm_sf(abs(std_z)) if var_score > 0 else 1.0
    std_ci_lo = max(-1.0, std_diff - math.sqrt(hybrid_lo_sq))
    std_ci_hi = min(1.0, std_diff + math.sqrt(hybrid_hi_sq))
    std_ci_lo = min(std_ci_lo, std_diff)
    std_ci_hi = max(std_ci_hi, std_diff)

    # CMH statistic.
    cmh_chi2 = cmh_p = cmh_cc = None
    if sum_var > 0:
        delta = abs(sum_a - sum_e)
        cmh_chi2 = (delta ** 2) / sum_var
        cmh_p = chi2_sf(cmh_chi2, 1.0)
        if cmh_continuity_correction and delta > 0.5:
            cmh_cc = ((delta - 0.5) ** 2) / sum_var
        elif cmh_continuity_correction:
            cmh_cc = 0.0

    # MH OR + RBG CI.
    mh_or = mh_lo = mh_hi = None
    if R_total > 0 and S_total > 0:
        mh_or = R_total / S_total
        var_log = (rbg_rp / (2 * R_total * R_total)
                   + (rbg_rq + rbg_sp) / (2 * R_total * S_total)
                   + rbg_sq / (2 * S_total * S_total))
        if var_log > 0 and math.isfinite(var_log):
            se_log = math.sqrt(var_log)
            mh_lo = math.exp(math.log(mh_or) - z_crit * se_log)
            mh_hi = math.exp(math.log(mh_or) + z_crit * se_log)
    else:
        warnings.append("Mantel-Haenszel OR undefined (zero discordant margin)")

    # Cochran Q heterogeneity.
    q_val = q_df = q_p = None
    if len(q_terms) >= 2:
        den = sum(wv for _, wv in q_terms)
        if den > 0:
            m = sum(lor * wv for lor, wv in q_terms) / den
            q_val = sum(wv * (lor - m) ** 2 for lor, wv in q_terms)
            q_df = len(q_terms) - 1
            q_p = chi2_sf(q_val, float(q_df))
            if q_p < alpha:
                warnings.append(
                    f"significant between-stratum heterogeneity (Cochran Q p={q_p:.4g}); "
                    "the pooled summary masks stratum-specific effects")

    # Primary decision: CMH when available, else standardized score test.
    primary_p = cmh_p if cmh_p is not None else std_p
    primary_test = "CMH" if cmh_p is not None else "standardized_weighted_z"
    significant = primary_p <= alpha
    direction = "treatment_higher" if std_diff > 0 else (
        "treatment_lower" if std_diff < 0 else "no_difference")

    # Simpson / weighting diagnostics.
    if crude_diff * std_diff < 0 and abs(crude_diff - std_diff) > 1e-6:
        warnings.append(
            f"Simpson-type sign mismatch: crude pooled diff={crude_diff:+.4f} but "
            f"standardized diff={std_diff:+.4f}; stratified result is the trustworthy one")
    if abs(crude_diff - std_diff) > 0.02 and not any("Simpson" in w for w in warnings):
        warnings.append(
            f"crude ({crude_diff:+.4f}) and standardized ({std_diff:+.4f}) effects differ "
            "materially; stratum mix confounds the pooled comparison")

    return StratifiedAnalysis(
        k_strata=len(strata), alpha=alpha, weights=w,
        crude_diff=crude_diff, crude_z=crude_z, crude_p=crude_p,
        std_diff=std_diff, std_ci_lower=std_ci_lo, std_ci_upper=std_ci_hi,
        std_z=std_z, std_p=std_p,
        cmh_chi2=cmh_chi2, cmh_chi2_cc=cmh_cc, cmh_p=cmh_p,
        mh_or=mh_or, mh_or_ci_lower=mh_lo, mh_or_ci_upper=mh_hi,
        heterogeneity_q=q_val, heterogeneity_df=q_df, heterogeneity_p=q_p,
        significant=significant, direction=direction, primary_test=primary_test,
        strata=details, warnings=warnings)

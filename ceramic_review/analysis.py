"""复核分析：把流式计数与人工抽查变成可解释的结论。

核心统计口径
------------
1. 配对同意：每个检台对的 2×2 列联表给出原始一致率、双方合格占比、
   独立边际下的期望一致率与 Cohen κ；边际几乎全为合格时 κ 退化，
   此时明确标注“无定义”，并用分解说明高一致率主要由多数合格贡献。
2. 抽查加权：人工样本按 ``(颜色, 复核类别)`` 分层，入样概率来自抽查方案，
   用逆概率权重（Hájek/HT 比率估计）还原全批的缺陷率与各台漏报率；
   分层自助法给出抽查数量不足带来的区间。
3. 生产分布标准化：用原始批次构成 ``q_c`` 把各颜色的指标加权到同一分布，
   避免“挑过的一批”颜色结构不同导致的跨批误判。
4. 一致状态三分类（外加“争议集中”桶）：无数据 / 真实一致 /
   多数合格造成的一致 / 争议集中且已复核，每种都带计数证据。
"""

from __future__ import annotations

import math
import random
from collections import namedtuple
from dataclasses import dataclass, field
from typing import Any, Sequence

from .accum import Accumulator, AUDIT_DISPUTED, AUDIT_ORDINARY
from .labels import CLASS_DISPUTED, CLASS_ORDINARY
from .mathutil import (
    beta_posterior_interval,
    clopper_pearson_interval,
    quantile,
)
from .sampling import SamplingDesign

# 复核片的紧凑分析记录（元组比 dict 省一个数量级内存，百万片规模下关键）
AuditRec = namedtuple(
    "AuditRec",
    ["ci", "truth", "bits", "known_mask", "rclass_code", "weight", "miss_bits"],
)

STATUS_NO_DATA = "no_data"
STATUS_VERIFIED = "verified_agreement"
STATUS_MAJORITY_PASS = "majority_pass_agreement"
STATUS_DISPUTED = "disputed_reviewed"
STATUS_INSUFFICIENT = "insufficient_evidence"

STATUS_LABELS = {
    STATUS_NO_DATA: "无数据",
    STATUS_VERIFIED: "真实一致",
    STATUS_MAJORITY_PASS: "多数合格导致的一致",
    STATUS_DISPUTED: "争议集中（已人工复核）",
    STATUS_INSUFFICIENT: "证据有限（抽查量小）",
}


@dataclass
class AnalysisResult:
    stations: list[str]
    colors: list[str]
    total_pieces: int
    n_batches: int
    composition_counts: dict[str, int]
    composition_q: dict[str, float]
    pair_rows: list[dict[str, Any]] = field(default_factory=list)
    station_rows: list[dict[str, Any]] = field(default_factory=list)
    color_rows: list[dict[str, Any]] = field(default_factory=list)
    audit_rows: list[dict[str, Any]] = field(default_factory=list)
    concentration: list[dict[str, Any]] = field(default_factory=list)
    station_focus: list[dict[str, Any]] = field(default_factory=list)
    bootstrap_summary: dict[str, Any] = field(default_factory=dict)
    headline: dict[str, Any] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)
    params: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "stations": self.stations,
            "colors": self.colors,
            "total_pieces": self.total_pieces,
            "n_batches": self.n_batches,
            "composition_counts": self.composition_counts,
            "composition_q": self.composition_q,
            "pair_rows": self.pair_rows,
            "station_rows": self.station_rows,
            "color_rows": self.color_rows,
            "audit_rows": self.audit_rows,
            "concentration": self.concentration,
            "station_focus": self.station_focus,
            "bootstrap_summary": self.bootstrap_summary,
            "headline": self.headline,
            "warnings": self.warnings,
            "params": self.params,
        }


def pair_metrics(cells: Sequence[int]) -> dict[str, Any]:
    """从 2×2 计数（cell=(di<<1)|dj，i<j）计算同意指标。"""
    c00, c01, c10, c11 = (int(x) for x in cells)
    n = c00 + c01 + c10 + c11
    if n == 0:
        return {
            "n": 0, "agreement": None, "agree_pass_pass": None,
            "agree_reject_reject": None, "disagree_rate": None,
            "pass_rate_i": None, "pass_rate_j": None,
            "agreement_independence": None, "kappa": None,
            "kappa_note": "该检台对在本颜色/范围内没有共同读数",
        }
    agree = c00 + c11
    pass_i = (c00 + c01) / n  # 序号较小的台判合格
    pass_j = (c00 + c10) / n  # 序号较大的台判合格
    a_ind = pass_i * pass_j + (1.0 - pass_i) * (1.0 - pass_j)
    denom = 1.0 - a_ind
    if denom <= 1e-12:
        kappa = None
        note = "边际完全退化（两台几乎总是同一判断），Kappa 无定义；请直接看一致率与共同合格占比"
    else:
        kappa = (agree / n - a_ind) / denom
        note = ""
    return {
        "n": n,
        "agreement": agree / n,
        "agree_pass_pass": c00 / n,
        "agree_reject_reject": c11 / n,
        "disagree_rate": (c01 + c10) / n,
        "disagree_events": c01 + c10,
        "pass_rate_i": pass_i,
        "pass_rate_j": pass_j,
        "agreement_independence": a_ind,
        "kappa": kappa,
        "kappa_note": note,
    }


def _composition_weights(composition: Sequence[Any] | None, colors: list[str]) -> tuple[dict[str, float], dict[str, int], list[str]]:
    counts: dict[str, int] = {}
    if composition:
        for row in composition:
            counts[row.color] = counts.get(row.color, 0) + int(row.count)
    total = sum(counts.values())
    q = {c: (counts.get(c, 0) / total if total > 0 else 0.0) for c in colors}
    missing = [c for c in counts if c not in {c for c in colors}]
    return q, counts, missing


def _build_audit_records(acc: Accumulator, design: SamplingDesign) -> tuple[list[AuditRec], list[str]]:
    """给每条复核片解析权重与分层，返回紧凑记录列表和警告。"""
    warnings: list[str] = []
    recs: list[AuditRec] = []
    unweighted_strata: set[tuple[str, str]] = set()
    weight_cache: dict[tuple[str, str | None, str], float] = {}
    for a in acc.audit:
        color = acc.colors[a.color_idx]
        rclass_code = a.rclass  # AUDIT_DISPUTED=1 / AUDIT_ORDINARY=0
        rclass = CLASS_DISPUTED if rclass_code == AUDIT_DISPUTED else CLASS_ORDINARY
        cache_key = (color, rclass, a.stratum)
        w = weight_cache.get(cache_key)
        if w is None:
            w0, plan, source = design.weight_for(color, rclass, a.stratum)
            if source == "unweighted":
                unweighted_strata.add((color, rclass))
                w0 = 1.0
            if math.isinf(w0):
                # 方案记录该层抽样 0 却出现了复核记录（数据/方案不一致）：按 1 处理并告警
                w0 = 1.0
                warnings.append(f"颜色 {color} 的 {rclass} 层方案抽样数为 0，但存在人工记录 {a.pid}，已按等权处理")
            w = float(w0)
            weight_cache[cache_key] = w
        # 真色差片中“该台判合格”的位掩码：已知且退回位为 0
        miss_bits = ((~a.bits) & a.known_mask) if a.truth == 1 else 0
        recs.append(AuditRec(
            ci=a.color_idx, truth=a.truth, bits=a.bits, known_mask=a.known_mask,
            rclass_code=rclass_code, weight=w, miss_bits=miss_bits,
        ))
    for color, rc in sorted(unweighted_strata):
        warnings.append(
            f"抽查方案缺少层 ({color}, {rc}) 的抽取比例记录，该层人工样本按等权（权重 1）估计；"
            f"结论可能有偏，请补全 sampling_plan"
        )
    return recs, warnings


def _weighted_mr_tables(acc: Accumulator, recs: Sequence[AuditRec]) -> dict[str, Any]:
    """计算每色每台的加权漏报率与汇总量。"""
    K, S = len(acc.colors), acc.S
    w_def = [0.0] * K          # Σ w·T
    w_total = [0.0] * K        # Σ w
    m_num = [[0.0] * S for _ in range(K)]     # Σ w·T·known·(判合格)
    d_den = [[0.0] * S for _ in range(K)]      # Σ w·T·known
    k_def = [0] * K
    n_aud = [0] * K
    n_ord = [0] * K
    n_disp = [0] * K
    # 普通一致片的人工核对
    ord_correct_w = [0.0] * K
    ord_total_w = [0.0] * K
    ord_correct_k = [0] * K
    ord_hidden_k = [0] * K
    ord_aud_k = [0] * K
    raw_miss_k = [0] * S       # 人工确认缺陷中该台判合格的片数（未加权，全色汇总）
    raw_def_k = [0] * S        # 人工确认缺陷中该台有读数的片数（全色汇总）
    raw_miss_k_cs = [[0] * S for _ in range(K)]  # 按颜色分开
    raw_def_k_cs = [[0] * S for _ in range(K)]
    raw_def_total = 0
    for r in recs:
        ci = r.ci
        w = r.weight
        n_aud[ci] += 1
        w_total[ci] += w
        is_ordinary = r.rclass_code == AUDIT_ORDINARY
        if is_ordinary:
            n_ord[ci] += 1
            ord_aud_k[ci] += 1
        else:
            n_disp[ci] += 1
        if r.truth == 1:
            k_def[ci] += 1
            w_def[ci] += w
            raw_def_total += 1
            for s in range(S):
                if (r.known_mask >> s) & 1:
                    d_den[ci][s] += w
                    raw_def_k[s] += 1
                    raw_def_k_cs[ci][s] += 1
                    if ((r.bits >> s) & 1) == 0:
                        m_num[ci][s] += w
                        raw_miss_k[s] += 1
                        raw_miss_k_cs[ci][s] += 1
        if is_ordinary:
            # 普通层在录入时所有已知判断一致；共识码 = 位掩码是否非零
            consensus = 1 if r.bits != 0 else 0
            ord_total_w[ci] += w
            if consensus == r.truth:
                ord_correct_w[ci] += w
                ord_correct_k[ci] += 1
            if consensus == 0 and r.truth == 1:
                ord_hidden_k[ci] += 1
    mr_cs: list[list[float | None]] = [[None] * S for _ in range(K)]
    rho_c: list[float | None] = [None] * K
    for c in range(K):
        if w_total[c] > 0:
            rho_c[c] = w_def[c] / w_total[c]
        for s in range(S):
            if d_den[c][s] > 1e-12:
                mr_cs[c][s] = m_num[c][s] / d_den[c][s]
    return {
        "w_def": w_def, "w_total": w_total, "m_num": m_num, "d_den": d_den,
        "k_def": k_def, "n_aud": n_aud, "n_ord": n_ord, "n_disp": n_disp,
        "ord_correct_w": ord_correct_w, "ord_total_w": ord_total_w,
        "ord_correct_k": ord_correct_k, "ord_hidden_k": ord_hidden_k, "ord_aud_k": ord_aud_k,
        "mr_cs": mr_cs, "rho_c": rho_c,
        "raw_miss_k": raw_miss_k, "raw_def_k": raw_def_k,
        "raw_miss_k_cs": raw_miss_k_cs, "raw_def_k_cs": raw_def_k_cs,
        "raw_def_total": raw_def_total,
    }


def _bootstrap_mr(
    acc: Accumulator,
    recs: Sequence[AuditRec],
    tables: dict[str, Any],
    q: dict[str, float],
    calib,
    n_rep: int,
    seed: int,
) -> dict[str, Any]:
    """分层自助：层内有放回重抽复核片，重算各台批次漏报率与 q 标准化漏报率。"""
    if n_rep <= 0 or not recs:
        return {"replicates": 0}
    # 按 (颜色, 抽查类别) 分层（方案层在解析权重时已合并到这两个键）
    groups: dict[tuple[int, int], list[int]] = {}
    for i, r in enumerate(recs):
        groups.setdefault((r.ci, r.rclass_code), []).append(i)
    group_items = list(groups.values())
    rng = random.Random(seed)
    S, K = acc.S, len(acc.colors)
    batch_dist = [[] for _ in range(S)]
    std_dist = [[] for _ in range(S)]
    q_items = [(acc.cidx[c], q.get(c, 0.0)) for c in acc.colors if q.get(c, 0.0) > 0]
    q_sum = sum(w for _, w in q_items) or 1.0

    for _ in range(n_rep):
        # 预取本重复的记录下标
        picked: list[int] = []
        for g in group_items:
            ng = len(g)
            if ng == 1:
                picked.append(g[0])
            else:
                picked.extend(g[rng.randrange(ng)] for _ in range(ng))
        num_b = [0.0] * S
        den_b = [0.0] * S
        m_cs = [[0.0] * S for _ in range(K)]
        d_cs = [[0.0] * S for _ in range(K)]
        for ri in picked:
            r = recs[ri]
            if r.truth != 1:
                continue
            ci = r.ci
            w = r.weight
            known = r.known_mask
            miss = r.miss_bits
            km = known
            while km:
                lsb = km & -km
                s = lsb.bit_length() - 1
                d_cs[ci][s] += w
                den_b[s] += w
                if miss & lsb:
                    m_cs[ci][s] += w
                    num_b[s] += w
                km ^= lsb
        for s in range(S):
            if den_b[s] > 1e-12:
                batch_dist[s].append(num_b[s] / den_b[s])
            # q 标准化：优先本次重算的直接格，缺格用点估计/校准补
            acc_mr = 0.0
            used = 0.0
            for ci, qw in q_items:
                if d_cs[ci][s] > 1e-12:
                    cell = m_cs[ci][s] / d_cs[ci][s]
                else:
                    cell = tables["mr_cs"][ci][s]
                    if cell is None and calib is not None:
                        cell = calib.miss_rate_by_name(acc.stations[s], acc.colors[ci])
                    if cell is None:
                        continue
                acc_mr += qw * cell
                used += qw
            if used > 0:
                std_dist[s].append(acc_mr / used * q_sum)
    out: dict[str, Any] = {"replicates": n_rep, "seed": seed, "stations": acc.stations}
    out["batch_mr"] = [
        {"station": acc.stations[s], "mean": _mean(batch_dist[s]),
         "ci_low": quantile(batch_dist[s], 0.025), "ci_high": quantile(batch_dist[s], 0.975),
         "se": _stdev(batch_dist[s])}
        for s in range(S)
    ]
    out["standardized_mr"] = [
        {"station": acc.stations[s], "mean": _mean(std_dist[s]),
         "ci_low": quantile(std_dist[s], 0.025), "ci_high": quantile(std_dist[s], 0.975),
         "se": _stdev(std_dist[s])}
        for s in range(S)
    ]
    return out


def _mean(xs: Sequence[float]) -> float | None:
    return sum(xs) / len(xs) if xs else None


def _stdev(xs: Sequence[float]) -> float | None:
    if len(xs) < 2:
        return 0.0 if xs else None
    m = sum(xs) / len(xs)
    return math.sqrt(sum((x - m) ** 2 for x in xs) / (len(xs) - 1))


def run_analysis(
    acc: Accumulator,
    composition: Sequence[Any] | None = None,
    design: SamplingDesign | None = None,
    calib: Any | None = None,
    bootstrap_reps: int = 400,
    seed: int = 20261212,
    min_ordinary_audit: int = 10,
    dispute_focus_rate: float = 0.08,
    min_direct_defects: int = 10,
) -> AnalysisResult:
    design = design or SamplingDesign()
    warnings: list[str] = []
    q, comp_counts, extra_comp = _composition_weights(composition, acc.colors)
    if extra_comp:
        warnings.append(
            "原始批次构成中存在判片流里没有的颜色: " + "、".join(extra_comp) +
            "；标准化权重已在有读数的颜色上重新归一"
        )
    q_used_sum = sum(q[c] for c in acc.colors)
    if composition and q_used_sum < 0.999:
        warnings.append(f"批次构成颜色与判片颜色覆盖不足，标准化权重覆盖 {q_used_sum:.1%}")

    recs, wwarn = _build_audit_records(acc, design)
    warnings.extend(wwarn)
    tbl = _weighted_mr_tables(acc, recs)

    # ---------------- 检台对同意表（全局 + 标准化） ----------------
    pair_rows: list[dict[str, Any]] = []
    color_pair_agreement: dict[tuple[int, int], float] = {}
    for p, (i, j) in enumerate(acc.pairs):
        summed = [0, 0, 0, 0]
        per_color_metrics: dict[int, dict] = {}
        for ci in range(len(acc.colors)):
            cells = acc.pair_cell(ci, p)
            for k in range(4):
                summed[k] += cells[k]
            pm = pair_metrics(cells)
            per_color_metrics[ci] = pm
            if pm["agreement"] is not None:
                color_pair_agreement[(ci, p)] = pm["agreement"]
        gm = pair_metrics(summed)
        # q 标准化
        std_a_num = std_aind_num = std_k_num = 0.0
        qcover = 0.0
        for c, qw in q.items():
            if qw <= 0:
                continue
            ci = acc.cidx.get(c)
            if ci is None:
                continue
            pm = per_color_metrics.get(ci)
            if pm and pm["agreement"] is not None:
                std_a_num += qw * pm["agreement"]
                std_aind_num += qw * (pm["agreement_independence"] or 0.0)
                qcover += qw
        a_std = std_a_num / qcover if qcover > 0 else None
        aind_std = std_aind_num / qcover if qcover > 0 else None
        kappa_std = None
        if a_std is not None and aind_std is not None and 1 - aind_std > 1e-12:
            kappa_std = (a_std - aind_std) / (1 - aind_std)
        row = {
            "station_a": acc.stations[i],
            "station_b": acc.stations[j],
            "n": gm["n"],
            "agreement": gm["agreement"],
            "agree_pass_pass": gm["agree_pass_pass"],
            "agree_reject_reject": gm["agree_reject_reject"],
            "disagree_rate": gm["disagree_rate"],
            "disagree_events": gm["disagree_events"],
            "agreement_independence": gm["agreement_independence"],
            "kappa": gm["kappa"],
            "kappa_note": gm["kappa_note"],
            "agreement_standardized_q": a_std,
            "kappa_standardized_q": kappa_std,
            "q_coverage": qcover,
        }
        pair_rows.append(row)

    # ---------------- 颜色维度：不一致集中 + 状态分类 ----------------
    K = len(acc.colors)
    event_by_color = [0] * K
    station_color_events = [[0] * K for _ in range(acc.S)]
    for p, (i, j) in enumerate(acc.pairs):
        for ci in range(K):
            c00, c01, c10, c11 = acc.pair_cell(ci, p)
            ev = c01 + c10
            event_by_color[ci] += ev
            station_color_events[i][ci] += ev
            station_color_events[j][ci] += ev
    total_events = sum(event_by_color)

    color_rows: list[dict[str, Any]] = []
    for ci, color in enumerate(acc.colors):
        n_c = int(acc.color_n[ci])
        aud_n = tbl["n_aud"][ci]
        k_def = tbl["k_def"][ci]
        dispute_pieces = int(acc.c_disputed[ci])
        allpass = int(acc.c_allpass[ci])
        allrej = int(acc.c_allrej[ci])
        dispute_rate_piece = dispute_pieces / n_c if n_c else None
        allpass_rate = allpass / n_c if n_c else None
        ev_share = event_by_color[ci] / total_events if total_events else 0.0

        # 该颜色平均检台对一致率（按对加权，样本量几乎相同）
        ags = [pair_metrics(acc.pair_cell(ci, p))["agreement"] for p in range(acc.P)]
        ags_v = [a for a in ags if a is not None]
        mean_pair_agreement = sum(ags_v) / len(ags_v) if ags_v else None
        ainds = [pair_metrics(acc.pair_cell(ci, p))["agreement_independence"] for p in range(acc.P)]
        ainds_v = [a for a in ainds if a is not None]
        mean_aind = sum(ainds_v) / len(ainds_v) if ainds_v else None

        rho = tbl["rho_c"][ci]
        ord_k = tbl["ord_aud_k"][ci]
        ord_hidden = tbl["ord_hidden_k"][ci]
        ord_correct_rate_w = (
            tbl["ord_correct_w"][ci] / tbl["ord_total_w"][ci]
            if tbl["ord_total_w"][ci] > 1e-12 else None
        )
        # 普通一致片正确率的 Beta 区间（按未加权复核条数，作为证据强度参考）
        ord_correct_k = tbl["ord_correct_k"][ci]
        ord_ci = beta_posterior_interval(ord_correct_k, ord_k) if ord_k > 0 else (None, None)

        # 各台在该颜色的漏报率（直接加权 + 校准兜底）
        mr_by_station: dict[str, Any] = {}
        direct_available = 0
        calib_used = 0
        for s, st in enumerate(acc.stations):
            direct = tbl["mr_cs"][ci][s]
            cal = calib.miss_rate_by_name(st, color) if calib is not None else None
            if direct is not None:
                cell, source = direct, "direct"
                direct_available += 1
            elif cal is not None:
                cell, source = cal, "calibrated"
                calib_used += 1
            else:
                cell, source = None, "na"
            rk = tbl["raw_miss_k_cs"][ci][s]
            rn = tbl["raw_def_k_cs"][ci][s]
            raw_lo, raw_hi = clopper_pearson_interval(rk, rn) if rn else (None, None)
            mr_by_station[st] = {
                "miss_rate": cell, "source": source,
                "direct_weighted": direct,
                "raw_confirmed_misses": rk,
                "raw_confirmed_defects": rn,
                "raw_ci_low": raw_lo, "raw_ci_high": raw_hi,
            }

        # 找出该颜色上“最容易漏/最常卷入不一致”的检台
        top_station = None
        top_events = -1
        for s, st in enumerate(acc.stations):
            ev = station_color_events[s][ci]
            if ev > top_events:
                top_events, top_station = ev, st

        status, reason = _classify_color(
            aud_n=aud_n, ord_aud_k=ord_k, min_ordinary_audit=min_ordinary_audit,
            ord_correct_k=ord_correct_k, ord_ci=ord_ci,
            ord_hidden=ord_hidden, ord_correct_rate_w=ord_correct_rate_w,
            mean_pair_agreement=mean_pair_agreement, mean_aind=mean_aind,
            allpass_rate=allpass_rate, dispute_rate_piece=dispute_rate_piece,
            dispute_focus_rate=dispute_focus_rate,
            event_share=ev_share, top_station=top_station, top_events=top_events,
            plan_plans=design.coverage(color),
        )

        color_rows.append({
            "color": color,
            "composition_count": comp_counts.get(color, 0),
            "composition_q": q.get(color, 0.0),
            "judged_pieces": n_c,
            "observed_share": n_c / acc.total_pieces if acc.total_pieces else 0.0,
            "manual_audited": aud_n,
            "manual_defects_confirmed": k_def,
            "audit_disputed": tbl["n_disp"][ci],
            "audit_ordinary": tbl["n_ord"][ci],
            "ordinary_audited": ord_k,
            "ordinary_hidden_misses": ord_hidden,
            "weighted_defect_rate": rho,
            "unanimous_pass_rate": allpass_rate,
            "unanimous_reject_rate": allrej / n_c if n_c else None,
            "disputed_piece_rate": dispute_rate_piece,
            "mean_pair_agreement": mean_pair_agreement,
            "mean_independence_agreement": mean_aind,
            "disagreement_event_share": ev_share,
            "disagreement_events": event_by_color[ci],
            "top_dispute_station": top_station,
            "top_dispute_station_events": top_events if top_events > 0 else 0,
            "agreement_status": status,
            "agreement_status_label": STATUS_LABELS[status],
            "status_reason": reason,
            "station_miss": mr_by_station,
            "plan_layers": [
                {"review_class": p.review_class, "population_n": p.population_n,
                 "sampled_n": p.sampled_n, "inclusion_prob": p.pi, "weight": p.weight if math.isfinite(p.weight) else None}
                for p in design.coverage(color)
            ],
        })

    # ---------------- 抽查方案覆盖表 ----------------
    # 实际复核计数按 (颜色, 类别码) 汇总，避免对每条记录反复扫描
    actual_counts: dict[tuple[int, int], int] = {}
    defect_counts: dict[tuple[int, int], int] = {}
    for r in recs:
        key = (r.ci, r.rclass_code)
        actual_counts[key] = actual_counts.get(key, 0) + 1
        if r.truth == 1:
            defect_counts[key] = defect_counts.get(key, 0) + 1

    audit_rows: list[dict[str, Any]] = []
    seen_layers: set[tuple[str, str]] = set()
    for p in design.strata.values():
        key = (p.color, p.review_class)
        if key in seen_layers:
            continue
        seen_layers.add(key)
        ci = acc.cidx.get(p.color)
        rc_code = AUDIT_DISPUTED if p.review_class == CLASS_DISPUTED else AUDIT_ORDINARY
        actual = actual_counts.get((ci, rc_code), 0) if ci is not None else 0
        defects = defect_counts.get((ci, rc_code), 0) if ci is not None else 0
        audit_rows.append({
            "color": p.color, "review_class": p.review_class,
            "stratum_id": p.stratum_id,
            "population_n_recorded": p.population_n,
            "sampled_n_recorded": p.sampled_n,
            "inclusion_prob": p.pi,
            "weight": p.weight if math.isfinite(p.weight) else None,
            "manual_records_actual": actual,
            "confirmed_defects": defects,
            "never_sampled": p.sampled_n <= 0 and actual == 0,
        })
    # 方案里完全没有、但实际有复核记录的层（按记录中出现的层补行）
    for (ci, rc_code), actual in actual_counts.items():
        color = acc.colors[ci]
        rc_str = CLASS_DISPUTED if rc_code == AUDIT_DISPUTED else CLASS_ORDINARY
        if (color, rc_str) in seen_layers:
            continue
        seen_layers.add((color, rc_str))
        audit_rows.append({
            "color": color, "review_class": rc_str, "stratum_id": None,
            "population_n_recorded": None, "sampled_n_recorded": None,
            "inclusion_prob": None, "weight": None,
            "manual_records_actual": actual,
            "confirmed_defects": defect_counts.get((ci, rc_code), 0),
            "never_sampled": False,
        })
    audit_rows.sort(key=lambda r: (r["color"], r["review_class"]))

    # ---------------- 检台总表 ----------------
    boot = _bootstrap_mr(acc, recs, tbl, q, calib, bootstrap_reps, seed)
    boot_batch = {x["station"]: x for x in boot.get("batch_mr", [])}
    boot_std = {x["station"]: x for x in boot.get("standardized_mr", [])}

    station_rows: list[dict[str, Any]] = []
    for s, st in enumerate(acc.stations):
        n_s = acc.station_n(s)
        rej_s = acc.station_rej(s)
        # 涉及该台的对
        partner_agrees = [r["agreement"] for r in pair_rows
                          if r["station_a"] == st or r["station_b"] == st
                          and r["agreement"] is not None]
        partner_kappas = [r["kappa"] for r in pair_rows
                          if (r["station_a"] == st or r["station_b"] == st) and r["kappa"] is not None]
        # q 标准化判退率
        rej_std_num = 0.0
        qc = 0.0
        for c, qw in q.items():
            if qw <= 0:
                continue
            ci = acc.cidx.get(c)
            if ci is None:
                continue
            nn = int(acc.sc_n[ci * acc.S + s])
            if nn > 0:
                rej_std_num += qw * (int(acc.sc_rej[ci * acc.S + s]) / nn)
                qc += qw
        rej_rate_std = rej_std_num / qc if qc > 0 else None

        # 批次实际分布的加权漏报率（Hájek 比率）
        den_total = sum(tbl["d_den"][ci][s] for ci in range(K))
        num_total = sum(tbl["m_num"][ci][s] for ci in range(K))
        mr_batch = num_total / den_total if den_total > 1e-12 else None
        # q 标准化漏报率（证据充分的直接格优先；稀疏格用校准模型稳定补齐）
        std_num = 0.0
        std_used = 0.0
        direct_cells = calib_cells = na_cells = 0
        for c, qw in q.items():
            if qw <= 0:
                continue
            ci = acc.cidx.get(c)
            if ci is None:
                continue
            direct = tbl["mr_cs"][ci][s]
            cal = calib.miss_rate_by_name(st, c) if calib is not None else None
            thin = tbl["k_def"][ci] < min_direct_defects
            if direct is not None and (cal is None or not thin):
                cell = direct
                direct_cells += 1
            elif cal is not None:
                cell = cal
                calib_cells += 1
            elif direct is not None:
                cell = direct
                direct_cells += 1
            else:
                na_cells += 1
                continue
            std_num += qw * cell
            std_used += qw
        mr_std_q = std_num / std_used if std_used > 0 else None
        mr_cal_q = None
        if calib is not None:
            mr_cal_q = calib.predict_mr(st, {c: q.get(c, 0.0) for c in calib.colors})

        raw_lo, raw_hi = clopper_pearson_interval(tbl["raw_miss_k"][s], tbl["raw_def_k"][s]) if tbl["raw_def_k"][s] else (None, None)
        bp = boot_batch.get(st, {})
        bs = boot_std.get(st, {})
        station_rows.append({
            "station": st,
            "n_pieces_with_reading": n_s,
            "reject_count": rej_s,
            "reject_rate": rej_s / n_s if n_s else None,
            "reject_rate_standardized_q": rej_rate_std,
            "mean_pair_agreement": sum(partner_agrees) / len(partner_agrees) if partner_agrees else None,
            "min_pair_agreement": min(partner_agrees) if partner_agrees else None,
            "mean_kappa": sum(partner_kappas) / len(partner_kappas) if partner_kappas else None,
            "miss_rate_weighted_batch": mr_batch,
            "miss_rate_std_q": mr_std_q,
            "miss_rate_calibrated_q": mr_cal_q,
            "miss_rate_std_q_coverage": std_used,
            "miss_cells_direct": direct_cells,
            "miss_cells_calibrated": calib_cells,
            "miss_cells_na": na_cells,
            "audit_confirmed_defects": tbl["raw_def_k"][s],
            "audit_confirmed_misses": tbl["raw_miss_k"][s],
            "miss_rate_raw_audit": tbl["raw_miss_k"][s] / tbl["raw_def_k"][s] if tbl["raw_def_k"][s] else None,
            "miss_rate_raw_ci_low": raw_lo,
            "miss_rate_raw_ci_high": raw_hi,
            "miss_rate_bootstrap_ci_low": bp.get("ci_low"),
            "miss_rate_bootstrap_ci_high": bp.get("ci_high"),
            "miss_rate_std_bootstrap_ci_low": bs.get("ci_low"),
            "miss_rate_std_bootstrap_ci_high": bs.get("ci_high"),
            "bootstrap_se": bp.get("se"),
        })

    # ---------------- 颜色集中度排行 + 检台焦点 ----------------
    concentration = []
    cum = 0.0
    ranked = sorted(range(K), key=lambda ci: event_by_color[ci], reverse=True)
    for rank, ci in enumerate(ranked, 1):
        share = event_by_color[ci] / total_events if total_events else 0.0
        cum += share
        concentration.append({
            "rank": rank, "color": acc.colors[ci],
            "disagreement_events": event_by_color[ci],
            "share": share, "cumulative_share": cum,
            "disputed_pieces": int(acc.c_disputed[ci]),
            "judged_pieces": int(acc.color_n[ci]),
        })
    station_focus = []
    for s, st in enumerate(acc.stations):
        evs = station_color_events[s]
        tot = sum(evs)
        if tot == 0:
            continue
        order = sorted(range(K), key=lambda ci: evs[ci], reverse=True)
        top_ci = order[0]
        station_focus.append({
            "station": st,
            "total_dispute_events": tot,
            "top_color": acc.colors[top_ci],
            "top_color_events": evs[top_ci],
            "top_color_share": evs[top_ci] / tot,
            "top3": [
                {"color": acc.colors[ci], "events": evs[ci], "share": evs[ci] / tot}
                for ci in order[:3] if evs[ci] > 0
            ],
        })
    station_focus.sort(key=lambda r: r["top_color_share"] * r["total_dispute_events"], reverse=True)

    # ---------------- 汇总头条数字 ----------------
    no_data_colors = [r["color"] for r in color_rows if r["agreement_status"] == STATUS_NO_DATA]
    verified_colors = [r["color"] for r in color_rows if r["agreement_status"] == STATUS_VERIFIED]
    majority_colors = [r["color"] for r in color_rows if r["agreement_status"] == STATUS_MAJORITY_PASS]
    disputed_colors = [r["color"] for r in color_rows if r["agreement_status"] == STATUS_DISPUTED]
    insufficient_colors = [r["color"] for r in color_rows if r["agreement_status"] == STATUS_INSUFFICIENT]
    # 全批加权缺陷率（按复核权重）
    w_def_all = sum(tbl["w_def"])
    w_all = sum(tbl["w_total"])
    rho_overall = w_def_all / w_all if w_all > 0 else None
    # 平均合格边际（解释多数合格一致）
    pass_margin_mean = None
    if pair_rows:
        pms = [r["agree_pass_pass"] for r in pair_rows if r["agree_pass_pass"] is not None]
        pass_margin_mean = sum(pms) / len(pms) if pms else None
    worst_station = None
    # 头条“最不准的台”以本批抽查加权漏报率为准（硬颜色样本足、差异醒目）；
    # q 标准化/校准口径用于“同一生产分布”的横向比较，写进表格与报告文字。
    batch_ranked = [
        r for r in station_rows
        if r["miss_rate_weighted_batch"] is not None and r["audit_confirmed_defects"] > 0
    ]
    if batch_ranked:
        worst_station = max(batch_ranked, key=lambda r: r["miss_rate_weighted_batch"])
        worst_station_basis = "audit_weighted_batch"
    else:
        std_ranked = [r for r in station_rows if r["miss_rate_std_q"] is not None]
        worst_station = max(std_ranked, key=lambda r: r["miss_rate_std_q"]) if std_ranked else None
        worst_station_basis = "standardized_q"
    headline = {
        "total_pieces": acc.total_pieces,
        "n_stations": acc.S,
        "n_colors": K,
        "n_batches": len(acc.batch_counts),
        "audit_pieces": len(recs),
        "audit_confirmed_defects": tbl["raw_def_total"],
        "weighted_defect_rate": rho_overall,
        "mean_pair_pass_pass_share": pass_margin_mean,
        "total_pair_disagreement_events": total_events,
        "top_concentration": concentration[:3],
        "no_data_colors": no_data_colors,
        "verified_colors": verified_colors,
        "majority_pass_colors": majority_colors,
        "disputed_colors": disputed_colors,
        "insufficient_colors": insufficient_colors,
        "worst_station": worst_station,
        "worst_station_basis": worst_station_basis,
        "station_focus_top": station_focus[:5],
        "manual_unmatched": getattr(acc, "manual_unmatched", []),
        "manual_unmatched_total": getattr(acc, "_manual_unmatched_total", 0),
    }
    if headline["manual_unmatched_total"]:
        warnings.append(
            f"{headline['manual_unmatched_total']} 条人工复核片号未在判片流中找到，"
            f"示例: {headline['manual_unmatched'][:5]}"
        )

    params = {
        "bootstrap_reps": boot.get("replicates", 0),
        "seed": seed,
        "min_ordinary_audit": min_ordinary_audit,
        "dispute_focus_rate": dispute_focus_rate,
        "min_direct_defects": min_direct_defects,
        "calibration_used": calib is not None,
    }
    return AnalysisResult(
        stations=acc.stations, colors=acc.colors, total_pieces=acc.total_pieces,
        n_batches=len(acc.batch_counts), composition_counts=comp_counts,
        composition_q=q, pair_rows=pair_rows, station_rows=station_rows,
        color_rows=color_rows, audit_rows=audit_rows, concentration=concentration,
        station_focus=station_focus, bootstrap_summary=boot, headline=headline,
        warnings=warnings, params=params,
    )


def _classify_color(
    *, aud_n: int, ord_aud_k: int, min_ordinary_audit: int,
    ord_correct_k: int, ord_ci: tuple[float | None, float | None],
    ord_hidden: int, ord_correct_rate_w: float | None,
    mean_pair_agreement: float | None, mean_aind: float | None,
    allpass_rate: float | None, dispute_rate_piece: float | None,
    dispute_focus_rate: float, event_share: float, top_station: str | None,
    top_events: int, plan_plans: Sequence[Any],
) -> tuple[str, str]:
    """返回 (状态码, 中文证据说明)。规则保守、全部基于可复核计数。

    判定优先级：无数据 → 争议集中 → 真实一致 → 多数合格假象 → 证据有限。
    阈值都可由 ``run_analysis`` 参数调整，报告同时给出原始计数与区间。
    """
    if aud_n == 0:
        layers = "；".join(
            f"{p.review_class} 记录总体 {p.population_n}/抽 {p.sampled_n}" for p in plan_plans
        ) or "方案未覆盖该颜色"
        return STATUS_NO_DATA, f"该颜色没有任何人工复核记录（{layers}），无法判断一致是否真实"

    lo, hi = ord_ci
    ci_txt = ""
    if lo is not None:
        ci_txt = f"，普通一致片人工正确率 Beta95% 区间 [{lo:.1%}, {hi:.1%}]"

    # 争议集中桶：片级分歧率明显高于二十台随机误退的背景水平，且确有争议复核
    if dispute_rate_piece is not None and dispute_rate_piece >= dispute_focus_rate:
        return (
            STATUS_DISPUTED,
            f"片级意见分歧率 {dispute_rate_piece:.1%}（焦点阈值 {dispute_focus_rate:.0%}，"
            f"高于多台随机误退的背景分歧），检台对不一致事件占全色 {event_share:.1%}；"
            f"最多卷入检台 {top_station}（{top_events} 次事件），争议样片已全部进入人工复核"
        )

    # 真实一致：普通（一致）层有足够复核量、未发现被一致放过的真色差、加权正确率高
    if (
        ord_aud_k >= min_ordinary_audit
        and ord_hidden == 0
        and (ord_correct_rate_w is None or ord_correct_rate_w >= 0.98)
    ):
        return (
            STATUS_VERIFIED,
            f"普通一致样片复核 {ord_aud_k} 片，未发现一致判合格中的真色差，"
            f"加权正确率 {ord_correct_rate_w if ord_correct_rate_w is not None else 1:.1%}{ci_txt}；"
            f"平均检台对一致率 {mean_pair_agreement:.2%}，一致有人工证据支持"
        )

    # 多数合格驱动：高一致主要由“绝大多数片合格”的边际造成，或普通抽查已发现漏网色差
    dominant = (
        (allpass_rate is not None and allpass_rate >= 0.80)
        or (mean_pair_agreement is not None and mean_pair_agreement >= 0.90
            and mean_aind is not None and mean_aind >= 0.90)
    )
    if dominant and (ord_hidden > 0 or (lo is not None and lo < 0.95) or ord_aud_k < min_ordinary_audit):
        evid = []
        if allpass_rate is not None:
            evid.append(f"全合格片占 {allpass_rate:.1%}")
        if mean_pair_agreement is not None and mean_aind is not None:
            evid.append(f"原始一致率 {mean_pair_agreement:.2%}，但按合格边际独立期望也有 {mean_aind:.2%}")
        if ord_hidden > 0:
            evid.append(f"普通抽查在“一致判合格”的片中发现 {ord_hidden} 片真色差")
        if ord_aud_k < min_ordinary_audit:
            evid.append(f"普通样片仅复核 {ord_aud_k} 片（< {min_ordinary_audit}），证据量不足")
        return (
            STATUS_MAJORITY_PASS,
            "高一致率主要由多数样片合格的分布造成：" + "；".join(evid) + ci_txt,
        )

    # 有复核但量小、且不构成典型分布性一致：如实标为证据有限，不强行下结论
    return (
        STATUS_INSUFFICIENT,
        f"已人工复核 {aud_n} 片（普通一致 {ord_aud_k}，其中一致漏检 {ord_hidden}），"
        f"平均一致率 {mean_pair_agreement:.2%}；抽查量不足以把该色判定为真实一致或多数合格假象"
        + ci_txt,
    )

"""精确概率引擎。

概率模型
--------
输入给出各科到场人数 ``n_j``、每位考官的恰好容量 ``c_i`` 与允许科目集合
``A_i``，实测结果是考官×科目的计数矩阵。题目规定：**所有满足容量与科目约束
的具体人员分配等概率**（同科考生彼此可区分）。

对计数矩阵 ``x``（``x[i][j]`` 为考官 i 接到的 j 科人数），实现该矩阵的
具体分配数为

    w(x) = prod_j n_j! / prod_{i,j} x[i][j]!

而本引擎直接在“逐个选择具体考生”的整数 DP 上计数，避免任何分数与浮点：

* 把目标考官 t 放在处理顺序的**最后**；
* 对其余考官做稀疏前向 DP，状态是“各科已用人数向量” ``u``，
  转移 ``u -> u + x_i`` 的权值为 ``prod_j C(n_j - u_j, x_i[j])``，
  即从剩余的可区分考生中为本考官选出 ``x_i`` 人；
* 处理完其余考官后，目标考官只能拿走全部剩余考生
  ``x_t = n - u``（人数自动等于其容量），核对资格集合后，
  按 ``k = x_t[s]`` 累加 DP 权值，即得到
  ``T_k = #(目标考官接到所选科目 k 人的具体分配)``。

于是 ``P(X_{t,s}=k) = T_k / T``，其中 ``T = sum_k T_k`` 是合法具体
分配总数；``P(X_{t,s} >= m) = sum_{k>=m} T_k / T`` 用整数精确求和。

算法结果与考官处理顺序、列排列、科目命名全部无关（置换不变性由测试锁定）。
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from decimal import Decimal, localcontext
from fractions import Fraction
from math import comb
from typing import Any, Iterable

from .model import Case, instance_feasibility, validate_observed

# 报告里十进制小数的有效数字位数（远高于任何浮点需求）。
DEFAULT_PRECISION = 60


# --------------------------------------------------------------------------- #
# 基础工具
# --------------------------------------------------------------------------- #

def enumerate_row_vectors(
    capacity: int,
    allowed: frozenset[int] | set[int],
    upper: tuple[int, ...] | list[int],
) -> list[tuple[int, ...]]:
    """枚举一位考官在容量约束下所有可能的科目计数向量。

    返回长度 J 的元组 x：``sum(x)=capacity``、``x[j]=0``（j 不在 allowed）、
    ``0 <= x[j] <= upper[j]``。向量按科目下标字典序生成，顺序本身不影响结果。
    """
    allowed_sorted = sorted(allowed)
    j_total = len(upper)
    vectors: list[tuple[int, ...]] = []
    x = [0] * j_total

    def rec(pos: int, remaining: int) -> None:
        if pos == len(allowed_sorted) - 1:
            j = allowed_sorted[pos]
            x[j] = remaining
            if 0 <= remaining <= upper[j]:
                vectors.append(tuple(x))
            x[j] = 0
            return
        j = allowed_sorted[pos]
        max_v = min(remaining, upper[j])
        for v in range(max_v + 1):
            x[j] = v
            rec(pos + 1, remaining - v)
        x[j] = 0

    if capacity < 0 or not allowed_sorted:
        return []
    rec(0, capacity)
    return vectors


def fraction_decimal(value: Fraction, precision: int = DEFAULT_PRECISION) -> str:
    """把 Fraction 转成高精度十进制字符串（不会因过小而变成 0）。"""
    with localcontext() as ctx:
        ctx.prec = precision
        dec = Decimal(value.numerator) / Decimal(value.denominator)
        # 概率 <= 1，用普通定点表示即可；极小值会自然给出科学计数法字符串。
        return format(dec, "f")


def fraction_log10(value: Fraction, precision: int = DEFAULT_PRECISION) -> str:
    """精确分数的 log10（Decimal 高精度），用于报告极小尾概率的量级。"""
    with localcontext() as ctx:
        ctx.prec = precision
        log_num = Decimal(value.numerator).log10()
        log_den = Decimal(value.denominator).log10()
        return format(log_num - log_den, "f")


def peak_rss_bytes() -> int:
    """当前进程峰值常驻内存（字节）。macOS 的 ru_maxrss 单位为字节，Linux 为 KiB。"""
    import resource
    import sys

    ru = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    if sys.platform == "darwin":
        return int(ru)
    return int(ru) * 1024


# --------------------------------------------------------------------------- #
# 分布结果
# --------------------------------------------------------------------------- #

@dataclass
class Distribution:
    """指定考官 × 指定科目的计数分布（全部为精确整数计数）。"""

    examiner: str
    subject: str
    examiner_index: int
    subject_index: int
    #: k -> T_k（恰好接到 k 名该科目考生的合法具体分配数）
    k_counts: dict[int, int]
    #: 合法具体分配总数 T = sum(k_counts.values())
    total: int
    processing_order: tuple[str, ...]
    peak_states: int
    elapsed_seconds: float

    @property
    def support(self) -> list[int]:
        return sorted(self.k_counts)

    def count_at(self, k: int) -> int:
        return self.k_counts.get(int(k), 0)

    def tail_count(self, m: int) -> int:
        return sum(cnt for k, cnt in self.k_counts.items() if k >= m)

    def probability(self, k: int) -> Fraction:
        return Fraction(self.count_at(k), self.total) if self.total else Fraction(0)

    def tail_probability(self, m: int) -> Fraction:
        if not self.total:
            return Fraction(0, 1)
        return Fraction(self.tail_count(m), self.total)

    def normalization_residual(self) -> Fraction:
        """sum_k T_k / T - 1；恒为 0（整数求和后同分母）。"""
        return Fraction(sum(self.k_counts.values()), self.total) - 1 if self.total else Fraction(-1)

    def to_dict(self, precision: int = DEFAULT_PRECISION) -> dict[str, Any]:
        rows = []
        for k in self.support:
            cnt = self.k_counts[k]
            p = Fraction(cnt, self.total) if self.total else Fraction(0)
            rows.append(
                {
                    "k": k,
                    "assignment_count": cnt,
                    "probability_exact": {"numerator": p.numerator, "denominator": p.denominator},
                    "probability_decimal": fraction_decimal(p, precision),
                    "log10_probability": fraction_log10(p, precision) if p > 0 else None,
                }
            )
        return {
            "examiner": self.examiner,
            "subject": self.subject,
            "support": self.support,
            "distribution": rows,
            "total_legal_assignments": self.total,
            "normalization_sum_exact": str(
                sum(Fraction(c, self.total) for c in self.k_counts.values())
            )
            if self.total
            else "0",
            "normalization_residual_exact": str(self.normalization_residual()),
            "processing_order": list(self.processing_order),
            "peak_dp_states": self.peak_states,
            "dp_seconds": round(self.elapsed_seconds, 6),
        }


# --------------------------------------------------------------------------- #
# DP 核心
# --------------------------------------------------------------------------- #

def _row_vectors_for_case(case: Case) -> list[list[tuple[int, ...]]]:
    return [
        enumerate_row_vectors(case.capacities[i], case.allowed[i], case.subject_counts)
        for i in range(case.n_examiners)
    ]


def _forward_dp(
    case: Case,
    order: Iterable[int],
    rows_by_examiner: list[list[tuple[int, ...]]],
) -> tuple[dict[tuple[int, ...], int], int]:
    """按给定考官顺序做稀疏前向计数 DP。

    返回 ``(dp, peak_states)``；dp 的键是各科已用人数元组，值是对应的
    具体（可区分考生）部分分配数。
    """
    j = case.n_subjects
    counts = case.subject_counts
    zero = tuple(0 for _ in range(j))
    dp: dict[tuple[int, ...], int] = {zero: 1}
    peak = 1

    for i in order:
        rows = rows_by_examiner[i]
        nxt: dict[tuple[int, ...], int] = {}
        for used, value in dp.items():
            remaining = tuple(counts[k] - used[k] for k in range(j))
            for x in rows:
                multiplier = 1
                feasible = True
                for k, xk in enumerate(x):
                    if xk:
                        if xk > remaining[k]:
                            feasible = False
                            break
                        multiplier *= comb(remaining[k], xk)
                if not feasible:
                    continue
                new_used = tuple(used[k] + x[k] for k in range(j))
                nxt[new_used] = nxt.get(new_used, 0) + value * multiplier
        dp = nxt
        if len(dp) > peak:
            peak = len(dp)
    return dp, peak


def _auto_order(case: Case, rows_by_examiner: list[list[tuple[int, ...]]], exclude: int | None) -> list[int]:
    """效率优先的内部处理顺序：可行行向量越少的考官越先处理。

    单科目专家只有 1 个行向量（被容量强制），会最先被确定性地消掉；
    多科目跨类考官后处理以控制状态空间。该顺序只影响耗时/内存，
    不影响任何计数结果。
    """
    indices = [i for i in range(case.n_examiners) if i != exclude]
    return sorted(
        indices,
        key=lambda i: (len(rows_by_examiner[i]), case.capacities[i], case.examiner_names[i]),
    )


def compute_all_subject_distributions(
    case: Case,
    examiner: str,
    *,
    order: str = "auto",
) -> dict[int, Distribution]:
    """对指定考官跑一次目标置后 DP，同时给出其与所有科目的计数分布。

    对固定目标考官 t，DP 与“选哪个科目作为统计列 s”无关：终态 forced 行
    ``x_t = n - u`` 确定后，各科目只是取 ``x_t[s]`` 分类。因此一次 DP
    即可得到全部 ``J`` 个单元格分布，供全单元格对拍/不变性核查复用。
    """
    t = case.examiner_index(examiner)
    rows_by_examiner = _row_vectors_for_case(case)

    if order == "auto":
        others = _auto_order(case, rows_by_examiner, exclude=t)
    elif order == "input":
        others = [i for i in range(case.n_examiners) if i != t]
    else:
        raise ValueError(f"未知 order 策略：{order!r}（支持 'auto' / 'input'）")

    started = time.perf_counter()
    dp, peak = _forward_dp(case, others, rows_by_examiner)
    elapsed = time.perf_counter() - started

    j = case.n_subjects
    k_counts_by_s: dict[int, dict[int, int]] = {s: {} for s in range(j)}
    total = 0
    for used, value in dp.items():
        forced_target_row = tuple(case.subject_counts[k] - used[k] for k in range(j))
        # 目标考官必须能接受剩余的全部考生（资格约束）。
        if any(forced_target_row[k] > 0 and k not in case.allowed[t] for k in range(j)):
            continue
        total += value
        for s in range(j):
            k = forced_target_row[s]
            bucket = k_counts_by_s[s]
            bucket[k] = bucket.get(k, 0) + value

    processing_names = tuple(case.examiner_names[i] for i in (*others, t))
    return {
        s: Distribution(
            examiner=case.examiner_names[t],
            subject=case.subject_names[s],
            examiner_index=t,
            subject_index=s,
            k_counts=k_counts_by_s[s],
            total=total,
            processing_order=processing_names,
            peak_states=peak,
            elapsed_seconds=elapsed,
        )
        for s in range(j)
    }


def compute_distribution(
    case: Case,
    examiner: str,
    subject: str,
    *,
    order: str = "auto",
) -> Distribution:
    """计算指定考官接到指定科目人数的精确分布。

    ``order="auto"`` 时目标考官固定最后、其余按状态空间启发式排序；
    ``order="input"`` 时其余考官按文件列顺序处理、目标仍在最后
    （用于直接验证“换列顺序不改结果”）。
    """
    s = case.subject_index(subject)
    return compute_all_subject_distributions(case, examiner, order=order)[s]


def total_assignments_dp(case: Case) -> tuple[int, int]:
    """独立的全量 DP：所有考官都参与，终点为完整列和 n。

    返回 ``(合法具体分配总数 T, 峰值状态数)``，用于和目标置后分布的
    ``Distribution.total`` 互相核对（归一性的独立证据）。
    """
    rows_by_examiner = _row_vectors_for_case(case)
    order = _auto_order(case, rows_by_examiner, exclude=None)
    dp, peak = _forward_dp(case, order, rows_by_examiner)
    return dp.get(tuple(case.subject_counts), 0), peak


# --------------------------------------------------------------------------- #
# 一次完整核查
# --------------------------------------------------------------------------- #

@dataclass
class AuditResult:
    case_id: str
    title: str
    examiner: str
    subject: str
    observed_count: int | None
    status: str  # feasible / infeasible_record / infeasible_instance / observation_out_of_support / no_observation
    status_message: str
    feasibility: dict[str, Any]
    record_issues: list[dict[str, Any]]
    distribution: Distribution | None
    tail_count: int | None
    tail_probability: Fraction | None
    point_probability: Fraction | None
    full_dp_total: int | None
    full_dp_match: bool | None
    peak_rss_bytes: int
    precision: int

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {
            "schema": "draw-audit/audit-report-v1",
            "case_id": self.case_id,
            "title": self.title,
            "examiner": self.examiner,
            "subject": self.subject,
            "observed_count": self.observed_count,
            "status": self.status,
            "status_message": self.status_message,
            "feasibility": self.feasibility,
            "record_constraint_issues": self.record_issues,
            "memory": {"peak_rss_bytes": self.peak_rss_bytes, "peak_rss_mib": round(self.peak_rss_bytes / 1048576, 2)},
            "precision_digits": self.precision,
        }
        if self.distribution is not None:
            dist_dict = self.distribution.to_dict(self.precision)
            d["distribution"] = dist_dict
            m = self.observed_count
            if m is not None and self.tail_probability is not None:
                tail = self.tail_probability
                d["tail"] = {
                    "threshold_k_ge": m,
                    "tail_assignment_count": self.tail_count,
                    "tail_probability_exact": {"numerator": tail.numerator, "denominator": tail.denominator},
                    "tail_probability_decimal": fraction_decimal(tail, self.precision),
                    "tail_probability_log10": fraction_log10(tail, self.precision),
                    "point_probability_exact": {
                        "numerator": self.point_probability.numerator,
                        "denominator": self.point_probability.denominator,
                    }
                    if self.point_probability is not None
                    else None,
                    "point_probability_decimal": fraction_decimal(self.point_probability, self.precision)
                    if self.point_probability is not None
                    else None,
                    "observation_in_support": m in self.distribution.k_counts,
                }
            d["normalization_check"] = {
                "sum_of_probabilities_exact": dist_dict["normalization_sum_exact"],
                "residual_exact": dist_dict["normalization_residual_exact"],
                "distribution_total": self.distribution.total,
                "independent_full_dp_total": self.full_dp_total,
                "totals_match": self.full_dp_match,
            }
        return d


def _default_target(case: Case) -> tuple[str | None, str | None, int | None]:
    q = case.query or {}
    ename = q.get("examiner")
    sname = q.get("subject")
    m = q.get("observed_count")
    if m is not None:
        m = int(m)
    return ename, sname, m


def audit(
    case: Case,
    examiner: str | None = None,
    subject: str | None = None,
    observed_count: int | None = None,
    *,
    precision: int = DEFAULT_PRECISION,
    run_full_check: bool = True,
) -> AuditResult:
    """对一个“考官 × 科目”读数做完整复核，返回精确分布、尾概率与可行性判定。"""
    q_examiner, q_subject, q_m = _default_target(case)
    examiner = examiner or q_examiner
    subject = subject or q_subject
    if examiner is None or subject is None:
        raise ValueError("必须指定 examiner 与 subject（命令行参数或 case.query）")
    # 只有核查目标与文件默认 query 一致时才继承 query 的读数；否则一律从
    # 实测矩阵对应单元格读取，避免把别的格子的实测值错配到当前目标。
    query_matches_target = q_examiner == examiner and q_subject == subject
    if observed_count is None and query_matches_target:
        observed_count = q_m
    if observed_count is None and case.observed is not None:
        observed_count = case.observed[case.examiner_index(examiner)][
            case.subject_index(subject)
        ]

    issues = validate_observed(case)
    feas = instance_feasibility(case)
    feas_dict = {
        "balanced": feas.balanced,
        "total_people": feas.total_people,
        "total_capacity": feas.total_capacity,
        "max_flow": feas.max_flow,
        "feasible": feas.feasible,
        "reason": feas.reason,
    }

    rss_before = peak_rss_bytes()

    # 约束本身无解（或人数/容量不平衡）：不需要也无法给出分布。
    if not feas.balanced or not feas.feasible:
        return AuditResult(
            case_id=case.case_id,
            title=case.title,
            examiner=examiner,
            subject=subject,
            observed_count=observed_count,
            status="infeasible_instance",
            status_message=feas.reason,
            feasibility=feas_dict,
            record_issues=issues,
            distribution=None,
            tail_count=None,
            tail_probability=None,
            point_probability=None,
            full_dp_total=None,
            full_dp_match=None,
            peak_rss_bytes=max(rss_before, peak_rss_bytes()),
            precision=precision,
        )

    dist = compute_distribution(case, examiner, subject)

    full_total: int | None = None
    full_match: bool | None = None
    if run_full_check:
        full_total, _peak = total_assignments_dp(case)
        full_match = full_total == dist.total

    # 判定记录/读数的可排性（优先级：记录硬冲突 > 实例无解 > 读数出支撑）。
    if issues:
        status = "infeasible_record"
        msg = (
            f"实测记录存在 {len(issues)} 处与事先容量/科目约束冲突，"
            "该记录在这批约束下排不出来；下列分布是同一约束空间中"
            "该考官该科人数的理论分布，可供对照。"
        )
    elif dist.total == 0:
        status = "infeasible_instance"
        msg = "DP 未找到任何合法分配（与最大流结论不一致，应视为工具异常）。"
    elif observed_count is None:
        status = "no_observation"
        msg = "未提供实测读数，仅返回分布。"
    elif observed_count not in dist.k_counts:
        status = "observation_out_of_support"
        msg = (
            f"实测值 {observed_count} 不在可行支撑 {dist.support} 内："
            "该读数虽然不违反整张矩阵的边距，但在容量+资格约束下不可能出现。"
        )
    else:
        status = "feasible"
        tail = dist.tail_probability(observed_count)
        msg = (
            f"记录可排出；P(X_{{{examiner},{subject}}} >= {observed_count}) "
            f"= {tail.numerator}/{tail.denominator} "
            f"≈ {fraction_decimal(tail, min(precision, 30))}。"
        )

    tail_count = dist.tail_count(observed_count) if observed_count is not None else None
    tail_prob = dist.tail_probability(observed_count) if observed_count is not None else None
    point_prob = dist.probability(observed_count) if observed_count is not None else None

    return AuditResult(
        case_id=case.case_id,
        title=case.title,
        examiner=dist.examiner,
        subject=dist.subject,
        observed_count=observed_count,
        status=status,
        status_message=msg,
        feasibility=feas_dict,
        record_issues=issues,
        distribution=dist,
        tail_count=tail_count,
        tail_probability=tail_prob,
        point_probability=point_prob,
        full_dp_total=full_total,
        full_dp_match=full_match,
        peak_rss_bytes=peak_rss_bytes(),
        precision=precision,
    )


# --------------------------------------------------------------------------- #
# 相同条件下多个观测的精确比较
# --------------------------------------------------------------------------- #

def compare_queries(
    case: Case,
    queries: list[tuple[str, str, int]],
    *,
    precision: int = DEFAULT_PRECISION,
) -> dict[str, Any]:
    """对同一抽签条件下的若干 (考官, 科目, 实测值) 做精确尾概率比较。

    同一 (考官, 科目) 只跑一次分布；排序与大小关系全部用 Fraction 精确比较，
    极小尾概率也保留精确分子/分母与高精度十进制、log10。
    """
    cache: dict[str, dict[int, Distribution]] = {}
    rows: list[dict[str, Any]] = []

    for examiner, subject, m in queries:
        if examiner not in cache:
            cache[examiner] = compute_all_subject_distributions(case, examiner)
        s_idx = case.subject_index(subject)
        dist = cache[examiner][s_idx]
        m = int(m)
        tail = dist.tail_probability(m)
        rows.append(
            {
                "label": f"{examiner}|{subject}|>={m}",
                "examiner": dist.examiner,
                "subject": dist.subject,
                "observed_count": m,
                "in_support": m in dist.k_counts,
                "support": dist.support,
                "tail_assignment_count": dist.tail_count(m),
                "tail_exact": {"numerator": tail.numerator, "denominator": tail.denominator},
                "tail_decimal": fraction_decimal(tail, precision),
                "tail_log10": fraction_log10(tail, precision) if tail > 0 else None,
                "point_exact": {
                    "numerator": dist.probability(m).numerator,
                    "denominator": dist.probability(m).denominator,
                },
            }
        )

    # 精确排序：尾概率从小到大（最冷门 -> 最不冷门）。Fraction 比较无精度损失。
    order = sorted(range(len(rows)), key=lambda idx: Fraction(
        rows[idx]["tail_exact"]["numerator"], rows[idx]["tail_exact"]["denominator"]
    ))
    ranking = [rows[i]["label"] for i in order]

    # 相邻两两精确比较，给出交叉相乘的关系，便于人工复核。
    pairwise = []
    for a, b in zip(order, order[1:]):
        fa = Fraction(rows[a]["tail_exact"]["numerator"], rows[a]["tail_exact"]["denominator"])
        fb = Fraction(rows[b]["tail_exact"]["numerator"], rows[b]["tail_exact"]["denominator"])
        pairwise.append(
            {
                "smaller": rows[a]["label"],
                "larger": rows[b]["label"],
                "relation": "<" if fa < fb else ("=" if fa == fb else ">"),
                "cross_check": f"{fa.numerator}*{fb.denominator} vs {fb.numerator}*{fa.denominator}",
            }
        )

    return {
        "schema": "draw-audit/compare-report-v1",
        "case_id": case.case_id,
        "precision_digits": precision,
        "rows": rows,
        "ranking_tail_ascending": ranking,
        "pairwise_exact": pairwise,
        "note": "排序与比较全部基于精确整数计数/Fraction；极小值不以浮点 0 表示。",
    }

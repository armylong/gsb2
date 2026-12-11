"""置换不变性工具：模拟“旧报告调换考官列顺序 / 交换类别名”。

正确的精确概率只取决于约束空间本身，与：

* 考官在表格中的列顺序（交换同容量考官的列、或任意重排）；
* 科目类别的名称与列顺序（等价地交换类别标签）；

都无关。本模块提供对原始案例字典做确定性置换的助手，以及一次性
不变性核查，供测试与 `tools/generate_outputs.py` 复用。
"""

from __future__ import annotations

import json
from typing import Any

from .engine import compute_all_subject_distributions, compute_distribution
from .model import Case, case_from_dict


def permute_case_dict(
    data: dict[str, Any],
    examiner_new_order: list[int],
    subject_new_order: list[int],
    subject_new_names: list[str],
) -> dict[str, Any]:
    """重排考官列、重排并改名科目，返回新的案例字典（深拷贝，不改原对象）。

    Parameters
    ----------
    examiner_new_order:
        新第 p 个考官列取自旧考官下标 ``examiner_new_order[p]``；
        考官的名称、容量、允许科目、实测列整体随列移动。
    subject_new_order:
        新第 p 个科目取自旧科目下标 ``subject_new_order[p]``。
    subject_new_names:
        与新科目顺序对齐的新名称（长度等于科目数）。
    """
    d = json.loads(json.dumps(data, ensure_ascii=False))

    if d.get("subjects") and all(isinstance(s, str) for s in d["subjects"]):
        old_subjects = list(d["subjects"])
        old_counts = list(d.get("attendance", [0] * len(old_subjects)))
    else:
        old_subjects = [s["name"] for s in d["subjects"]]
        old_counts = [s.get("attendance", s.get("count", 0)) for s in d["subjects"]]

    old_to_new = {
        old_subjects[old_idx]: subject_new_names[p]
        for p, old_idx in enumerate(subject_new_order)
    }

    d["subjects"] = [
        {"name": subject_new_names[p], "attendance": old_counts[subject_new_order[p]]}
        for p in range(len(subject_new_order))
    ]
    if "attendance" in d:
        d["attendance"] = [old_counts[i] for i in subject_new_order]

    for person in d.get("examinees", []):
        person["subject"] = old_to_new[person["subject"]]

    old_examiners = d["examiners"] if "examiners" in d else d["columns"]
    new_examiners: list[dict[str, Any]] = []
    for old_i in examiner_new_order:
        e = json.loads(json.dumps(old_examiners[old_i], ensure_ascii=False))
        e["allowed_subjects"] = [old_to_new[a] for a in e["allowed_subjects"]]
        obs = e.get("observed")
        if isinstance(obs, dict):
            e["observed"] = {old_to_new[k]: v for k, v in obs.items()}
        elif isinstance(obs, list):
            e["observed"] = [
                obs[subject_new_order[p]] for p in range(len(subject_new_order))
            ]
        new_examiners.append(e)

    if "examiners" in d:
        d["examiners"] = new_examiners
    else:
        d["columns"] = new_examiners

    if isinstance(d.get("query"), dict):
        q = d["query"]
        if q.get("subject") in old_to_new:
            q["subject"] = old_to_new[q["subject"]]

    d["case_id"] = f"{d.get('case_id', 'case')}-permuted"
    return d


def check_invariance(
    case: Case,
    raw: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """对案例做一组列/类别置换，逐单元格比较精确分布是否完全一致。

    返回结构化核查结果；``all_equal`` 为 True 即满足“换回原名后结果完全
    一致”的要求（比较的是每个 k 的精确整数计数，而非近似值）。
    """
    raw = raw if raw is not None else case.raw
    e = case.n_examiners
    j = case.n_subjects

    # 固定的确定性置换（覆盖逆序、轮换、同容量列交换）。
    exam_perm = list(range(e))[::-1]
    if e >= 4:
        exam_perm = [3, 0, 2, 1] + list(range(4, e))
    subj_perm = list(range(j))[::-1]
    new_names = [f"类别{p + 1:02d}" for p in range(j)]

    permuted = case_from_dict(
        permute_case_dict(raw, exam_perm, subj_perm, new_names)
    )

    # 旧科目下标 -> 新名称（新顺序 p 对应旧下标 subj_perm[p]）。
    old_j_to_new_name = {old_j: new_names[p] for p, old_j in enumerate(subj_perm)}

    cell_checks = []
    all_equal = True
    for i, e_name in enumerate(case.examiner_names):
        # 每个考官只跑一次 DP，即可得到其全部科目的分布。
        base_by_s = compute_all_subject_distributions(case, e_name)
        moved_all = compute_all_subject_distributions(permuted, e_name)
        moved_by_name = {d.subject: d for d in moved_all.values()}
        for old_j, s_name in enumerate(case.subject_names):
            base = base_by_s[old_j]
            moved = moved_by_name[old_j_to_new_name[old_j]]
            equal = moved.k_counts == base.k_counts and moved.total == base.total
            all_equal = all_equal and equal
            cell_checks.append(
                {
                    "examiner": e_name,
                    "subject": s_name,
                    "permuted_subject": old_j_to_new_name[old_j],
                    "equal_exact": equal,
                    "total": base.total,
                }
            )

    # 再单独验证“仅交换两名同容量考官列”（若存在同容量考官）。
    same_cap_swap = None
    cap_groups: dict[int, list[int]] = {}
    for i, c in enumerate(case.capacities):
        cap_groups.setdefault(c, []).append(i)
    for cap, idxs in cap_groups.items():
        if len(idxs) >= 2:
            a, b = idxs[0], idxs[1]
            order = list(range(e))
            order[a], order[b] = order[b], order[a]
            swapped = case_from_dict(
                permute_case_dict(raw, order, list(range(j)), list(case.subject_names))
            )
            t_name = case.examiner_names[a]
            s_name = case.subject_names[0]
            base = compute_distribution(case, t_name, s_name)
            moved = compute_distribution(swapped, t_name, s_name)
            same_cap_swap = {
                "capacity": cap,
                "swapped_examiners": [case.examiner_names[a], case.examiner_names[b]],
                "examiner_checked": t_name,
                "subject_checked": s_name,
                "equal_exact": moved.k_counts == base.k_counts,
            }
            all_equal = all_equal and same_cap_swap["equal_exact"]
            break

    return {
        "case_id": case.case_id,
        "examiner_column_permutation": exam_perm,
        "subject_permutation": subj_perm,
        "subject_renames": new_names,
        "cells_checked": len(cell_checks),
        "all_cells_equal_exact": all(
            c["equal_exact"] for c in cell_checks
        ),
        "same_capacity_swap": same_cap_swap,
        "all_equal": all_equal,
        "cell_checks": cell_checks,
    }

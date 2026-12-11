"""小规模金标准：把每名考生当作可区分个体，逐个枚举全部合法分配。

枚举空间就是题目定义的概率空间本身：考官按固定顺序各取恰好容量、
且所选考生的科目必须在其允许集合内。每个合法具体分配恰好生成一次
（同一考官拿到的人是一个无序组合，不区分口试先后）。

十来人规模下数量通常在数万以内，可把全部分配写成 JSONL 供人工对照；
同时可直接统计任意 (考官, 科目) 的计数分布，与精确 DP 逐项断言一致。
"""

from __future__ import annotations

import json
from collections import defaultdict
from itertools import combinations
from pathlib import Path
from typing import Iterator

from .model import Case


def iter_legal_assignments(
    case: Case,
) -> Iterator[tuple[tuple[str, ...], ...]]:
    """生成全部合法具体分配。

    每个产出是 ``buckets``：长度 E 的元组，``buckets[i]`` 是分配给考官 i
    的考生 ID 元组（顺序为候选组合在人员池中的顺序）。
    """
    people = case.persons
    person_subject = [p.subject for p in people]
    e = case.n_examiners
    capacities = case.capacities
    allowed = case.allowed
    buckets: list[tuple[str, ...] | None] = [None] * e

    def rec(i: int, remaining: list[int]) -> Iterator[tuple[tuple[str, ...], ...]]:
        if i == e:
            if not remaining:
                yield tuple(tuple(b) for b in buckets)  # type: ignore[misc]
            return

        cap = capacities[i]
        elig = allowed[i]
        candidates = [idx for idx in remaining if person_subject[idx] in elig]
        if len(candidates) < cap:
            return

        for combo in combinations(candidates, cap):
            chosen = set(combo)
            buckets[i] = tuple(people[idx].pid for idx in combo)
            next_remaining = [idx for idx in remaining if idx not in chosen]
            yield from rec(i + 1, next_remaining)
        buckets[i] = None

    yield from rec(0, list(range(len(people))))


def count_assignments(case: Case) -> int:
    return sum(1 for _ in iter_legal_assignments(case))


def enumeration_distributions(
    case: Case,
) -> tuple[int, dict[tuple[int, int], dict[int, int]]]:
    """一遍枚举，统计所有 (考官 i, 科目 j) 的 ``k -> 分配数``。

    返回 ``(合法分配总数, dist)``；``dist[(i, j)]`` 是该单元格的精确枚举
    分布（包含 k=0）。这是与 DP 对拍的独立金标准。
    """
    pid_subject = {p.pid: p.subject for p in case.persons}
    e, j = case.n_examiners, case.n_subjects
    dist: dict[tuple[int, int], dict[int, int]] = {
        (i, k): {} for i in range(e) for k in range(j)
    }
    total = 0

    for buckets in iter_legal_assignments(case):
        total += 1
        for i, ids in enumerate(buckets):
            per_subject: dict[int, int] = defaultdict(int)
            for pid in ids:
                per_subject[pid_subject[pid]] += 1
            for sj in range(j):
                cnt = per_subject.get(sj, 0)
                bucket = dist[(i, sj)]
                bucket[cnt] = bucket.get(cnt, 0) + 1

    return total, dist


def write_enumeration_jsonl(case: Case, path: str | Path) -> int:
    """把全部合法分配逐行写成 JSONL（每行一个可核对的具体分配）。"""
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    n = 0
    with out.open("w", encoding="utf-8") as fh:
        for assignment_id, buckets in enumerate(iter_legal_assignments(case)):
            record = {
                "assignment_id": assignment_id,
                "case_id": case.case_id,
                "examiners": {
                    case.examiner_names[i]: list(buckets[i]) for i in range(case.n_examiners)
                },
            }
            fh.write(json.dumps(record, ensure_ascii=False) + "\n")
            n += 1
    return n

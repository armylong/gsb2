"""numpy_ref.py —— 独立于 C++ 核心的纯 NumPy 暴力核对参考。

用途：
  1. tools/verify_samples.py 对四组小样逐个色标做全候选核对，与 C++ 结果逐字段比对；
  2. tools/make_scale.py 生成规模样片时，用它计算每个色标的“期望结果”写入 manifest；
  3. tools/verify_scale.py 在分层子集上再次独立复核。

口径与 cpp/regcheck.h 完全一致，但实现是最直白的坐标 gather + 布尔统计，
不使用位打包/POPCNT/并行，避免与 C++ 共享任何实现假设。
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Sequence

import numpy as np

STATUS_UNIQUE = "unique"
STATUS_AMBIGUOUS = "ambiguous"
STATUS_NO_VALID = "no_valid"


@dataclass(frozen=True)
class RefCandidate:
    dx: int
    dy: int
    valid: int
    matches: int

    def key(self) -> tuple[int, int, int, int]:
        return (self.dx, self.dy, self.valid, self.matches)


@dataclass
class RefMarkResult:
    mark_id: int
    total_checked: int
    status: str
    best: list[RefCandidate]
    valid_candidate_count: int
    all_valid_candidates: list[RefCandidate]

    def best_keys(self) -> list[tuple[int, int, int, int]]:
        return [c.key() for c in self.best]


def evaluate_mark_ref(image: np.ndarray,
                      invalid: np.ndarray | None,
                      threshold: int,
                      mark_id: int,
                      x: int, y: int, radius: int,
                      proof: np.ndarray) -> RefMarkResult:
    """对单个色标枚举 [-radius, radius]^2 全部候选并按题目规则裁决。"""
    img = np.asarray(image)
    H, W = img.shape
    ph, pw = proof.shape
    proof = np.asarray(proof, dtype=np.uint8)

    checked = proof != 0
    T = int(checked.sum())
    if T == 0:
        raise ValueError(f"mark {mark_id}: 校样没有待核对像素")

    py, px = np.nonzero(checked)
    labels = proof[py, px]                      # K，1=深 2=浅
    expect_dark = (labels == 1)[None, :]        # (1,K)

    rng_axis = np.arange(-radius, radius + 1, dtype=np.int64)
    dy_g, dx_g = np.meshgrid(rng_axis, rng_axis, indexing="ij")
    dys = dy_g.ravel()                          # 外层 dy
    dxs = dx_g.ravel()                          # 内层 dx
    O = dys.size

    # (O, K) 的像素坐标
    ry = y + dys[:, None] + py[None, :]
    cx = x + dxs[:, None] + px[None, :]
    in_bounds = (ry >= 0) & (ry < H) & (cx >= 0) & (cx < W)

    ry_c = np.clip(ry, 0, H - 1)
    cx_c = np.clip(cx, 0, W - 1)
    flat_idx = (ry_c * W + cx_c).astype(np.intp)
    scan_flat = img.reshape(-1)
    scan = scan_flat[flat_idx]                  # (O,K) uint8

    if invalid is not None:
        inv_flat = np.asarray(invalid, dtype=np.uint8).reshape(-1)
        bad = inv_flat[flat_idx] != 0
    else:
        bad = np.zeros(scan.shape, dtype=bool)

    # 漏拍/接缝/图外一律不算有效；绝不把它们当浅色。
    valid_mask = in_bounds & (~bad)
    scan_dark = scan < np.uint8(threshold)
    agree = valid_mask & (
        (expect_dark & scan_dark) |
        ((~expect_dark) & (~scan_dark))
    )

    V = valid_mask.sum(axis=1).astype(np.int64)
    M = agree.sum(axis=1).astype(np.int64)

    eligible_idx = np.nonzero(4 * V >= 3 * T)[0]
    all_valid = [
        RefCandidate(int(dxs[o]), int(dys[o]), int(V[o]), int(M[o]))
        for o in eligible_idx
    ]
    if not all_valid:
        return RefMarkResult(mark_id, T, STATUS_NO_VALID, [], 0, [])

    # 精确有理比 M/V 取最大（交叉相乘），并列全部保留；枚举顺序即 (dy,dx)。
    best: list[RefCandidate] = []
    best_m = -1
    best_v = 1
    for c in all_valid:
        if c.matches * best_v > best_m * c.valid:
            best_m, best_v = c.matches, c.valid
            best = [c]
        elif c.matches * best_v == best_m * c.valid:
            best.append(c)
    status = STATUS_UNIQUE if len(best) == 1 else STATUS_AMBIGUOUS
    return RefMarkResult(mark_id, T, status, best, len(all_valid), all_valid)


def evaluate_job_ref(job, mark_ids: Sequence[int] | None = None) -> dict[int, RefMarkResult]:
    """对一个 PlateJob（或鸭子类型对象）跑参考，返回 mark_id -> 结果。"""
    out: dict[int, RefMarkResult] = {}
    for m in job.marks:
        if mark_ids is not None and m.mark_id not in set(mark_ids):
            continue
        out[m.mark_id] = evaluate_mark_ref(
            job.image, job.invalid, job.threshold,
            m.mark_id, m.x, m.y, m.radius, m.proof)
    return out


def report_signature(reports) -> dict[tuple[str, int, int], dict[str, Any]]:
    """把 regcheck.MarkReport 列表整理成可与参考比对的签名表。"""
    sig: dict[tuple[str, int, int], dict[str, Any]] = {}
    for r in reports:
        sig[(r.roll_id, r.plate, r.mark_id)] = {
            "status": r.status,
            "best": sorted((c.dx, c.dy, c.valid, c.matches) for c in r.candidates),
            "valid_candidate_count": r.valid_candidate_count,
        }
    return sig


def ref_signature(ref_by_key: dict[tuple[str, int, int], RefMarkResult]) -> dict:
    return {
        key: {
            "status": res.status,
            "best": sorted(c.key() for c in res.best),
            "valid_candidate_count": res.valid_candidate_count,
        }
        for key, res in ref_by_key.items()
    }


def compare_reports(reports, ref_by_key: dict[tuple[str, int, int], RefMarkResult],
                    check_valid_count: bool = True) -> list[str]:
    """逐色标比对 C++ 报告与独立参考，返回不一致描述列表（空=完全一致）。"""
    problems: list[str] = []
    seen: set[tuple[str, int, int]] = set()
    for r in reports:
        key = (r.roll_id, r.plate, r.mark_id)
        seen.add(key)
        ref = ref_by_key.get(key)
        if ref is None:
            problems.append(f"{key}: 参考中缺失")
            continue
        got_best = sorted((c.dx, c.dy, c.valid, c.matches) for c in r.candidates)
        want_best = sorted(c.key() for c in ref.best)
        if r.status != ref.status:
            problems.append(
                f"{key}: status C++={r.status} ref={ref.status} "
                f"got_best={got_best} want_best={want_best}")
        elif got_best != want_best:
            problems.append(
                f"{key}: 最佳候选不一致 C++={got_best} ref={want_best}")
        if check_valid_count and r.valid_candidate_count != ref.valid_candidate_count:
            problems.append(
                f"{key}: valid_candidate_count C++={r.valid_candidate_count} "
                f"ref={ref.valid_candidate_count}")
    for key in ref_by_key.keys() - seen:
        problems.append(f"{key}: C++ 报告缺失")
    return problems

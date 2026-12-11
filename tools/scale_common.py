"""scale_common.py —— 规模样片的公共校验/计时辅助。"""
from __future__ import annotations

import resource
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))

from regcheck.dataset import load_manifest  # noqa: E402
from regcheck.runner import run_manifest  # noqa: E402

SCALE_MANIFEST = REPO / "data" / "scale" / "manifest.json"


def max_rss_mib() -> float:
    """当前进程峰值 RSS（macOS/BSD ru_maxrss 为字节，Linux 为 KiB）。"""
    ru = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    if sys.platform == "darwin":
        return ru / (1024 * 1024)
    return ru / 1024.0


def expected_index(manifest: dict) -> dict[tuple[str, int, int], dict]:
    idx = {}
    for roll in manifest["rolls"]:
        rid = roll["roll_id"]
        for plate in roll["plates"]:
            pid = plate["plate"]
            for m in plate["marks"]:
                idx[(rid, pid, int(m["mark_id"]))] = m
    return idx


def signature_from_expected(m: dict) -> tuple[str, list[tuple[int, int, int, int]], int]:
    exp = m["expected"]
    best = sorted((b["dx"], b["dy"], b["valid"], b["matches"])
                  for b in exp["best"])
    return exp["status"], best, int(exp.get("valid_candidate_count", -1))


def compare_reports_to_manifest(reports, manifest: dict) -> list[str]:
    """C++ 报告（已按需要镜像归一化）与 manifest 中独立参考期望逐色标比对。"""
    exp_idx = expected_index(manifest)
    problems: list[str] = []
    seen: set[tuple[str, int, int]] = set()
    for r in reports:
        key = (r.roll_id, r.plate, r.mark_id)
        seen.add(key)
        m = exp_idx.get(key)
        if m is None:
            problems.append(f"{key}: manifest 中不存在")
            continue
        want_status, want_best, want_vc = signature_from_expected(m)
        got_best = sorted((c.dx, c.dy, c.valid, c.matches) for c in r.candidates)
        if r.status != want_status:
            problems.append(f"{key}: status C++={r.status} expected={want_status} "
                            f"got={got_best} want={want_best}")
        elif got_best != want_best:
            problems.append(f"{key}: best 不一致 C++={got_best} expected={want_best} "
                            f"tag={m.get('tag')}")
        if r.valid_candidate_count != want_vc:
            problems.append(f"{key}: valid_candidate_count C++={r.valid_candidate_count} "
                            f"expected={want_vc}")
    missing = set(exp_idx) - seen
    for key in sorted(missing)[:20]:
        problems.append(f"{key}: C++ 报告缺失")
    if len(missing) > 20:
        problems.append(f"... 另有 {len(missing) - 20} 个缺失")
    return problems


def coverage_stats(manifest: dict, reports=None) -> dict:
    tags: dict[str, int] = {}
    statuses: dict[str, int] = {}
    reduced = 0
    ambiguous_marks = []
    no_valid_marks = []
    for roll in manifest["rolls"]:
        for plate in roll["plates"]:
            for m in plate["marks"]:
                tags[m.get("tag", "?")] = tags.get(m.get("tag", "?"), 0) + 1
                st = m["expected"]["status"]
                statuses[st] = statuses.get(st, 0) + 1
                if m["expected"]["best"] and \
                        m["expected"]["best"][0]["valid"] < m["expected"]["total_checked"]:
                    reduced += 1
                if st == "ambiguous":
                    ambiguous_marks.append(
                        (roll["roll_id"], plate["plate"], m["mark_id"],
                         [(b["dx"], b["dy"]) for b in m["expected"]["best"]]))
                if st == "no_valid":
                    no_valid_marks.append(
                        (roll["roll_id"], plate["plate"], m["mark_id"]))
    return {
        "total": sum(tags.values()),
        "tags": tags,
        "expected_statuses": statuses,
        "marks_with_reduced_visible": reduced,
        "ambiguous_count": len(ambiguous_marks),
        "no_valid_count": len(no_valid_marks),
        "ambiguous_examples": ambiguous_marks[:8],
        "no_valid_examples": no_valid_marks[:8],
    }


def run_timed_round(manifest_path=SCALE_MANIFEST, normalize_mirror=True,
                    threads=None):
    """跑整轮并返回 (reports, elapsed, manifest)。"""
    manifest, _ = load_manifest(manifest_path)
    t0 = time.perf_counter()
    reports, elapsed = run_manifest(manifest_path,
                                    normalize_mirror=normalize_mirror,
                                    threads=threads)
    wall = time.perf_counter() - t0
    return reports, elapsed, wall, manifest

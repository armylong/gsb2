#!/usr/bin/env python3
"""verify_scale.py —— 规模样片的两层正确性核验。

第一层（全量，C++ vs 生成期独立参考写入的 manifest expected）：
  7200 个色标全部比对 status 与并列最佳候选 (dx,dy,V,M)、有效候选数；
  该层也被 tools/run_benchmark.py 包含并门限耗时/内存，这里再独立跑一次并
  输出场景覆盖统计。

第二层（分层独立 NumPy 参考复核）：
  从 8 类 tag 中各均匀抽取至多 12 个色标（约 96 个，覆盖 R4 镜像卷），
  重新用 ref/numpy_ref.py 的全枚举暴力实现核对，与 C++ 实时结果逐字段比对；
  R4 的镜像原始数据额外做“反向坐标直接核对”和“镜像归一化后核对”两条路径。

产物：reports/scale_verification.json
"""
from __future__ import annotations

import json
import sys
from collections import defaultdict
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))
sys.path.insert(0, str(REPO / "tools"))
sys.path.insert(0, str(REPO / "ref"))

from regcheck.dataset import build_plate_job, mirror_job_to_paper, load_manifest  # noqa: E402
from regcheck.runner import check_plate, run_manifest  # noqa: E402
from numpy_ref import compare_reports, evaluate_job_ref  # noqa: E402
from scale_common import SCALE_MANIFEST, compare_reports_to_manifest, coverage_stats  # noqa: E402

PER_TAG = 12


def stratified_picks(manifest: dict) -> dict[tuple[str, int], list[dict]]:
    by_tag: dict[str, list[tuple[tuple[str, int], dict]]] = defaultdict(list)
    for roll in manifest["rolls"]:
        for plate in roll["plates"]:
            key = (roll["roll_id"], plate["plate"])
            for m in plate["marks"]:
                by_tag[m.get("tag", "?")].append((key, m))
    picks: dict[tuple[str, int], list[dict]] = defaultdict(list)
    for tag, items in sorted(by_tag.items()):
        n = min(PER_TAG, len(items))
        # 均匀抽样（确定性），并保证至少包含首尾附近的样本
        idxs = sorted({round(i * (len(items) - 1) / max(1, n - 1)) for i in range(n)})
        for i in idxs:
            key, m = items[i]
            picks[key].append(m)
    return picks


def main() -> int:
    manifest, root = load_manifest(SCALE_MANIFEST)
    problems: list[str] = []

    # ---- 第一层：全量 C++ vs manifest expected ----
    reports, elapsed = run_manifest(SCALE_MANIFEST, normalize_mirror=True)
    full_problems = compare_reports_to_manifest(reports, manifest)
    problems.extend(full_problems)
    cov = coverage_stats(manifest, reports)
    print(f"第一层全量比对: {len(reports)} marks, {len(full_problems)} 处不一致, "
          f"round={elapsed:.2f}s")
    print(f"  tags={cov['tags']}")
    print(f"  statuses={cov['expected_statuses']}")
    print(f"  reduced-visible marks={cov['marks_with_reduced_visible']}")

    # ---- 第二层：分层 NumPy 独立参考 ----
    picks = stratified_picks(manifest)
    subset_checked = 0
    subset_problems: list[str] = []
    rtl_checked = 0
    for (rid, pid), spec_list in sorted(picks.items()):
        roll_spec = next(r for r in manifest["rolls"] if r["roll_id"] == rid)
        plate_spec = next(p for p in roll_spec["plates"] if p["plate"] == pid)

        # 原始存储方向（R4 为 rtl）
        job_raw = build_plate_job(root, roll_spec, plate_spec, manifest,
                                  mark_subset=spec_list)
        rep_raw = check_plate(job_raw.image, job_raw.invalid,
                              job_raw.threshold, job_raw.marks)
        ref_raw = evaluate_job_ref(job_raw)
        ref_key = {(job_raw.roll_id, job_raw.plate, mid): res
                   for mid, res in ref_raw.items()}
        subset_problems += compare_reports(rep_raw, ref_key)
        subset_checked += len(rep_raw)

        if job_raw.orientation == "rtl":
            rtl_checked += len(rep_raw)
            # 镜像归一化后的纸面路径：Python 镜像图/掩码/校样/坐标，再双端核对
            job_paper = mirror_job_to_paper(job_raw)
            rep_paper = check_plate(job_paper.image, job_paper.invalid,
                                    job_paper.threshold, job_paper.marks)
            ref_paper = evaluate_job_ref(job_paper)
            ref_key_p = {(job_paper.roll_id, job_paper.plate, mid): res
                         for mid, res in ref_paper.items()}
            subset_problems += compare_reports(rep_paper, ref_key_p)

    problems.extend(f"[subset-ref] {p}" for p in subset_problems)
    print(f"第二层分层 NumPy 参考: 复核 {subset_checked} 个色标"
          f"（其中 R4 镜像 {rtl_checked} 个，含归一化路径）, "
          f"{len(subset_problems)} 处不一致")

    ok = not problems
    result = {
        "ok": ok,
        "full_marks": len(reports),
        "full_mismatches": len(full_problems),
        "subset_marks_checked_against_numpy": subset_checked,
        "subset_rtl_marks": rtl_checked,
        "subset_mismatches": len(subset_problems),
        "coverage": cov,
        "problems_first_30": problems[:30],
    }
    out = REPO / "reports" / "scale_verification.json"
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")

    print("\n" + "=" * 60)
    if ok:
        print("规模样片核验通过：7200 个色标与独立期望全一致；"
              "分层 NumPy 全枚举复核（含镜像卷两条路径）全一致。")
        print(f"明细: {out}")
        return 0
    print(f"规模核验失败：{len(problems)} 个问题")
    for p in problems[:30]:
        print("  -", p)
    return 1


if __name__ == "__main__":
    sys.exit(main())

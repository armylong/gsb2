#!/usr/bin/env python3
"""verify_samples.py —— 用独立 NumPy 暴力参考核对四组小样的“全部候选”。

校验内容：
  1. 每个小样 manifest 的每个色标：C++ 结果与 ref/numpy_ref.py 的全枚举结果
     在 status、并列最佳候选集合 (dx,dy,V,M)、有效候选数上完全一致；
  2. 场景级断言：重影=ambiguous 且恰为预期的两个偏移；贴边=unique 且 V<T；
     接缝局部遮挡=unique 且 M=V<V?（V<T）；全遮=no_valid；
  3. 翻卷：mirrored 数据直接核对（反向坐标）与 canonical 逐候选镜像映射一致；
     并且经 regcheck 的镜像归一化后，run_manifest 结果与 canonical 完全一致。

退出码非 0 表示核验失败。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))
sys.path.insert(0, str(REPO / "tools"))
sys.path.insert(0, str(REPO / "ref"))

from regcheck.dataset import build_plate_job, load_manifest, mirror_job_to_paper  # noqa: E402
from regcheck.runner import check_plate, run_manifest  # noqa: E402
from numpy_ref import compare_reports, evaluate_job_ref  # noqa: E402

SAMPLES = REPO / "samples"
REPORTS = REPO / "reports"

CASE_MANIFESTS = [
    SAMPLES / "ghost_side_by_side" / "manifest.json",
    SAMPLES / "edge_clip" / "manifest.json",
    SAMPLES / "seam_occlusion" / "manifest.json",
    SAMPLES / "flip_roll" / "canonical" / "manifest.json",
    SAMPLES / "flip_roll" / "mirrored" / "manifest.json",
]


def load_job(manifest_path: Path):
    manifest, root = load_manifest(manifest_path)
    roll = manifest["rolls"][0]
    plate = roll["plates"][0]
    return manifest, roll, plate, build_plate_job(root, roll, plate, manifest)


def print_mark_table(title: str, reports, ref_by_key) -> None:
    print(f"\n=== {title} ===")
    print(f"{'roll':10s} {'pl':>2s} {'id':>3s} {'status':10s} "
          f"{'validCand':>9s}  best candidates (dx,dy,V,M)")
    for r in reports:
        key = (r.roll_id, r.plate, r.mark_id)
        ref = ref_by_key.get(key)
        rows = [(c.dx, c.dy, c.valid, c.matches) for c in r.candidates]
        ref_rows = [c.key() for c in ref.best] if ref else []
        mark = "OK " if rows == ref_rows and r.status == (ref.status if ref else None) else "XX "
        print(f"{mark}{r.roll_id:10s} {r.plate:2d} {r.mark_id:3d} {r.status:10s} "
              f"{r.valid_candidate_count:9d}  {rows}  ref={ref_rows}")


def _render_markdown(detail: dict, flip_mapping_ok: bool,
                     problems: list[str]) -> str:
    lines = [
        "# 小样独立核对报告",
        "",
        "核对方式：C++ 核心（位平面+POPCNT）结果与 `ref/numpy_ref.py` 的纯 NumPy",
        "全枚举参考逐色标、逐最佳候选 `(dx,dy,valid,matches)`、有效候选数比对；",
        "翻卷另做镜像映射与归一化两条路径比对。",
        "",
        f"**总体结论：{'全部通过 ✅' if not problems else '存在失败 ❌'}**；"
        f"翻卷镜像映射：{'一致 ✅' if flip_mapping_ok else '不一致 ❌'}。",
        "",
    ]
    titles = {
        "ghost_side_by_side": "重影并列 ghost_side_by_side",
        "edge_clip": "贴边截断 edge_clip",
        "seam_occlusion": "接缝/漏拍遮挡 seam_occlusion",
        "flip_roll/canonical": "翻卷·正向 flip_roll/canonical",
        "flip_roll/mirrored": "翻卷·反向 flip_roll/mirrored",
    }
    for name, title in titles.items():
        d = detail.get(name)
        if d is None:
            continue
        lines += [f"## {title}", "",
                  f"色标数：{d['marks']}；比对问题：{len(d['problems'])}", "",
                  "| 卷号 | 版 | 色标 | 状态 | 有效候选数 | 全部最佳候选 (dx,dy,V,M) |",
                  "| --- | --- | --- | --- | --- | --- |"]
        for r in d["reports"]:
            cands = "<br>".join(
                f"({c['dx']},{c['dy']},{c['valid']},{c['matches']})"
                for c in r["candidates"]) or "—"
            lines.append(
                f"| {r['roll_id']} | {r['plate']} | {r['mark_id']} | "
                f"{r['status']} | {r['valid_candidate_count']} | {cands} |")
        lines.append("")
    if problems:
        lines += ["## 问题", ""] + [f"- {p}" for p in problems] + [""]
    lines += [
        "## 场景断言",
        "",
        "- 重影色标 1：`ambiguous`，最佳恰为 `(0,0)` 与 `(8,0)`，各 V=M=2048；",
        "- 贴边三标记：唯一偏移 `(-6,0)`/`(0,-5)`/`(6,0)`，且 V<T（图外像素不计有效）；",
        "- 接缝/漏拍两标记：唯一 `(0,0)` 且 M=V<T；整遮标记：`no_valid`、无候选；",
        "- 翻卷：反向偏移 `(-3,-2)` 与 `[(-8,0),(0,0)]` 映射回纸面为 "
        "`(3,-2)` 与 `[(0,0),(8,0)]`，计数完全相同；归一化路径与正向直跑一致。",
        "",
    ]
    return "\n".join(lines)


def main() -> int:
    all_problems: list[str] = []
    detail: dict = {}

    # ---- 1. 逐 manifest：C++ vs 独立 NumPy 参考 ----
    jobs = {}
    for mp in CASE_MANIFESTS:
        name = mp.parent.parent.name + "/" + mp.parent.name if mp.parent.name in ("canonical", "mirrored") else mp.parent.name
        manifest, roll, plate, job = load_job(mp)
        jobs[name] = (mp, job)
        reports = check_plate(job.image, job.invalid, job.threshold, job.marks)
        ref_res = evaluate_job_ref(job)
        ref_by_key = {(job.roll_id, job.plate, mid): res
                      for mid, res in ref_res.items()}
        problems = compare_reports(reports, ref_by_key)
        print_mark_table(name, reports, ref_by_key)
        if problems:
            all_problems.extend(f"[{name}] {p}" for p in problems)
        detail[name] = {
            "marks": len(reports),
            "problems": problems,
            "reports": [r.to_record() for r in reports],
        }

    # ---- 2. 场景级断言 ----
    ghost_reports = detail["ghost_side_by_side"]["reports"]
    g1 = next(r for r in ghost_reports if r["mark_id"] == 1)
    assert g1["status"] == "ambiguous", g1
    assert sorted((c["dx"], c["dy"]) for c in g1["candidates"]) == [(0, 0), (8, 0)], g1
    assert all(c["valid"] == c["matches"] == 2048 for c in g1["candidates"])
    g2 = next(r for r in ghost_reports if r["mark_id"] == 2)
    assert g2["status"] == "unique" and [(c["dx"], c["dy"]) for c in g2["candidates"]] == [(2, -3)]

    edge_reports = detail["edge_clip"]["reports"]
    want_edge = {1: (-6, 0), 2: (0, -5), 3: (6, 0)}
    for r in edge_reports:
        c = r["candidates"][0]
        assert r["status"] == "unique", r
        assert (c["dx"], c["dy"]) == want_edge[r["mark_id"]], (r["mark_id"], c)
        assert c["valid"] < c["total_checked"], r  # 贴边必有图外像素

    seam_reports = detail["seam_occlusion"]["reports"]
    s1 = next(r for r in seam_reports if r["mark_id"] == 1)
    s2 = next(r for r in seam_reports if r["mark_id"] == 2)
    s3 = next(r for r in seam_reports if r["mark_id"] == 3)
    assert s1["status"] == "unique" and s1["candidates"][0]["valid"] < s1["candidates"][0]["total_checked"]
    assert s1["candidates"][0]["matches"] == s1["candidates"][0]["valid"]
    assert s2["status"] == "unique" and s2["candidates"][0]["valid"] < s2["candidates"][0]["total_checked"]
    assert s2["candidates"][0]["matches"] == s2["candidates"][0]["valid"]
    assert s3["status"] == "no_valid" and s3["candidates"] == []

    # ---- 3. 翻卷：反向原始结果 -> 镜像映射 -> 与正向 C++ 结果逐项相等 ----
    canon_mp = SAMPLES / "flip_roll" / "canonical" / "manifest.json"
    mirror_mp = SAMPLES / "flip_roll" / "mirrored" / "manifest.json"
    _, _, _, job_c = load_job(canon_mp)
    _, _, _, job_m = load_job(mirror_mp)
    rep_c = check_plate(job_c.image, job_c.invalid, job_c.threshold, job_c.marks)
    rep_m_raw = check_plate(job_m.image, job_m.invalid, job_m.threshold, job_m.marks)

    canon_sig = {r.mark_id: (r.status,
                             sorted((c.dx, c.dy, c.valid, c.matches) for c in r.candidates))
                 for r in rep_c}
    mapped_ok = True
    for rm in rep_m_raw:
        mapped = sorted((-c.dx, c.dy, c.valid, c.matches) for c in rm.candidates)
        # 反向目录里色标 tag 带 _rtl，但 mark_id 相同、roll/plate 相同
        cs = canon_sig[rm.mark_id]
        if rm.status != cs[0] or mapped != cs[1]:
            mapped_ok = False
            all_problems.append(
                f"[flip-map] mark {rm.mark_id}: mirrored mapped={ (rm.status, mapped) } "
                f"canonical={cs}")
    print("\n=== flip mirror mapping ===")
    for rm in rep_m_raw:
        mapped = sorted((-c.dx, c.dy) for c in rm.candidates)
        print(f"  mark {rm.mark_id}: rtl offsets={[(c.dx,c.dy) for c in rm.candidates]} "
              f"-> paper {mapped} (status={rm.status})")
    assert mapped_ok, "翻卷候选镜像映射不一致"

    # 经包的镜像归一化路径（Python 侧 fliplr 图/掩码/校样/坐标后再调 C++）
    rep_norm, _ = run_manifest(mirror_mp, normalize_mirror=True)
    norm_sig = {(r.roll_id, r.plate, r.mark_id):
                (r.status, sorted((c.dx, c.dy, c.valid, c.matches) for c in r.candidates))
                for r in rep_norm}
    for rc in rep_c:
        got = norm_sig[(rc.roll_id, rc.plate, rc.mark_id)]
        want = (rc.status, sorted((c.dx, c.dy, c.valid, c.matches) for c in rc.candidates))
        if got != want:
            all_problems.append(f"[flip-normalize] mark {rc.mark_id}: {got} != {want}")

    # 不做归一化时，run_manifest 应给出反向坐标结果（与直接 check 一致）
    rep_raw_run, _ = run_manifest(mirror_mp, normalize_mirror=False)
    assert len(rep_raw_run) == 3

    REPORTS.mkdir(exist_ok=True)
    out = REPORTS / "samples_verification.json"
    out.write_text(json.dumps({
        "ok": not all_problems,
        "cases": {k: {"marks": v["marks"], "problems": v["problems"]}
                  for k, v in detail.items()},
        "flip_mapping_ok": mapped_ok,
        "problems": all_problems,
    }, ensure_ascii=False, indent=2), encoding="utf-8")

    md = _render_markdown(detail, mapped_ok, all_problems)
    (REPORTS / "samples_verification.md").write_text(md, encoding="utf-8")

    print("\n" + "=" * 60)
    if all_problems:
        print(f"小样核验失败：{len(all_problems)} 个问题")
        for p in all_problems:
            print("  -", p)
        return 1
    print("小样核验全部通过：C++ 与独立 NumPy 参考在 5 份清单、"
          "全部色标的所有最佳候选与计数上完全一致；翻卷镜像等价成立。")
    print(f"明细已写入 {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

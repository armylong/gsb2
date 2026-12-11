#!/usr/bin/env python3
"""verify_order.py —— 验证批次顺序无关性与拆批等价性（题目第 4 条后半）。

同一 4 卷规模数据跑三种调度，结果按 (卷号, 色版, 色标号) 签名后必须完全一致：
  A. 清单顺序、每版整批一次调用（regcheck.run_manifest 标准路径）；
  B. 把 12 个色版随机打乱顺序，每版仍整批核对（调换批次顺序）；
  C. 色版随机顺序 + 每版 600 个色标随机打乱后切成 7..41 的小块分别调用
     （把同一批拆开、交错送达的极端形式）；
  D. 额外把 R1/P0 与 R2/P0 两版的小块混在一起、按随机顺序交错调用
     （不同卷交错发来），与 A 的对应子集比对。

核心是无状态逐色标核对 + 结果按键排序，因此任何调度都应得到逐字段相同的
(status, 最佳候选 (dx,dy,V,M) 集合, 有效候选数)。
"""
from __future__ import annotations

import json
import random
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))
sys.path.insert(0, str(REPO / "tools"))

from regcheck.dataset import build_plate_job, mirror_job_to_paper, load_manifest  # noqa: E402
from regcheck.runner import check_plate, run_manifest, run_job  # noqa: E402
from scale_common import SCALE_MANIFEST  # noqa: E402


def signature(reports) -> dict:
    return {
        (r.roll_id, r.plate, r.mark_id): (
            r.status,
            sorted((c.dx, c.dy, c.valid, c.matches) for c in r.candidates),
            r.valid_candidate_count,
        )
        for r in reports
    }


def normalized_job(root, manifest, roll_spec, plate_spec):
    job = build_plate_job(root, roll_spec, plate_spec, manifest)
    if job.orientation == "rtl":
        job = mirror_job_to_paper(job)
    return job


def main() -> int:
    manifest, root = load_manifest(SCALE_MANIFEST)
    rng = random.Random(49447)
    problems: list[str] = []

    # A：标准顺序整轮
    reports_a, elapsed_a = run_manifest(SCALE_MANIFEST, normalize_mirror=True)
    sig_a = signature(reports_a)
    print(f"A 标准顺序: {len(sig_a)} marks, {elapsed_a:.2f}s")

    plate_units = [(roll, pl) for roll in manifest["rolls"] for pl in roll["plates"]]

    # B：色版顺序打乱
    order_b = plate_units[:]
    rng.shuffle(order_b)
    rep_b = []
    for roll, pl in order_b:
        rep_b.extend(run_job(normalized_job(root, manifest, roll, pl)))
    sig_b = signature(rep_b)
    print(f"B 色版乱序: {len(sig_b)} marks")

    # C：色版乱序 + 每版色标随机拆块
    rep_c = []
    n_calls_c = 0
    for roll, pl in order_b:
        job = normalized_job(root, manifest, roll, pl)
        marks = job.marks[:]
        rng.shuffle(marks)
        i = 0
        while i < len(marks):
            k = rng.randint(7, 41)
            chunk = marks[i:i + k]
            rep_c.extend(check_plate(job.image, job.invalid, job.threshold, chunk))
            n_calls_c += 1
            i += k
    sig_c = signature(rep_c)
    print(f"C 乱序+拆批: {len(sig_c)} marks, {n_calls_c} 次小块调用")

    # D：两卷两版的小块全局交错
    units_d = [u for u in plate_units if (u[0]["roll_id"], u[1]["plate"])
               in {("R1", 0), ("R2", 0)}]
    chunks_d = []
    for roll, pl in units_d:
        job = normalized_job(root, manifest, roll, pl)
        marks = job.marks[:]
        rng.shuffle(marks)
        i = 0
        while i < len(marks):
            k = rng.randint(5, 23)
            chunks_d.append((job, marks[i:i + k]))
            i += k
    rng.shuffle(chunks_d)
    rep_d = []
    for job, chunk in chunks_d:
        rep_d.extend(check_plate(job.image, job.invalid, job.threshold, chunk))
    sig_d = signature(rep_d)
    keys_d = set(sig_d)
    print(f"D 跨卷交错: {len(chunks_d)} 个交错小块, {len(sig_d)} marks")

    # 比对
    if sig_a != sig_b:
        diff = [k for k in sig_a if sig_a.get(k) != sig_b.get(k)]
        problems.append(f"A vs B 不一致 {len(diff)} 个键，例: {diff[:5]}")
    if sig_a != sig_c:
        diff = [k for k in sig_a if sig_a.get(k) != sig_c.get(k)]
        problems.append(f"A vs C 不一致 {len(diff)} 个键，例: {diff[:5]}")
    for k in keys_d:
        if sig_d[k] != sig_a.get(k):
            problems.append(f"D 交错子集键 {k} 不一致: {sig_d[k]} vs {sig_a.get(k)}")

    result = {
        "ok": not problems,
        "marks": len(sig_a),
        "schedule_b_shuffled_plates": len(sig_b),
        "schedule_c_split_calls": n_calls_c,
        "schedule_d_interleaved_chunks": len(chunks_d),
        "problems": problems,
    }
    out = REPO / "reports" / "order_verification.json"
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")

    print("\n" + "=" * 60)
    if problems:
        print("批次顺序核验失败:")
        for p in problems:
            print("  -", p)
        return 1
    print("批次顺序/拆批/跨卷交错核验全部通过：7200 个色标在四种调度下")
    print("（含 R4 镜像归一化）按 卷号/色版/色标号 的结果逐字段完全一致。")
    print(f"明细: {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

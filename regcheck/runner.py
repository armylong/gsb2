"""regcheck.runner —— Python 侧高层核对入口与报告输出。"""
from __future__ import annotations

import csv
import json
import time
from pathlib import Path
from typing import Iterable, Sequence

from .dataset import PlateJob, iter_plate_jobs, load_manifest
from .model import Mark, MarkReport, report_from_native
from .native import check_plate_native


def check_plate(image,
                invalid,
                threshold: int,
                marks: Sequence[Mark],
                threads: int | None = None) -> list[MarkReport]:
    """核对一个色版上的一批色标（C++ 核心），返回 MarkReport 列表（同序）。"""
    natives = check_plate_native(image, invalid, int(threshold), list(marks),
                                 threads=threads)
    reports = []
    for m, nat in zip(marks, natives):
        reports.append(report_from_native(m.roll_id, m.plate, m, nat))
    return reports


def run_job(job: PlateJob, threads: int | None = None) -> list[MarkReport]:
    return check_plate(job.image, job.invalid, job.threshold, job.marks,
                       threads=threads)


def run_manifest(manifest_path: str | Path,
                 normalize_mirror: bool = True,
                 threads: int | None = None,
                 progress: bool = False) -> tuple[list[MarkReport], float]:
    """跑完整份清单：逐版读入 -> C++ 核对 -> Python 端结果对象。

    返回 (reports, elapsed_seconds)；计时覆盖读入图/校样与全部核对，
    即题目要求的“从 Python 读入图和校样到所有位置和计数可读”的整轮。
    结果按 (roll_id, plate, mark_id) 排序，与批次/线程顺序无关。
    """
    t0 = time.perf_counter()
    reports: list[MarkReport] = []
    n_plates = 0
    for job in iter_plate_jobs(manifest_path, normalize_mirror=normalize_mirror):
        reports.extend(run_job(job, threads=threads))
        n_plates += 1
        if progress:
            print(f"  [{n_plates:2d}] {job.roll_id} plate {job.plate}: "
                  f"{len(job.marks)} marks", flush=True)
    elapsed = time.perf_counter() - t0
    reports.sort(key=lambda r: (r.roll_id, r.plate, r.mark_id))
    return reports, elapsed


def summarize(reports: Iterable[MarkReport]) -> dict:
    reports = list(reports)
    by_status = {"unique": 0, "ambiguous": 0, "no_valid": 0}
    by_tag: dict[str, dict[str, int]] = {}
    total_best = 0
    for r in reports:
        by_status[r.status] = by_status.get(r.status, 0) + 1
        total_best += len(r.candidates)
        tag = r.tag or "(none)"
        d = by_tag.setdefault(tag, {"total": 0, "unique": 0,
                                      "ambiguous": 0, "no_valid": 0})
        d["total"] += 1
        d[r.status] = d.get(r.status, 0) + 1
    return {
        "marks": len(reports),
        "best_candidate_rows": total_best,
        "by_status": by_status,
        "by_tag": by_tag,
        "problem_marks": sum(1 for r in reports if r.status != "unique"),
    }


def write_jsonl(reports: Sequence[MarkReport], path: str | Path) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for r in reports:
            f.write(json.dumps(r.to_record(), ensure_ascii=False) + "\n")
    return path


def write_candidates_csv(reports: Sequence[MarkReport], path: str | Path) -> Path:
    """每个并列最佳候选一行（ambiguous 色标会有多行），方便下一班表格筛选。"""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fields = ["roll_id", "plate", "mark_id", "status", "tag", "rank",
              "dx", "dy", "valid", "matches", "total_checked", "ratio",
              "offset_x", "offset_y"]
    with path.open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        for r in reports:
            for rank, c in enumerate(r.candidates, 1):
                w.writerow({
                    "roll_id": r.roll_id, "plate": r.plate, "mark_id": r.mark_id,
                    "status": r.status, "tag": r.tag or "", "rank": rank,
                    "dx": c.dx, "dy": c.dy, "valid": c.valid,
                    "matches": c.matches, "total_checked": c.total_checked,
                    "ratio": f"{c.ratio:.10f}",
                    "offset_x": c.dx, "offset_y": c.dy,
                })
    return path


def write_mark_csv(reports: Sequence[MarkReport], path: str | Path) -> Path:
    """每个色标一行的交接表：最佳偏移用 ';' 连接，问题状态一目了然。"""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fields = ["roll_id", "plate", "mark_id", "status", "tag",
              "best_offsets", "best_valid", "best_matches",
              "best_ratio", "valid_candidate_count"]
    with path.open("w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        for r in reports:
            if r.candidates:
                c0 = r.candidates[0]
                offsets = ";".join(f"({c.dx},{c.dy})" for c in r.candidates)
                valid = ";".join(str(c.valid) for c in r.candidates)
                matches = ";".join(str(c.matches) for c in r.candidates)
                ratio = ";".join(f"{c.ratio:.6f}" for c in r.candidates)
            else:
                offsets = valid = matches = ratio = ""
            w.writerow({
                "roll_id": r.roll_id, "plate": r.plate, "mark_id": r.mark_id,
                "status": r.status, "tag": r.tag or "",
                "best_offsets": offsets, "best_valid": valid,
                "best_matches": matches, "best_ratio": ratio,
                "valid_candidate_count": r.valid_candidate_count,
            })
    return path


def write_report_bundle(reports: Sequence[MarkReport], outdir: str | Path,
                        name: str = "registration") -> dict[str, Path]:
    outdir = Path(outdir)
    outdir.mkdir(parents=True, exist_ok=True)
    paths = {
        "jsonl": write_jsonl(reports, outdir / f"{name}_report.jsonl"),
        "candidates_csv": write_candidates_csv(reports, outdir / f"{name}_candidates.csv"),
        "marks_csv": write_mark_csv(reports, outdir / f"{name}_marks.csv"),
    }
    summary = summarize(reports)
    (outdir / f"{name}_summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    paths["summary"] = outdir / f"{name}_summary.json"
    return paths

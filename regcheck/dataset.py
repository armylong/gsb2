"""regcheck.dataset —— 读取小样/规模样片的 manifest 与原始像素数据。

磁盘布局（由 tools/make_samples.py / tools/make_scale.py 生成）：
    <root>/manifest.json
    <root>/<image>.u8        灰度图，np.fromfile 后 reshape(H, W)
    <root>/<invalid>.u8      失效掩码，H*W 字节，非 0=失效（漏拍/接缝）
    <root>/<proofs>.u8       该版全部色标校样按 manifest.marks 顺序拼接，
                             每个校样 pw*ph 字节，取值 0/1/2

manifest 里每个 mark 可带 tag 与 expected（生成方用独立 NumPy 参考算出的期望）。
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator

import numpy as np

from .model import Mark


@dataclass
class PlateJob:
    """一个色版的一次核对输入（图像、失效掩码、该版全部/部分色标）。"""

    roll_id: str
    plate: int
    threshold: int
    width: int
    height: int
    orientation: str            # "ltr"（纸面正向）或 "rtl"（从相反一边读入）
    image: np.ndarray
    invalid: np.ndarray | None
    marks: list[Mark] = field(default_factory=list)
    manifest_path: Path | None = None


def load_manifest(path: str | Path) -> tuple[dict[str, Any], Path]:
    p = Path(path).resolve()
    with p.open("r", encoding="utf-8") as f:
        return json.load(f), p.parent


def _read_u8(path: Path, count: int | None = None) -> np.ndarray:
    arr = np.fromfile(str(path), dtype=np.uint8)
    if count is not None and arr.size != count:
        raise ValueError(f"{path}: 期望 {count} 字节，实际 {arr.size}")
    return arr


def _proof_dims(manifest: dict, plate_spec: dict, mark_spec: dict) -> tuple[int, int]:
    pw = mark_spec.get("proof_w", plate_spec.get("proof_w", manifest.get("proof_w", 64)))
    ph = mark_spec.get("proof_h", plate_spec.get("proof_h", manifest.get("proof_h", 64)))
    return int(pw), int(ph)


def build_plate_job(root: Path,
                    roll_spec: dict,
                    plate_spec: dict,
                    manifest: dict,
                    mark_subset: list[dict] | None = None) -> PlateJob:
    """从磁盘读取一个色版并构造 PlateJob（proof 为 proofs blob 的视图）。"""
    W = int(roll_spec["width"])
    H = int(roll_spec["height"])
    roll_id = str(roll_spec["roll_id"])
    plate = int(plate_spec["plate"])
    threshold = int(roll_spec.get("threshold", manifest.get("threshold", 128)))
    orientation = str(roll_spec.get("orientation", manifest.get("orientation", "ltr")))

    img = _read_u8(root / plate_spec["image"], W * H).reshape(H, W)
    inv = None
    if plate_spec.get("invalid"):
        inv = _read_u8(root / plate_spec["invalid"], W * H).reshape(H, W)

    proof_blob = _read_u8(root / plate_spec["proofs"])
    # proofs blob 按 plate_spec["marks"] 的完整顺序拼接；先建 mark_id -> 偏移映射，
    # 这样即使只取子集（拆批核对）也能正确定位校样。
    offsets: dict[int, tuple[int, int, int]] = {}
    offset = 0
    for ms in plate_spec["marks"]:
        pw, ph = _proof_dims(manifest, plate_spec, ms)
        offsets[int(ms["mark_id"])] = (offset, pw, ph)
        offset += pw * ph
    if proof_blob.size != offset:
        raise ValueError(
            f"{root / plate_spec['proofs']}: proof 字节数 {proof_blob.size} "
            f"与清单累计 {offset} 不一致")

    mark_specs = plate_spec["marks"] if mark_subset is None else mark_subset
    marks: list[Mark] = []
    for ms in mark_specs:
        mid = int(ms["mark_id"])
        off, pw, ph = offsets[mid]
        proof = proof_blob[off:off + pw * ph].reshape(ph, pw)
        marks.append(Mark(
            mark_id=mid,
            x=int(ms["x"]),
            y=int(ms["y"]),
            radius=int(ms.get("radius", manifest.get("radius", 8))),
            proof=proof,
            plate=plate,
            roll_id=roll_id,
            tag=ms.get("tag"),
            expected=ms.get("expected"),
        ))

    return PlateJob(
        roll_id=roll_id, plate=plate, threshold=threshold,
        width=W, height=H, orientation=orientation,
        image=img, invalid=inv, marks=marks,
    )


def iter_plate_jobs(manifest_path: str | Path,
                     roll_ids: set[str] | None = None,
                     normalize_mirror: bool = True) -> Iterator[PlateJob]:
    """按清单顺序逐版产出 PlateJob（调用方处理完即可释放，控制峰值内存）。"""
    manifest, root = load_manifest(manifest_path)
    for roll_spec in manifest.get("rolls", []):
        if roll_ids is not None and str(roll_spec["roll_id"]) not in roll_ids:
            continue
        for plate_spec in roll_spec["plates"]:
            job = build_plate_job(root, roll_spec, plate_spec, manifest)
            if normalize_mirror and job.orientation == "rtl":
                job = mirror_job_to_paper(job)
            yield job


def mirror_job_to_paper(job: PlateJob) -> PlateJob:
    """把“从相反一边读入”的色版换回统一纸面方向。

    图像、失效掩码水平镜像；每张校样水平镜像；预计左上角 x 按
    x_paper = W - x_read - proof_w 变换（y 不变）。变换后所有候选偏移与
    正向读入的结果在同一坐标系下直接可比。
    """
    W = job.width
    img = np.ascontiguousarray(job.image[:, ::-1])
    inv = (np.ascontiguousarray(job.invalid[:, ::-1])
           if job.invalid is not None else None)
    marks: list[Mark] = []
    for m in job.marks:
        ph, pw = m.proof.shape
        proof = np.ascontiguousarray(m.proof[:, ::-1])
        marks.append(Mark(
            mark_id=m.mark_id,
            x=W - m.x - pw,
            y=m.y,
            radius=m.radius,
            proof=proof,
            plate=m.plate,
            roll_id=job.roll_id,
            tag=m.tag,
            expected=m.expected,
        ))
    return PlateJob(
        roll_id=job.roll_id, plate=job.plate, threshold=job.threshold,
        width=job.width, height=job.height, orientation="ltr(paper)",
        image=img, invalid=inv, marks=marks,
    )


def all_mark_specs(manifest_path: str | Path) -> list[dict[str, Any]]:
    """展开清单中全部色标描述（含 roll/plate 定位），用于统计与校验。"""
    manifest, _ = load_manifest(manifest_path)
    out: list[dict[str, Any]] = []
    for roll in manifest.get("rolls", []):
        for plate in roll["plates"]:
            for ms in plate["marks"]:
                row = dict(ms)
                row["roll_id"] = roll["roll_id"]
                row["plate"] = plate["plate"]
                row["threshold"] = roll.get("threshold", manifest.get("threshold", 128))
                row["width"] = roll["width"]
                row["height"] = roll["height"]
                row["orientation"] = roll.get("orientation", manifest.get("orientation", "ltr"))
                out.append(row)
    return out

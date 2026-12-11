"""确定性的印色检测班次数据生成器。

用固定随机种子构造贴近现场的工况：长短样本混杂、短样本高频缺测、
若干记录整段完全缺测、重复回执（完全相同）、冲突回执（同编号不同载荷）、
以及被客户打乱的提交顺序。生成结果可复现，供验收脚本与演示使用。
"""

from __future__ import annotations

import json
import math
import random
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

from .io import write_jsonl

# 「上次拟合保存」的初始校准参数（故意与真实生成映射有偏差，
# 这样用旧参数复算会看到系统性误差，而一次重拟合把参数拉回真值附近）。
DEFAULT_INITIAL = (0.9875, 0.18)
# 生成读数时使用的真实映射 reference ~= TRUE_GAIN * reading + TRUE_OFFSET。
TRUE_GAIN = 1.0125
TRUE_OFFSET = -0.06

_LENGTH_CLASSES = (
    # (类别, 最小长度, 最大长度, 抽样权重, 单位置缺测概率)
    ("short", 1, 5, 26, 0.14),
    ("medium", 6, 24, 40, 0.07),
    ("long", 25, 120, 26, 0.04),
    ("very_long", 121, 320, 8, 0.03),
)


@dataclass
class ShiftData:
    shift_id: str
    initial: tuple[float, float]
    truth: tuple[float, float]
    canonical: list[dict[str, Any]]          # 编号升序、每编号一条规范记录
    receipts: list[dict[str, Any]]           # 打乱后的实际回执流（含重复）
    all_missing_ids: list[str] = field(default_factory=list)
    conflict_ids: list[str] = field(default_factory=list)
    duplicate_extra: int = 0


def _classify(rng: random.Random) -> tuple[str, int, int, float]:
    r = rng.random() * sum(c[3] for c in _LENGTH_CLASSES)
    acc = 0.0
    for name, lo, hi, w, miss_p in _LENGTH_CLASSES:
        acc += w
        if r <= acc:
            return name, lo, hi, miss_p
    name, lo, hi, _, miss_p = _LENGTH_CLASSES[1]
    return name, lo, hi, miss_p


def make_shift(seed: int = 50229,
               n_samples: int = 600,
               *,
               shift_id: Optional[str] = None,
               initial: tuple[float, float] = DEFAULT_INITIAL,
               n_duplicate_receipts: int = 40,
               n_conflicts: int = 2,
               n_all_missing: int = 6,
               max_length: Optional[int] = None,
               duplicate_multiplicity: int = 1) -> ShiftData:
    """生成一个班次的完整数据。

    ``n_duplicate_receipts``：额外插入的完全相同回执条数（可能集中在
    若干样本上，按 multiplicity 决定每条复制几份）。
    ``n_conflicts``：制造同编号但内容不同的冲突回执的样本数。
    ``n_all_missing``：整段所有位置都缺测的样本数。
    """
    rng = random.Random(seed)
    sid_prefix = shift_id or f"SH{seed % 100000:05d}"

    # 先选定完全缺测样本的下标（保证各类长度都可能出现）。
    all_missing_idx = set(rng.sample(range(n_samples),
                                     min(n_all_missing, n_samples)))
    conflict_idx = set()
    candidates = [i for i in range(n_samples) if i not in all_missing_idx]
    if n_conflicts > 0 and candidates:
        conflict_idx = set(rng.sample(candidates, min(n_conflicts, len(candidates))))

    canonical: list[dict[str, Any]] = []
    all_missing_ids: list[str] = []
    conflict_ids: list[str] = []

    for i in range(n_samples):
        sid = f"{sid_prefix}-{i:05d}"
        cls, lo, hi, miss_p = _classify(rng)
        if max_length is not None:
            hi = min(hi, max_length)
            lo = min(lo, hi)
        length = rng.randint(lo, hi)
        phase = rng.uniform(0.0, 2.0 * math.pi)
        baseline = rng.uniform(35.0, 70.0)
        slope = rng.uniform(18.0, 55.0)
        offset_phase = rng.uniform(-2.5, 2.5)

        references: list[float] = []
        for j in range(length):
            t = j / max(1, length - 1)
            g = (baseline + slope * t
                 + 4.0 * math.sin(j / 3.1 + phase)
                 + offset_phase)
            references.append(g)

        readings: list[float] = []
        missing: list[bool] = []
        fully = i in all_missing_idx
        for j, g in enumerate(references):
            # 由真实映射反推仪器读数，再加少量测量噪声。
            x = (g - TRUE_OFFSET) / TRUE_GAIN + rng.gauss(0.0, 0.04)
            readings.append(x)
            if fully:
                missing.append(True)
            else:
                m = rng.random() < miss_p
                # 少量位置直接给 null，模拟缺测值而非标记。
                if m and rng.random() < 0.35:
                    readings[j] = None  # type: ignore[assignment]
                missing.append(m)

        if fully:
            all_missing_ids.append(sid)
            # 完全缺测时参考值也置空更贴近现场；保留数组长度与标记。
            references = [None] * length  # type: ignore[assignment]

        rec: dict[str, Any] = {
            "sample_id": sid,
            "readings": readings,
            "references": references,
            "missing": missing,
            "length_class": cls,  # 额外元数据不影响计算
        }
        canonical.append(rec)

    # 回执流：规范记录 + 重复回执 + 冲突回执，然后整体打乱。
    receipts: list[dict[str, Any]] = [dict(r) for r in canonical]
    duplicate_extra = 0

    dup_pool = [r for r in canonical if r["sample_id"] not in conflict_idx]
    if n_duplicate_receipts > 0 and dup_pool:
        for _ in range(n_duplicate_receipts):
            src = rng.choice(dup_pool)
            copies = duplicate_multiplicity
            for _k in range(copies):
                receipts.append(dict(src))
                duplicate_extra += 1

    for i in sorted(conflict_idx):
        base = canonical[i]
        sid = base["sample_id"]
        conflict_ids.append(sid)
        bad = dict(base)
        bad_readings = list(base["readings"])
        # 改一个有效位置的读数（若整段没有有效位置则改第一个非空），
        # 制造“同编号不同载荷”的冲突回执。
        touched = False
        for j in range(len(bad_readings)):
            if bad_readings[j] is not None and not base["missing"][j]:
                bad_readings[j] = float(bad_readings[j]) + rng.choice(
                    (-1, 1)) * rng.uniform(1.5, 4.0)
                touched = True
                break
        if not touched:
            bad_readings[0] = 999.0
        bad["readings"] = bad_readings
        bad["conflict_note"] = "late_corrected_receipt"
        receipts.append(bad)
        # 冲突回执也可能重复送达一次。
        if rng.random() < 0.5:
            receipts.append(dict(bad))

    rng.shuffle(receipts)

    return ShiftData(
        shift_id=sid_prefix,
        initial=initial,
        truth=(TRUE_GAIN, TRUE_OFFSET),
        canonical=canonical,
        receipts=receipts,
        all_missing_ids=all_missing_ids,
        conflict_ids=conflict_ids,
        duplicate_extra=duplicate_extra,
    )


def write_shift_file(path: str | Path,
                     seed: int = 50229,
                     n_samples: int = 60,
                     *,
                     duplicates: int = 10,
                     conflicts: int = 1,
                     all_missing: int = 3,
                     as_canonical: bool = False) -> dict[str, Any]:
    """生成班次并写 JSONL；返回概要信息。"""
    data = make_shift(seed=seed, n_samples=n_samples,
                      n_duplicate_receipts=duplicates,
                      n_conflicts=conflicts, n_all_missing=all_missing)
    records = data.canonical if as_canonical else data.receipts
    n = write_jsonl(path, records)
    return {
        "path": str(path),
        "records_written": n,
        "unique_samples": len(data.canonical),
        "receipts": len(data.receipts),
        "duplicate_extra": data.duplicate_extra,
        "all_missing": data.all_missing_ids,
        "conflicts": data.conflict_ids,
        "initial": list(data.initial),
    }


def write_stream_jsonl(path: str | Path,
                       n_samples: int,
                       seed: int,
                       *,
                       min_len: int = 1,
                       max_len: int = 256,
                       missing_rate: float = 0.03,
                       all_missing: int = 20) -> dict[str, Any]:
    """流式生成大规模 JSONL（不保留全部记录在内存），用于内存实测。"""
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    rng = random.Random(seed)
    n_points = 0
    with p.open("w", encoding="utf-8") as fh:
        for i in range(n_samples):
            sid = f"MEM-{seed}-{i:06d}"
            length = rng.randint(min_len, max_len)
            fully = i < all_missing
            rec_readings: list[Optional[float]] = []
            rec_refs: list[Optional[float]] = []
            rec_missing: list[bool] = []
            phase = rng.uniform(0, 2 * math.pi)
            for j in range(length):
                t = j / max(1, length - 1)
                g = 40.0 + 50.0 * t + 3.0 * math.sin(j / 2.7 + phase)
                x = (g - TRUE_OFFSET) / TRUE_GAIN + rng.gauss(0.0, 0.05)
                n_points += 1
                if fully:
                    rec_readings.append(None)
                    rec_refs.append(None)
                    rec_missing.append(True)
                else:
                    m = rng.random() < missing_rate
                    rec_missing.append(m)
                    rec_readings.append(None if m and rng.random() < 0.3 else x)
                    rec_refs.append(g)
            rec = {
                "sample_id": sid,
                "readings": rec_readings,
                "references": rec_refs,
                "missing": rec_missing,
            }
            fh.write(json.dumps(rec, ensure_ascii=False, separators=(",", ":")))
            fh.write("\n")
    return {"path": str(p), "samples": n_samples, "points": n_points,
            "all_missing": all_missing, "bytes": p.stat().st_size}

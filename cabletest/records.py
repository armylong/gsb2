"""记录模式、单位换算与仪器零点偏移修正。

记录字段（CSV 表头或 JSONL 键）：
    vendor    厂商/仪器标识（字符串）
    batch     试片批次（字符串）
    level     试验等级/湿度档（字符串，三档则为 "1"/"2"/"3" 等）
    value     施加值（浮点；击穿值或到上限停机值）
    censored  是否到上限才停：1/true/yes/上限 表示到上限停机未击穿（右删失）；
              0/false/no/击穿 表示发生击穿（事件）。
    weight    可靠性权重（正浮点）
    specimen  试片编号（可选；缺省或空串表示每条记录视为不同试片）
    unit      读数单位（可选列；V / kV / MV）。也可用 --unit 对整份文件指定。

单位换算与零点偏移都是**仿射变换**：canonical = (raw - offset) * factor。
零点偏移按厂商以读数原始单位给出（--offset VENDOR=VALUE），先减偏移再乘单位因子。
统计量（受限均值、差、区间）对仿射变换等变，因此换单位/加已知偏移再还原后，
厂商方向与区间换回不变（见 tests/test_invariance.py）。
"""

from __future__ import annotations

import csv
import json
from dataclasses import dataclass
from typing import Dict, Iterable, Iterator, Optional

CANONICAL_UNIT = "kV"

# 各单位到 canonical 单位的乘法因子
UNIT_FACTORS: Dict[str, float] = {
    "V": 1e-3,
    "kV": 1.0,
    "MV": 1e3,
}

_TRUE_TOKENS = {"1", "true", "yes", "y", "t", "上限", "censored", "右删失"}
_FALSE_TOKENS = {"0", "false", "no", "n", "f", "击穿", "event", ""}


@dataclass(frozen=True)
class Record:
    """一条已换算到 canonical 单位、已扣零点偏移的试验记录。"""

    vendor: str
    batch: str
    level: str
    specimen: str  # 空串 = 无编号，每条记录视为独立试片
    value: float  # canonical 单位 (kV)
    censored: bool  # True = 到上限才停（右删失）
    weight: float


def parse_censored(raw: object) -> bool:
    s = str(raw).strip().lower()
    if s in _TRUE_TOKENS:
        return True
    if s in _FALSE_TOKENS:
        return False
    raise ValueError(f"无法识别的 censored 取值: {raw!r}（应为 到上限才停/击穿 类标记）")


class RecordError(ValueError):
    """记录校验失败。"""


def make_record(
    vendor: str,
    batch: str,
    level: str,
    value: float,
    censored: bool,
    weight: float,
    specimen: str = "",
    unit: str = CANONICAL_UNIT,
    offset: float = 0.0,
) -> Record:
    """构造记录并做单位换算与零点偏移修正。

    offset 以读数原始单位给出，先减偏移再乘单位因子。
    """
    vendor = str(vendor).strip()
    batch = str(batch).strip()
    level = str(level).strip()
    specimen = str(specimen).strip()
    if not vendor:
        raise RecordError("vendor 不能为空")
    if unit not in UNIT_FACTORS:
        raise RecordError(f"未知单位 {unit!r}，支持: {sorted(UNIT_FACTORS)}")
    try:
        v = float(value)
        w = float(weight)
        off = float(offset)
    except (TypeError, ValueError) as e:
        raise RecordError(f"value/weight/offset 必须为数值: {e}") from e
    if not (w > 0.0):
        raise RecordError(f"weight 必须为正数，得到 {w!r}")
    if v != v:  # NaN
        raise RecordError("value 不能为 NaN")
    canonical = (v - off) * UNIT_FACTORS[unit]
    return Record(
        vendor=vendor,
        batch=batch,
        level=level,
        specimen=specimen,
        value=canonical,
        censored=bool(censored),
        weight=w,
    )


_REQUIRED_COLS = ("vendor", "batch", "level", "value", "censored", "weight")


def _row_to_record(
    row: dict,
    default_unit: str,
    offsets: Dict[str, float],
    lineno: str,
) -> Record:
    try:
        unit = (row.get("unit") or "").strip() or default_unit
        vendor = str(row["vendor"]).strip()
        return make_record(
            vendor=vendor,
            batch=row["batch"],
            level=row["level"],
            specimen=row.get("specimen") or "",
            value=row["value"],
            censored=parse_censored(row["censored"]),
            weight=row["weight"],
            unit=unit,
            offset=offsets.get(vendor, 0.0),
        )
    except KeyError as e:
        raise RecordError(f"{lineno}: 缺少字段 {e}") from e
    except RecordError as e:
        raise RecordError(f"{lineno}: {e}") from e


def read_csv(
    path: str,
    default_unit: str = CANONICAL_UNIT,
    offsets: Optional[Dict[str, float]] = None,
) -> Iterator[Record]:
    """流式读取 CSV（逐行产出，不在内存中堆积原始记录）。"""
    offsets = offsets or {}
    with open(path, newline="", encoding="utf-8-sig") as fh:
        reader = csv.DictReader(fh)
        missing = [c for c in _REQUIRED_COLS if c not in (reader.fieldnames or [])]
        if missing:
            raise RecordError(f"{path}: CSV 缺少列 {missing}，需要 {list(_REQUIRED_COLS)}")
        for i, row in enumerate(reader, start=2):
            yield _row_to_record(row, default_unit, offsets, f"{path}:第{i}行")


def read_jsonl(
    path: str,
    default_unit: str = CANONICAL_UNIT,
    offsets: Optional[Dict[str, float]] = None,
) -> Iterator[Record]:
    """流式读取 JSONL。"""
    offsets = offsets or {}
    with open(path, encoding="utf-8") as fh:
        for i, line in enumerate(fh, start=1):
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            yield _row_to_record(row, default_unit, offsets, f"{path}:第{i}行")


def read_records(
    paths: Iterable[str],
    default_unit: str = CANONICAL_UNIT,
    offsets: Optional[Dict[str, float]] = None,
) -> Iterator[Record]:
    """依次流式读取多份导出文件（分次导出的记录在此合并）。"""
    for path in paths:
        if path.endswith(".jsonl"):
            yield from read_jsonl(path, default_unit, offsets)
        else:
            yield from read_csv(path, default_unit, offsets)

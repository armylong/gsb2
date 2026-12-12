"""本地记录读取：按配方 / 班次定位班报文件，流式解析 CSV / JSONL。

不把整批数据读进内存：逐行产出记录，调用方只保留充分统计量。
支持 ``.csv`` / ``.jsonl`` / ``.json``（行式 JSON）以及 gzip 压缩变体。
表头同时接受生成器使用的英文规范名和车间常见中文列名。
"""

from __future__ import annotations

import csv
import gzip
import io
import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterator, Mapping, Optional

#: 规范列名 -> 可能出现的表头别名（全部小写、去空格后匹配）。
COLUMN_ALIASES: dict[str, tuple[str, ...]] = {
    "record_id": ("id", "record_id", "recordid", "记录号", "编号", "车号"),
    "recipe_id": ("recipe", "recipe_id", "recipeid", "配方", "配方号", "配方编号"),
    "shift_id": ("shift", "shift_id", "shiftid", "班次", "班别"),
    "report_id": ("report", "report_id", "reportid", "班报", "班报号", "报表号"),
    "timestamp": ("ts", "timestamp", "time", "datetime", "时间", "称重时间"),
    "humidity": ("humidity", "h", "湿度", "湿度读数"),
    "temperature": ("temperature", "temp", "t", "温度", "温度读数"),
    "reading_a": ("reading_a", "read_a", "a", "scale_a", "秤a", "配料秤", "配料秤读数", "一号秤读数", "称重量"),
    "reading_b": ("reading_b", "read_b", "b", "scale_b", "秤b", "落料秤", "落料秤读数", "二号秤读数", "落料量"),
}

#: 四个整数刻度通道。
INT_CHANNELS: tuple[str, ...] = ("humidity", "temperature", "reading_a", "reading_b")


class RecordParseError(ValueError):
    """单行记录无法解析为合法整数刻度。"""


@dataclass
class RawRecord:
    source: str
    line_no: int
    record_id: str
    recipe_id: str
    shift_id: str
    report_id: str
    timestamp: str
    values: dict[str, int]  # 四个整数通道
    raw_row: dict[str, str]


def _normalize_header(name: str) -> str:
    """表头归一化：小写、去括号单位/注释、去空白与常见标点。

    这样 ``湿度(%)``、``温度 [°C]``、``Reading_A``、``配料秤读数（kg）``
    都能落到同一规范列。
    """
    s = (name or "").strip().lower()
    s = re.sub(r"[（(\[【{<][^）)\]】}>]*[）)\]】}>]", "", s)
    s = re.sub(r"[\s_\-./:：,，。、°℃%＊*]+", "", s)
    return s


_HEADER_LOOKUP: dict[str, str] = {}
for _canonical, _aliases in COLUMN_ALIASES.items():
    for _alias in _aliases:
        _HEADER_LOOKUP[_normalize_header(_alias)] = _canonical


def resolve_header(header: Mapping[str, str]) -> dict[str, str]:
    """把原始表头映射为规范列名 -> 原始列名。"""
    mapping: dict[str, str] = {}
    for original in header:
        canonical = _HEADER_LOOKUP.get(_normalize_header(original))
        if canonical and canonical not in mapping:
            mapping[canonical] = original
    return mapping


def canonicalize_row(row: Mapping[str, Any]) -> dict[str, str]:
    """把任意一行（CSV DictReader 行或 JSON 对象）按表头别名归一为规范列。"""
    canonical: dict[str, str] = {}
    for key, value in row.items():
        if key is None:
            continue
        ck = _HEADER_LOOKUP.get(_normalize_header(str(key)))
        if ck and ck not in canonical:
            canonical[ck] = "" if value is None else str(value)
    return canonical


def parse_int_tick(token: Optional[str]) -> int:
    """把刻度 token 解析为整数。

    只接受十进制整数（允许首尾空白与正负号）；``"45.2"``、``"NA"``、
    空串一律抛 :class:`RecordParseError`——刻度列必须是整数，这样
    ``10_000_000_000_000_001`` 与相邻一格才能在累加中严格区分。
    """
    if token is None:
        raise RecordParseError("缺少刻度值")
    text = token.strip()
    if not text:
        raise RecordParseError("刻度值为空")
    # int() 接受 "1_000"，这里显式拒绝下划线以外的花哨形式由 int 处理；
    # 但拒绝浮点写法。
    if any(ch in text for ch in ".eE"):
        raise RecordParseError(f"刻度不是整数: {token!r}")
    try:
        return int(text)
    except ValueError as exc:
        raise RecordParseError(f"刻度不是整数: {token!r}") from exc


def open_text(path: Path) -> io.TextIOBase:
    if path.suffix == ".gz" or path.name.endswith(".gz"):
        return gzip.open(path, "rt", encoding="utf-8", newline="")
    return open(path, "r", encoding="utf-8", newline="")


def iter_report_files(input_path: str | os.PathLike[str]) -> list[Path]:
    """把输入路径展开为有序的班报文件列表。

    - 目录：递归收集 ``reports/`` 或目录下的 csv/jsonl/json(.gz)；
    - 单个文件：直接返回。
    """
    p = Path(input_path)
    if p.is_file():
        return [p]
    if not p.is_dir():
        raise FileNotFoundError(f"输入路径不存在: {input_path}")
    # 约定: 数据集目录下有 reports/ 时只读那里（清单 / 配方 / truth 不参与）。
    search_root = p / "reports" if (p / "reports").is_dir() else p
    patterns = ("*.csv", "*.jsonl", "*.json", "*.csv.gz", "*.jsonl.gz", "*.json.gz")
    excluded_names = {"dataset.json", "recipes.json", "manifest.json"}
    files: list[Path] = []
    for pattern in patterns:
        files.extend(search_root.rglob(pattern))
    files = [
        f for f in files
        if f.name not in excluded_names
        and "truth" not in f.parts
        and "reference" not in f.parts
    ]
    return sorted(set(files), key=lambda f: str(f))


def iter_records(input_path: str | os.PathLike[str]) -> Iterator[RawRecord]:
    """流式产出原始记录（生成器，逐行读取）。"""
    for path in iter_report_files(input_path):
        yield from _iter_file(path)


def _iter_file(path: Path) -> Iterator[RawRecord]:
    suffixes = path.name.lower()
    is_jsonl = suffixes.endswith(".jsonl") or suffixes.endswith(".jsonl.gz") or (
        suffixes.endswith(".json") and "manifest" not in path.name
    )
    with open_text(path) as fh:
        if is_jsonl:
            for line_no, line in enumerate(fh, start=1):
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    # 坏 JSON 行直接抛出，避免静默吞掉整条班报。
                    raise RecordParseError(f"{path}:{line_no} JSON 解析失败")
                yield _record_from_mapping(canonicalize_row(row), str(path), line_no,
                                           raw_row=row)
        else:
            reader = csv.DictReader(fh)
            if reader.fieldnames is None:
                return
            header_map = resolve_header(reader.fieldnames)
            for line_no, row in enumerate(reader, start=2):
                yield _record_from_mapping(
                    canonicalize_row(row), str(path), line_no,
                    raw_row=dict(row), header_map=header_map
                )


def _record_from_mapping(
    row: Mapping[str, object],
    source: str,
    line_no: int,
    raw_row: Optional[dict[str, str]] = None,
    header_map: Optional[dict[str, str]] = None,
) -> RawRecord:
    def get(key: str) -> str:
        val = row.get(key, "")
        return "" if val is None else str(val)

    values: dict[str, int] = {}
    parse_error: Optional[Exception] = None
    for ch in INT_CHANNELS:
        try:
            values[ch] = parse_int_tick(get(ch))
        except RecordParseError as exc:
            parse_error = exc
            values[ch] = 0  # 占位；上层依据 error 判定无效
    rec = RawRecord(
        source=source,
        line_no=line_no,
        record_id=get("record_id"),
        recipe_id=get("recipe_id"),
        shift_id=get("shift_id"),
        report_id=get("report_id"),
        timestamp=get("timestamp"),
        values=values,
        raw_row=dict(raw_row or {}),
    )
    # 把解析错误挂到对象上（用动态属性避免改 dataclass 结构）。
    rec.parse_error = parse_error  # type: ignore[attr-defined]
    rec.header_map = header_map or {}  # type: ignore[attr-defined]
    return rec

"""输入层：列名识别、缺测 / 数值解析、CSV 与 JSONL 流式读取。

约定的宽表（每行一条报告）列语义：

* ``station`` 工位 / 设备标识（可缺省，缺省归为 ``__ALL__``）
* ``time``    时间戳字符串（允许重复；重复键按 工位+时间 统计）
* ``base``    设备先报的基准电压（各工位可差很多个数量级）
* ``x``       第一个读数
* ``y``       第二个读数
* ``weight``  该行权重（缺列 / 空值按 1.0）
* ``id``      记录标识（诊断与“主导样本”定位用）

列名支持中英文常见别名，且大小写 / 空格 / 下划线不敏感。
"""

from __future__ import annotations

import codecs
import csv
import json
import os
from dataclasses import dataclass, field
from typing import Any, Dict, Iterator, List, Optional, Tuple

CANONICAL = ("station", "time", "base", "x", "y", "weight", "id")

# 归一化（小写、去空格/下划线/连字符）后的别名 -> 规范列名
DEFAULT_ALIASES: Dict[str, str] = {
    # station
    "station": "station", "stationid": "station", "station_id": "station",
    "workstation": "station", "workstationid": "station",
    "device": "station", "deviceid": "station", "equipment": "station",
    "line": "station", "工位": "station", "工位号": "station",
    "工作站": "station", "工作站号": "station", "设备": "station",
    "设备号": "station", "机台": "station", "班次工位": "station",
    # time
    "time": "time", "timestamp": "time", "ts": "time", "datetime": "time",
    "reporttime": "time", "recordtime": "time", "时间": "time",
    "时刻": "time", "上报时间": "time", "采集时间": "time", "日期时间": "time",
    # baseline
    "base": "base", "baseline": "base", "baselinevoltage": "base",
    "ref": "base", "reference": "base", "refvoltage": "base",
    "referencevoltage": "base", "vref": "base", "vbase": "base",
    "基准": "base", "基准电压": "base", "基准值": "base", "参考电压": "base",
    "标准电压": "base", "标称电压": "base",
    # x / y 两个读数
    "x": "x", "reading1": "x", "reading_1": "x", "reading1value": "x",
    "readingone": "x", "read1": "x", "firstreading": "x", "first_reading": "x",
    "r1": "x", "v1": "x", "voltage1": "x", "value1": "x",
    "读数1": "x", "读数一": "x", "第一读数": "x", "测量值1": "x",
    "测量1": "x", "电压1": "x", "通道1": "x", "ch1": "x",
    "y": "y", "reading2": "y", "reading_2": "y", "reading2value": "y",
    "readingtwo": "y", "read2": "y", "secondreading": "y", "second_reading": "y",
    "r2": "y", "v2": "y", "voltage2": "y", "value2": "y",
    "读数2": "y", "读数二": "y", "第二读数": "y", "测量值2": "y",
    "测量2": "y", "电压2": "y", "通道2": "y", "ch2": "y",
    # weight
    "weight": "weight", "w": "weight", "wt": "weight", "mass": "weight",
    "权重": "weight", "权值": "weight", "加权": "weight", "重要度": "weight",
    # id
    "id": "id", "recordid": "id", "record_id": "id", "uid": "id",
    "记录号": "id", "记录id": "id", "编号": "id", "流水号": "id",
}

MISSING_TOKENS = {
    "", "na", "n/a", "nan", "null", "none", "nil", "missing",
    "#n/a", "#na", "---", "--", ".", "无", "缺测", "缺失", "空",
    "nan%",
}


def normalize_header(name: Any) -> str:
    s = str(name if name is not None else "")
    # 去掉 BOM、空白、常见分隔符差异，统一小写
    s = s.replace("﻿", "").strip().lower()
    for ch in (" ", "_", "-", ".", "/", "：", ":"):
        s = s.replace(ch, "")
    return s


def build_alias_map(overrides: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    m = dict(DEFAULT_ALIASES)
    if overrides:
        for canon, col in overrides.items():
            if col:
                m[normalize_header(col)] = canon
    return m


def detect_columns(header: List[Any],
                   alias_map: Optional[Dict[str, str]] = None,
                   overrides: Optional[Dict[str, str]] = None) -> Dict[str, int]:
    """把表头行映射为 canonical -> 列下标。找不到的 canonical 不在 dict 中。"""
    amap = alias_map or build_alias_map(overrides)
    if overrides:
        amap = build_alias_map(overrides)
    idx: Dict[str, int] = {}
    for i, raw in enumerate(header):
        key = normalize_header(raw)
        canon = amap.get(key)
        if canon and canon not in idx:
            idx[canon] = i
    return idx


def parse_number(raw: Any) -> Tuple[Optional[float], str]:
    """解析数值单元格。

    返回 ``(value, status)``，status 为：
    ``ok`` / ``missing``（缺测标记或空）/ ``bad``（无法解析或非有限）。
    允许千分位逗号与首尾空白；不做单位猜测（单位换算应在数据侧成比例完成）。
    常见纯数字走 ``float`` 快路径，只有带分隔符 / 标记的单元格才做清理。
    """
    if raw is None:
        return None, "missing"
    if isinstance(raw, (int, float)):
        f = float(raw)
        if f != f or f in (float("inf"), float("-inf")):
            return None, "bad"
        return f, "ok"
    s = str(raw).strip()
    if s == "":
        return None, "missing"
    try:
        f = float(s)
    except (ValueError, TypeError):
        cleaned = s.replace(",", "").replace(" ", "").replace("\u00a0", "")
        try:
            f = float(cleaned)
        except (ValueError, TypeError):
            if s.lower() in MISSING_TOKENS:
                return None, "missing"
            return None, "bad"
    if f != f or f in (float("inf"), float("-inf")):
        if s.lower() in MISSING_TOKENS:
            return None, "missing"
        return None, "bad"
    return f, "ok"


@dataclass
class ParsedRow:
    line: int                      # 物理行号（从 1 开始，含表头）
    station: Optional[str]
    time: Optional[str]
    rec_id: Optional[str]
    base: Optional[float]
    x: Optional[float]
    y: Optional[float]
    weight: Optional[float]
    # 各字段解析状态：ok / missing / bad / absent(列不存在)
    status: Dict[str, str] = field(default_factory=dict)
    raw: str = ""

    def canonical_key(self) -> Tuple[str, str]:
        return (self.station or "__ALL__", self.time or f"__nolinetime_{self.line}")


def _prefix_decodes(enc: str, prefix: bytes) -> bool:
    """嗅探前缀能否按 enc 解码。

    用增量解码器且不 flush：64KiB 边界恰好切在多字节字符中间时，
    残余字节会留在解码器缓冲里而不算错误；只有前缀中真正存在非法
    字节（例如 UTF-8 尝试碰到 GBK 中文）才返回 False。
    """
    try:
        dec = codecs.getincrementaldecoder(enc)(errors="strict")
        dec.decode(prefix, final=False)
        return True
    except UnicodeDecodeError:
        return False


def _open_text(path: str, encoding: str = "auto") -> Any:
    if encoding and encoding != "auto":
        return open(path, "r", encoding=encoding, newline="")
    # 嗅探前 64KiB 选编码，避免把整个 2M 文件读进内存。
    with open(path, "rb") as fb:
        prefix = fb.read(65536)
    chosen = "utf-8"
    for enc in ("utf-8-sig", "utf-8", "gb18030", "latin-1"):
        if _prefix_decodes(enc, prefix):
            chosen = enc
            break
    return open(path, "r", encoding=chosen, newline="")


def _row_from_mapping(d: Dict[str, Any], line: int,
                      col_idx: Dict[str, int], header: List[str],
                      alias_map: Dict[str, str], raw: str) -> ParsedRow:
    """从 csv.reader 的一行（list）构造 ParsedRow（col_idx 指向 list 下标）。"""
    def cell(canon: str) -> Any:
        i = col_idx.get(canon)
        if i is None or i >= len(d):
            return None
        return d[i]

    status: Dict[str, str] = {}
    out: Dict[str, Any] = {}
    for canon in ("base", "x", "y", "weight"):
        if canon in col_idx:
            val, st = parse_number(cell(canon))
            out[canon] = val
            status[canon] = st
        else:
            out[canon] = None
            status[canon] = "absent"

    def text(canon: str) -> Optional[str]:
        i = col_idx.get(canon)
        if i is None or i >= len(d):
            return None
        v = cell(canon)
        if v is None:
            return None
        s = str(v).strip()
        return s or None

    return ParsedRow(
        line=line,
        station=text("station"),
        time=text("time"),
        rec_id=text("id"),
        base=out["base"], x=out["x"], y=out["y"], weight=out["weight"],
        status=status, raw=raw,
    )


def iter_csv(path: str, overrides: Optional[Dict[str, str]] = None,
             delimiter: str = ",", encoding: str = "auto"
             ) -> Iterator[ParsedRow]:
    alias_map = build_alias_map(overrides)
    fh = _open_text(path, encoding)
    try:
        reader = csv.reader(fh, delimiter=delimiter)
        header: Optional[List[str]] = None
        col_idx: Dict[str, int] = {}
        line = 0
        for row in reader:
            line += 1
            if not row or all(str(c).strip() == "" for c in row):
                # 空行：仍产出一个占位 ParsedRow？由分析层统计 blank。
                yield ParsedRow(line=line, station=None, time=None, rec_id=None,
                                base=None, x=None, y=None, weight=None,
                                status={"_blank": "blank"}, raw="")
                continue
            if header is None:
                header = [str(c) for c in row]
                col_idx = detect_columns(header, alias_map)
                # 表头本身不作为数据行
                continue
            raw = ",".join(str(c) for c in row)
            yield _row_from_mapping(row, line, col_idx, header, alias_map, raw)
    finally:
        fh.close()


def iter_jsonl(path: str, overrides: Optional[Dict[str, str]] = None,
               encoding: str = "auto") -> Iterator[ParsedRow]:
    alias_map = build_alias_map(overrides)
    fh = _open_text(path, encoding)
    try:
        line = 0
        for line, raw_line in enumerate(fh, start=1):
            s = raw_line.strip()
            if not s:
                yield ParsedRow(line=line, station=None, time=None, rec_id=None,
                                base=None, x=None, y=None, weight=None,
                                status={"_blank": "blank"}, raw="")
                continue
            try:
                obj = json.loads(s)
            except json.JSONDecodeError:
                yield ParsedRow(line=line, station=None, time=None, rec_id=None,
                                base=None, x=None, y=None, weight=None,
                                status={"_json": "bad"}, raw=s[:500])
                continue
            if not isinstance(obj, dict):
                yield ParsedRow(line=line, station=None, time=None, rec_id=None,
                                base=None, x=None, y=None, weight=None,
                                status={"_json": "not_object"}, raw=s[:500])
                continue
            # 用归一化键建索引
            norm: Dict[str, Any] = {}
            for k, v in obj.items():
                canon = alias_map.get(normalize_header(k))
                if canon:
                    norm.setdefault(canon, v)
            status: Dict[str, str] = {}
            vals: Dict[str, Any] = {}
            for canon in ("base", "x", "y", "weight"):
                if canon in norm:
                    val, st = parse_number(norm[canon])
                    vals[canon] = val
                    status[canon] = st
                else:
                    vals[canon] = None
                    status[canon] = "absent"

            def text(canon: str) -> Optional[str]:
                v = norm.get(canon)
                if v is None:
                    return None
                if isinstance(v, (dict, list)):
                    return json.dumps(v, ensure_ascii=False)
                s = str(v).strip()
                return s or None

            yield ParsedRow(
                line=line, station=text("station"), time=text("time"),
                rec_id=text("id"), base=vals["base"], x=vals["x"],
                y=vals["y"], weight=vals["weight"], status=status,
                raw=s[:500],
            )
    finally:
        fh.close()


def iter_records(path: str, fmt: str = "auto", overrides: Optional[Dict[str, str]] = None,
                 delimiter: str = ",", encoding: str = "auto") -> Iterator[ParsedRow]:
    if fmt == "auto":
        low = path.lower()
        if low.endswith(".jsonl") or low.endswith(".ndjson"):
            fmt = "jsonl"
        elif low.endswith(".json"):
            # .json 可能是单行数组；这里按 JSONL 尝试，失败由调用方提示。
            fmt = "jsonl"
        else:
            fmt = "csv"
    if fmt == "jsonl":
        yield from iter_jsonl(path, overrides=overrides, encoding=encoding)
    elif fmt == "csv":
        yield from iter_csv(path, overrides=overrides, delimiter=delimiter,
                            encoding=encoding)
    else:
        raise ValueError(f"不支持的输入格式: {fmt!r}（可选 auto/csv/jsonl）")


def looks_like_csv_text_sample(path: str) -> bool:
    return os.path.isfile(path)

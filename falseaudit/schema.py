"""输入表结构与宽容的列名/取值归一化。

七张 CSV (conditions 可选; 没有 rounds 时 segments 需自带 probability):

shifts.csv   : shift_id, start, end                         班次时间窗 (全厂共用)
running.csv  : station_id, start, end                        各工位运行时段
conditions.csv (可选): station_id, start, end, condition     工况时段
alarms.csv   : alarm_id, station_id, start, end             报警片段 (end 也可换成 duration)
               可选 condition 列 (报警自带工况标签, 仅备注)
rounds.csv   : round_id, shift_id, station_id,
               scope_start, scope_end, probability           每轮抽查的选取范围与抽查几率
segments.csv : segment_id, round_id, station_id, start, end  实际抽到的抽查段 (覆盖一串相邻记录)
               可选 probability 列覆盖该段的簇内抽中概率
reviews.csv  : segment_id, alarm_id, reviewer_id, verdict    复核员对每条报警的判定
               verdict 约定 1/false/误报=误报, 0/true/真报=真实报警
               (也接受 F/T 与中文「是/否」, 按「是否误报」理解)
"""

from __future__ import annotations

import csv
import io
import os
from typing import Dict, Iterable, Iterator, List, Optional, Tuple

from .timeutil import parse_time

# 每张表的规范列 -> 可接受的表头别名 (全部小写、去空白、去 BOM 后比较)
COLUMN_ALIASES: Dict[str, Tuple[str, ...]] = {
    "shift_id": ("shift_id", "shift", "班次", "班次id", "班别"),
    "station_id": ("station_id", "station", "workstation", "工位", "工位id", "工位编号"),
    "alarm_id": ("alarm_id", "alarm", "record_id", "报警id", "报警编号", "记录id", "记录编号"),
    "round_id": ("round_id", "round", "inspect_round", "轮次", "轮次id", "抽查轮次"),
    "segment_id": ("segment_id", "segment", "clip_id", "抽查段id", "抽查段", "片段id", "录像段id"),
    "reviewer_id": ("reviewer_id", "reviewer", "reviewer_name", "复核员", "复核人", "审核员", "复核员id"),
    "condition": ("condition", "cond", "工况", "工况名称", "运行工况"),
    "start": ("start", "start_time", "begin", "begin_time", "ts", "time", "开始", "开始时间", "起点"),
    "end": ("end", "end_time", "finish", "finish_time", "stop", "结束", "结束时间", "终点"),
    "scope_start": ("scope_start", "scope_begin", "scope_start_time", "选取开始", "范围开始", "抽查范围开始"),
    "scope_end": ("scope_end", "scope_finish", "scope_end_time", "选取结束", "范围结束", "抽查范围结束"),
    "duration": ("duration", "dur", "duration_seconds", "时长", "持续时长", "报警时长"),
    "probability": ("probability", "prob", "p", "sampling_probability", "抽查几率", "抽样概率", "抽中概率", "几率"),
    "verdict": ("verdict", "label", "judgement", "judgment", "result", "判定", "复核结论", "结论", "是否误报"),
}

# 哪些规范列是每张表必需的
REQUIRED_COLUMNS: Dict[str, Tuple[str, ...]] = {
    "shifts": ("shift_id", "start", "end"),
    "running": ("station_id", "start", "end"),
    "conditions": ("station_id", "start", "end", "condition"),
    "alarms": ("alarm_id", "station_id", "start"),  # end 与 duration 至少有一个, 单独校验
    "rounds": ("round_id", "shift_id", "station_id", "scope_start", "scope_end", "probability"),
    "segments": ("segment_id", "round_id", "station_id", "start", "end"),
    "reviews": ("segment_id", "alarm_id", "reviewer_id", "verdict"),
}

TABLE_FILES = ("shifts", "running", "conditions", "alarms", "rounds", "segments", "reviews")

# 建表 DDL (SQLite)。时间统一存 REAL 秒; 概率 REAL; 判定 0/1。
DDL: Dict[str, str] = {
    "shifts": """CREATE TABLE shifts (
        shift_id TEXT PRIMARY KEY, start_s REAL NOT NULL, end_s REAL NOT NULL)""",
    "running": """CREATE TABLE running (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        station_id TEXT NOT NULL, start_s REAL NOT NULL, end_s REAL NOT NULL)""",
    "conditions": """CREATE TABLE conditions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        station_id TEXT NOT NULL, start_s REAL NOT NULL, end_s REAL NOT NULL,
        condition TEXT NOT NULL)""",
    "alarms": """CREATE TABLE alarms (
        rowid_alias INTEGER PRIMARY KEY,
        alarm_id TEXT NOT NULL UNIQUE,
        station_id TEXT NOT NULL,
        start_s REAL NOT NULL, end_s REAL NOT NULL, dur_s REAL NOT NULL,
        condition TEXT)""",
    "rounds": """CREATE TABLE rounds (
        round_id TEXT PRIMARY KEY, shift_id TEXT NOT NULL, station_id TEXT NOT NULL,
        scope_start_s REAL NOT NULL, scope_end_s REAL NOT NULL, p REAL NOT NULL)""",
    "segments": """CREATE TABLE segments (
        segment_id TEXT PRIMARY KEY, round_id TEXT NOT NULL, station_id TEXT NOT NULL,
        start_s REAL NOT NULL, end_s REAL NOT NULL, p_override REAL)""",
    "reviews": """CREATE TABLE reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        segment_id TEXT NOT NULL, alarm_id TEXT NOT NULL,
        reviewer_id TEXT NOT NULL, verdict_num INTEGER NOT NULL)""",
}

INDEXES = [
    "CREATE INDEX idx_running_st ON running(station_id, start_s)",
    "CREATE INDEX idx_cond_st ON conditions(station_id, start_s)",
    "CREATE INDEX idx_alarms_st ON alarms(station_id, start_s)",
    "CREATE INDEX idx_alarms_start ON alarms(start_s)",
    "CREATE INDEX idx_rounds_st ON rounds(station_id, scope_start_s)",
    "CREATE INDEX idx_segments_round ON segments(round_id)",
    "CREATE INDEX idx_segments_st ON segments(station_id, start_s)",
    "CREATE INDEX idx_reviews_alarm ON reviews(alarm_id)",
    "CREATE INDEX idx_reviews_seg ON reviews(segment_id)",
]


class InputError(ValueError):
    """输入文件不符合约定时抛出, 消息面向使用者。"""


def _norm_header(h: str) -> str:
    return (h or "").replace("﻿", "").strip().lower()


def build_header_map(header: Iterable[str], table: str, path: str) -> Dict[str, int]:
    """把表头映射到规范列 -> 列下标; 校验必需列。"""
    norm = [_norm_header(h) for h in header]
    alias_to_canon: Dict[str, str] = {}
    for canon, aliases in COLUMN_ALIASES.items():
        for a in aliases:
            alias_to_canon[_norm_header(a)] = canon
    mapping: Dict[str, int] = {}
    for idx, h in enumerate(norm):
        canon = alias_to_canon.get(h)
        if canon and canon not in mapping:
            mapping[canon] = idx
    missing = [c for c in REQUIRED_COLUMNS[table] if c not in mapping]
    if table == "alarms" and ("end" in mapping or "duration" in mapping):
        missing = [c for c in missing if c != "end"]
    if missing:
        raise InputError(
            f"{path}: 缺少必需列 {missing}; 表头识别到 {norm}。"
            f" 该表可接受的列名见 README「数据格式」。")
    if table == "alarms" and "end" not in mapping and "duration" not in mapping:
        raise InputError(f"{path}: alarms 表必须提供 end 或 duration 列之一")
    return mapping


def normalize_verdict(raw: str, *, where: str) -> int:
    """归一化复核判定。

    统一约定: 返回 1 = 该报警是误报 (false alarm), 0 = 真实报警。
    因此数字串 "1" -> 误报, "0" -> 真报; 文本 false/误报 -> 1, true/真报 -> 0。
    """
    s = str(raw).strip().lower()
    false_alarm_vals = {"false", "f", "1", "1.0", "yes", "y", "是", "误报",
                        "是误报", "误报true", "false_alarm", "fa"}
    true_alarm_vals = {"true", "t", "0", "0.0", "no", "n", "否", "真报",
                       "真实报警", "非误报", "正常", "true_alarm"}
    if s in false_alarm_vals:
        return 1
    if s in true_alarm_vals:
        return 0
    # 中文包含判断兜底
    if "误报" in s and "非" not in s and "不" not in s:
        return 1
    if "真报" in s or "真实" in s or "非误报" in s:
        return 0
    raise InputError(f"{where}: 无法识别判定值 {raw!r} "
                     f"(接受 false/true、误报/真报、1/0, 其中 1=误报)")


def _cell(row: List[str], mapping: Dict[str, int], canon: str) -> str:
    idx = mapping.get(canon)
    if idx is None or idx >= len(row):
        return ""
    return (row[idx] or "").strip()


def _time(row, mapping, canon: str, path: str, lineno: int) -> float:
    raw = _cell(row, mapping, canon)
    if raw == "":
        raise InputError(f"{path}:{lineno} 列 {canon} 时间为空")
    try:
        return parse_time(raw, field=f"{path}:{lineno}:{canon}")
    except Exception as exc:  # noqa: BLE001
        raise InputError(str(exc)) from exc


def _prob(row, mapping, path: str, lineno: int, *, default: Optional[float] = None) -> Optional[float]:
    raw = _cell(row, mapping, "probability")
    if raw == "":
        if default is not None:
            return default
        raise InputError(f"{path}:{lineno} probability 为空")
    try:
        p = float(raw)
    except ValueError as exc:
        raise InputError(f"{path}:{lineno} probability 不是数字: {raw!r}") from exc
    if not (0.0 < p <= 1.0):
        raise InputError(f"{path}:{lineno} 抽查几率必须在 (0,1] 内, 收到 {p}")
    return p


def iter_csv_rows(path: str) -> Iterator[List[str]]:
    """流式逐行读取 CSV (utf-8-sig 兼容带 BOM 的 Excel 导出)。"""
    with open(path, "r", encoding="utf-8-sig", newline="") as fh:
        reader = csv.reader(fh)
        for row in reader:
            yield row


def parse_table_rows(table: str, path: str) -> Iterator[Tuple[int, Dict[str, object]]]:
    """把一张 CSV 解析成规范的、已做类型转换的行字典流。

    时间 -> float 秒; probability -> float; verdict -> 0/1。
    行字典的键为规范列名; 额外做跨列校验 (end/duration、区间顺序)。
    """
    rows = iter_csv_rows(path)
    try:
        header = next(rows)
    except StopIteration as exc:
        raise InputError(f"{path}: 空文件") from exc
    mapping = build_header_map(header, table, path)
    for lineno, row in enumerate(rows, start=2):
        if not row or all(not (c or "").strip() for c in row):
            continue  # 跳过空行
        try:
            yield lineno, _parse_one(table, row, mapping, path, lineno)
        except InputError:
            raise
        except Exception as exc:  # noqa: BLE001
            raise InputError(f"{path}:{lineno} 解析失败: {exc}") from exc


def _parse_one(table: str, row: List[str], mapping: Dict[str, int],
               path: str, lineno: int) -> Dict[str, object]:
    out: Dict[str, object] = {}
    if table == "shifts":
        out["shift_id"] = _cell(row, mapping, "shift_id")
        out["start_s"] = _time(row, mapping, "start", path, lineno)
        out["end_s"] = _time(row, mapping, "end", path, lineno)
        _check_order(out["start_s"], out["end_s"], path, lineno, "shift")
    elif table in ("running", "conditions"):
        out["station_id"] = _cell(row, mapping, "station_id")
        out["start_s"] = _time(row, mapping, "start", path, lineno)
        out["end_s"] = _time(row, mapping, "end", path, lineno)
        _check_order(out["start_s"], out["end_s"], path, lineno, table)
        if table == "conditions":
            out["condition"] = _cell(row, mapping, "condition")
            if not out["condition"]:
                raise InputError(f"{path}:{lineno} condition 工况为空")
    elif table == "alarms":
        out["alarm_id"] = _cell(row, mapping, "alarm_id")
        out["station_id"] = _cell(row, mapping, "station_id")
        out["start_s"] = _time(row, mapping, "start", path, lineno)
        end_raw = _cell(row, mapping, "end")
        dur_raw = _cell(row, mapping, "duration")
        if end_raw:
            out["end_s"] = parse_time(end_raw, field=f"{path}:{lineno}:end")
            out["dur_s"] = max(0.0, out["end_s"] - out["start_s"])
            if out["end_s"] < out["start_s"]:
                raise InputError(f"{path}:{lineno} 报警 end 早于 start")
        else:
            try:
                dur = float(dur_raw)
            except ValueError as exc:
                raise InputError(f"{path}:{lineno} duration 不是数字: {dur_raw!r}") from exc
            if dur < 0:
                raise InputError(f"{path}:{lineno} duration 不能为负")
            out["dur_s"] = dur
            out["end_s"] = out["start_s"] + dur
        cond = _cell(row, mapping, "condition")
        out["condition"] = cond or None
    elif table == "rounds":
        out["round_id"] = _cell(row, mapping, "round_id")
        out["shift_id"] = _cell(row, mapping, "shift_id")
        out["station_id"] = _cell(row, mapping, "station_id")
        out["scope_start_s"] = _time(row, mapping, "scope_start", path, lineno)
        out["scope_end_s"] = _time(row, mapping, "scope_end", path, lineno)
        _check_order(out["scope_start_s"], out["scope_end_s"], path, lineno, "round scope")
        out["p"] = _prob(row, mapping, path, lineno)
    elif table == "segments":
        out["segment_id"] = _cell(row, mapping, "segment_id")
        out["round_id"] = _cell(row, mapping, "round_id")
        out["station_id"] = _cell(row, mapping, "station_id")
        out["start_s"] = _time(row, mapping, "start", path, lineno)
        out["end_s"] = _time(row, mapping, "end", path, lineno)
        _check_order(out["start_s"], out["end_s"], path, lineno, "segment")
        p_raw = _cell(row, mapping, "probability")
        out["p_override"] = _prob(row, mapping, path, lineno, default=None) if p_raw else None
    elif table == "reviews":
        out["segment_id"] = _cell(row, mapping, "segment_id")
        out["alarm_id"] = _cell(row, mapping, "alarm_id")
        out["reviewer_id"] = _cell(row, mapping, "reviewer_id")
        verdict_raw = _cell(row, mapping, "verdict")
        out["verdict_num"] = normalize_verdict(verdict_raw, where=f"{path}:{lineno}")
    for key in ("shift_id", "station_id", "alarm_id", "round_id", "segment_id",
                "reviewer_id"):
        if key in out and out[key] == "":
            raise InputError(f"{path}:{lineno} 列 {key} 不能为空")
    return out


def _check_order(s: float, e: float, path: str, lineno: int, what: str) -> None:
    if e < s:
        raise InputError(f"{path}:{lineno} {what} 结束时间早于开始时间: {s} > {e}")


def rows_from_dicts(table: str, rows: Iterable[Dict[str, object]]
                    ) -> Iterator[Tuple[int, Dict[str, object]]]:
    """把内存中的字典行 (模拟/测试用, 键为规范列名) 走同一套校验/转换。

    字典里时间可以是数字或字符串; 概率/判定也可以是原始值。
    """
    for lineno, raw in enumerate(rows, start=1):
        r = dict(raw)
        out: Dict[str, object] = {}
        if table == "shifts":
            out["shift_id"] = str(r["shift_id"])
            out["start_s"] = parse_time(r["start"], field=f"shifts:{lineno}")
            out["end_s"] = parse_time(r["end"], field=f"shifts:{lineno}")
        elif table in ("running", "conditions"):
            out["station_id"] = str(r["station_id"])
            out["start_s"] = parse_time(r["start"], field=f"{table}:{lineno}")
            out["end_s"] = parse_time(r["end"], field=f"{table}:{lineno}")
            if table == "conditions":
                out["condition"] = str(r["condition"])
        elif table == "alarms":
            out["alarm_id"] = str(r["alarm_id"])
            out["station_id"] = str(r["station_id"])
            out["start_s"] = parse_time(r["start"], field=f"alarms:{lineno}")
            if "end" in r and r["end"] is not None and str(r["end"]) != "":
                out["end_s"] = parse_time(r["end"], field=f"alarms:{lineno}")
                out["dur_s"] = max(0.0, out["end_s"] - out["start_s"])
            else:
                out["dur_s"] = float(r.get("duration", 0.0) or 0.0)
                out["end_s"] = out["start_s"] + out["dur_s"]
            cond = r.get("condition")
            out["condition"] = str(cond) if cond is not None and str(cond) != "" else None
        elif table == "rounds":
            out["round_id"] = str(r["round_id"])
            out["shift_id"] = str(r["shift_id"])
            out["station_id"] = str(r["station_id"])
            out["scope_start_s"] = parse_time(r["scope_start"], field=f"rounds:{lineno}")
            out["scope_end_s"] = parse_time(r["scope_end"], field=f"rounds:{lineno}")
            out["p"] = float(r["probability"])
            if not (0.0 < out["p"] <= 1.0):
                raise InputError(f"rounds:{lineno} probability 越界: {out['p']}")
        elif table == "segments":
            out["segment_id"] = str(r["segment_id"])
            out["round_id"] = str(r["round_id"])
            out["station_id"] = str(r["station_id"])
            out["start_s"] = parse_time(r["start"], field=f"segments:{lineno}")
            out["end_s"] = parse_time(r["end"], field=f"segments:{lineno}")
            p = r.get("probability")
            out["p_override"] = float(p) if p not in (None, "") else None
            if out["p_override"] is not None and not (0.0 < out["p_override"] <= 1.0):
                raise InputError(f"segments:{lineno} probability 越界")
        elif table == "reviews":
            out["segment_id"] = str(r["segment_id"])
            out["alarm_id"] = str(r["alarm_id"])
            out["reviewer_id"] = str(r["reviewer_id"])
            v = r["verdict"]
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                out["verdict_num"] = int(v)
            else:
                out["verdict_num"] = normalize_verdict(str(v), where=f"reviews:{lineno}")
        yield lineno, out


def write_csv(path: str, header: List[str], rows: Iterable[Iterable[object]]) -> None:
    """流式写 CSV (生成器/基准脚本用)。"""
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(header)
        for row in rows:
            w.writerow(row)

"""把 CSV 或内存行装载进 SQLite, 分析引擎只通过 SQL/流式游标取数。

百万级报警不进 Python 对象: 原始表落在临时 SQLite 文件, 页缓存封顶 8MiB,
聚合/连接/排序交给数据库; Python 侧只保留班次/运行/工况/轮次等小表和
逐行流式的复核报警结果。
"""

from __future__ import annotations

import os
import sqlite3
import tempfile
from typing import Dict, Iterable, List, Mapping, Optional, Sequence

from .schema import DDL, INDEXES, TABLE_FILES, InputError, parse_table_rows, rows_from_dicts


def connect_db(path: Optional[str] = None) -> sqlite3.Connection:
    """打开分析库。path=None 用内存库 (测试/模拟); 否则用文件库并限制缓存。"""
    if path is None:
        conn = sqlite3.connect(":memory:")
    else:
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        conn = sqlite3.connect(path)
    conn.execute("PRAGMA journal_mode=MEMORY")
    conn.execute("PRAGMA synchronous=OFF")
    conn.execute("PRAGMA cache_size=-4096")  # 约 4 MiB 页缓存
    # 临时聚合表/排序落临时文件, 不让百万行规模的中间结果常驻 RAM
    conn.execute("PRAGMA temp_store=FILE")
    conn.row_factory = sqlite3.Row
    for table, ddl in DDL.items():
        conn.execute(ddl)
    return conn


def _insert_rows(conn: sqlite3.Connection, table: str, rows: Iterable[Mapping[str, object]],
                  batch: int = 5000) -> int:
    if table == "shifts":
        sql = "INSERT INTO shifts(shift_id,start_s,end_s) VALUES(?,?,?)"
        params = lambda r: (r["shift_id"], r["start_s"], r["end_s"])  # noqa: E731
    elif table == "running":
        sql = "INSERT INTO running(station_id,start_s,end_s) VALUES(?,?,?)"
        params = lambda r: (r["station_id"], r["start_s"], r["end_s"])  # noqa: E731
    elif table == "conditions":
        sql = "INSERT INTO conditions(station_id,start_s,end_s,condition) VALUES(?,?,?,?)"
        params = lambda r: (r["station_id"], r["start_s"], r["end_s"], r["condition"])  # noqa: E731
    elif table == "alarms":
        sql = ("INSERT INTO alarms(alarm_id,station_id,start_s,end_s,dur_s,condition) "
               "VALUES(?,?,?,?,?,?)")
        params = lambda r: (r["alarm_id"], r["station_id"], r["start_s"], r["end_s"],  # noqa: E731
                            r["dur_s"], r.get("condition"))
    elif table == "rounds":
        sql = ("INSERT INTO rounds(round_id,shift_id,station_id,scope_start_s,scope_end_s,p) "
               "VALUES(?,?,?,?,?,?)")
        params = lambda r: (r["round_id"], r["shift_id"], r["station_id"],  # noqa: E731
                            r["scope_start_s"], r["scope_end_s"], r["p"])
    elif table == "segments":
        sql = ("INSERT INTO segments(segment_id,round_id,station_id,start_s,end_s,p_override) "
               "VALUES(?,?,?,?,?,?)")
        params = lambda r: (r["segment_id"], r["round_id"], r["station_id"],  # noqa: E731
                            r["start_s"], r["end_s"], r.get("p_override"))
    elif table == "reviews":
        sql = ("INSERT INTO reviews(segment_id,alarm_id,reviewer_id,verdict_num) "
               "VALUES(?,?,?,?)")
        params = lambda r: (r["segment_id"], r["alarm_id"], r["reviewer_id"], r["verdict_num"])  # noqa: E731
    else:  # pragma: no cover
        raise InputError(f"未知表 {table}")

    n = 0
    buf: List[tuple] = []
    for r in rows:
        buf.append(params(r))
        n += 1
        if len(buf) >= batch:
            conn.executemany(sql, buf)
            buf.clear()
    if buf:
        conn.executemany(sql, buf)
    return n


def load_csv_files(conn: sqlite3.Connection, paths: Mapping[str, str]) -> Dict[str, int]:
    """按表名装载 CSV 文件。paths 的键取 TABLE_FILES 中的名字。"""
    counts: Dict[str, int] = {}
    try:
        for table in TABLE_FILES:
            path = paths.get(table)
            if not path:
                continue
            if not os.path.exists(path):
                raise InputError(f"文件不存在: {path} (表 {table})")
            rows = (r for _, r in parse_table_rows(table, path))
            counts[table] = _insert_rows(conn, table, rows)
        conn.commit()
        for idx in INDEXES:
            conn.execute(idx)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return counts


def load_table_dicts(conn: sqlite3.Connection, tables: Mapping[str, Sequence[Mapping[str, object]]]
                     ) -> Dict[str, int]:
    """装载内存中的字典行 (模拟抽查 / 测试), 走与 CSV 相同的校验转换。"""
    counts: Dict[str, int] = {}
    try:
        for table in TABLE_FILES:
            rows = tables.get(table)
            if not rows:
                continue
            parsed = (r for _, r in rows_from_dicts(table, rows))
            counts[table] = _insert_rows(conn, table, parsed)
        conn.commit()
        for idx in INDEXES:
            conn.execute(idx)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return counts


def make_temp_db_path(prefix: str = "falseaudit_") -> str:
    fd, path = tempfile.mkstemp(prefix=prefix, suffix=".sqlite")
    os.close(fd)
    return path

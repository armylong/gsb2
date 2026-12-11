"""核心分析引擎。

口径一句话: 把每条报警按其所在时间原子 (班次 × 工位运行 × 工况) 分配时长,
用「该报警至少被一轮抽查覆盖」的概率 q 做 Horvitz–Thompson 加权,
每个报警在总和里只出现一次 —— 跨轮/双人看到同一段时间不会累计两份生产时间。

方差用抽样段 (簇) 的 Horvitz–Thompson 簇方差估计:
    V = Σ_段 i (1 - π_i) · C_i²,
其中 C_i 是归到该段的加权贡献; 95% 区间取正态近似。
1000 次已知真值模拟的覆盖率见 falseaudit.mc / report/VALIDATION.md。
"""

from __future__ import annotations

import csv
import heapq
import json
import math
import os
import sqlite3
from collections import defaultdict
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from . import __version__
from .intervals import (
    ALL_SHIFT,
    UNSPECIFIED_COND,
    ConditionIndex,
    ShiftIndex,
    allocate_alarm,
    build_denominators,
    cp_zero_upper,
    merge_intervals,
    wilson_interval,
)
from .ingest import connect_db, load_csv_files, load_table_dicts, make_temp_db_path
from .schema import InputError
from .timeutil import format_time, z_value


class AnalyzeError(Exception):
    """分析无法继续 (输入引用不完整等)。"""


# ---------------------------------------------------------------------------
# 覆盖概率扫描
# ---------------------------------------------------------------------------

class _CoverageSweep:
    """按报警时间顺序扫描某工位的覆盖通道 (轮次范围或段范围)。

    通道按起点排序; 用堆维护当前时刻仍覆盖的通道 (按结束时间过期)。
    q = 1 - Π(1-p) 直接由当前活跃通道重算; 活跃通道数通常只有 1-3,
    避免增量乘除在 p=1 通道过期时的数值漂移。
    """

    def __init__(self, channels: Sequence[Mapping[str, float]]):
        self.chs = sorted(channels, key=lambda c: c["s"])
        self.ptr = 0
        self.heap: List[Tuple[float, float]] = []  # (end, p)

    def q(self, t: float) -> float:
        while self.ptr < len(self.chs) and self.chs[self.ptr]["s"] <= t:
            ch = self.chs[self.ptr]
            self.ptr += 1
            heapq.heappush(self.heap, (ch["e"], ch["p"]))
        while self.heap and self.heap[0][0] <= t:
            heapq.heappop(self.heap)
        noncover = 1.0
        for _end, p in self.heap:
            noncover *= (1.0 - p)
        q = 1.0 - noncover
        return min(1.0, max(0.0, q))


# ---------------------------------------------------------------------------
# 入口
# ---------------------------------------------------------------------------

def analyze_files(paths: Mapping[str, str], outdir: Optional[str] = None,
                  confidence: float = 0.95) -> Dict[str, Any]:
    """从 CSV 文件分析。paths 的键为表名 (shifts/running/conditions/alarms/
    rounds/segments/reviews), 值为路径; 不存在的表可省略。"""
    if outdir:
        os.makedirs(outdir, exist_ok=True)
    db_path = make_temp_db_path()
    conn = connect_db(db_path)
    try:
        counts = load_csv_files(conn, dict(paths))
        report = run_analysis(conn, confidence=confidence, outdir=outdir)
        report["meta"]["input_counts"] = counts
        return report
    finally:
        conn.close()
        try:
            os.unlink(db_path)
        except OSError:
            pass


def analyze_tables(tables: Mapping[str, Sequence[Mapping[str, Any]]],
                   outdir: Optional[str] = None,
                   confidence: float = 0.95) -> Dict[str, Any]:
    """从内存字典行分析 (模拟抽查与测试用), 走与 CSV 完全相同的装载/引擎。"""
    if outdir:
        os.makedirs(outdir, exist_ok=True)
    conn = connect_db(None)
    try:
        counts = load_table_dicts(conn, tables)
        report = run_analysis(conn, confidence=confidence, outdir=outdir)
        report["meta"]["input_counts"] = counts
        return report
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# 主分析
# ---------------------------------------------------------------------------

def run_analysis(conn: sqlite3.Connection, *, confidence: float = 0.95,
                 outdir: Optional[str] = None) -> Dict[str, Any]:
    warnings: List[str] = []
    z = z_value(confidence)
    files_written: Dict[str, str] = {}

    def qci(est: float, var: float, denom: float) -> Optional[Dict[str, float]]:
        if denom is None or denom <= 0 or not math.isfinite(denom):
            return None
        se = math.sqrt(max(0.0, var)) / denom
        point = est / denom
        lo = max(0.0, point - z * se)
        hi = min(1.0, point + z * se)
        return {"estimate": point, "se": se, "low": lo, "high": hi, "z": z,
                "method": "HT cluster variance (Poisson segment sampling), normal approx"}

    # ---- 基本计数 -------------------------------------------------------
    def table_count(name: str) -> int:
        try:
            return int(conn.execute(f"SELECT COUNT(*) FROM {name}").fetchone()[0])
        except sqlite3.Error:
            return 0

    n_alarms = table_count("alarms")
    n_segments = table_count("segments")
    n_rounds = table_count("rounds")
    n_reviews_raw = table_count("reviews")

    # ---- 班次索引 (无 shifts 表时用全数据范围造一个 ALL 班) --------------
    shift_rows = [dict(r) for r in conn.execute(
        "SELECT shift_id, start_s, end_s FROM shifts ORDER BY start_s")]
    if not shift_rows:
        lo, hi = math.inf, -math.inf
        for tbl, col in (("running", "start_s"), ("running", "end_s"),
                         ("alarms", "start_s"), ("alarms", "end_s"),
                         ("rounds", "scope_start_s"), ("rounds", "scope_end_s"),
                         ("segments", "start_s"), ("segments", "end_s")):
            try:
                mn, mx = conn.execute(f"SELECT MIN({col}), MAX({col}) FROM {tbl}").fetchone()
            except sqlite3.Error:
                continue
            if mn is not None:
                lo = min(lo, float(mn)); hi = max(hi, float(mx))
        if not math.isfinite(lo):
            lo, hi = 0.0, 86400.0
        shift_rows = [{"shift_id": ALL_SHIFT, "start_s": lo, "end_s": hi}]
        warnings.append("未提供 shifts.csv, 全部时间按单个班次 ALL 汇总")
    shift_index = ShiftIndex([(r["shift_id"], float(r["start_s"]), float(r["end_s"]))
                              for r in shift_rows])
    shift_meta = {r["shift_id"]: (float(r["start_s"]), float(r["end_s"])) for r in shift_rows}

    # ---- 运行时段 / 工况索引 / 分母 -------------------------------------
    running_rows = [(r["station_id"], float(r["start_s"]), float(r["end_s"]))
                    for r in conn.execute(
                        "SELECT station_id, start_s, end_s FROM running")]
    run_union: Dict[str, List[Tuple[float, float]]] = {}
    for st, s, e in running_rows:
        run_union.setdefault(st, []).append((s, e))
    run_union = {st: merge_intervals(ivs) for st, ivs in run_union.items()}

    cond_rows_all = [(r["station_id"], float(r["start_s"]), float(r["end_s"]), r["condition"])
                     for r in conn.execute(
                         "SELECT station_id, start_s, end_s, condition FROM conditions")]
    cond_by_st: Dict[str, List[Tuple[float, float, str]]] = defaultdict(list)
    for st, s, e, c in cond_rows_all:
        cond_by_st[st].append((s, e, c))
    cond_index = {st: ConditionIndex(rows, st) for st, rows in cond_by_st.items()}

    denom_cell, denom_shift, denom_line, denom_station = build_denominators(
        shift_index, running_rows, cond_index)

    # ---- 轮次/段/覆盖通道与段簇概率 --------------------------------------
    rounds = [dict(r) for r in conn.execute("SELECT * FROM rounds")]
    round_by_id = {r["round_id"]: r for r in rounds}
    seg_rows = [dict(r) for r in conn.execute("SELECT * FROM segments")]
    seg_pi: Dict[str, float] = {}
    for s in seg_rows:
        if s["p_override"] is not None:
            seg_pi[s["segment_id"]] = float(s["p_override"])
        elif rounds:
            rid = s["round_id"]
            if rid not in round_by_id:
                raise AnalyzeError(
                    f"segments.csv 的段 {s['segment_id']} 引用了不存在的 round_id={rid}; "
                    f"请先在 rounds.csv 定义该轮次, 或在 segments 行内给出 probability")
            seg_pi[s["segment_id"]] = float(round_by_id[rid]["p"])
        else:
            raise AnalyzeError(
                "没有 rounds.csv 时, segments.csv 每行必须给出 probability (抽查几率)")

    channels_by_st: Dict[str, List[Dict[str, float]]] = defaultdict(list)
    if rounds:
        for r in rounds:
            channels_by_st[r["station_id"]].append(
                {"s": float(r["scope_start_s"]), "e": float(r["scope_end_s"]),
                 "p": float(r["p"]), "cid": r["round_id"]})
    else:
        for s in seg_rows:
            channels_by_st[s["station_id"]].append(
                {"s": float(s["start_s"]), "e": float(s["end_s"]),
                 "p": seg_pi[s["segment_id"]], "cid": s["segment_id"]})
    for st in channels_by_st:
        channels_by_st[st].sort(key=lambda c: c["s"])

    # 设计覆盖到的 (班次, 工位): 用范围中点落到班次, 对标签不一致也稳健
    design_set: set = set()
    for st, chs in channels_by_st.items():
        for ch in chs:
            sh = shift_index.shift_at((ch["s"] + ch["e"]) / 2.0)
            design_set.add((sh, st))

    # ---- 引用完整性 ------------------------------------------------------
    orphan_alarm = conn.execute(
        "SELECT COUNT(*) FROM reviews r LEFT JOIN alarms a ON a.alarm_id=r.alarm_id "
        "WHERE a.alarm_id IS NULL").fetchone()[0]
    if orphan_alarm:
        examples = [r[0] for r in conn.execute(
            "SELECT DISTINCT r.alarm_id FROM reviews r LEFT JOIN alarms a "
            "ON a.alarm_id=r.alarm_id WHERE a.alarm_id IS NULL LIMIT 5")]
        raise AnalyzeError(f"reviews.csv 有 {orphan_alarm} 行引用了 alarms.csv 中不存在的 "
                           f"alarm_id, 例如 {examples}")
    orphan_seg = conn.execute(
        "SELECT COUNT(*) FROM reviews r LEFT JOIN segments g ON g.segment_id=r.segment_id "
        "WHERE g.segment_id IS NULL").fetchone()[0]
    if orphan_seg:
        examples = [r[0] for r in conn.execute(
            "SELECT DISTINCT r.segment_id FROM reviews r LEFT JOIN segments g "
            "ON g.segment_id=r.segment_id WHERE g.segment_id IS NULL LIMIT 5")]
        raise AnalyzeError(f"reviews.csv 有 {orphan_seg} 行引用了 segments.csv 中不存在的 "
                           f"segment_id, 例如 {examples}")

    # ---- 复核判定按 (报警, 复核员) 去重后聚合 -----------------------------
    conn.execute("DROP TABLE IF EXISTS temp.rv_reviewer")
    conn.execute(
        "CREATE TEMP TABLE rv_reviewer AS "
        "SELECT alarm_id, reviewer_id, MAX(verdict_num) AS v, COUNT(*) AS dup_rows "
        "FROM reviews GROUP BY alarm_id, reviewer_id")
    dup_review_rows = int(conn.execute(
        "SELECT COALESCE(SUM(dup_rows-1),0) FROM rv_reviewer").fetchone()[0])
    if dup_review_rows:
        warnings.append(f"同一复核员对同一报警的重复判定已去重 {dup_review_rows} 行")

    conn.execute("DROP TABLE IF EXISTS temp.alarm_review")
    conn.execute(
        "CREATE TEMP TABLE alarm_review AS "
        "SELECT a.alarm_id AS alarm_id, a.station_id AS station_id, "
        "a.start_s AS start_s, a.end_s AS end_s, a.dur_s AS dur_s, "
        "a.condition AS alarm_cond, "
        "agg.nrev AS nrev, agg.vsum AS vsum, agg.minv AS minv, agg.maxv AS maxv, "
        "own.owner_seg AS owner_seg "
        "FROM alarms a "
        "JOIN (SELECT alarm_id, COUNT(*) AS nrev, SUM(v) AS vsum, "
        "             MIN(v) AS minv, MAX(v) AS maxv "
        "      FROM rv_reviewer GROUP BY alarm_id) agg ON agg.alarm_id=a.alarm_id "
        "LEFT JOIN (SELECT alarm_id, MIN(segment_id) AS owner_seg "
        "           FROM reviews GROUP BY alarm_id) own ON own.alarm_id=a.alarm_id")
    conn.execute("CREATE INDEX idx_ar_alarm ON alarm_review(alarm_id)")
    n_reviewed_alarms = int(conn.execute("SELECT COUNT(*) FROM alarm_review").fetchone()[0])
    n_reviewers = int(conn.execute("SELECT COUNT(DISTINCT reviewer_id) FROM reviews").fetchone()[0])

    # ---- 争议明细流式写出 -------------------------------------------------
    disputes_path = os.path.join(outdir, "disputes.csv") if outdir else None
    disputes_fh = open(disputes_path, "w", encoding="utf-8", newline="") if disputes_path else None
    disputes_writer = None
    if disputes_fh:
        disputes_writer = csv.writer(disputes_fh)
        disputes_writer.writerow(["dispute_id", "alarm_id", "station_id", "start_time",
                                   "end_time", "duration_seconds", "n_reviewers",
                                   "verdicts", "segments", "disputed_seconds"])
    dispute_count = 0
    dispute_seconds = 0.0
    dispute_by_shift: Dict[str, float] = defaultdict(float)
    try:
        verdict_map: Dict[str, List[Tuple[str, int]]] = defaultdict(list)
        for rv in conn.execute(
                "SELECT alarm_id, reviewer_id, v FROM rv_reviewer "
                "WHERE alarm_id IN (SELECT alarm_id FROM alarm_review WHERE minv<>maxv) "
                "ORDER BY alarm_id, reviewer_id"):
            verdict_map[rv["alarm_id"]].append((rv["reviewer_id"], int(rv["v"])))
        seg_map: Dict[str, List[str]] = defaultdict(list)
        for sr in conn.execute(
                "SELECT DISTINCT alarm_id, segment_id FROM reviews "
                "WHERE alarm_id IN (SELECT alarm_id FROM alarm_review WHERE minv<>maxv) "
                "ORDER BY alarm_id, segment_id"):
            seg_map[sr["alarm_id"]].append(sr["segment_id"])

        dcur = conn.execute(
            "SELECT alarm_id, station_id, start_s, end_s, dur_s, nrev "
            "FROM alarm_review WHERE minv<>maxv ORDER BY station_id, start_s, alarm_id")
        did = 0
        while True:
            batch = dcur.fetchmany(5000)
            if not batch:
                break
            for d in batch:
                did += 1
                dispute_count += 1
                dur = float(d["dur_s"])
                dispute_seconds += dur
                dispute_by_shift[shift_index.shift_at(float(d["start_s"]))] += dur
                vlist = ";".join(f"{rv}:{'false' if v == 1 else 'true'}"
                                 for rv, v in verdict_map.get(d["alarm_id"], []))
                if disputes_writer:
                    disputes_writer.writerow([
                        f"D{did:06d}", d["alarm_id"], d["station_id"],
                        format_time(float(d["start_s"])), format_time(float(d["end_s"])),
                        round(dur, 6), int(d["nrev"]), vlist,
                        ";".join(seg_map.get(d["alarm_id"], [])), round(dur, 6)])
        if disputes_fh:
            disputes_fh.flush()
            files_written["disputes_csv"] = disputes_path
    finally:
        if disputes_fh:
            disputes_fh.close()

    # ---- 累计器 ----------------------------------------------------------
    # 单元格键 (shift, station, condition)
    census_dur: Dict[Tuple[str, str, str], float] = defaultdict(float)
    census_n: Dict[Tuple[str, str, str], int] = defaultdict(int)
    num_dur: Dict[Tuple[str, str, str], float] = defaultdict(float)
    num_cnt: Dict[Tuple[str, str, str], float] = defaultdict(float)
    rev_pieces: Dict[Tuple[str, str, str], int] = defaultdict(int)
    rev_home_n: Dict[Tuple[str, str, str], int] = defaultdict(int)
    rev_home_k: Dict[Tuple[str, str, str], float] = defaultdict(float)
    rev_clusters_cell: Dict[Tuple[str, str, str], set] = defaultdict(set)
    # 段簇 -> 各层贡献 (用于簇 HT 方差)
    cluster_dur_cell: Dict[str, Dict[Tuple[str, str, str], float]] = defaultdict(lambda: defaultdict(float))
    cluster_cnt_cell: Dict[str, Dict[Tuple[str, str, str], float]] = defaultdict(lambda: defaultdict(float))
    cluster_dur_shift: Dict[str, Dict[str, float]] = defaultdict(lambda: defaultdict(float))
    cluster_cnt_shift: Dict[str, Dict[str, float]] = defaultdict(lambda: defaultdict(float))
    cluster_dur_cond: Dict[str, Dict[str, float]] = defaultdict(lambda: defaultdict(float))
    cluster_dur_total: Dict[str, float] = defaultdict(float)
    cluster_cnt_total: Dict[str, float] = defaultdict(float)
    owner_alarms: Dict[str, int] = defaultdict(int)
    rev_soft_k_total = 0.0

    audit_path = os.path.join(outdir, "audit_alarm_weights.csv") if outdir else None
    audit_fh = open(audit_path, "w", encoding="utf-8", newline="") if audit_path else None
    audit_writer = None
    if audit_fh:
        audit_writer = csv.writer(audit_fh)
        audit_writer.writerow(["alarm_id", "station_id", "start_time", "end_time",
                               "duration_seconds", "n_reviewers", "false_votes",
                               "soft_false_label", "coverage_q", "weight_1_over_q",
                               "allocated_running_seconds", "false_duration_hat_seconds",
                               "owner_segment", "disputed"])
    outside_running_seconds = 0.0
    outside_running_alarms = 0
    try:
        # ---- 全量报警普查: 分母口径的报警时长/条数 (流式 100 万行) --------
        acur = conn.execute(
            "SELECT alarm_id, station_id, start_s, end_s, dur_s FROM alarms "
            "ORDER BY station_id, start_s, alarm_id")
        while True:
            batch = acur.fetchmany(5000)
            if not batch:
                break
            for a in batch:
                iv = (float(a["start_s"]), float(a["end_s"]))
                pieces = allocate_alarm(iv, a["station_id"], shift_index,
                                        run_union.get(a["station_id"], []), cond_index)
                if not pieces:
                    outside_running_alarms += 1
                    outside_running_seconds += float(a["dur_s"])
                    continue
                home_key = None
                for sh, st, cond, length, _seg in pieces:
                    key = (sh, st, cond)
                    census_dur[key] += length
                    if home_key is None and _seg[0] <= float(a["start_s"]) < _seg[1]:
                        home_key = key
                if home_key is None:
                    # 起点被裁掉时退化为第一片
                    sh, st, cond, _l, _ = pieces[0]
                    home_key = (sh, st, cond)
                census_n[home_key] += 1

        # ---- 复核报警: 加权估计 ------------------------------------------
        rcur = conn.execute(
            "SELECT alarm_id, station_id, start_s, end_s, dur_s, nrev, vsum, "
            "minv, maxv, owner_seg FROM alarm_review "
            "ORDER BY station_id, start_s, alarm_id")
        cur_st = None
        qsweep: Optional[_CoverageSweep] = None
        while True:
            batch = rcur.fetchmany(5000)
            if not batch:
                break
            for a in batch:
                st = a["station_id"]
                if st != cur_st:
                    cur_st = st
                    qsweep = _CoverageSweep(channels_by_st.get(st, []))
                t0 = float(a["start_s"])
                q = qsweep.q(t0) if qsweep else 0.0
                if q <= 0.0:
                    # 有效数据里复核报警必然落在某通道; 出现说明引用/范围不一致
                    warnings.append(
                        f"报警 {a['alarm_id']} (工位 {st}) 没有任何抽查范围覆盖, 权重无法计算, 已跳过")
                    continue
                nrev = int(a["nrev"]); vsum = int(a["vsum"])
                m = vsum / nrev if nrev else 0.0
                rev_soft_k_total += m
                disputed = int(a["minv"]) != int(a["maxv"])
                owner = a["owner_seg"] or ""
                owner_alarms[owner] += 1

                iv = (float(a["start_s"]), float(a["end_s"]))
                pieces = allocate_alarm(iv, st, shift_index,
                                         run_union.get(st, []), cond_index)
                if not pieces:
                    outside_running_alarms += 1
                    outside_running_seconds += float(a["dur_s"])
                    continue
                total_len = sum(p[3] for p in pieces)
                contrib_total = m * total_len / q
                cluster_dur_total[owner] += contrib_total
                cluster_cnt_total[owner] += m / q

                home_key = None
                for sh, _st, cond, length, seg in pieces:
                    key = (sh, _st, cond)
                    ct = m * length / q
                    num_dur[key] += ct
                    rev_pieces[key] += 1
                    cluster_dur_cell[owner][key] += ct
                    cluster_dur_shift[owner][sh] += ct
                    cluster_dur_cond[owner][cond] += ct
                    if seg[0] <= t0 < seg[1] and home_key is None:
                        home_key = key
                if home_key is None:
                    sh, _st, cond, _l, _ = pieces[0]
                    home_key = (sh, _st, cond)
                num_cnt[home_key] += m / q
                rev_home_n[home_key] += 1
                rev_home_k[home_key] += m
                cluster_cnt_cell[owner][home_key] += m / q
                cluster_cnt_shift[owner][home_key[0]] += m / q

                if audit_writer:
                    audit_writer.writerow([
                        a["alarm_id"], st, format_time(t0), format_time(float(a["end_s"])),
                        round(float(a["dur_s"]), 6), nrev, vsum, round(m, 6),
                        round(q, 9), round(1.0 / q, 6), round(total_len, 6),
                        round(contrib_total, 6), owner, 1 if disputed else 0])
        if audit_fh:
            audit_fh.flush()
            files_written["audit_csv"] = audit_path
    finally:
        if audit_fh:
            audit_fh.close()

    if outside_running_alarms:
        warnings.append(
            f"{outside_running_alarms} 条报警有 {outside_running_seconds:.0f} 秒落在运行时段之外, "
            f"已按运行时段裁剪 (不计入生产时间口径)")

    # ---- 簇方差 (段簇 HT) ------------------------------------------------
    def cluster_variance(contrib_by_owner: Mapping[str, float]) -> float:
        v = 0.0
        for owner, c in contrib_by_owner.items():
            pi = seg_pi.get(owner)
            if pi is None:
                # owner 可能是空串 (理论上不会); 退化为 q=1 权重
                pi = 1.0
            v += (1.0 - pi) * c * c
        return v

    v_line_dur = cluster_variance(cluster_dur_total)
    v_line_cnt = cluster_variance(cluster_cnt_total)

    v_shift_dur: Dict[str, float] = {}
    v_shift_cnt: Dict[str, float] = {}
    for sh in denom_shift:
        cd = {o: d.get(sh, 0.0) for o, d in cluster_dur_shift.items()}
        cc = {o: d.get(sh, 0.0) for o, d in cluster_cnt_shift.items()}
        v_shift_dur[sh] = cluster_variance(cd)
        v_shift_cnt[sh] = cluster_variance(cc)

    v_cell_dur: Dict[Tuple[str, str, str], float] = {}
    v_cell_cnt: Dict[Tuple[str, str, str], float] = {}
    all_cell_keys = set(denom_cell) | set(num_dur) | set(census_dur)
    for key in all_cell_keys:
        v_cell_dur[key] = cluster_variance(
            {o: d.get(key, 0.0) for o, d in cluster_dur_cell.items()})
        v_cell_cnt[key] = cluster_variance(
            {o: d.get(key, 0.0) for o, d in cluster_cnt_cell.items()})

    v_cond_dur: Dict[str, float] = {}
    for cond in {k[2] for k in all_cell_keys}:
        v_cond_dur[cond] = cluster_variance(
            {o: d.get(cond, 0.0) for o, d in cluster_dur_cond.items()})

    # ---- 汇总行 ----------------------------------------------------------
    f_dur_line = sum(num_dur.values())
    f_cnt_line = sum(num_cnt.values())
    n_alarm_census = sum(census_n.values()) or n_alarms
    a_dur_census = sum(census_dur.values())

    # 设计未覆盖单元格的普查报警量 (识别界)
    uncovered_cells = [k for k in all_cell_keys if (k[0], k[1]) not in design_set]
    uncovered_prod = sum(denom_cell.get(k, 0.0) for k in uncovered_cells)
    uncovered_alarm_dur = sum(census_dur.get(k, 0.0) for k in uncovered_cells)
    uncovered_alarm_n = sum(census_n.get(k, 0) for k in uncovered_cells)
    design_cov_prod = denom_line - uncovered_prod

    # 没有任何复核证据时, 设计估计没有抽样区间可言, 不能输出退化的 [0,0]
    if n_reviewed_alarms == 0:
        line_rate_t = None
        line_rate_c = None
        line_ci_time = None
        line_ci_cnt = None
    else:
        line_rate_t = (f_dur_line / denom_line) if denom_line > 0 else None
        line_rate_c = (f_cnt_line / n_alarm_census) if n_alarm_census > 0 else None
        line_ci_time = qci(f_dur_line, v_line_dur, denom_line)
        line_ci_cnt = qci(f_cnt_line, v_line_cnt, float(n_alarm_census))
    line_wilson = (wilson_interval(rev_soft_k_total, n_reviewed_alarms, confidence)
                   if n_reviewed_alarms > 0 else None)

    line = {
        "production_seconds": round(denom_line, 6),
        "design_covered_production_seconds": round(design_cov_prod, 6),
        "design_coverage_fraction": round(design_cov_prod / denom_line, 6) if denom_line else None,
        "alarm_count_census": n_alarm_census,
        "alarm_duration_census_seconds": round(a_dur_census, 6),
        "false_duration_hat_seconds": round(f_dur_line, 6),
        "false_count_hat": round(f_cnt_line, 6),
        "false_time_rate": line_rate_t,
        "alarm_false_rate": line_rate_c,
        "false_alarms_per_hour": (f_cnt_line / (denom_line / 3600.0)) if denom_line > 0 else None,
        "false_time_rate_ci95": line_ci_time,
        "alarm_false_rate_ci95": line_ci_cnt,
        "review_wilson95_alarm": [line_wilson[0], line_wilson[1]] if line_wilson else None,
        "identification_bounds": {
            "false_time_rate_lower": (f_dur_line / denom_line) if denom_line > 0 else None,
            "false_time_rate_upper": ((f_dur_line + uncovered_alarm_dur) / denom_line)
                                     if denom_line > 0 else None,
            "uncovered_production_seconds": round(uncovered_prod, 6),
            "uncovered_alarm_count": uncovered_alarm_n,
            "uncovered_alarm_seconds": round(uncovered_alarm_dur, 6),
            "note": "下界把未纳入抽查设计的工况视为零误报; 上界把这些工况的全部报警时长视为误报",
        },
        "dispute_alarm_count": dispute_count,
        "dispute_seconds": round(dispute_seconds, 6),
        "reviewed_alarm_count": n_reviewed_alarms,
        "reviewer_count": n_reviewers,
        "segment_count": n_segments,
        "round_count": n_rounds,
    }

    # ---- 班次行 ----------------------------------------------------------
    shifts_out: List[Dict[str, Any]] = []
    for sid, (ss, ee) in shift_meta.items():
        t_prod = denom_shift.get(sid, 0.0)
        keys_h = [k for k in all_cell_keys if k[0] == sid]
        fd = sum(num_dur.get(k, 0.0) for k in keys_h)
        fc = sum(num_cnt.get(k, 0.0) for k in keys_h)
        nc = sum(census_n.get(k, 0) for k in keys_h)
        ad = sum(census_dur.get(k, 0.0) for k in keys_h)
        ci_t = qci(fd, v_shift_dur.get(sid, 0.0), t_prod)
        ci_c = qci(fc, v_shift_cnt.get(sid, 0.0), float(nc))
        gap_cells = [k for k in keys_h if (k[0], k[1]) not in design_set]
        status = "ok"
        if gap_cells:
            status = "partial_unsampled"
        shifts_out.append({
            "shift_id": sid,
            "start_seconds": ss if math.isfinite(ss) else None,
            "end_seconds": ee if math.isfinite(ee) else None,
            "start_iso": format_time(ss) if math.isfinite(ss) else None,
            "end_iso": format_time(ee) if math.isfinite(ee) else None,
            "production_seconds": round(t_prod, 6),
            "alarm_count_census": nc,
            "alarm_duration_census_seconds": round(ad, 6),
            "false_duration_hat_seconds": round(fd, 6),
            "false_count_hat": round(fc, 6),
            "false_time_rate": (fd / t_prod) if t_prod > 0 else None,
            "alarm_false_rate": (fc / nc) if nc > 0 else None,
            "false_time_rate_ci95": ci_t,
            "alarm_false_rate_ci95": ci_c,
            "dispute_count": sum(1 for _ in []),  # 占位, 下面按争议明细回填
            "dispute_seconds": round(dispute_by_shift.get(sid, 0.0), 6),
            "unsampled_cells": len(gap_cells),
            "status": status,
        })
    # 争议条数按班次回填 (dispute_by_shift 只累计了秒数; 用查询计数)
    disp_shift_counts: Dict[str, int] = defaultdict(int)
    for dr in conn.execute(
            "SELECT ar.start_s AS s FROM alarm_review ar WHERE ar.minv<>ar.maxv"):
        disp_shift_counts[shift_index.shift_at(float(dr["s"]))] += 1
    for row in shifts_out:
        row["dispute_count"] = disp_shift_counts.get(row["shift_id"], 0)

    # ---- 工况单元格行 (strata.csv + condition_cells) ---------------------
    cell_rows: List[Dict[str, Any]] = []
    gap_rows: List[Dict[str, Any]] = []
    strata_path = os.path.join(outdir, "strata.csv") if outdir else None
    strata_fh = open(strata_path, "w", encoding="utf-8", newline="") if strata_path else None
    swriter = csv.writer(strata_fh) if strata_fh else None
    if swriter:
        swriter.writerow(["shift_id", "station_id", "condition", "status",
                          "production_seconds", "alarm_count_census",
                          "alarm_duration_census_seconds",
                          "false_duration_hat_seconds", "false_count_hat",
                          "false_time_rate", "false_time_ci_low", "false_time_ci_high",
                          "alarm_false_rate", "alarm_ci_low", "alarm_ci_high",
                          "reviewed_pieces", "reviewed_alarms_home",
                          "review_wilson_low", "review_wilson_high",
                          "identification_rate_high"])
    try:
        for key in sorted(all_cell_keys):
            sh, st, cond = key
            t_prod = denom_cell.get(key, 0.0)
            nc = census_n.get(key, 0)
            ad = census_dur.get(key, 0.0)
            fd = num_dur.get(key, 0.0)
            fc = num_cnt.get(key, 0.0)
            rp = rev_pieces.get(key, 0)
            rhn = rev_home_n.get(key, 0)
            rhk = rev_home_k.get(key, 0.0)
            owners_here = {o for o, d in cluster_dur_cell.items() if key in d}
            in_design = (sh, st) in design_set
            wlo, whi = wilson_interval(rhk, rhn, confidence) if rhn > 0 else (None, None)
            if not in_design:
                status = "unsampled"
                rate_t = None; rate_c = None; ci_t = None; ci_c = None
                id_high = (ad / t_prod) if t_prod > 0 else None
                reason = "该(班次,工位)没有任何抽查轮次范围覆盖, 设计上不可估计"
                gap_rows.append({
                    "shift_id": sh, "station_id": st, "condition": cond,
                    "production_seconds": round(t_prod, 6),
                    "alarm_count": nc, "alarm_seconds": round(ad, 6),
                    "reason": reason})
            elif rp == 0 and rhn == 0:
                status = "not_observed"
                rate_t = 0.0; rate_c = 0.0
                ci_t = None; ci_c = None
                id_high = (ad / t_prod) if t_prod > 0 else None
                reason = "轮次范围覆盖但本轮抽到的段没有落在该工况时间内"
                gap_rows.append({
                    "shift_id": sh, "station_id": st, "condition": cond,
                    "production_seconds": round(t_prod, 6),
                    "alarm_count": nc, "alarm_seconds": round(ad, 6),
                    "reason": reason})
            else:
                if fd == 0.0 and fc == 0.0:
                    status = "zero_false_evidence"
                elif rhn < 10 or len(owners_here) < 3:
                    status = "sparse_estimated"
                else:
                    status = "estimated"
                rate_t = (fd / t_prod) if t_prod > 0 else None
                rate_c = (fc / nc) if nc > 0 else None
                ci_t = qci(fd, v_cell_dur.get(key, 0.0), t_prod)
                ci_c = qci(fc, v_cell_cnt.get(key, 0.0), float(nc))
                id_high = None
            row = {
                "shift_id": sh, "station_id": st, "condition": cond, "status": status,
                "sparse": status in ("sparse_estimated", "zero_false_evidence",
                                    "not_observed", "unsampled"),
                "production_seconds": round(t_prod, 6),
                "alarm_count_census": nc,
                "alarm_duration_census_seconds": round(ad, 6),
                "false_duration_hat_seconds": round(fd, 6),
                "false_count_hat": round(fc, 6),
                "false_time_rate": rate_t,
                "alarm_false_rate": rate_c,
                "false_time_rate_ci95": ci_t,
                "alarm_false_rate_ci95": ci_c,
                "reviewed_pieces": rp,
                "reviewed_alarms_home": rhn,
                "reviewed_clusters": len(owners_here),
                "review_wilson95": [wlo, whi] if wlo is not None else None,
                "zero_event_cp_upper_alarm_rate": cp_zero_upper(rhn, confidence)
                                                    if rhn > 0 and fc == 0 else None,
                "identification_rate_high": id_high,
            }
            cell_rows.append(row)
            if swriter:
                swriter.writerow([
                    sh, st, cond, status, round(t_prod, 6), nc, round(ad, 6),
                    round(fd, 6), round(fc, 6),
                    _fmt(rate_t), _fmt(ci_t["low"] if ci_t else None),
                    _fmt(ci_t["high"] if ci_t else None),
                    _fmt(rate_c), _fmt(ci_c["low"] if ci_c else None),
                    _fmt(ci_c["high"] if ci_c else None),
                    rp, rhn, _fmt(wlo), _fmt(whi), _fmt(id_high)])
    finally:
        if strata_fh:
            strata_fh.close()
            files_written["strata_csv"] = strata_path

    # ---- 按工况名全线汇总 -----------------------------------------------
    cond_names = sorted({k[2] for k in all_cell_keys})
    conditions_out: List[Dict[str, Any]] = []
    for cond in cond_names:
        keys_c = [k for k in all_cell_keys if k[2] == cond]
        t_prod = sum(denom_cell.get(k, 0.0) for k in keys_c)
        nc = sum(census_n.get(k, 0) for k in keys_c)
        ad = sum(census_dur.get(k, 0.0) for k in keys_c)
        fd = sum(num_dur.get(k, 0.0) for k in keys_c)
        fc = sum(num_cnt.get(k, 0.0) for k in keys_c)
        rhn = sum(rev_home_n.get(k, 0) for k in keys_c)
        rhk = sum(rev_home_k.get(k, 0.0) for k in keys_c)
        statuses = {next(r["status"] for r in cell_rows if (r["shift_id"], r["station_id"],
                    r["condition"]) == k) for k in keys_c}
        if statuses <= {"unsampled"}:
            status = "unsampled"
        elif "unsampled" in statuses or "not_observed" in statuses:
            status = "partial_coverage"
        elif "zero_false_evidence" in statuses:
            status = "zero_false_evidence"
        elif "sparse_estimated" in statuses:
            status = "sparse_estimated"
        else:
            status = "estimated"
        wlo, whi = wilson_interval(rhk, rhn, confidence) if rhn > 0 else (None, None)
        conditions_out.append({
            "condition": cond,
            "status": status,
            "production_seconds": round(t_prod, 6),
            "alarm_count_census": nc,
            "alarm_duration_census_seconds": round(ad, 6),
            "false_duration_hat_seconds": round(fd, 6),
            "false_count_hat": round(fc, 6),
            "false_time_rate": (fd / t_prod) if t_prod > 0 else None,
            "alarm_false_rate": (fc / nc) if nc > 0 else None,
            "false_time_rate_ci95": qci(fd, v_cond_dur.get(cond, 0.0), t_prod),
            "reviewed_alarms_home": rhn,
            "review_wilson95": [wlo, whi] if wlo is not None else None,
            "cell_count": len(keys_c),
            "coverage_gap_cells": sum(1 for k in keys_c
                                      if (k[0], k[1]) not in design_set
                                      or rev_pieces.get(k, 0) == 0),
        })

    stations_seen = sorted({r[0] for r in running_rows} |
                           {r[0] for r in conn.execute(
                               "SELECT DISTINCT station_id FROM alarms")})

    report: Dict[str, Any] = {
        "tool": "falseaudit",
        "version": __version__,
        "confidence": confidence,
        "time_unit": "seconds",
        "meta": {
            "n_shifts": len(shift_rows),
            "n_stations": len(stations_seen),
            "n_alarms": n_alarms,
            "n_rounds": n_rounds,
            "n_segments": n_segments,
            "n_reviews_raw": n_reviews_raw,
            "n_reviewed_alarms": n_reviewed_alarms,
            "n_reviewers": n_reviewers,
            "input_counts": {},
            "warnings": warnings,
            "dispute_csv": files_written.get("disputes_csv"),
            "audit_csv": files_written.get("audit_csv"),
            "strata_csv": files_written.get("strata_csv"),
        },
        "line": line,
        "shifts": shifts_out,
        "conditions": conditions_out,
        "condition_cells": cell_rows,
        "coverage_gaps": gap_rows,
        "disputes": {
            "count": dispute_count,
            "seconds": round(dispute_seconds, 6),
            "csv": files_written.get("disputes_csv"),
        },
        "output_files": files_written,
    }
    return report


def _fmt(x: Optional[float]) -> Any:
    return None if x is None else round(float(x), 9)

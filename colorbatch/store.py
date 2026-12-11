"""SQLite 班次台账：流式入账、按批原子检查点、停后继续与对账。

崩溃协议（每个处理批一个事务）：

1. 从 ``samples`` 取最多 ``batch_size`` 条 ``pending`` 规范样本（按
   ``canonical_seq`` 确定序）；
2. 用与内存路径完全相同的 :func:`colorbatch.engine.execute_chunk` 计算；
3. 单个 SQLite 事务内：回写每条结果、插入 ``batch_commits``、更新
   ``run_state`` 的累计归并统计与进度。事务提交即检查点落盘。

进程在事务提交后被 kill -9 / 触发崩溃开关，已提交的批不重放；未提交
的批随 SQLite 回滚，续跑时重新处理。每条样本以 ``sample_id`` 为主键，
因此重跑/重传 exactly-once。重复回执在入账阶段按 (编号, 指纹) 合并计数，
不会重复进入计算。
"""

from __future__ import annotations

import json
import os
import sqlite3
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

from .core import (
    Calibration,
    Reduction,
    content_fingerprint,
    evaluate_segment,
    segment_from_record,
)
from .engine import ChunkExecutor, execute_chunk
from .io import atomic_write_text, iter_jsonl

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (
    k TEXT PRIMARY KEY,
    v TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS receipts (
    sample_id     TEXT NOT NULL,
    fingerprint   TEXT NOT NULL,
    payload_json  TEXT NOT NULL,
    first_seq     INTEGER NOT NULL,
    last_seq      INTEGER NOT NULL,
    repeat_count  INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (sample_id, fingerprint)
);
CREATE TABLE IF NOT EXISTS samples (
    sample_id              TEXT PRIMARY KEY,
    fingerprint            TEXT NOT NULL,
    payload_json           TEXT NOT NULL,
    status                 TEXT NOT NULL DEFAULT 'pending',
    result_json            TEXT,
    canonical_seq          INTEGER NOT NULL,
    receipt_count          INTEGER NOT NULL,
    exact_dup_count        INTEGER NOT NULL,
    conflict_receipt_count INTEGER NOT NULL,
    variants_json          TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS batch_commits (
    batch_seq      INTEGER PRIMARY KEY,
    n_samples      INTEGER NOT NULL,
    reduction_json TEXT NOT NULL,
    committed_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS run_state (
    id              INTEGER PRIMARY KEY CHECK (id = 1),
    theta0_json     TEXT NOT NULL,
    reduction_json  TEXT NOT NULL,
    batches_done    INTEGER NOT NULL DEFAULT 0,
    samples_done    INTEGER NOT NULL DEFAULT 0,
    status          TEXT NOT NULL DEFAULT 'processing'
);
"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class ShiftStore:
    def __init__(self, run_dir: str | os.PathLike[str], *, create: bool = False):
        self.run_dir = Path(run_dir)
        self.db_path = self.run_dir / "batch.db"
        if create:
            self.run_dir.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(self.db_path), timeout=30.0)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA busy_timeout=30000")
        if create:
            self.conn.executescript(SCHEMA)
            self.conn.commit()

    def close(self) -> None:
        try:
            self.conn.close()
        except sqlite3.Error:
            pass

    def __enter__(self) -> "ShiftStore":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    # -- 元数据 -----------------------------------------------------------

    def put_meta(self, key: str, value: str) -> None:
        self.conn.execute(
            "INSERT INTO meta(k,v) VALUES(?,?) "
            "ON CONFLICT(k) DO UPDATE SET v=excluded.v",
            (key, value),
        )
        self.conn.commit()

    def get_meta(self, key: str, default: Optional[str] = None) -> Optional[str]:
        row = self.conn.execute("SELECT v FROM meta WHERE k=?", (key,)).fetchone()
        return row["v"] if row else default

    # -- 入账与规范化 -----------------------------------------------------

    def ingest_jsonl(self, input_path: str | os.PathLike[str]) -> int:
        """流式读取回执 JSONL 并入 receipts 表；返回读取的回执行数。"""
        total = 0
        pending = 0
        for seq, (_lineno, rec) in enumerate(iter_jsonl(input_path), start=1):
            sid = str(rec.get("sample_id", rec.get("id", rec.get("sid"))))
            fp = content_fingerprint(rec)
            payload = json.dumps(rec, ensure_ascii=False, separators=(",", ":"),
                                default=str)
            self.conn.execute(
                """
                INSERT INTO receipts(sample_id, fingerprint, payload_json,
                                     first_seq, last_seq, repeat_count)
                VALUES (?, ?, ?, ?, ?, 1)
                ON CONFLICT(sample_id, fingerprint) DO UPDATE SET
                    repeat_count = repeat_count + 1,
                    last_seq = excluded.last_seq
                """,
                (sid, fp, payload, seq, seq),
            )
            total += 1
            pending += 1
            if pending >= 1000:
                self.conn.commit()
                pending = 0
        self.conn.commit()
        return total

    def canonicalize(self) -> int:
        """把 receipts 聚合成每编号一条规范 samples 行（指纹字典序最小）。

        已存在 samples 时直接返回现有数量（续跑不重复规范化）。
        """
        existing = self.conn.execute("SELECT COUNT(*) c FROM samples").fetchone()["c"]
        if existing:
            return existing
        self.conn.execute("BEGIN")
        try:
            self.conn.execute(
                """
                INSERT INTO samples(sample_id, fingerprint, payload_json, status,
                                    canonical_seq, receipt_count, exact_dup_count,
                                    conflict_receipt_count, variants_json)
                WITH ranked AS (
                    SELECT sample_id, fingerprint, payload_json, repeat_count,
                           ROW_NUMBER() OVER (
                               PARTITION BY sample_id
                               ORDER BY fingerprint ASC, first_seq ASC
                           ) AS rn
                    FROM receipts
                ),
                agg AS (
                    SELECT sample_id,
                           SUM(repeat_count) AS total_receipts,
                           json_group_array(json_object(
                               'fingerprint', fingerprint,
                               'receipts', repeat_count)) AS variants
                    FROM receipts
                    GROUP BY sample_id
                )
                SELECT r.sample_id, r.fingerprint, r.payload_json, 'pending',
                       ROW_NUMBER() OVER (ORDER BY r.sample_id ASC),
                       a.total_receipts,
                       r.repeat_count - 1,
                       a.total_receipts - r.repeat_count,
                       a.variants
                FROM ranked r
                JOIN agg a ON a.sample_id = r.sample_id
                WHERE r.rn = 1
                """
            )
            self.conn.commit()
        except BaseException:
            self.conn.rollback()
            raise
        return self.conn.execute("SELECT COUNT(*) c FROM samples").fetchone()["c"]

    def append_receipts(self, input_path: str | os.PathLike[str]) -> dict[str, Any]:
        """向既有班次台账追加晚到回执文件。

        * 新编号：按与首次规范化相同的指纹序选择规范副本，以
          ``pending`` 入队，等待 ``resume`` 处理；
        * 已存在编号：不动其规范载荷与已确认结果（exactly-once），
          只把新到的完全相同/冲突回执并入 receipts，并刷新重复诊断计数；
        * 已暂停/已完成的 run 都可追加；追加后用 ``resume`` 继续或重导出。
        """
        n_lines = self.ingest_jsonl(input_path)
        self.conn.execute("BEGIN")
        try:
            self.conn.execute(
                """
                INSERT INTO samples(sample_id, fingerprint, payload_json, status,
                                    canonical_seq, receipt_count, exact_dup_count,
                                    conflict_receipt_count, variants_json)
                WITH ranked AS (
                    SELECT sample_id, fingerprint, payload_json, repeat_count,
                           ROW_NUMBER() OVER (
                               PARTITION BY sample_id
                               ORDER BY fingerprint ASC, first_seq ASC
                           ) AS rn
                    FROM receipts
                ),
                agg AS (
                    SELECT sample_id,
                           SUM(repeat_count) AS total_receipts,
                           json_group_array(json_object(
                               'fingerprint', fingerprint,
                               'receipts', repeat_count)) AS variants
                    FROM receipts
                    GROUP BY sample_id
                )
                SELECT r.sample_id, r.fingerprint, r.payload_json, 'pending',
                       (SELECT COALESCE(MAX(canonical_seq), 0) FROM samples)
                           + ROW_NUMBER() OVER (ORDER BY r.sample_id ASC),
                       a.total_receipts,
                       r.repeat_count - 1,
                       a.total_receipts - r.repeat_count,
                       a.variants
                FROM ranked r
                JOIN agg a ON a.sample_id = r.sample_id
                WHERE r.rn = 1
                  AND r.sample_id NOT IN (SELECT sample_id FROM samples)
                """
            )
            # 刷新已存在样本的重复诊断计数（规范指纹不变，结果不重算）。
            self.conn.execute(
                """
                UPDATE samples SET
                    receipt_count = (
                        SELECT COALESCE(SUM(repeat_count), 0) FROM receipts r
                        WHERE r.sample_id = samples.sample_id),
                    exact_dup_count = (
                        SELECT COALESCE(repeat_count, 1) - 1 FROM receipts r
                        WHERE r.sample_id = samples.sample_id
                          AND r.fingerprint = samples.fingerprint),
                    conflict_receipt_count = (
                        SELECT COALESCE(SUM(repeat_count), 0) FROM receipts r
                        WHERE r.sample_id = samples.sample_id)
                        - (SELECT COALESCE(repeat_count, 0) FROM receipts r
                           WHERE r.sample_id = samples.sample_id
                             AND r.fingerprint = samples.fingerprint),
                    variants_json = (
                        SELECT json_group_array(json_object(
                            'fingerprint', fingerprint,
                            'receipts', repeat_count))
                        FROM receipts r WHERE r.sample_id = samples.sample_id)
                """
            )
            self.conn.commit()
        except BaseException:
            self.conn.rollback()
            raise
        st = self.status()
        return {"lines_ingested": n_lines, "status": st["status"],
                "samples_total": st["samples_total"],
                "samples_pending": st["samples_total"] - st["samples_done"],
                "receipts_total": st["receipts_total"],
                "duplicate_extra": st["duplicate_extra"]}

    def init_state(self, theta: Calibration) -> None:
        exists = self.conn.execute(
            "SELECT 1 FROM run_state WHERE id=1").fetchone()
        if exists:
            return
        empty = Reduction().to_dict()
        self.conn.execute(
            "INSERT INTO run_state(id, theta0_json, reduction_json, "
            "batches_done, samples_done, status) VALUES(1, ?, ?, 0, 0, 'processing')",
            (json.dumps(theta.to_dict(), ensure_ascii=False),
             json.dumps(empty, separators=(",", ":"))),
        )
        self.conn.commit()

    # -- 状态查询 ---------------------------------------------------------

    def status(self) -> dict[str, Any]:
        state = self.conn.execute("SELECT * FROM run_state WHERE id=1").fetchone()
        samples_total = self.conn.execute(
            "SELECT COUNT(*) c FROM samples").fetchone()["c"]
        samples_done = self.conn.execute(
            "SELECT COUNT(*) c FROM samples WHERE status='done'").fetchone()["c"]
        receipts_total = self.conn.execute(
            "SELECT COALESCE(SUM(repeat_count),0) c FROM receipts").fetchone()["c"]
        dup_extra = self.conn.execute(
            "SELECT COALESCE(SUM(receipt_count-1),0) c FROM samples").fetchone()["c"]
        conflict_receipts = self.conn.execute(
            "SELECT COALESCE(SUM(conflict_receipt_count),0) c FROM samples"
        ).fetchone()["c"]
        conflict_samples = self.conn.execute(
            "SELECT COUNT(*) c FROM samples WHERE conflict_receipt_count>0"
        ).fetchone()["c"]
        return {
            "run_dir": str(self.run_dir),
            "status": state["status"] if state else "uninitialized",
            "batches_done": state["batches_done"] if state else 0,
            "samples_done": samples_done,
            "samples_total": samples_total,
            "receipts_total": receipts_total,
            "duplicate_extra": dup_extra,
            "conflicting_receipts": conflict_receipts,
            "conflicting_samples": conflict_samples,
            "theta0": json.loads(state["theta0_json"]) if state else None,
        }

    def theta0(self) -> Calibration:
        row = self.conn.execute(
            "SELECT theta0_json FROM run_state WHERE id=1").fetchone()
        if row is None:
            raise RuntimeError("run_state 未初始化")
        d = json.loads(row["theta0_json"])
        return Calibration(float(d["gain"]), float(d["offset"]))

    # -- 处理循环 ---------------------------------------------------------

    def process(self,
                theta: Optional[Calibration] = None,
                *,
                batch_size: int = 64,
                workers: int = 1,
                stop_after_batches: Optional[int] = None,
                crash_after_batch: Optional[int] = None,
                progress_every: int = 0) -> dict[str, Any]:
        if batch_size <= 0:
            raise ValueError("batch_size 必须为正整数")
        theta0 = theta or self.theta0()
        state_row = self.conn.execute(
            "SELECT reduction_json, batches_done FROM run_state WHERE id=1"
        ).fetchone()
        if state_row is None:
            self.init_state(theta0)
            state_row = self.conn.execute(
                "SELECT reduction_json, batches_done FROM run_state WHERE id=1"
            ).fetchone()
        cur_red = Reduction.from_dict(json.loads(state_row["reduction_json"]))
        batches_done = int(state_row["batches_done"])

        executor = ChunkExecutor(workers)
        try:
            while True:
                rows = self.conn.execute(
                    "SELECT sample_id, payload_json FROM samples "
                    "WHERE status='pending' ORDER BY canonical_seq LIMIT ?",
                    (batch_size,),
                ).fetchall()
                if not rows:
                    break

                segments = [segment_from_record(json.loads(r["payload_json"]))
                            for r in rows]

                # 多进程时把本批再切成 workers 个大致均衡的子块，
                # 进程池在整个班次期间复用；单进程就是一个块。
                if workers > 1:
                    sub = max(1, (len(segments) + workers - 1) // workers)
                    chunks = [segments[i:i + sub]
                              for i in range(0, len(segments), sub)]
                    outputs = executor.map_chunks(chunks, theta0, unordered=True)
                else:
                    outputs = [execute_chunk(segments, theta0)]

                chunk_red = Reduction()
                results = []
                for out in outputs:
                    chunk_red.merge(out.reduction)
                    results.extend(out.results)

                batch_seq = batches_done + 1
                new_red = Reduction().merge(cur_red).merge(chunk_red)
                reached_stop = (stop_after_batches is not None
                                and batch_seq >= stop_after_batches)
                new_status = "paused" if reached_stop else "processing"
                ts = _now()

                # —— 关键原子提交点：结果、批日志、累计状态同一事务 ——
                self.conn.execute("BEGIN")
                try:
                    for res in results:
                        self.conn.execute(
                            "UPDATE samples SET status='done', result_json=? "
                            "WHERE sample_id=?",
                            (json.dumps(res.to_dict(), ensure_ascii=False,
                                         allow_nan=False),
                             res.sample_id),
                        )
                    self.conn.execute(
                        "INSERT INTO batch_commits(batch_seq,n_samples,"
                        "reduction_json,committed_at) VALUES(?,?,?,?)",
                        (batch_seq, len(results),
                         json.dumps(chunk_red.to_dict(), separators=(",", ":")),
                         ts),
                    )
                    self.conn.execute(
                        "UPDATE run_state SET reduction_json=?, "
                        "batches_done=?, samples_done=samples_done+?, "
                        "status=? WHERE id=1",
                        (json.dumps(new_red.to_dict(), separators=(",", ":")),
                         batch_seq, len(results), new_status),
                    )
                    self.conn.commit()
                except BaseException:
                    self.conn.rollback()
                    raise

                cur_red = new_red
                batches_done = batch_seq
                if progress_every and (batch_seq % progress_every == 0):
                    print(f"[store] batch {batch_seq} committed", flush=True)

                if crash_after_batch is not None and batch_seq == crash_after_batch:
                    # 模拟硬崩溃（kill -9 / 掉电）：提交已落盘，不做任何清理。
                    self.conn.close()
                    os._exit(70)

                if reached_stop:
                    return {"status": "paused", "batches_done": batches_done}

            # 全部样本处理完。
            self.conn.execute(
                "UPDATE run_state SET status='completed' WHERE id=1")
            self.conn.commit()
        finally:
            executor.close()

        report = self.export(theta0)
        return {"status": "completed", "batches_done": batches_done,
                "report": report}

    # -- 导出与对账 -------------------------------------------------------

    def _counts(self) -> dict[str, int]:
        st = self.status()
        ok = self.conn.execute(
            "SELECT COUNT(*) c FROM samples WHERE status='done' "
            "AND json_extract(result_json,'$.status')='ok'").fetchone()["c"]
        all_missing = self.conn.execute(
            "SELECT COUNT(*) c FROM samples WHERE status='done' "
            "AND json_extract(result_json,'$.status')='no_valid_measurements'"
        ).fetchone()["c"]
        return {
            "receipts_total": st["receipts_total"],
            "unique_samples": st["samples_total"],
            "processed": st["samples_done"],
            "ok": ok,
            "all_missing": all_missing,
            "duplicate_receipts": st["duplicate_extra"],
            "exact_duplicate_receipts": sum(
                r["exact_dup_count"] for r in self.conn.execute(
                    "SELECT exact_dup_count FROM samples")),
            "conflicting_receipts": st["conflicting_receipts"],
            "conflicting_samples": st["conflicting_samples"],
            "rejected": 0,
        }

    def _canonical_reduction(self, theta0: Calibration) -> Reduction:
        """按固定 canonical_seq 顺序流式重算全部已完成样本的归并统计。

        报告口径用它而不是按批累积的 state 归并：批大小/进程数/中断点
        只影响检查点归并树的舍入位，而规范顺序重折让同一批数据的
        最终参数与损失在任何恢复历史下逐位一致。游标逐行取数，内存有界。
        """
        red = Reduction()
        cur = self.conn.execute(
            "SELECT payload_json FROM samples WHERE status='done' "
            "ORDER BY canonical_seq ASC")
        for (payload_json,) in cur:
            seg = segment_from_record(json.loads(payload_json))
            _res, seg_red = evaluate_segment(seg, theta0)
            red.merge(seg_red)
        return red

    def export(self, theta0: Optional[Calibration] = None) -> dict[str, Any]:
        theta0 = theta0 or self.theta0()
        state = self.conn.execute(
            "SELECT status FROM run_state WHERE id=1").fetchone()
        # 报告数字一律走规范顺序的确定性重折（见 _canonical_reduction）。
        red = self._canonical_reduction(theta0)
        fit = red.moments.fit(theta0)
        theta_after = (Calibration(fit.gain, fit.offset)
                       if fit.applied and fit.gain is not None
                       and fit.offset is not None else theta0)

        # —— 流式导出：不把全部结果/诊断读进内存，保证大班次内存有界 ——
        results_jsonl = self.run_dir / "results.jsonl"
        with results_jsonl.open("w", encoding="utf-8") as fh:
            cur = self.conn.execute(
                "SELECT result_json FROM samples WHERE status='done' "
                "ORDER BY sample_id ASC")
            for (result_json,) in cur:
                fh.write(result_json)
                fh.write("\n")

        # results_by_id.json 是一个大 JSON 对象；手工流式拼装，
        # 每写一条结果只解析/序列化一条，临时文件 + replace 保证原子。
        by_id_path = self.run_dir / "results_by_id.json"
        fd, tmp_name = tempfile.mkstemp(
            prefix=".results_by_id.", suffix=".tmp", dir=str(self.run_dir))
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                os.fchmod(fh.fileno(), 0o644)
                fh.write("{")
                first = True
                cur = self.conn.execute(
                    "SELECT sample_id, result_json FROM samples "
                    "WHERE status='done' ORDER BY sample_id ASC")
                for sample_id, result_json in cur:
                    d = json.loads(result_json)
                    if not first:
                        fh.write(",")
                    first = False
                    fh.write(json.dumps(str(sample_id), ensure_ascii=False))
                    fh.write(":")
                    fh.write(json.dumps(d, ensure_ascii=False, sort_keys=True,
                                        allow_nan=False, separators=(",", ":")))
                fh.write("}\n")
                fh.flush()
                os.fsync(fh.fileno())
            os.replace(tmp_name, by_id_path)
        except BaseException:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise

        diag_path = self.run_dir / "diagnostics.jsonl"
        with diag_path.open("w", encoding="utf-8") as fh:
            cur = self.conn.execute(
                "SELECT sample_id, receipt_count, exact_dup_count, "
                "conflict_receipt_count, variants_json FROM samples "
                "WHERE exact_dup_count>0 OR conflict_receipt_count>0 "
                "ORDER BY sample_id")
            for r in cur:
                fh.write(json.dumps({
                    "type": "duplicate_diagnostic",
                    "sample_id": r["sample_id"],
                    "receipt_count": r["receipt_count"],
                    "exact_duplicate_extra": r["exact_dup_count"],
                    "conflicting_receipts": r["conflict_receipt_count"],
                    "variants": json.loads(r["variants_json"]),
                }, ensure_ascii=False))
                fh.write("\n")
            cur = self.conn.execute(
                "SELECT sample_id, result_json FROM samples "
                "WHERE status='done' ORDER BY sample_id")
            for sample_id, result_json in cur:
                d = json.loads(result_json)
                if d["status"] != "ok":
                    fh.write(json.dumps({
                        "type": "record_all_missing",
                        "sample_id": sample_id,
                        "length": d["length"],
                    }, ensure_ascii=False))
                    fh.write("\n")
            fh.write(json.dumps({
                "type": "parameter_update",
                "initial_params": theta0.to_dict(),
                "updated_params": theta_after.to_dict(),
                "update": fit.to_dict(),
            }, ensure_ascii=False))
            fh.write("\n")

        loss_after = None
        if fit.applied and fit.sse_fit is not None and fit.n_points:
            loss_after = {
                "n_points": fit.n_points,
                "sse": fit.sse_fit,
                "rmse": (fit.sse_fit / fit.n_points) ** 0.5,
            }

        report = {
            "schema": "colorbatch.report/v1",
            "run_dir": str(self.run_dir),
            "status": state["status"],
            "initial_params": theta0.to_dict(),
            "updated_params": theta_after.to_dict(),
            "update": fit.to_dict(),
            "counts": self._counts(),
            "loss_initial": red.pooled_metrics(),
            "loss_after_update_fit": loss_after,
            "outputs": {
                "results_by_id": "results_by_id.json",
                "results_jsonl": "results.jsonl",
                "diagnostics": "diagnostics.jsonl",
                "report": "report.json",
            },
        }

        atomic_write_text(self.run_dir / "report.json",
                          json.dumps(report, ensure_ascii=False, indent=2,
                                     allow_nan=False) + "\n")
        cfg = self.get_meta("config_json")
        if cfg:
            atomic_write_text(self.run_dir / "run_config.json",
                              json.dumps(json.loads(cfg), ensure_ascii=False,
                                         indent=2) + "\n")
        return report

    def reconcile(self) -> dict[str, Any]:
        """从台账载荷重算已完成样本，与落盘结果/累计统计对账。"""
        theta0 = self.theta0()
        red = Reduction()
        max_seq_diff = 0.0
        max_metric_diff = 0.0
        cur = self.conn.execute(
            "SELECT sample_id, payload_json, result_json FROM samples "
            "WHERE status='done' ORDER BY canonical_seq")
        checked = 0
        for r in cur:
            checked += 1
            seg = segment_from_record(json.loads(r["payload_json"]))
            res, seg_red = evaluate_segment(seg, theta0)
            red.merge(seg_red)
            stored = json.loads(r["result_json"])
            fresh = res.to_dict()
            if stored["status"] != fresh["status"]:
                max_seq_diff = float("inf")
            if stored["valid_count"] != fresh["valid_count"]:
                max_seq_diff = float("inf")
            for j, (a, b) in enumerate(zip(stored["calibrated"],
                                           fresh["calibrated"])):
                if a is None or b is None:
                    if a is not b and not (a is None and b is None):
                        max_seq_diff = max(max_seq_diff, float("inf"))
                else:
                    max_seq_diff = max(max_seq_diff, abs(float(a) - float(b)))
            for key in ("bias", "mae", "rmse", "max_abs"):
                sv = stored["metrics"][key]
                fv = fresh["metrics"][key]
                if sv is None or fv is None:
                    if sv != fv:
                        max_metric_diff = float("inf")
                else:
                    max_metric_diff = max(max_metric_diff, abs(sv - fv))

        state = self.conn.execute(
            "SELECT reduction_json, samples_done FROM run_state WHERE id=1"
        ).fetchone()
        state_red = Reduction.from_dict(json.loads(state["reduction_json"]))

        # 原始累加量在不同归并树（按批合并 vs 按样本合并）下会有
        # 舍入级差异；只把它作为信息项，审计判据看派生指标与拟合参数。
        raw_diff = max(
            abs(red.sum_err - state_red.sum_err),
            abs(red.sum_abs_err - state_red.sum_abs_err),
            abs(red.sum_sq_err - state_red.sum_sq_err),
            abs(red.max_abs_err - state_red.max_abs_err),
            abs(red.moments.cxx - state_red.moments.cxx),
            abs(red.moments.cxy - state_red.moments.cxy),
            abs(red.moments.n - state_red.moments.n),
        )
        raw_scale = max(1.0, abs(red.sum_sq_err), abs(state_red.sum_sq_err),
                       abs(red.moments.cxx), abs(state_red.moments.cxx))
        raw_rel = raw_diff / raw_scale

        pooled_fresh = red.pooled_metrics()
        pooled_state = state_red.pooled_metrics()
        derived_diff = 0.0
        for key in ("bias", "mae", "rmse", "max_abs"):
            a, b = pooled_fresh[key], pooled_state[key]
            if a is None or b is None:
                if a != b:
                    derived_diff = float("inf")
            else:
                derived_diff = max(derived_diff, abs(a - b))

        fit_fresh = red.moments.fit(theta0)
        fit_state = state_red.moments.fit(theta0)
        param_diff = max(
            abs((fit_fresh.gain or theta0.gain)
                - (fit_state.gain or theta0.gain)),
            abs((fit_fresh.offset or theta0.offset)
                - (fit_state.offset or theta0.offset)),
        )
        # 逐样本结果必须可复现；派生量/参数允许浮点归并顺序误差，
        # 阈值仍比验收口径 1e-5 严四个数量级以上。
        ok = (max_seq_diff <= 1e-12 and max_metric_diff <= 1e-12
              and derived_diff <= 1e-9 and param_diff <= 1e-9
              and raw_rel <= 1e-10
              and int(state["samples_done"]) == checked)
        return {
            "ok": ok,
            "checked_samples": checked,
            "max_calibrated_diff": max_seq_diff,
            "max_metric_diff": max_metric_diff,
            "max_derived_metric_diff": derived_diff,
            "max_param_diff": param_diff,
            "max_raw_reduction_diff": raw_diff,
            "raw_reduction_rel_diff": raw_rel,
            "state_samples_done": int(state["samples_done"]),
        }


def read_status(run_dir: str | os.PathLike[str]) -> dict[str, Any]:
    """供外部轮询（如验收脚本 kill 测试）短连接读取进度。"""
    db = Path(run_dir) / "batch.db"
    if not db.exists():
        return {"status": "missing_db"}
    conn = sqlite3.connect(str(db), timeout=5.0)
    conn.row_factory = sqlite3.Row
    try:
        try:
            state = conn.execute("SELECT * FROM run_state WHERE id=1").fetchone()
        except sqlite3.Error:
            return {"status": "initializing"}
        batches = conn.execute(
            "SELECT COUNT(*) c FROM batch_commits").fetchone()["c"]
        done = conn.execute(
            "SELECT COUNT(*) c FROM samples WHERE status='done'").fetchone()["c"]
        return {"status": state["status"] if state else "initializing",
                "batches_committed": batches, "samples_done": done}
    finally:
        conn.close()

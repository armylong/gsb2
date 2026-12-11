"""SQLite 台账：暂存/确认/封存/消费的唯一事实来源。

设计要点
========
* 工单特征以 float32 BLOB 落盘，训练时按游标小批量取回，整表不进内存；
* ``seal`` 按 ticket_id 的 UTF-8 字节序对「已确认且有标签」的工单赋
  ``confirmed_seq``，归属只由数据内容决定，与分块方式、进程数无关；
* 训练消费进度按 ``consumed_seq`` 记录，接续后已确认工单只参加一次；
* 检查点与台账采用「先原子写检查点、后提交台账」的崩溃协议，
  检查点内携带悬而未决的 update_log 行，接续时由
  :meth:`Journal.reconcile_checkpoint` 补齐，任何崩溃点都不重放优化步；
* 阶段状态机 collecting → sealed → closed，策略与冻结校验和持久化，
  冻结历史始终按封存时的同一策略解释。
"""

from __future__ import annotations

import json
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator, Optional

import numpy as np

from .model import ModelSpec, all_checksums
from .schema import ChunkError, open_chunk, file_sha256
from .stages import StagePhase, StagePolicy

SCHEMA_DDL = """
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS stages (
    stage_id        INTEGER PRIMARY KEY,
    name            TEXT NOT NULL,
    policy_json     TEXT NOT NULL,
    phase           TEXT NOT NULL,
    frozen_checksum_json TEXT,
    sealed_at       REAL,
    closed_at       REAL
);
CREATE TABLE IF NOT EXISTS tickets (
    ticket_id    TEXT NOT NULL COLLATE BINARY,
    stage_id     INTEGER NOT NULL,
    features     BLOB NOT NULL,
    feature_dim  INTEGER NOT NULL,
    label        INTEGER,
    confirmed    INTEGER NOT NULL DEFAULT 0,
    confirmed_seq INTEGER,
    consumed_seq INTEGER,
    source_chunk TEXT,
    PRIMARY KEY (stage_id, ticket_id)
);
CREATE TABLE IF NOT EXISTS update_log (
    update_seq       INTEGER PRIMARY KEY,
    stage_id         INTEGER NOT NULL,
    first_ticket_seq INTEGER NOT NULL,
    last_ticket_seq  INTEGER NOT NULL,
    n_tickets        INTEGER NOT NULL,
    mean_loss        REAL NOT NULL,
    lr               REAL NOT NULL,
    checksums_json   TEXT NOT NULL,
    event_id         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_tickets_stage_seq
    ON tickets(stage_id, confirmed_seq);
"""


class JournalError(RuntimeError):
    """台账状态或契约不满足要求。"""


class Journal:
    def __init__(self, path: str | Path, model_spec: Optional[ModelSpec] = None):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fresh = not self.path.exists()
        self.db = sqlite3.connect(str(self.path), isolation_level=None)
        # 内存封顶：页缓存 32MB，关闭 mmap。32MB 足以让封存/训练的索引
        # 扫描命中热页，又只占 220MB 预算的一小部分；临时对象留在内存池。
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.execute("PRAGMA cache_size=-32000")
        self.db.execute("PRAGMA temp_store=MEMORY")
        self.db.execute("PRAGMA mmap_size=0")
        self.db.executescript(SCHEMA_DDL)
        if fresh:
            if model_spec is None:
                raise JournalError("新台账必须提供 ModelSpec")
            self._put_meta("model_spec", json.dumps(model_spec.as_dict(), sort_keys=True))
            self._put_meta("next_update_seq", "1")
        elif model_spec is not None:
            raise JournalError("台账已存在，不能再次指定 ModelSpec")

    # ---------------------------------------------------------------- 基础
    def close(self) -> None:
        self.db.close()

    def __enter__(self) -> "Journal":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    def _put_meta(self, key: str, value: str) -> None:
        self.db.execute(
            "INSERT INTO meta(key,value) VALUES(?,?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, value),
        )

    def _get_meta(self, key: str) -> Optional[str]:
        row = self.db.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return None if row is None else row[0]

    @property
    def model_spec(self) -> ModelSpec:
        return ModelSpec.from_dict(json.loads(self._get_meta("model_spec")))

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        self.db.execute("BEGIN IMMEDIATE")
        try:
            yield self.db
        except Exception:
            self.db.execute("ROLLBACK")
            raise
        else:
            self.db.execute("COMMIT")

    # ---------------------------------------------------------------- 阶段
    def begin_stage(self, policy: StagePolicy) -> int:
        """开启新阶段；前一阶段必须已 closed，未确认工单自动结转并记审计。"""
        spec = self.model_spec
        row = self.db.execute(
            "SELECT stage_id, phase, policy_json FROM stages "
            "ORDER BY stage_id DESC LIMIT 1"
        ).fetchone()
        if row is not None and row[1] != StagePhase.CLOSED.value:
            raise JournalError(f"阶段 {row[0]} 处于 {row[1]}，不能开启新阶段")
        if row is not None:
            prev = StagePolicy.from_json(row[2])
            if prev.schema_version == policy.schema_version and policy.feature_projection is not None:
                raise JournalError("同一 schema 版本不需要特征投影")
            if prev.schema_version != policy.schema_version and policy.feature_projection is None:
                raise JournalError(
                    f"schema {prev.schema_version}→{policy.schema_version} 换列必须给出投影"
                )
        else:
            if policy.schema_version != spec.schema_version:
                raise JournalError("首个阶段的 schema 版本必须与模型一致")
            if policy.feature_projection is not None:
                raise JournalError("首个阶段不应有特征投影")
            if policy.n_features is not None and policy.n_features != spec.n_features:
                raise JournalError("首个阶段不能改变特征维度")
        with self.transaction():
            cur = self.db.execute(
                "INSERT INTO stages(name, policy_json, phase) VALUES(?,?,?)",
                (policy.name, policy.to_json(), StagePhase.COLLECTING.value),
            )
            stage_id = cur.lastrowid
            # 未确认工单结转：换阶段并清空任何历史归属/消费标记，
            # 作为新阶段的全新暂存单，避免跨阶段污染统计。
            carried = self.db.execute(
                "UPDATE tickets SET stage_id=?, confirmed=0, "
                "confirmed_seq=NULL, consumed_seq=NULL WHERE confirmed=0",
                (stage_id,),
            ).rowcount
            # 换列：模型契约升级到新维度（只允许增列，新增列由投影补零）
            if policy.n_features is not None and policy.n_features != spec.n_features:
                if policy.n_features < spec.n_features:
                    raise JournalError(
                        f"特征维度只允许增列：{spec.n_features}→{policy.n_features}"
                    )
                new_spec = ModelSpec(
                    schema_version=policy.schema_version,
                    n_features=policy.n_features,
                    n_hidden=spec.n_hidden,
                    n_classes=spec.n_classes,
                    init_seed=spec.init_seed,
                )
                self._put_meta("model_spec",
                               json.dumps(new_spec.as_dict(), sort_keys=True))
        return stage_id, carried  # type: ignore[return-value]

    def get_stage(self, stage_id: int) -> dict:
        row = self.db.execute(
            "SELECT stage_id, name, policy_json, phase, frozen_checksum_json, "
            "sealed_at, closed_at FROM stages WHERE stage_id=?",
            (stage_id,),
        ).fetchone()
        if row is None:
            raise JournalError(f"阶段 {stage_id} 不存在")
        return {
            "stage_id": row[0],
            "name": row[1],
            "policy": StagePolicy.from_json(row[2]),
            "phase": StagePhase(row[3]),
            "frozen_checksums": (
                json.loads(row[4]) if row[4] is not None else None
            ),
            "sealed_at": row[5],
            "closed_at": row[6],
        }

    def current_stage_id(self) -> Optional[int]:
        row = self.db.execute("SELECT MAX(stage_id) FROM stages").fetchone()
        return None if row[0] is None else int(row[0])

    def require_phase(self, stage_id: int, phase: StagePhase) -> None:
        got = self.get_stage(stage_id)["phase"]
        if got != phase:
            raise JournalError(f"阶段 {stage_id} 处于 {got.value}，要求 {phase.value}")

    # ----------------------------------------------------------------  ingest
    def ingest_chunk(self, chunk_path: str | Path, stage_id: int) -> dict:
        """流式导入一个分块到 collecting 阶段，返回条数统计。

        同一 ticket_id 重复出现：特征以新覆盖旧并重置确认状态，
        标签非空则更新标签；来源分块与文件指纹写入审计。
        """
        self.require_phase(stage_id, StagePhase.COLLECTING)
        spec = self.model_spec
        policy = self.get_stage(stage_id)["policy"]
        # 本阶段实际契约：换列阶段以策略声明的维度/schema 为准
        stage_n_features = policy.n_features or spec.n_features
        stats = {"upserts": 0, "with_label": 0, "without_label": 0}
        digest = file_sha256(chunk_path)
        source = f"{Path(chunk_path).name}:{digest[:16]}"
        pending: list[tuple] = []
        INSERT_BATCH = 20000  # 分批提交，单次 ingest 的内存与文件大小无关

        def flush(rows: list[tuple]) -> None:
            with self.transaction():
                self.db.executemany(
                    """
                    INSERT INTO tickets(ticket_id, stage_id, features, feature_dim,
                                        label, confirmed, source_chunk)
                    VALUES(?,?,?,?,?,0,?)
                    ON CONFLICT(stage_id, ticket_id) DO UPDATE SET
                        features=excluded.features,
                        feature_dim=excluded.feature_dim,
                        label=COALESCE(excluded.label, tickets.label),
                        confirmed=0,
                        confirmed_seq=NULL,
                        consumed_seq=NULL,
                        source_chunk=excluded.source_chunk
                    """,
                    rows,
                )

        with open_chunk(chunk_path) as reader:
            hdr = reader.header
            if hdr.n_features != stage_n_features or hdr.schema_version != policy.schema_version:
                raise ChunkError(
                    f"分块契约 sv={hdr.schema_version}/k={hdr.n_features} "
                    f"与阶段契约 sv={policy.schema_version}/k={stage_n_features} 不一致"
                )
            if hdr.n_classes not in (0, spec.n_classes):
                raise ChunkError(f"分块类别数 {hdr.n_classes} 与台账 {spec.n_classes} 不一致")
            for rec in reader:
                if rec.label is not None and not (0 <= rec.label < spec.n_classes):
                    raise ChunkError(f"{rec.ticket_id}: 标签越界")
                pending.append(
                    (
                        rec.ticket_id,
                        stage_id,
                        np.ascontiguousarray(rec.features, dtype="<f4").tobytes(),
                        hdr.n_features,
                        rec.label,
                        source,
                    )
                )
                stats["upserts"] += 1
                if rec.label is None:
                    stats["without_label"] += 1
                else:
                    stats["with_label"] += 1
                if len(pending) >= INSERT_BATCH:
                    flush(pending)
                    pending = []
            if pending:
                flush(pending)
        return stats

    def attach_labels(self, label_map: dict[str, int], stage_id: int) -> dict:
        """补录迟到标签（只更新已暂存工单），不改变确认状态。"""
        self.require_phase(stage_id, StagePhase.COLLECTING)
        spec = self.model_spec
        attached = missing = bad = 0
        with self.transaction():
            for tid, lab in label_map.items():
                if not (0 <= lab < spec.n_classes):
                    bad += 1
                    raise ChunkError(f"{tid}: 标签 {lab} 越界")
                cur = self.db.execute(
                    "UPDATE tickets SET label=? WHERE ticket_id=? AND stage_id=?",
                    (lab, tid, stage_id),
                )
                if cur.rowcount:
                    attached += 1
                else:
                    missing += 1
        return {"attached": attached, "unknown_ticket": missing, "bad": bad}

    def confirm(self, stage_id: int, ticket_ids: Optional[list[str]] = None) -> int:
        """确认工单：必须同时具备特征与有效标签，返回新确认条数。"""
        self.require_phase(stage_id, StagePhase.COLLECTING)
        with self.transaction():
            if ticket_ids is None:
                cur = self.db.execute(
                    "UPDATE tickets SET confirmed=1 "
                    "WHERE stage_id=? AND label IS NOT NULL AND confirmed=0",
                    (stage_id,),
                )
            else:
                placeholders = ",".join("?" * len(ticket_ids))
                cur = self.db.execute(
                    f"UPDATE tickets SET confirmed=1 WHERE stage_id=? "
                    f"AND label IS NOT NULL AND confirmed=0 "
                    f"AND ticket_id IN ({placeholders})",
                    [stage_id, *ticket_ids],
                )
            n = cur.rowcount
        return n

    # ---------------------------------------------------------------- 封存
    def seal_stage(self, stage_id: int, params: dict[str, np.ndarray]) -> dict:
        """封存阶段：按 ticket_id 字节序赋 confirmed_seq，并冻结校验和。

        若阶段声明了换列后的新维度，先对 W1 做确定性零扩列再封存，
        保证后续检查点与新契约一致。
        """
        self.require_phase(stage_id, StagePhase.COLLECTING)
        policy = self.get_stage(stage_id)["policy"]
        target_k = policy.n_features or self.model_spec.n_features
        if params["W1"].shape[0] != target_k:
            from .model import expand_input
            params = expand_input(params, target_k)
        # 流式封存：只走主键覆盖索引顺序读取 ticket_id（不碰 BLOB 特征列、
        # 不物化百万行子查询），再按 (stage_id, ticket_id) 小批量回写序号。
        # 这避免了窗口函数关联 UPDATE 在小页缓存下对整表反复随机读盘。
        SEAL_BATCH = 5000
        n_confirmed = 0
        cur = self.db.execute(
            "SELECT ticket_id FROM tickets WHERE stage_id=? AND confirmed=1 "
            "AND label IS NOT NULL ORDER BY ticket_id COLLATE BINARY",
            (stage_id,),
        )
        cur.arraysize = SEAL_BATCH
        pending: list[tuple] = []
        seq = 0

        def flush(rows: list[tuple]) -> None:
            with self.transaction():
                self.db.executemany(
                    "UPDATE tickets SET confirmed_seq=? "
                    "WHERE stage_id=? AND ticket_id=?",
                    rows,
                )

        try:
            for (tid,) in cur:
                seq += 1
                pending.append((seq, stage_id, tid))
                if len(pending) >= SEAL_BATCH:
                    flush(pending)
                    pending = []
            if pending:
                flush(pending)
            n_confirmed = seq
        finally:
            cur.close()
        with self.transaction():
            frozen = {g: all_checksums(params)[g] for g in policy.frozen_groups}
            self.db.execute(
                "UPDATE stages SET phase=?, frozen_checksum_json=?, sealed_at=? "
                "WHERE stage_id=?",
                (
                    StagePhase.SEALED.value,
                    json.dumps(frozen, sort_keys=True),
                    time.time(),
                    stage_id,
                ),
            )
        return {"stage_id": stage_id, "n_confirmed": int(n_confirmed), "frozen": frozen}

    def stage_size(self, stage_id: int) -> int:
        return self.db.execute(
            "SELECT COUNT(*) FROM tickets WHERE stage_id=? AND confirmed_seq IS NOT NULL",
            (stage_id,),
        ).fetchone()[0]

    # ---------------------------------------------------------------- 训练游标
    def last_consumed_seq(self, stage_id: int) -> int:
        """本阶段已训练到的 confirmed_seq 水位，以本阶段 update_log 为准。

        不能用 MAX(tickets.consumed_seq)：上阶段结转来的工单可能携带
        更早阶段的序号，会让新阶段看起来「已经训完」。
        """
        row = self.db.execute(
            "SELECT COALESCE(MAX(last_ticket_seq),0) FROM update_log WHERE stage_id=?",
            (stage_id,),
        ).fetchone()
        return int(row[0])

    def consumed_ticket_count(self, stage_id: int) -> int:
        """本阶段已消费的工单数。

        只统计本阶段封存（confirmed_seq 非空）的工单；上阶段结转来的工单
        可能带着历史 consumed_seq，但那不属于本阶段的训练记录。
        """
        return self.db.execute(
            "SELECT COUNT(*) FROM tickets WHERE stage_id=? "
            "AND confirmed_seq IS NOT NULL AND consumed_seq IS NOT NULL",
            (stage_id,),
        ).fetchone()[0]

    def iter_confirmed_batches(
        self, stage_id: int, batch_size: int, after_seq: int
    ) -> Iterator[dict]:
        """按 confirmed_seq 顺序产出小批量，调用方全程只持有一批数据。"""
        if batch_size <= 0:
            raise ValueError("batch_size 必须为正")
        seq = after_seq
        while True:
            rows = self.db.execute(
                "SELECT confirmed_seq, ticket_id, features, feature_dim, label "
                "FROM tickets WHERE stage_id=? AND confirmed_seq IS NOT NULL "
                "AND confirmed_seq > ? ORDER BY confirmed_seq LIMIT ?",
                (stage_id, seq, batch_size),
            ).fetchall()
            if not rows:
                return
            seqs = [r[0] for r in rows]
            dim = rows[0][3]
            X = np.empty((len(rows), dim), dtype=np.float32)
            y = np.empty(len(rows), dtype=np.int64)
            ids = []
            for i, (s, tid, blob, _dim, lab) in enumerate(rows):
                X[i] = np.frombuffer(blob, dtype="<f4", count=dim)
                y[i] = lab
                ids.append(tid)
            seq = seqs[-1]
            yield {"first_seq": seqs[0], "last_seq": seq, "ticket_ids": ids, "X": X, "y": y}

    def alloc_update_seq(self) -> int:
        nxt = int(self._get_meta("next_update_seq"))
        self._put_meta("next_update_seq", str(nxt + 1))
        return nxt

    def commit_batch(self, update: dict) -> None:
        """台账提交：更新日志与 consumed 标记在同一事务内原子落盘。

        训练游标严格按 ``confirmed_seq`` 连续取批，一个更新覆盖的区间
        ``[first_ticket_seq, last_ticket_seq]`` 无间隙，因此用一条范围
        UPDATE 标记消费（consumed_seq 与 confirmed_seq 同值），而不是
        逐工单点更新。``consumed_seq IS NULL`` 守卫保证重放幂等：
        已消费工单不会被二次标记，exactly-once 由它与 update_log 共同保证。
        """
        stage_id = update["stage_id"]
        first, last = update["first_ticket_seq"], update["last_ticket_seq"]
        with self.transaction():
            self.db.execute(
                "INSERT INTO update_log(update_seq, stage_id, first_ticket_seq, "
                "last_ticket_seq, n_tickets, mean_loss, lr, checksums_json, event_id) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    update["update_seq"],
                    stage_id,
                    first,
                    last,
                    update["n_tickets"],
                    update["mean_loss"],
                    update["lr"],
                    json.dumps(update["checksums"], sort_keys=True),
                    update["event_id"],
                ),
            )
            cur = self.db.execute(
                "UPDATE tickets SET consumed_seq=confirmed_seq "
                "WHERE stage_id=? AND confirmed_seq BETWEEN ? AND ? "
                "AND confirmed_seq IS NOT NULL AND consumed_seq IS NULL",
                (stage_id, first, last),
            )
            if cur.rowcount != update["n_tickets"]:
                raise JournalError(
                    f"消费标记数 {cur.rowcount} 与本批工单数 "
                    f"{update['n_tickets']} 不符（区间 {first}..{last} 存在缺口或重复消费）"
                )

    def list_updates(self, stage_id: Optional[int] = None) -> list[dict]:
        if stage_id is None:
            rows = self.db.execute(
                "SELECT update_seq, stage_id, first_ticket_seq, last_ticket_seq, "
                "n_tickets, mean_loss, lr, checksums_json, event_id "
                "FROM update_log ORDER BY update_seq"
            ).fetchall()
        else:
            rows = self.db.execute(
                "SELECT update_seq, stage_id, first_ticket_seq, last_ticket_seq, "
                "n_tickets, mean_loss, lr, checksums_json, event_id "
                "FROM update_log WHERE stage_id=? ORDER BY update_seq",
                (stage_id,),
            ).fetchall()
        return [
            {
                "update_seq": r[0],
                "stage_id": r[1],
                "first_ticket_seq": r[2],
                "last_ticket_seq": r[3],
                "n_tickets": r[4],
                "mean_loss": r[5],
                "lr": r[6],
                "checksums": json.loads(r[7]),
                "event_id": r[8],
            }
            for r in rows
        ]

    def reconcile_checkpoint(self, ckpt: dict) -> dict:
        """崩溃接续协议：补齐检查点领先于台账的消费进度与更新日志。

        检查点先于台账提交落盘时，``ckpt['pending_updates']`` 携带对应
        update_log 行。此函数把它们幂等补登，并把工单 consumed_seq 推进到
        检查点水位，保证重放时不会重复任何一次优化步。
        """
        stage_id = ckpt["stage_id"]
        db_seq = self.last_consumed_seq(stage_id)
        ck_seq = int(ckpt["last_consumed_seq"])
        if ck_seq < db_seq:
            raise JournalError(
                f"检查点水位 {ck_seq} 落后于台账 {db_seq}，检查点过旧，拒绝接续"
            )
        repaired_logs = 0
        if ck_seq > db_seq:
            existing = {
                r[0] for r in self.db.execute(
                    "SELECT update_seq FROM update_log WHERE stage_id=?", (stage_id,)
                ).fetchall()
            }
            with self.transaction():
                for upd in ckpt["pending_updates"]:
                    if upd["update_seq"] in existing:
                        continue
                    self.db.execute(
                        "INSERT INTO update_log(update_seq, stage_id, first_ticket_seq, "
                        "last_ticket_seq, n_tickets, mean_loss, lr, checksums_json, event_id) "
                        "VALUES(?,?,?,?,?,?,?,?,?)",
                        (
                            upd["update_seq"], upd["stage_id"], upd["first_ticket_seq"],
                            upd["last_ticket_seq"], upd["n_tickets"], upd["mean_loss"],
                            upd["lr"], json.dumps(upd["checksums"], sort_keys=True),
                            upd["event_id"],
                        ),
                    )
                    repaired_logs += 1
                first = db_seq + 1
                # 与 commit_batch 一致：一条范围 UPDATE + NULL 守卫，幂等且只走索引
                cur = self.db.execute(
                    "UPDATE tickets SET consumed_seq=confirmed_seq "
                    "WHERE stage_id=? AND confirmed_seq BETWEEN ? AND ? "
                    "AND confirmed_seq IS NOT NULL AND consumed_seq IS NULL",
                    (stage_id, first, ck_seq),
                )
                expected = self.db.execute(
                    "SELECT COUNT(*) FROM tickets WHERE stage_id=? "
                    "AND confirmed_seq BETWEEN ? AND ? AND confirmed_seq IS NOT NULL",
                    (stage_id, first, ck_seq),
                ).fetchone()[0]
                if cur.rowcount != expected:
                    raise JournalError(
                        f"接续修复消费标记 {cur.rowcount} 与预期 {expected} 不符"
                    )
        return {"stage_id": stage_id, "db_seq": db_seq, "ckpt_seq": ck_seq,
                "repaired_logs": repaired_logs}

    def close_stage(self, stage_id: int) -> None:
        self.require_phase(stage_id, StagePhase.SEALED)
        n_total = self.stage_size(stage_id)
        n_done = self.consumed_ticket_count(stage_id)
        if n_total != n_done:
            raise JournalError(
                f"阶段 {stage_id} 尚有 {n_total - n_done} 条已确认工单未训练完，不能交接"
            )
        with self.transaction():
            self.db.execute(
                "UPDATE stages SET phase=?, closed_at=? WHERE stage_id=?",
                (StagePhase.CLOSED.value, time.time(), stage_id),
            )

    # ---------------------------------------------------------------- 审计
    def counts(self) -> dict:
        out = {}
        for name, sql in {
            "tickets": "SELECT COUNT(*) FROM tickets",
            "confirmed": "SELECT COUNT(*) FROM tickets WHERE confirmed=1",
            "consumed": "SELECT COUNT(*) FROM tickets WHERE consumed_seq IS NOT NULL",
            "unlabeled": "SELECT COUNT(*) FROM tickets WHERE label IS NULL",
        }.items():
            out[name] = self.db.execute(sql).fetchone()[0]
        return out

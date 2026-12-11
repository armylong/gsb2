"""诊断事件与 reconcile 审计。

事件以 JSONL 追加写（每行一个事件），训练的每个外部阶段边界
（begin_stage / ingest / confirm / seal / checkpoint / update /
reconcile / close_stage）都有对应记录，可与台账逐条核对。
"""

from __future__ import annotations

import json
import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from .model import all_checksums


class EventLog:
    def __init__(self, path: str | Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        # 接续场景下文件已存在：从最大 event_seq 续号，避免跨进程重复。
        self._seq = 0
        if self.path.exists():
            with open(self.path, "r", encoding="utf-8") as old:
                for line in old:
                    if not line.strip():
                        continue
                    try:
                        evt = json.loads(line)
                        self._seq = max(self._seq, int(evt.get("event_seq", 0)))
                    except json.JSONDecodeError:
                        continue
        self._fh = open(self.path, "a", encoding="utf-8")

    def emit(self, kind: str, **fields) -> dict:
        self._seq += 1
        event = {"event_seq": self._seq, "ts": round(time.time(), 6), "kind": kind}
        event.update(fields)
        self._fh.write(json.dumps(event, sort_keys=True, ensure_ascii=False) + "\n")
        self._fh.flush()
        os.fsync(self._fh.fileno())
        return event

    def close(self) -> None:
        if not self._fh.closed:
            self._fh.close()

    def __enter__(self) -> "EventLog":
        return self

    def __exit__(self, *exc) -> None:
        self.close()


def read_events(path: str | Path) -> list[dict]:
    out = []
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            if line.strip():
                out.append(json.loads(line))
    return out


@dataclass
class ReconcileReport:
    ok: bool
    problems: list[str]
    n_updates: int
    n_stages: int
    n_consumed: int
    n_confirmed: int
    detail: dict

    def to_json(self) -> str:
        return json.dumps(
            {
                "ok": self.ok,
                "problems": self.problems,
                "n_updates": self.n_updates,
                "n_stages": self.n_stages,
                "n_consumed": self.n_consumed,
                "n_confirmed": self.n_confirmed,
                "detail": self.detail,
            },
            ensure_ascii=False,
            sort_keys=True,
            indent=2,
        )


def reconcile(
    journal,
    events_path: Optional[str | Path],
    params: Optional[dict] = None,
) -> ReconcileReport:
    """核对训练更新与外部阶段边界是否一致。

    检查项：
    1. update_log 的 (stage, seq) 连续、区间不重不漏，且与 consumed 工单一致；
    2. 每个封存阶段的冻结组校验和与当前/封存参数相符（params 给定时）；
    3. 事件日志中的 update 数与 update_log 相同且 update_seq 一一对应；
    4. 阶段状态机合法（closed 阶段训练条数等于确认条数）。
    """
    problems: list[str] = []
    db = journal.db
    stages = db.execute(
        "SELECT stage_id, phase, frozen_checksum_json, policy_json FROM stages ORDER BY stage_id"
    ).fetchall()
    updates = journal.list_updates()
    detail = {"stages": [], "updates": len(updates)}

    # 1) 更新日志连续性与 exactly-once
    for upd in updates:
        if upd["n_tickets"] != upd["last_ticket_seq"] - upd["first_ticket_seq"] + 1:
            problems.append(
                f"update {upd['update_seq']} 条数与序号区间不一致"
            )
    prev_last = {}
    for upd in updates:
        sid = upd["stage_id"]
        if sid in prev_last and upd["first_ticket_seq"] != prev_last[sid] + 1:
            problems.append(
                f"阶段 {sid} 更新区间在 seq {prev_last[sid]}→{upd['first_ticket_seq']} 断裂"
            )
        prev_last[sid] = upd["last_ticket_seq"]
    for sid, phase, frozen_json, _policy in stages:
        n_conf = journal.stage_size(sid)
        n_done = journal.consumed_ticket_count(sid)
        n_logged = db.execute(
            "SELECT COALESCE(SUM(n_tickets),0) FROM update_log WHERE stage_id=?", (sid,)
        ).fetchone()[0]
        detail["stages"].append(
            {"stage_id": sid, "phase": phase, "confirmed": n_conf,
             "consumed": n_done, "logged": n_logged}
        )
        if n_logged != n_done:
            problems.append(
                f"阶段 {sid}: update_log 工单累计 {n_logged} != consumed {n_done}"
            )
        if phase == "closed" and n_conf != n_done:
            problems.append(
                f"阶段 {sid} 已 closed 但训练未完成 ({n_done}/{n_conf})"
            )
        # 2) 冻结组校验和：以「该阶段最后一条更新记录」中的快照为准。
        # 不能用当前最终参数——后续阶段按新策略训练同名组是合法的，
        # 冻结承诺只在声明它的那个阶段内有效。
        if frozen_json:
            frozen = json.loads(frozen_json)
            stage_updates = [u for u in updates if u["stage_id"] == sid]
            if stage_updates:
                snapshot = stage_updates[-1]["checksums"]
                for group, digest in frozen.items():
                    if snapshot.get(group) != digest:
                        problems.append(
                            f"阶段 {sid} 冻结组 {group} 校验和在阶段内变化（冻结被破坏）"
                        )
            elif params is not None:
                # 零更新阶段：当前参数必须仍等于封存快照
                now = all_checksums(params)
                for group, digest in frozen.items():
                    if now[group] != digest:
                        problems.append(
                            f"阶段 {sid} 零更新但冻结组 {group} 校验和变化"
                        )

    # 3) 事件日志对账（按 update_seq 去重：崩溃重跑可能重复 emit 同一更新）
    if events_path is not None and Path(events_path).exists():
        events = read_events(events_path)
        ev_updates_all = [e for e in events if e["kind"] == "update"]
        seen, ev_updates = set(), []
        for e in ev_updates_all:
            seq = e["update_seq"]
            if seq in seen:
                continue
            seen.add(seq)
            ev_updates.append(e)
        if len(ev_updates) != len(updates):
            problems.append(
                f"事件 update 数(去重后) {len(ev_updates)} != 台账更新数 {len(updates)}"
            )
        else:
            ev_seqs = [e["update_seq"] for e in ev_updates]
            db_seqs = [u["update_seq"] for u in updates]
            if ev_seqs != db_seqs:
                problems.append("事件与台账的 update_seq 序列不一致")
            for ev, upd in zip(ev_updates, updates):
                if ev.get("stage_id") != upd["stage_id"]:
                    problems.append(f"update {upd['update_seq']} 阶段归属不一致")
                if abs(ev.get("mean_loss", 0.0) - upd["mean_loss"]) > 1e-12:
                    problems.append(f"update {upd['update_seq']} 损失记录不一致")
        if len(ev_updates_all) != len(ev_updates):
            detail["duplicate_update_events"] = len(ev_updates_all) - len(ev_updates)
        boundaries = {"begin_stage": 0, "seal": 0, "close_stage": 0}
        for e in events:
            if e["kind"] in boundaries:
                boundaries[e["kind"]] += 1
        detail["event_boundaries"] = boundaries
        if boundaries["seal"] > len(stages):
            problems.append("seal 事件数多于阶段数")

    counts = journal.counts()
    return ReconcileReport(
        ok=not problems,
        problems=problems,
        n_updates=len(updates),
        n_stages=len(stages),
        n_consumed=counts["consumed"],
        n_confirmed=counts["confirmed"],
        detail=detail,
    )

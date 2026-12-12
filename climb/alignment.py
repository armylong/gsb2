"""共有动作标记驱动的双记录对齐模型。

输入是一条路线的目录数据（``data/catalog.json`` 中的一个 route）：

* ``moves``            路线的规范动作目录（按攀爬顺序）；
* ``sessions[].markers``     两次（或多次）试做中、**两侧共有的动作标记**及其原始帧号；
* ``sessions[].moveFrames``  该次记录实际完成的全部规范动作的原始帧号（含一侧跳过的）；
* ``sessions[].skipped``    该次记录跳过的规范动作 id；
* ``sessions[].holds``       两个共有标记之间的停住区间；
* ``sessions[].clips``       只在该侧出现的片段（替代 beta、重试等）。

``build_alignment(route, sid_a, sid_b)`` 输出一条按时间/动作顺序展开的
``steps`` 轨道。每个 step 对每个被选记录给出：

* ``frames[sid]`` —— 该定位点在那次记录里的**原始帧号**（真实存在的帧下标）；
* 或不出现该键，并在 ``missing[sid]`` 中给出明确原因 —— 前端必须渲染缺失反馈，
  而不是保留上一个动作的画面。

帧映射在每条记录上单调不减；共有标记行严格落在两侧各自的标记原始帧上。
"""

from __future__ import annotations

from typing import Any

# 缺失原因的默认文案（数据里也可以给更具体的 reason）。
DEFAULT_MISSING_REASON = "这次记录在该位置没有对应画面"


class AlignmentError(ValueError):
    pass


def _move_index(route: dict[str, Any]) -> dict[str, int]:
    return {m["id"]: i for i, m in enumerate(route["moves"])}


def _move_label(route: dict[str, Any], move_id: str) -> str:
    for m in route["moves"]:
        if m["id"] == move_id:
            return f"{m.get('code', '')} {m['name']}".strip()
    return move_id


def _sample_range(start: int, end: int, target_step: int = 3) -> list[int]:
    """把一个帧区间抽样成若干个严格（或近似严格）递增的原始帧号。"""
    if end <= start:
        return [int(start)]
    span = end - start
    n = max(target_step, min(9, span // 3 + 1))
    frames = [round(start + span * k / (n - 1)) for k in range(n)]
    # 去重并保证单调（区间足够长时不会触发）。
    out: list[int] = []
    for f in frames:
        if not out or f > out[-1]:
            out.append(f)
        elif f == out[-1]:
            continue
    if not out or out[-1] < end:
        out.append(int(end))
    return out


class _Block:
    """对齐轨道中的一个语义块，展开为若干 slider 行。

    每个被选会话在块上的取帧方式三选一：
      * ``explicit[sid] = [帧号, ...]``  块的每一行对应一个确定原始帧；
      * ``warp`` 标记                    帧号由区间映射单调分配；
      * ``null`` + reason                该侧此行无画面。
    """

    def __init__(
        self,
        uid: str,
        kind: str,
        title: str,
        nrows: int,
        move_id: str | None = None,
        owner: str | None = None,
        interval: str | None = None,
    ) -> None:
        self.uid = uid
        self.kind = kind
        self.title = title
        self.nrows = nrows
        self.move_id = move_id
        self.owner = owner
        self.interval = interval
        self.explicit: dict[str, list[int]] = {}
        self.warp: set[str] = set()
        self.null_reason: dict[str, str] = {}

    def set_explicit(self, sid: str, frames: list[int]) -> "_Block":
        if len(frames) != self.nrows:
            # 点块 nrows=1；区间块按抽样长度设置 nrows。
            self.nrows = len(frames)
        self.explicit[sid] = list(frames)
        return self

    def set_warp(self, sid: str) -> "_Block":
        self.warp.add(sid)
        return self

    def set_null(self, sid: str, reason: str) -> "_Block":
        self.null_reason[sid] = reason
        return self


def _spec_of(sid: str, row: dict[str, Any]) -> tuple[str, int | None]:
    """返回某会话在某展开行上的取帧方式与显式帧。"""
    b: _Block = row["block"]
    if sid in b.explicit:
        return "explicit", int(b.explicit[sid][row["r"]])
    if sid in b.warp:
        return "warp", None
    return "null", None


def _materialize(
    blocks: list[_Block],
    sids: list[str],
    start_frames: dict[str, int],
    end_frames: dict[str, int],
) -> list[dict[str, Any]]:
    """把语义块展开成行，并为 warp 会话做单调帧分配。

    ``start_frames[sid]`` 是本段之前的锚点帧（上一个共有标记帧，或 0）；
    ``end_frames[sid]`` 是本段之后的锚点帧（下一个共有标记帧，或片尾帧）。
    显式帧是硬锚点；连续 warp 行在「上一已分配帧 -> 下一显式锚点（或段末锚点）」
    之间按 ``(k+1)/(n+1)`` 单调铺开，因此每条记录的帧号整体单调不减，
    且共有标记行总能严格落在数据给定的原始帧上。
    """
    rows: list[dict[str, Any]] = []
    for b in blocks:
        for r in range(b.nrows):
            rows.append({"block": b, "r": r, "frames": {}})

    for sid in sids:
        assigned: list[int | None] = [None] * len(rows)
        cursor = int(start_frames.get(sid, 0))
        i = 0
        while i < len(rows):
            kind, fixed = _spec_of(sid, rows[i])
            if kind == "null":
                i += 1
                continue
            if kind == "explicit":
                f = int(fixed)
                if f < cursor:
                    raise AlignmentError(
                        f"会话 {sid} 在块 {rows[i]['block'].uid} 的帧 {f} "
                        f"早于已分配帧 {cursor}，事件区间数据存在重叠/乱序"
                    )
                assigned[i] = f
                cursor = f
                i += 1
                continue

            # 连续 warp 行段。
            j = i
            while j < len(rows) and _spec_of(sid, rows[j])[0] == "warp":
                j += 1
            run_len = j - i

            # 段后第一个显式锚点帧；没有就用段末锚点。
            anchor = int(end_frames.get(sid, cursor))
            for k in range(j, len(rows)):
                kkind, kfixed = _spec_of(sid, rows[k])
                if kkind == "explicit":
                    anchor = int(kfixed)
                    break
                if kkind == "warp":
                    break  # 不应发生（warp 段已吃到边界）
            for k in range(run_len):
                if anchor <= cursor:
                    f = cursor  # 锚点过密：允许停在同一原始帧
                else:
                    f = round(cursor + (anchor - cursor) * (k + 1) / (run_len + 1))
                    f = max(cursor, min(anchor, f))
                assigned[i + k] = int(f)
            cursor = int(assigned[j - 1])
            i = j

        for idx, f in enumerate(assigned):
            if f is not None:
                rows[idx]["frames"][sid] = f

    return rows


def _reason_for_skip(route: dict[str, Any], sid: str, session: dict[str, Any], move_id: str) -> str:
    label = _move_label(route, move_id)
    date = session.get("date", sid)
    if move_id in session.get("skipped", []):
        return f"{date} 这次记录跳过了动作「{label}」，该侧没有对应帧"
    return f"{date} 这次记录没有完成动作「{label}」，该侧没有对应帧"


def build_alignment(route: dict[str, Any], sid_a: str, sid_b: str) -> dict[str, Any]:
    sessions_by_id = {s["id"]: s for s in route["sessions"]}
    if sid_a not in sessions_by_id or sid_b not in sessions_by_id:
        raise AlignmentError(f"未知试做记录: {sid_a}, {sid_b}")
    sa, sb = sessions_by_id[sid_a], sessions_by_id[sid_b]
    sids = [sid_a, sid_b]
    smap = {sid_a: sa, sid_b: sb}

    order = _move_index(route)
    move_ids = [m["id"] for m in route["moves"]]

    # 共有标记 = 两次记录的 markers 中都出现的规范动作，按路线顺序排列。
    common = [mid for mid in move_ids if mid in sa.get("markers", {}) and mid in sb.get("markers", {})]
    if len(common) < 2:
        raise AlignmentError("两条记录之间至少需要两个共有动作标记才能定位")

    steps: list[dict[str, Any]] = []
    entries: list[dict[str, Any]] = []

    def add_step(
        *,
        kind: str,
        title: str,
        frames: dict[str, int] | None = None,
        missing: dict[str, str] | None = None,
        move_id: str | None = None,
        unit_id: str | None = None,
        owner: str | None = None,
        group: str | None = None,
        entry: dict[str, Any] | None = None,
    ) -> int:
        i = len(steps)
        row: dict[str, Any] = {"i": i, "kind": kind, "title": title}
        if move_id:
            row["moveId"] = move_id
        if unit_id:
            row["unitId"] = unit_id
        if owner:
            row["owner"] = owner
        if group:
            row["group"] = group
        if frames:
            row["frames"] = {sid: int(f) for sid, f in frames.items() if f is not None}
        if missing:
            row["missing"] = missing
        steps.append(row)
        if entry is not None:
            entry["step"] = i
            entries.append(entry)
        return i

    def add_marker(mid: str) -> int:
        frames = {sid: int(smap[sid]["markers"][mid]) for sid in sids}
        label = _move_label(route, mid)
        return add_step(
            kind="marker",
            title=f"共有标记 · {label}",
            frames=frames,
            move_id=mid,
            group=label,
            entry={
                "id": f"marker-{mid}",
                "type": "marker",
                "moveId": mid,
                "title": label,
                "frames": dict(frames),
            },
        )

    # ---- 片头：0 帧 -> 第一个共有标记（通常是 C01 起步）----
    first = common[0]
    first_frames = {sid: int(smap[sid]["markers"][first]) for sid in sids}
    lead_blocks = [_Block("lead-travel", "travel", f"开场行进 · 前往 {_move_label(route, first)}", 5)]
    for sid in sids:
        lead_blocks[0].set_warp(sid)
    lead_rows = _materialize(lead_blocks, sids, start_frames={sid: 0 for sid in sids}, end_frames=first_frames)
    for row in lead_rows:
        b = row["block"]
        add_step(kind="travel", title=b.title, frames=row["frames"], group="开场")
    add_marker(first)

    # ---- 相邻共有标记之间的区间 ----
    for ci in range(len(common) - 1):
        p, q = common[ci], common[ci + 1]
        p_label, q_label = _move_label(route, p), _move_label(route, q)
        group = f"{p_label} → {q_label}"
        p_frames = {sid: int(smap[sid]["markers"][p]) for sid in sids}
        q_frames = {sid: int(smap[sid]["markers"][q]) for sid in sids}

        # 区间内、按规范顺序位于 p/q 之间的动作（可能被一侧跳过）。
        interior_moves = [mid for mid in move_ids if order[p] < order[mid] < order[q]]

        # 收集语义块：区间行进 + 内部动作 + 停住 + 单侧片段，按 slot 排序。
        semantic: list[tuple[int, _Block, dict[str, Any] | None]] = []
        slot = 0

        travel_in = _Block(f"{p}-{q}-travel-in", "travel", f"离开 {p_label}", 4, interval=group)
        for sid in sids:
            travel_in.set_warp(sid)
        semantic.append((slot, travel_in, None))
        slot += 10

        # 内部规范动作块（点块，精确原始帧）。
        for mid in interior_moves:
            b = _Block(f"move-{mid}", "move", _move_label(route, mid), 1, move_id=mid, interval=group)
            entry_meta = {
                "id": f"move-{mid}",
                "type": "move",
                "moveId": mid,
                "title": _move_label(route, mid),
                "group": group,
            }
            for sid in sids:
                if mid in smap[sid].get("moveFrames", {}):
                    b.set_explicit(sid, [int(smap[sid]["moveFrames"][mid])])
                else:
                    b.set_null(sid, _reason_for_skip(route, sid, smap[sid], mid))
            semantic.append((slot, b, entry_meta))
            slot += 10

        # 停住与单侧片段（数据里按 between=[p,q] 挂在会话上）。
        specials: list[dict[str, Any]] = []
        for sid in sids:
            sess = smap[sid]
            for h in sess.get("holds", []):
                if h.get("between") == [p, q]:
                    specials.append({"kind": "hold", "owner": sid, "spec": h})
            for c in sess.get("clips", []):
                if c.get("between") == [p, q]:
                    specials.append({"kind": "clip", "owner": sid, "spec": c})
        specials.sort(key=lambda x: (x["spec"].get("slot", 0), x["owner"]))

        for sp in specials:
            sid = sp["owner"]
            sess = smap[sid]
            spec = sp["spec"]
            uid = spec["id"]
            if sp["kind"] == "hold":
                frames = _sample_range(int(spec["start"]), int(spec["end"]))
                b = _Block(uid, "hold", spec["title"], len(frames), owner=sid, interval=group)
                b.set_explicit(sid, frames)
                # 停住时另一侧仍在攀爬：做区间映射，不给缺失反馈。
                for other in sids:
                    if other != sid:
                        b.set_warp(other)
                entry_meta = {
                    "id": uid,
                    "type": "hold",
                    "title": spec["title"],
                    "group": group,
                    "sessionId": sid,
                    "range": [int(spec["start"]), int(spec["end"])],
                }
            else:
                frames = _sample_range(int(spec["start"]), int(spec["end"]))
                b = _Block(uid, "clip", spec["title"], len(frames), owner=sid, interval=group)
                b.set_explicit(sid, frames)
                for other in sids:
                    if other != sid:
                        other_date = smap[other].get("date", other)
                        b.set_null(
                            other,
                            f"这是 {sess.get('date', sid)} 那次记录独有的片段，"
                            f"{other_date} 的记录在同一区间没有对应画面",
                        )
                entry_meta = {
                    "id": uid,
                    "type": "clip",
                    "title": spec["title"],
                    "group": group,
                    "sessionId": sid,
                    "range": [int(spec["start"]), int(spec["end"])],
                }
            semantic.append((int(spec.get("slot", slot)), b, entry_meta))
            slot += 10

        semantic.sort(key=lambda x: x[0])

        travel_out = _Block(f"{p}-{q}-travel-out", "travel", f"接近 {q_label}", 4, interval=group)
        for sid in sids:
            travel_out.set_warp(sid)
        semantic.append((10_000, travel_out, None))

        blocks = [b for _, b, _ in semantic]
        metas = [meta for _, _, meta in semantic]
        rows = _materialize(blocks, sids, start_frames=p_frames, end_frames=q_frames)

        # 按语义块逐块发射展开行；目录条目锚定在该块的第一行（= 滑块定位点）。
        row_cursor = 0
        for b, meta in zip(blocks, metas):
            block_rows = rows[row_cursor:row_cursor + b.nrows]
            row_cursor += b.nrows
            for br, row in enumerate(block_rows):
                missing = {sid: b.null_reason[sid] for sid in sids if sid in b.null_reason}
                # 每个块的导航条目只在首行注册一次。
                entry = dict(meta) if (meta is not None and br == 0) else None
                add_step(
                    kind=b.kind,
                    title=b.title,
                    frames=row["frames"],
                    missing=missing or None,
                    move_id=b.move_id,
                    unit_id=b.uid,
                    owner=b.owner,
                    group=group,
                    entry=entry,
                )
        add_marker(q)

    # ---- 片尾：最后一个共有标记 -> 末帧 ----
    last = common[-1]
    last_frames = {sid: int(smap[sid]["frameCount"]) - 1 for sid in sids}
    tail_blocks = [_Block("tail-travel", "travel", "登顶后收尾", 5)]
    for sid in sids:
        tail_blocks[0].set_warp(sid)
    tail_start = {sid: int(smap[sid]["markers"][last]) for sid in sids}
    tail_rows = _materialize(tail_blocks, sids, start_frames=tail_start, end_frames=last_frames)
    for row in tail_rows:
        add_step(kind="travel", title=row["block"].title, frames=row["frames"], group="收尾")

    return {
        "routeId": route["id"],
        "a": sid_a,
        "b": sid_b,
        "common": common,
        "sessions": [
            {
                "id": s["id"],
                "date": s["date"],
                "weekday": s.get("weekday", ""),
                "title": s.get("title", ""),
                "fps": s.get("fps", 15),
                "frameCount": s["frameCount"],
            }
            for s in [sa, sb]
        ],
        "steps": steps,
        "entries": entries,
    }


def resolve_step_for_frame(align: dict[str, Any], sid: str, frame: int) -> int | None:
    """笔记重开时，按「那次记录 + 原始帧号」找回轨道行。

    优先精确匹配；停住区间抽样可能多行动画同一帧时取第一行。
    """
    for step in align["steps"]:
        if step.get("frames", {}).get(sid) == frame:
            return step["i"]
    # 退而求其次：最近的帧。
    best: tuple[int, int] | None = None
    for step in align["steps"]:
        f = step.get("frames", {}).get(sid)
        if f is None:
            continue
        d = abs(f - frame)
        if best is None or d < best[0]:
            best = (d, step["i"])
    return best[1] if best else None

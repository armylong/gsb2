"""分轨分段模型: 把 CUE 表 + 总帧数变成可执行的切分计划。

时间轴上的三类 *原子段* (彼此首尾相接, 铺满 [0, total)):

    lead    卷首到第一轨前导/正式起点之间, 不属于任何歌
    pregap  某轨 INDEX 00 到 INDEX 01 之间, 是该歌的前导
    body    某轨 INDEX 01 到下一个边界之间, 是该歌的主体

两种拆法 (整个计划只有这一个开关, 界面与导出共用):

    MODE_CURRENT ("前导跟当前轨")
        每轨文件 = 自己的 pregap + 自己的 body;
        卷首 lead 按开关单独保存或丢弃。

    MODE_PREV    ("前导跟前一轨")
        第 i 轨文件 = body(i) + 下一轨的 pregap(i+1);
        卷首 [0, s1) (含第一轨自己的 pregap) 按开关单独保存或丢弃。

切分计划用半开区间 [start, end) 表达, 相邻段 end == 下一段 start,
从 0 铺到 total_frames, 因此结构上保证不重不漏; verify 模块再做
字节级实证。
"""

from __future__ import annotations

from dataclasses import dataclass, field

from .cue import CueSheet

MODE_CURRENT = "current"   # 前导归当前轨 (常见 HTOA 独立之外的做法)
MODE_PREV = "prev"         # 前导归前一轨尾 (符合 Red Book 刻录习惯)
ALL_MODES = (MODE_CURRENT, MODE_PREV)

REGION_LEAD = "lead"
REGION_PREGAP = "pregap"
REGION_BODY = "body"

REGION_LABELS = {
    REGION_LEAD: "卷首段",
    REGION_PREGAP: "前导",
    REGION_BODY: "主体",
}


@dataclass(frozen=True)
class Region:
    """时间轴上的原子段, 不可变。"""

    start: int
    end: int
    kind: str                              # lead / pregap / body
    track_number: int | None               # lead 为 None
    target_index: int | None               # 将写入的输出文件序号; None=丢弃
    drop_reason: str | None = None

    @property
    def length(self) -> int:
        return self.end - self.start

    def contains(self, frame: int) -> bool:
        return self.start <= frame < self.end


@dataclass(frozen=True)
class OutputFile:
    """一个将要写出的文件。"""

    index: int
    name: str
    start: int
    end: int
    pieces: tuple[tuple[int, int, str, int | None], ...]  # (起,止,类型,轨号)
    track_numbers: tuple[int, ...]
    is_lead_only: bool

    @property
    def length(self) -> int:
        return self.end - self.start


@dataclass
class SplitPlan:
    mode: str
    total_frames: int
    regions: list[Region]
    outputs: list[OutputFile]
    save_lead: bool

    def region_at(self, frame: int) -> Region | None:
        """定位帧所在原子段 (frame == total 时返回最后一段的贴边位置)。"""
        if frame < 0 or frame > self.total_frames:
            return None
        for r in self.regions:
            if r.contains(frame):
                return r
        if frame == self.total_frames and self.regions:
            return self.regions[-1]
        return None

    def output_at(self, frame: int) -> OutputFile | None:
        r = self.region_at(frame)
        if r is None or r.target_index is None:
            return None
        return self.outputs[r.target_index]

    def written_frames(self) -> int:
        return sum(
            r.length for r in self.regions if r.target_index is not None
        )

    def dropped_frames(self) -> int:
        return sum(
            r.length for r in self.regions if r.target_index is None
        )


@dataclass(frozen=True)
class Position:
    """时间尺上一个播放/拖动位置的完整归属信息 (三种时间同源)。"""

    frame: int
    time: float                       # 全卷秒
    region: Region | None
    track_number: int | None          # 归属/最近曲目
    track_local_frame: int | None     # 相对该轨 INDEX 01 的帧 (前导里为负)
    is_pregap: bool
    is_lead: bool

    @property
    def track_local_time(self) -> float | None:
        if self.track_local_frame is None:
            return None
        rate = self._rate
        return self.track_local_frame / rate

    _rate: int = field(default=44100)


def _safe_name(text: str, fallback: str) -> str:
    text = (text or "").strip()
    for ch in '/\\:*?"<>|':
        text = text.replace(ch, "_")
    text = text.strip(". ")
    return text or fallback


def build_plan(
    sheet: CueSheet,
    total_frames: int,
    mode: str,
    save_lead: bool,
) -> SplitPlan:
    """根据 CUE 表构造切分计划。

    调用前应已通过 :func:`cuesplitter.cue.validate` (无 issue),
    这里只处理结构良好的表。
    """
    if mode not in ALL_MODES:
        raise ValueError(f"未知拆法 {mode!r}")
    tracks = [t for t in sheet.tracks if t.start_index is not None]
    if not tracks:
        raise ValueError("没有任何带 INDEX 01 的曲目, 无法构造计划")

    # ---- 1. 切原子段 --------------------------------------------------
    regions: list[Region] = []
    first_start = tracks[0].start_index.frame
    first_pregap = (
        tracks[0].pregap_index.frame
        if tracks[0].pregap_index is not None
        else first_start
    )

    def add(lo: int, hi: int, kind: str, tn: int | None) -> None:
        if hi > lo:  # 零长度段不进计划
            regions.append(Region(lo, hi, kind, tn, target_index=None))

    # 卷首 lead: [0, 第一轨前导起点或正式起点)
    add(0, first_pregap, REGION_LEAD, None)
    # 第一轨自己的前导
    add(first_pregap, first_start, REGION_PREGAP, tracks[0].number)

    for i, trk in enumerate(tracks):
        s = trk.start_index.frame
        if i + 1 < len(tracks):
            nxt = tracks[i + 1]
            p_next = (
                nxt.pregap_index.frame
                if nxt.pregap_index is not None
                else nxt.start_index.frame
            )
            s_next = nxt.start_index.frame
            add(s, p_next, REGION_BODY, trk.number)
            add(p_next, s_next, REGION_PREGAP, nxt.number)
        else:
            add(s, total_frames, REGION_BODY, trk.number)

    # ---- 2. 原子段归并到输出文件 --------------------------------------
    outputs: list[OutputFile] = []

    def make_output(
        name: str,
        pieces_regions: list[Region],
        track_numbers: tuple[int, ...],
        lead_only: bool,
    ) -> OutputFile:
        idx = len(outputs)
        out = OutputFile(
            index=idx,
            name=name,
            start=pieces_regions[0].start,
            end=pieces_regions[-1].end,
            pieces=tuple(
                (r.start, r.end, r.kind, r.track_number)
                for r in pieces_regions
            ),
            track_numbers=track_numbers,
            is_lead_only=lead_only,
        )
        for r in pieces_regions:
            regions[regions.index(r)] = Region(
                r.start, r.end, r.kind, r.track_number, target_index=idx
            )
        outputs.append(out)
        return out

    if mode == MODE_CURRENT:
        # 卷首 lead 单独成文件 (可选)
        lead_regions = [r for r in regions if r.kind == REGION_LEAD]
        if lead_regions:
            if save_lead:
                make_output(
                    "00_lead.wav", lead_regions, (), lead_only=True
                )
            else:
                _drop(regions, lead_regions, "未勾选保存卷首段")
        # 每轨: 自己的 pregap (若有) + body
        for i, trk in enumerate(tracks, start=1):
            own = [
                r
                for r in regions
                if r.track_number == trk.number
                and r.kind in (REGION_PREGAP, REGION_BODY)
            ]
            name = f"{i:02d}_" + _safe_name(
                trk.title, f"track_{trk.number:02d}"
            ) + ".wav"
            make_output(name, own, (trk.number,), lead_only=False)

    else:  # MODE_PREV
        # 卷首 [0, s1): lead + 第一轨 pregap, 一起算卷首文件
        head = [
            r
            for r in regions
            if r.kind == REGION_LEAD
            or (r.kind == REGION_PREGAP and r.track_number == tracks[0].number)
        ]
        if head:
            if save_lead:
                make_output("00_lead.wav", head, (), lead_only=True)
            else:
                _drop(
                    regions,
                    head,
                    "未勾选保存卷首段 (含第一轨前导, 前导归前一轨模式下"
                    "它前面没有歌可跟)",
                )
        # 第 i 轨: body(i) + 下一轨 pregap
        for i, trk in enumerate(tracks, start=1):
            pieces = [
                r for r in regions
                if r.kind == REGION_BODY and r.track_number == trk.number
            ]
            if i < len(tracks):
                nxt = tracks[i]  # 0-based: 下一首
                pieces += [
                    r for r in regions
                    if r.kind == REGION_PREGAP
                    and r.track_number == nxt.number
                ]
            name = f"{i:02d}_" + _safe_name(
                trk.title, f"track_{trk.number:02d}"
            ) + ".wav"
            make_output(name, pieces, (trk.number,), lead_only=False)

    plan = SplitPlan(
        mode=mode,
        total_frames=total_frames,
        regions=regions,
        outputs=outputs,
        save_lead=save_lead,
    )
    _assert_partition(plan)
    return plan


def _drop(
    all_regions: list[Region],
    targets: list[Region],
    reason: str,
) -> None:
    for j, r in enumerate(all_regions):
        if r in targets:
            all_regions[j] = Region(
                r.start, r.end, r.kind, r.track_number,
                target_index=None, drop_reason=reason,
            )


def _assert_partition(plan: SplitPlan) -> None:
    """结构性自检: 原子段必须从 0 严丝合缝铺到 total。"""
    rs = plan.regions
    assert rs, "计划为空"
    assert rs[0].start == 0, f"起点不是 0: {rs[0]}"
    assert rs[-1].end == plan.total_frames, "终点不是总帧数"
    for a, b in zip(rs, rs[1:]):
        assert a.end == b.start, f"区间断裂/重叠: {a} -> {b}"


def locate(
    plan: SplitPlan,
    sheet: CueSheet,
    frame: int,
    sample_rate: int,
) -> Position:
    """给出某帧在时间尺上的完整归属 (时间尺三种读数同源)。"""
    frame = max(0, min(frame, plan.total_frames))
    region = plan.region_at(frame)
    track_no: int | None = None
    local: int | None = None

    if region is not None and region.track_number is not None:
        track_no = region.track_number
    else:
        # lead 段: 以第一轨为参照给负的轨内时间
        track_no = sheet.tracks[0].number if sheet.tracks else None

    if track_no is not None:
        trk = next(t for t in sheet.tracks if t.number == track_no)
        local = frame - trk.start_index.frame

    return Position(
        frame=frame,
        time=frame / sample_rate,
        region=region,
        track_number=track_no,
        track_local_frame=local,
        is_pregap=region is not None and region.kind == REGION_PREGAP,
        is_lead=region is not None and region.kind == REGION_LEAD,
        _rate=sample_rate,
    )


def format_clock(seconds: float) -> str:
    """秒 -> ``HH:MM:SS.mmm`` (时间尺显示用)。"""
    if seconds < 0:
        return "-" + format_clock(-seconds)
    total_ms = int(round(seconds * 1000))
    ms = total_ms % 1000
    total_s = total_ms // 1000
    h, rem = divmod(total_s, 3600)
    m, s = divmod(rem, 60)
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"


def format_frame_clock(frame: int, sample_rate: int) -> str:
    return format_clock(frame / sample_rate)

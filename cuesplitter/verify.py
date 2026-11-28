"""按 :class:`SplitPlan` 导出分轨, 并做字节级接回验证。

验证回答需求 5 的两个问题:

* 有没有 *漏读* —— 应写的帧是否都出现在某个输出里;
* 有没有 *重读* —— 同一源帧是否被写进两个文件 / 同一文件两次。

手段: 从每个输出 WAV 按它声明的 (源帧区间 -> 文件内偏移) 映射逐段抽字节,
与源 WAV 同区间比对, 再把所有已写区间排序, 检查它们与计划集合完全相等、
互不重叠、首尾相接。
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from pathlib import Path

from . import wavio
from .model import SplitPlan


@dataclass
class ExportResult:
    name: str
    path: Path
    frames: int
    start: int
    end: int
    sha1: str


@dataclass
class VerifyReport:
    ok: bool
    total_source_frames: int
    written_frames: int
    missing_ranges: list[tuple[int, int]] = field(default_factory=list)
    overlap_ranges: list[tuple[int, int]] = field(default_factory=list)
    byte_mismatches: list[str] = field(default_factory=list)
    boundary_checks: list[str] = field(default_factory=list)
    files: list[ExportResult] = field(default_factory=list)

    def summary(self) -> str:
        lines = [
            f"源 WAV 总帧数: {self.total_source_frames}",
            f"计划写出帧数: {self.written_frames}",
            f"输出文件数:   {len(self.files)}",
        ]
        if self.ok:
            lines.append("结论: 接回校验通过, 无漏读、无重读、字节一致。")
        else:
            lines.append("结论: 校验失败:")
            lines += [f"  - {m}" for m in self.byte_mismatches]
            lines += [f"  - 漏读区间 {a}..{b}" for a, b in self.missing_ranges]
            lines += [f"  - 重读区间 {a}..{b}" for a, b in self.overlap_ranges]
        lines.extend(f"  · {b}" for b in self.boundary_checks)
        return "\n".join(lines)


def export_plan(
    reader: wavio.WaveReader,
    plan: SplitPlan,
    out_dir: str | Path,
    progress=None,
) -> list[ExportResult]:
    """按计划写出全部输出文件。

    progress: 可选回调 (已写帧数, 总帧数), GUI 接进度条。
    每个 OutputFile 的 pieces 直接从源 WAV 对应帧区间拷贝原始字节,
    不经过任何重采样/缩放。
    """
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    results: list[ExportResult] = []
    total = plan.written_frames()
    done = 0

    for of in plan.outputs:
        chunks: list[bytes] = []
        hasher = hashlib.sha1()
        for lo, hi, _kind, _tn in of.pieces:
            data = reader.read_frames(lo, hi - lo)
            chunks.append(data)
            hasher.update(data)
            done += hi - lo
            if progress is not None:
                progress(done, total)
        path = out / of.name
        frames = wavio.write_wav(path, reader.fmt, chunks)
        if frames != of.length:
            raise RuntimeError(
                f"{of.name}: 写出 {frames} 帧与计划 {of.length} 帧不符"
            )
        results.append(
            ExportResult(
                name=of.name,
                path=path,
                frames=frames,
                start=of.start,
                end=of.end,
                sha1=hasher.hexdigest(),
            )
        )
    return results


def verify_roundtrip(
    reader: wavio.WaveReader,
    plan: SplitPlan,
    out_dir: str | Path,
) -> VerifyReport:
    """导出后重开每个输出 WAV, 与源做逐区间字节比对 + 覆盖检查。"""
    out = Path(out_dir)
    report = VerifyReport(
        ok=True,
        total_source_frames=reader.fmt.nframes,
        written_frames=plan.written_frames(),
    )

    written: list[tuple[int, int]] = []
    fs = reader.fmt.frame_size

    for of in plan.outputs:
        path = out / of.name
        if not path.exists():
            report.ok = False
            report.byte_mismatches.append(f"{of.name}: 文件不存在")
            continue
        with wavio.WaveReader(path) as chk:
            if chk.fmt.framerate != reader.fmt.framerate:
                report.ok = False
                report.byte_mismatches.append(
                    f"{of.name}: 采样率 {chk.fmt.framerate} 与源不一致"
                )
            if chk.fmt.nchannels != reader.fmt.nchannels or (
                chk.fmt.sampwidth != reader.fmt.sampwidth
            ):
                report.ok = False
                report.byte_mismatches.append(
                    f"{of.name}: 声道/位深与源不一致"
                )
            if chk.fmt.nframes != of.length:
                report.ok = False
                report.byte_mismatches.append(
                    f"{of.name}: 帧数 {chk.fmt.nframes} != 计划 {of.length}"
                )

            # 文件内偏移 = 该 piece 之前所有 piece 的帧数之和
            offset = 0
            for lo, hi, kind, _tn in of.pieces:
                length = hi - lo
                src = reader.read_frames(lo, length)
                got = chk.read_frames(offset, length)
                if got != src:
                    report.ok = False
                    mismatch = _first_diff(src, got)
                    report.byte_mismatches.append(
                        f"{of.name}: 源帧 {lo}+{mismatch} 处字节不一致 "
                        f"({kind} 段)"
                    )
                written.append((lo, hi))
                offset += length

            # 头尾贴边检查 (需求 4: 出口重新读 wav 检查头尾采样)
            head = chk.read_frames(0, min(1, chk.fmt.nframes))
            tail_from = max(0, chk.fmt.nframes - 1)
            tail = chk.read_frames(tail_from, chk.fmt.nframes - tail_from)
            src_head = reader.read_frames(of.start, 1)
            src_tail = reader.read_frames(of.end - 1, 1)
            head_ok = head == src_head
            tail_ok = tail == src_tail
            report.boundary_checks.append(
                f"{of.name} 帧[{of.start}..{of.end}) "
                f"头采样{'一致' if head_ok else '不一致'} / "
                f"尾采样{'一致' if tail_ok else '不一致'} "
                f"(每帧 {fs} 字节)"
            )
            if not (head_ok and tail_ok):
                report.ok = False
        report.files = [
            ExportResult(
                name=of.name, path=out / of.name,
                frames=of.length, start=of.start, end=of.end, sha1="",
            )
            for of in plan.outputs
        ]

    # ---- 覆盖检查: 排序后逐段看相接关系 -------------------------------
    written_sorted = sorted(written)
    # 同一帧被写两次 (含同文件/跨文件)
    for (a1, b1), (a2, b2) in zip(written_sorted, written_sorted[1:]):
        if a2 < b1:
            report.ok = False
            report.overlap_ranges.append((a2, min(b1, b2)))

    for lo, hi in written_sorted:
        if hi > reader.fmt.nframes or lo < 0 or lo >= hi:
            report.ok = False
            report.byte_mismatches.append(
                f"输出区间 [{lo}, {hi}) 超出源范围或为空"
            )

    # 漏读/重读用区间集合与计划集合直接比对, 不按帧开数组 (长卷友好)
    planned_ranges = sorted(
        (r.start, r.end)
        for r in plan.regions
        if r.target_index is not None
    )
    if _ranges_equal(planned_ranges, written_sorted):
        pass
    else:
        report.ok = False
        merged_actual = _merge_ranges(written_sorted)
        merged_planned = _merge_ranges(planned_ranges)
        for lo, hi in _subtract_ranges(merged_planned, merged_actual):
            report.missing_ranges.append((lo, hi))
        extra = _subtract_ranges(merged_actual, merged_planned)
        if extra:
            report.byte_mismatches.append(
                f"有 {sum(b - a for a, b in extra)} 帧不在任何计划输出"
                "区间内 (疑似重读/越界写)"
            )

    return report


def _merge_ranges(ranges: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """合并相交/相接区间。"""
    if not ranges:
        return []
    out = [list(ranges[0])]
    for lo, hi in sorted(ranges):
        if lo <= out[-1][1]:
            out[-1][1] = max(out[-1][1], hi)
        else:
            out.append([lo, hi])
    return [(a, b) for a, b in out]


def _ranges_equal(
    a: list[tuple[int, int]], b: list[tuple[int, int]]
) -> bool:
    return _merge_ranges(a) == _merge_ranges(b)


def _subtract_ranges(
    base: list[tuple[int, int]], remove: list[tuple[int, int]]
) -> list[tuple[int, int]]:
    """base 集合减去 remove 集合, 返回差集区间。"""
    result: list[tuple[int, int]] = []
    j = 0
    for lo, hi in base:
        cur = lo
        while cur < hi:
            while j < len(remove) and remove[j][1] <= cur:
                j += 1
            if j >= len(remove) or remove[j][0] >= hi:
                result.append((cur, hi))
                break
            rlo, rhi = remove[j]
            if rlo > cur:
                result.append((cur, min(rlo, hi)))
            cur = max(cur, rhi)
    return result


def _first_diff(a: bytes, b: bytes) -> int:
    for i, (x, y) in enumerate(zip(a, b)):
        if x != y:
            return i
    return min(len(a), len(b))

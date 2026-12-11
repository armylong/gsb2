"""Python-facing API for the scalefast native scanner.

Typical use::

    from scalefast import Segment, Calibration, analyze_batch, analyze_segment

    report = analyze_batch(raw, valid, segments, spans=[1, 2, 4, 8])

``raw`` is a signed integer NumPy array (int16/int32/int64) and ``valid`` a
uint8/bool mask (1 = observed). The native call is zero-copy for both arrays;
the only Python-side work is descriptor packing and result assembly.
"""
from __future__ import annotations

from dataclasses import replace
from typing import Sequence

import numpy as np

from ._native import NativeEngine, ScaleFastError, ScaleSegmentStruct, engine
from .model import (
    BatchReport,
    Calibration,
    MODE_CODES,
    MODE_NAMES,
    POLICY_CODES,
    POLICY_NAMES,
    Segment,
    SegmentReport,
    Tie,
    format_fixed,
    make_span_result,
)

__all__ = [
    "analyze_batch",
    "analyze_segment",
    "prepare_inputs",
    "ScaleFastError",
]


def prepare_inputs(raw, valid) -> tuple[np.ndarray, np.ndarray]:
    """Validate and normalize the sample arrays (contiguous, typed)."""
    raw_arr = np.asarray(raw)
    if raw_arr.ndim != 1:
        raise ScaleFastError("raw must be a 1-D array of positions")
    if not np.issubdtype(raw_arr.dtype, np.signedinteger):
        raise ScaleFastError(
            f"raw must be signed integer (int16/int32/int64), got {raw_arr.dtype}"
        )
    raw_arr = np.ascontiguousarray(raw_arr)

    valid_arr = np.asarray(valid)
    if valid_arr.ndim != 1 or valid_arr.shape[0] != raw_arr.shape[0]:
        raise ScaleFastError("valid must be a 1-D mask with the same length as raw")
    if valid_arr.dtype == np.bool_:
        valid_arr = valid_arr.view(np.uint8)
    else:
        valid_arr = np.ascontiguousarray(valid_arr, dtype=np.uint8)
    if not np.all((valid_arr == 0) | (valid_arr == 1)):
        raise ScaleFastError("valid must contain only 0/1")
    return raw_arr, np.ascontiguousarray(valid_arr, dtype=np.uint8)


def _resolve_decimals(segments: Sequence[Segment], decimals: int | None) -> int:
    if decimals is None:
        return max(int(s.calibration.decimals) for s in segments)
    d = int(decimals)
    if d < 0 or d > 12:
        raise ValueError("decimals must be in [0, 12]")
    return d


def _pack_segments(segments: Sequence[Segment], decimals: int):
    structs: list[ScaleSegmentStruct] = []
    prepared = []  # (Segment, gain_q, offset_q)
    seen_ids: set[int] = set()
    for s in segments:
        if not isinstance(s, Segment):
            raise TypeError("segments must be scalefast.Segment instances")
        if s.segment_id in seen_ids:
            raise ValueError(f"duplicate segment_id {s.segment_id}")
        seen_ids.add(s.segment_id)
        gq, oq = s.calibration.coeffs_at(decimals)
        if s.end > 1 << 62:
            raise ValueError("segment range too large")
        structs.append(ScaleSegmentStruct(
            start=int(s.start), end=int(s.end),
            gain_q=gq, offset_q=oq,
            segment_id=int(s.segment_id), port_id=int(s.port),
        ))
        prepared.append((s, gq, oq))
    return structs, prepared


def _build_report(view, spans: np.ndarray, segments: Sequence[Segment],
                  prepared, decimals: int, mode_code: int,
                  policy_code: int, n_reported: int,
                  report_order: Sequence[int] | None) -> BatchReport:
    nspan = int(spans.size)
    seg_reports: dict[int, SegmentReport] = {}

    for oi in range(view.result_count):
        r = view.result(oi)
        wi = oi % nspan
        si = int(r.segment_index)
        seg_meta, gq, oq = prepared[si]
        w = int(spans[wi])
        if int(r.span) != w:
            # The ABI reports the span value; a mismatch means a binding bug.
            raise ScaleFastError(
                f"span ordering mismatch at group {oi}: expected {w}, got {r.span}")

        off = int(r.tie_offset)
        cnt = int(r.tie_count)
        if cnt < 0 or off < 0 or off + cnt > view.tie_starts_np.shape[0]:
            raise ScaleFastError("native returned inconsistent tie offsets")
        tie_starts = view.tie_starts_np[off:off + cnt]
        tie_deltas = view.tie_deltas_np[off:off + cnt]
        ties = tuple(
            Tie(
                start=int(st),
                end=int(st) + w,
                delta_q=int(dq),
                delta_text=format_fixed(int(dq), decimals),
            )
            for st, dq in zip(tie_starts, tie_deltas)
        )
        span_result: SpanResult = make_span_result(
            span=w, mode_code=mode_code, policy_code=policy_code,
            status_code=int(r.status),
            best_delta_q=int(r.best_delta_q) if r.status == 0 else None,
            best_start=int(r.best_start) if r.status == 0 else None,
            best_end=int(r.best_end) if r.status == 0 else None,
            gap_count=int(r.gap_count),
            ties=ties,
            decimals=decimals,
        )
        existing = seg_reports.get(si)
        if existing is None:
            seg_reports[si] = SegmentReport(
                segment_id=int(seg_meta.segment_id),
                port=int(seg_meta.port),
                start=int(seg_meta.start), end=int(seg_meta.end),
                gain_q=gq, offset_q=oq, decimals=decimals,
                spans=[span_result],
            )
        else:
            seg_reports[si] = replace(existing, spans=(*existing.spans, span_result))

    if report_order is not None:
        ordered_idx = list(report_order)
    else:
        ordered_idx = list(range(len(segments)))
    reports = tuple(seg_reports[si] for si in ordered_idx)
    return BatchReport(
        spans=tuple(int(w) for w in spans),
        mode=MODE_NAMES[mode_code],
        policy=POLICY_NAMES[policy_code],
        decimals=decimals,
        segments=reports,
    )


def analyze_batch(
    raw,
    valid,
    segments: Sequence[Segment],
    spans: Sequence[int],
    *,
    mode: str = "signed_max",
    missing: str = "pair",
    threads: int = 0,
    decimals: int | None = None,
    report_indices: Sequence[int] | np.ndarray | None = None,
    attr_range: tuple[int, int] | None = None,
    eng: NativeEngine | None = None,
) -> BatchReport:
    """Scan every segment for every span in one native call.

    Parameters
    ----------
    raw, valid:
        Signed integer readings and 0/1 validity mask on the shared line.
    segments:
        Ordered, sorted, non-overlapping :class:`Segment` descriptors; they may
        be adjacent (a calibration handoff) and may belong to different ports.
    spans:
        Window endpoint distances W (candidate interval ``[s, s+W]``).
    mode:
        ``"signed_max"`` (default, greatest signed increment),
        ``"signed_min"`` or ``"abs_max"``.
    missing:
        ``"pair"`` (default; require both endpoints valid) or ``"complete"``
        (require every position in the interval valid). Invalid readings are
        never used as zero.
    threads:
        0 = native decides (hardware concurrency), 1 = serial.
    decimals:
        Shared fixed-point resolution. Defaults to the largest per-calibration
        ``decimals`` (6 unless specified).
    report_indices / attr_range:
        Advanced sharding hooks (segment subset / candidate-start attribution
        window). Normal callers leave them unset.
    """
    if mode not in MODE_CODES:
        raise ValueError(f"unknown mode {mode!r}; choose from {sorted(MODE_CODES)}")
    if missing not in POLICY_CODES:
        raise ValueError(f"unknown missing policy {missing!r}; choose from {sorted(POLICY_CODES)}")
    if not segments:
        raise ValueError("segments must be non-empty")

    raw_arr, valid_arr = prepare_inputs(raw, valid)
    span_arr = np.ascontiguousarray(np.asarray(spans, dtype=np.int32))
    if span_arr.ndim != 1 or span_arr.size == 0:
        raise ValueError("spans must be a non-empty sequence of positive ints")
    if np.any(span_arr < 1):
        raise ValueError("all spans must be >= 1")

    d = _resolve_decimals(segments, decimals)
    structs, prepared = _pack_segments(segments, d)

    rep_arr = None
    report_order = None
    if report_indices is not None:
        rep_arr = np.ascontiguousarray(np.asarray(report_indices, dtype=np.int32))
        if rep_arr.ndim != 1 or rep_arr.size == 0:
            raise ValueError("report_indices must be a non-empty 1-D sequence")
        if np.any(rep_arr < 0) or np.any(rep_arr >= len(segments)):
            raise ValueError("report_indices contains a segment index out of range")
        report_order = [int(i) for i in rep_arr]

    if attr_range is None:
        attr_lo, attr_hi = 0, int(raw_arr.shape[0])
    else:
        attr_lo, attr_hi = int(attr_range[0]), int(attr_range[1])
        if attr_lo < 0 or attr_hi > raw_arr.shape[0] or attr_lo > attr_hi:
            raise ValueError("attr_range must satisfy 0 <= lo <= hi <= n")

    eng = eng or engine()
    mode_code = MODE_CODES[mode]
    policy_code = POLICY_CODES[missing]

    with eng.compute(
        raw_arr, valid_arr, structs, span_arr,
        report_indices=rep_arr,
        attr_lo=attr_lo, attr_hi=attr_hi,
        mode=mode_code, missing_policy=policy_code, threads=int(threads),
    ) as view:
        return _build_report(
            view, span_arr, list(segments), prepared, d,
            mode_code, policy_code,
            n_reported=int(rep_arr.size) if rep_arr is not None else len(segments),
            report_order=report_order,
        )


def analyze_segment(
    raw,
    valid,
    calibration: Calibration,
    spans: Sequence[int],
    *,
    segment_id: int = 0,
    port: int = 0,
    mode: str = "signed_max",
    missing: str = "pair",
    threads: int = 0,
    decimals: int | None = None,
    eng: NativeEngine | None = None,
) -> SegmentReport:
    """Single-segment report over a segment's own local arrays.

    This is the same kernel and ordering path as :func:`analyze_batch` with a
    one-segment batch, so for identical local conditions the tie order is
    exactly the batch report's order.
    """
    raw_arr, valid_arr = prepare_inputs(raw, valid)
    seg = Segment(
        start=0, end=int(raw_arr.shape[0]),
        calibration=calibration,
        segment_id=int(segment_id), port=int(port),
    )
    batch = analyze_batch(
        raw_arr, valid_arr, [seg], spans,
        mode=mode, missing=missing, threads=threads,
        decimals=decimals if decimals is not None else calibration.decimals,
        eng=eng,
    )
    return batch.segments[0]

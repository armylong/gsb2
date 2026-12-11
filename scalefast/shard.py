"""Sharded / chunked invocation with exact result alignment.

Two sharding axes are supported:

* :func:`analyze_segment_sharded` splits the segment list across calls while
  passing the FULL calibration table to every call (so a window crossing a
  shard-edge handoff is still calibrated correctly). Each segment is computed
  by the identical kernel, so concatenation is exact.

* :func:`analyze_position_sharded` streams the line in start-position chunks.
  Each chunk call only reports candidates whose start lies in its attribution
  range; endpoints may read ahead across chunk and segment boundaries. Partial
  per-(segment, span) extrema are merged with exact integer comparisons and
  tie lists concatenated in global start order. The merged report is
  bit-for-bit equivalent to the monolithic call (see tests/test_shard.py).
"""
from __future__ import annotations

from typing import Sequence

import numpy as np

from .api import analyze_batch
from .model import (
    BatchReport,
    MODE_CODES,
    POLICY_CODES,
    Segment,
    SegmentReport,
    SpanResult,
    make_span_result,
)
from ._native import NativeEngine


def _count_inner_gaps(valid: np.ndarray, start: int, span: int) -> int:
    if span <= 1:
        return 0
    return int(np.count_nonzero(valid[start + 1:start + span] == 0))


def merge_position_partials(
    partials: Sequence[BatchReport],
    segments: Sequence[Segment],
    spans: Sequence[int],
    mode: str,
    missing: str,
    decimals: int,
    valid: np.ndarray,
) -> BatchReport:
    mode_code = MODE_CODES[mode]
    policy_code = POLICY_CODES[missing]
    spans_i = [int(w) for w in spans]
    nseg = len(segments)
    merged_segments: list[SegmentReport] = []

    for si, seg in enumerate(segments):
        merged_spans: list[SpanResult] = []
        for wi, w in enumerate(spans_i):
            group = [p.segments[si].spans[wi] for p in partials]
            ok = [r for r in group if r.status == "ok" and r.best_key_q is not None]
            if not ok:
                merged_spans.append(make_span_result(
                    w, mode_code, policy_code, 1, None, None, None, 0, (), decimals))
                continue

            if mode == "signed_min":
                global_key = min(r.best_key_q for r in ok)
                maximizing = False
            else:  # signed_max and abs_max maximize the comparator key
                global_key = max(r.best_key_q for r in ok)
                maximizing = True

            tied = []
            for r in ok:
                if r.best_key_q == global_key:
                    tied.extend(r.ties)
            tied.sort(key=lambda t: t.start)

            # Defensive: a correct merge never produces duplicate starts.
            deduped = []
            seen = set()
            for t in tied:
                if t.start not in seen:
                    seen.add(t.start)
                    deduped.append(t)
            tied = tuple(deduped)
            first = tied[0]
            gap = _count_inner_gaps(valid, first.start, w)
            merged_spans.append(make_span_result(
                w, mode_code, policy_code, 0, first.delta_q,
                first.start, first.end, gap, tied, decimals))

        gq, oq = seg.calibration.coeffs_at(decimals)
        merged_segments.append(SegmentReport(
            segment_id=seg.segment_id, port=seg.port,
            start=seg.start, end=seg.end, gain_q=gq, offset_q=oq,
            decimals=decimals, spans=tuple(merged_spans),
        ))

    return BatchReport(
        spans=tuple(spans_i), mode=mode, policy=missing,
        decimals=decimals, segments=tuple(merged_segments),
    )


def analyze_position_sharded(
    raw,
    valid,
    segments: Sequence[Segment],
    spans: Sequence[int],
    *,
    chunk_size: int = 1_000_000,
    mode: str = "signed_max",
    missing: str = "pair",
    threads: int = 0,
    decimals: int | None = None,
    eng: NativeEngine | None = None,
) -> BatchReport:
    """Run the scan in start-position chunks and merge exact results."""
    raw_arr = np.ascontiguousarray(np.asarray(raw))
    valid_arr = np.asarray(valid)
    if valid_arr.dtype == np.bool_:
        valid_arr = valid_arr.view(np.uint8)
    valid_arr = np.ascontiguousarray(valid_arr, dtype=np.uint8)
    n = int(raw_arr.shape[0])
    if chunk_size <= 0:
        raise ValueError("chunk_size must be positive")

    if decimals is None:
        decimals = max(int(s.calibration.decimals) for s in segments)

    edges = list(range(0, n, int(chunk_size)))
    partials: list[BatchReport] = []
    for c0 in edges:
        c1 = min(n, c0 + int(chunk_size))
        partials.append(analyze_batch(
            raw_arr, valid_arr, segments, spans,
            mode=mode, missing=missing, threads=threads,
            decimals=decimals, attr_range=(c0, c1), eng=eng,
        ))
    return merge_position_partials(
        partials, segments, spans, mode, missing, decimals, valid_arr)


def analyze_segment_sharded(
    raw,
    valid,
    segments: Sequence[Segment],
    spans: Sequence[int],
    *,
    shard_size: int = 2,
    mode: str = "signed_max",
    missing: str = "pair",
    threads: int = 0,
    decimals: int | None = None,
    eng: NativeEngine | None = None,
) -> BatchReport:
    """Shard the segment list across calls; full calibration table each call."""
    if shard_size <= 0:
        raise ValueError("shard_size must be positive")
    if decimals is None:
        decimals = max(int(s.calibration.decimals) for s in segments)

    by_id: dict[int, SegmentReport] = {}
    for c0 in range(0, len(segments), int(shard_size)):
        idx = list(range(c0, min(len(segments), c0 + int(shard_size))))
        rep = analyze_batch(
            raw, valid, segments, spans,
            mode=mode, missing=missing, threads=threads,
            decimals=decimals, report_indices=idx, eng=eng,
        )
        for sr in rep.segments:
            by_id[sr.segment_id] = sr

    ordered = tuple(by_id[s.segment_id] for s in segments)
    return BatchReport(
        spans=tuple(int(w) for w in spans), mode=mode, policy=missing,
        decimals=decimals, segments=ordered,
    )

"""Independent Python reference implementations.

Two baselines are provided:

* :func:`reference_batch_scalar` — a literal, deliberately simple Python
  re-check: nested loops over segments / spans / starts with arbitrary-precision
  integer arithmetic. This is the oracle used by the test suite to prove the
  C++ engine is correct (it shares no scan code with the native path).

* :func:`reference_batch_numpy` — the "Python 按窗口重复核对" performance
  reference: the same per-window/per-segment check expressed with vectorized
  NumPy slides. It is the baseline for the speed-up gate in
  ``bench/benchmark.py``. It is still Python-orchestrated window by window and
  implements the identical fixed-point / validity / tie semantics.
"""
from __future__ import annotations

from typing import Sequence

import numpy as np

from .model import (
    BatchReport,
    MODE_CODES,
    POLICY_CODES,
    Segment,
    SegmentReport,
    SpanResult,
    Tie,
    format_fixed,
    make_span_result,
)


def _resolve(segments, decimals):
    if decimals is None:
        decimals = max(int(s.calibration.decimals) for s in segments)
    prepared = []
    for s in segments:
        gq, oq = s.calibration.coeffs_at(decimals)
        prepared.append((s, gq, oq))
    return int(decimals), prepared


def _mode_key(d: int, mode_code: int) -> int:
    if mode_code == 2:  # ABS_MAX
        return abs(d)
    return d  # SIGNED_MAX / SIGNED_MIN use the signed delta


# ---------------------------------------------------------------------------
# Exact scalar oracle
# ---------------------------------------------------------------------------
def reference_batch_scalar(
    raw,
    valid,
    segments: Sequence[Segment],
    spans: Sequence[int],
    *,
    mode: str = "signed_max",
    missing: str = "pair",
    decimals: int | None = None,
    attr_range: tuple[int, int] | None = None,
) -> BatchReport:
    mode_code = MODE_CODES[mode]
    policy_code = POLICY_CODES[missing]
    raw_i = [int(x) for x in np.asarray(raw).reshape(-1)]
    valid_i = [int(x) for x in np.asarray(valid).reshape(-1)]
    n = len(raw_i)
    d, prepared = _resolve(segments, decimals)
    spans_i = [int(w) for w in spans]

    def cal_at(p: int):
        for seg, gq, oq in prepared:
            if seg.start <= p < seg.end:
                return gq, oq
        return None

    if attr_range is None:
        attr_lo, attr_hi = 0, n
    else:
        attr_lo, attr_hi = int(attr_range[0]), int(attr_range[1])

    seg_reports: list[SegmentReport] = []
    for seg, gq0, oq0 in prepared:
        span_results: list[SpanResult] = []
        for w in spans_i:
            lo = max(0, seg.start, attr_lo)
            hi = min(n - w, seg.end, attr_hi)
            best_key = None
            best_d = None
            ties: list[tuple[int, int]] = []
            for s in range(lo, hi):
                e = s + w
                if policy_code == POLICY_CODES["complete"]:
                    if any(valid_i[t] == 0 for t in range(s, e + 1)):
                        continue
                else:
                    if valid_i[s] == 0 or valid_i[e] == 0:
                        continue
                cs = cal_at(s)
                ce = cal_at(e)
                if cs is None or ce is None:
                    continue
                qs = cs[1] + cs[0] * raw_i[s]
                qe = ce[1] + ce[0] * raw_i[e]
                delta = qe - qs
                key = _mode_key(delta, mode_code)
                if best_key is None or (
                    mode_code == MODE_CODES["signed_min"]
                    and key < best_key
                ) or (
                    mode_code != MODE_CODES["signed_min"]
                    and key > best_key
                ):
                    best_key, best_d = key, delta
                    ties = [(s, delta)]
                elif key == best_key:
                    ties.append((s, delta))

            if not ties:
                span_results.append(make_span_result(
                    w, mode_code, policy_code, 1, None, None, None, 0, (), d))
                continue
            first_s = ties[0][0]
            gap = sum(1 for t in range(first_s + 1, first_s + w)
                      if valid_i[t] == 0)
            tie_objs = tuple(
                Tie(start=s, end=s + w, delta_q=delta,
                    delta_text=format_fixed(delta, d))
                for s, delta in ties
            )
            span_results.append(make_span_result(
                w, mode_code, policy_code, 0, best_d, first_s, first_s + w,
                gap, tie_objs, d))
        seg_reports.append(SegmentReport(
            segment_id=seg.segment_id, port=seg.port,
            start=seg.start, end=seg.end,
            gain_q=gq0, offset_q=oq0, decimals=d,
            spans=tuple(span_results),
        ))
    return BatchReport(spans=tuple(spans_i), mode=mode, policy=missing,
                       decimals=d, segments=tuple(seg_reports))


# ---------------------------------------------------------------------------
# Vectorized NumPy per-window reference (performance baseline)
# ---------------------------------------------------------------------------
def _numpy_reports(raw_arr: np.ndarray, valid_arr: np.ndarray,
                   segments: Sequence[Segment], spans: Sequence[int],
                   mode_code: int, policy_code: int, d: int,
                   attr_range, report_order) -> BatchReport:
    n = int(raw_arr.shape[0])
    prepared = []
    gq_pos = np.zeros(n, dtype=np.int64)
    oq_pos = np.zeros(n, dtype=np.int64)
    cal_ok = np.zeros(n, dtype=np.uint8)
    for seg in segments:
        gq, oq = seg.calibration.coeffs_at(d)
        prepared.append((seg, gq, oq))
        a, b = int(seg.start), int(seg.end)
        gq_pos[a:b] = gq
        oq_pos[a:b] = oq
        cal_ok[a:b] = 1

    invalid_pref = np.concatenate(
        ([0], np.cumsum((valid_arr == 0).astype(np.int64)))
    ) if policy_code == POLICY_CODES["complete"] else None

    if attr_range is None:
        attr_lo, attr_hi = 0, n
    else:
        attr_lo, attr_hi = int(attr_range[0]), int(attr_range[1])

    spans_i = [int(x) for x in spans]
    # Window-outer structure: each per-window slide is computed once over the
    # shared line (so cross-boundary endpoints use the right calibration),
    # then every segment extracts its attributed start range.
    span_by_seg: list[list[SpanResult]] = [[] for _ in prepared]
    raw64 = raw_arr.astype(np.int64, copy=False)

    for w in spans_i:
        if w >= n:
            for si, _ in enumerate(prepared):
                span_by_seg[si].append(make_span_result(
                    w, mode_code, policy_code, 1, None, None, None, 0, (), d))
            continue

        dq = (oq_pos[w:] + gq_pos[w:] * raw64[w:]
              - oq_pos[:-w] - gq_pos[:-w] * raw64[:-w])
        adm = (valid_arr[w:] & valid_arr[:-w]
               & cal_ok[w:] & cal_ok[:-w]).astype(bool)
        if policy_code == POLICY_CODES["complete"]:
            inner_bad = invalid_pref[w + 1:n + 1] - invalid_pref[:n - w]
            adm &= (inner_bad == 0)
        if mode_code == MODE_CODES["abs_max"]:
            key_sel = np.where(adm, np.abs(dq), -1)
            empty_sentinel = -1
            want_max = True
        elif mode_code == MODE_CODES["signed_min"]:
            key_sel = np.where(adm, dq, np.iinfo(np.int64).max)
            empty_sentinel = np.iinfo(np.int64).max
            want_max = False
        else:
            key_sel = np.where(adm, dq, np.iinfo(np.int64).min)
            empty_sentinel = np.iinfo(np.int64).min
            want_max = True

        for si, (seg, _gq0, _oq0) in enumerate(prepared):
            lo = max(0, int(seg.start), attr_lo)
            hi = min(n - w, int(seg.end), attr_hi)
            if lo >= hi:
                span_by_seg[si].append(make_span_result(
                    w, mode_code, policy_code, 1, None, None, None, 0, (), d))
                continue
            local_keys = key_sel[lo:hi]
            best_key = int(local_keys.max() if want_max else local_keys.min())
            if best_key == empty_sentinel:
                span_by_seg[si].append(make_span_result(
                    w, mode_code, policy_code, 1, None, None, None, 0, (), d))
                continue
            rel = np.flatnonzero(local_keys == best_key)
            tie_starts = (rel + lo).tolist()
            first_s = tie_starts[0]
            gap = int(np.count_nonzero(valid_arr[first_s + 1:first_s + w] == 0))
            tie_objs = tuple(
                Tie(start=int(s), end=int(s) + w, delta_q=int(dq[s]),
                    delta_text=format_fixed(int(dq[s]), d))
                for s in tie_starts
            )
            span_by_seg[si].append(make_span_result(
                w, mode_code, policy_code, 0, int(dq[first_s]),
                first_s, first_s + w, gap, tie_objs, d))

    seg_reports = []
    for si, (seg, gq0, oq0) in enumerate(prepared):
        seg_reports.append(SegmentReport(
            segment_id=seg.segment_id, port=seg.port,
            start=seg.start, end=seg.end, gain_q=gq0, offset_q=oq0,
            decimals=d, spans=tuple(span_by_seg[si]),
        ))

    order = list(range(len(segments))) if report_order is None else list(report_order)
    return BatchReport(
        spans=tuple(spans_i),
        mode={v: k for k, v in MODE_CODES.items()}[mode_code],
        policy={v: k for k, v in POLICY_CODES.items()}[policy_code],
        decimals=d,
        segments=tuple(seg_reports[i] for i in order),
    )


def reference_batch_numpy(raw, valid, segments: Sequence[Segment],
                          spans: Sequence[int], *, mode: str = "signed_max",
                          missing: str = "pair", decimals: int | None = None,
                          attr_range: tuple[int, int] | None = None,
                          report_indices: Sequence[int] | None = None
                          ) -> BatchReport:
    """Vectorized per-window Python reference (benchmark baseline)."""
    raw_arr = np.ascontiguousarray(np.asarray(raw))
    valid_arr = np.asarray(valid)
    if valid_arr.dtype == np.bool_:
        valid_arr = valid_arr.view(np.uint8)
    valid_arr = np.ascontiguousarray(valid_arr, dtype=np.uint8)
    d, _ = _resolve(segments, decimals)
    order = None if report_indices is None else [int(i) for i in report_indices]
    return _numpy_reports(
        raw_arr, valid_arr, list(segments), [int(w) for w in spans],
        MODE_CODES[mode], POLICY_CODES[missing], d, attr_range, order,
    )

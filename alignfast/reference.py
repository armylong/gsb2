"""Pure Python reference implementation - the slow oracle.

This module intentionally mirrors, step by step, the semantics documented in
:mod:`alignfast` and implemented by ``native/align_core.cpp``.  It is written
for clarity rather than speed: one loop per query, ``bisect`` for the search,
plain floats and lists.  It is the authority every fast path result is
compared against, and the only implementation a user needs when the native
library is unavailable.

Semantic rules (identical to the native implementation)
-------------------------------------------------------
Build
    Records are grouped by series.  Inside a series the timeline is sorted by
    ``(timestamp, original position)``; repeated timestamps keep the record
    with the greatest original position ("last upload wins").  Only distinct
    timestamps remain.  The representative reading is that record's value.

    Interval ``(t[i], t[i+1])`` is *broken* when a declared gap ``[g0, g1)``
    overlaps ``(t[i], t[i+1])`` or when ``max_gap > 0`` and
    ``t[i+1] - t[i] > max_gap``.

Query (both modes)
    * unknown series or a series without records       -> missing / no_series
    * NaN query time                                   -> missing / bad_time
    * ``q == -inf``                                    -> missing / before_start
    * ``q < t[0]``                                     -> missing / before_start
    * ``q == t[k]`` for some k                         -> exact reading, its rank
    * ``q > t[last]`` (including ``+inf``)             -> missing / after_end
    * ``t[k] < q < t[k+1]`` with interval k broken      -> missing / gap
    * otherwise the anchoring readings are checked:
        - hold:   value[k] NaN                          -> missing / no_reading
        - linear: value[k] or value[k+1] NaN            -> missing / no_reading
      and then
        - hold:   value = value[k], position = rank[k]
        - linear: value = value[k] + (value[k+1]-value[k]) * (q-t[k])/(t[k+1]-t[k])
                  position = rank[k], right_position = rank[k+1]
    ``reason`` is ``ok`` for every non-missing sample.

    Infinity as a query time follows the same comparisons: ``-inf`` is before
    the start, ``+inf`` is after the end.
"""

from __future__ import annotations

import math
from bisect import bisect_left as _bisect_left
from typing import Dict, List, Sequence, Tuple

from . import spec
from .spec import Gap, Mode

__all__ = ["ReferenceIndex", "reference_query"]


class ReferenceIndex:
    """Slow, obvious index.  One object per dataset."""

    def __init__(self, timestamps: Sequence[float], values: Sequence[float],
                 series: Sequence[int], gaps: Sequence[Gap] = (),
                 max_gap: float = 0.0) -> None:
        if not (len(timestamps) == len(values) == len(series)):
            raise ValueError("timestamps, values and series must be equal length")
        if not math.isfinite(max_gap) or max_gap < 0.0:
            raise ValueError("max_gap must be finite and >= 0")
        self.max_gap = float(max_gap)
        n = len(timestamps)
        for i in range(n):
            if not math.isfinite(timestamps[i]):
                raise ValueError(f"record {i}: timestamp must be finite")
            if not isinstance(series[i], int) or series[i] < 0:
                raise ValueError(f"record {i}: series must be a non-negative int")

        # Group records per series, preserving original positions.
        grouped: Dict[int, List[int]] = {}
        for i in range(n):
            grouped.setdefault(series[i], []).append(i)
        self.n_records = n

        self._series: Dict[int, Tuple[List[float], List[float], List[int],
                                      List[bool]]] = {}
        known_series = set(grouped)
        for gap in gaps:
            if gap.series not in known_series:
                raise ValueError(
                    f"declared gap references series {gap.series} with no records")
        for sid, positions in grouped.items():
            # Sort by (timestamp, original position); Python's sort is stable,
            # so a plain key on the position is enough, but being explicit
            # documents the tie-break rule.
            positions.sort(key=lambda i: (timestamps[i], i))
            times: List[float] = []
            vals: List[float] = []
            ranks: List[int] = []
            for i in positions:
                if times and timestamps[i] == times[-1]:
                    # Last upload wins: replace the representative in place.
                    vals[-1] = values[i]
                    ranks[-1] = i
                    continue
                times.append(timestamps[i])
                vals.append(values[i])
                ranks.append(i)
            broken = [False] * max(0, len(times) - 1)
            # Empty declarations [t, t) are no-ops; sort the rest by start.
            series_gaps = sorted(
                (g for g in gaps if g.series == sid and g.start != g.end),
                key=lambda g: (g.start, g.end))
            for k in range(len(broken)):
                lo, hi = times[k], times[k + 1]
                if self.max_gap > 0.0 and hi - lo > self.max_gap:
                    broken[k] = True
                    continue
                for gap in series_gaps:
                    if gap.start >= hi:
                        break
                    if gap.start < hi and gap.end > lo:
                        broken[k] = True
                        break
            self._series[sid] = (times, vals, ranks, broken)

    @property
    def series_count(self) -> int:
        return len(self._series)

    def series_ids(self) -> List[int]:
        return sorted(self._series)

    def query_one(self, q: float, sid: int, mode: Mode) -> Tuple[float, int, int, int, int, int]:
        """Return ``(value, position, right_position, kind, reason, missing)``."""
        if q != q:  # NaN
            return (math.nan, -1, -1, spec.KIND_MISSING,
                    spec.REASON_BAD_TIME, 1)
        if q == -math.inf:
            return (math.nan, -1, -1, spec.KIND_MISSING,
                    spec.REASON_BEFORE_START, 1)
        entry = self._series.get(sid)
        if entry is None:
            return (math.nan, -1, -1, spec.KIND_MISSING,
                    spec.REASON_NO_SERIES, 1)
        times, vals, ranks, broken = entry
        # bisect_left gives the first index with times[k] >= q.
        k = _bisect_left(times, q)
        if k < len(times) and times[k] == q:
            value = vals[k]
            if value != value:  # NaN
                return (math.nan, -1, -1, spec.KIND_MISSING,
                        spec.REASON_NO_READING, 1)
            return (value, ranks[k], -1, spec.KIND_EXACT, spec.REASON_OK, 0)
        if k == 0:
            return (math.nan, -1, -1, spec.KIND_MISSING,
                    spec.REASON_BEFORE_START, 1)
        left = k - 1
        if k == len(times):
            return (math.nan, -1, -1, spec.KIND_MISSING,
                    spec.REASON_AFTER_END, 1)
        if broken[left]:
            return (math.nan, -1, -1, spec.KIND_MISSING, spec.REASON_GAP, 1)
        v0 = vals[left]
        if v0 != v0:
            return (math.nan, -1, -1, spec.KIND_MISSING,
                    spec.REASON_NO_READING, 1)
        if mode is Mode.HOLD:
            return (v0, ranks[left], -1, spec.KIND_HOLD, spec.REASON_OK, 0)
        v1 = vals[k]
        if v1 != v1:
            return (math.nan, -1, -1, spec.KIND_MISSING,
                    spec.REASON_NO_READING, 1)
        t0, t1 = times[left], times[k]
        # Same expression as native/align_core.cpp (contraction disabled).
        ratio = (q - t0) / (t1 - t0)
        value = v0 + (v1 - v0) * ratio
        return (value, ranks[left], ranks[k], spec.KIND_INTERP, spec.REASON_OK, 0)

    def query(self, times: Sequence[float], series: Sequence[int],
              mode: Mode = Mode.HOLD) -> spec.QueryResult:
        """Answer a batch, returning the same :class:`QueryResult` shape."""
        if not (len(times) == len(series)):
            raise ValueError("query times and series must be equal length")
        mode = Mode(mode)
        n = len(times)
        out_value = spec._make_array("d", n)
        out_position = spec._make_array("q", n)
        out_right = spec._make_array("q", n)
        out_kind = spec._make_array("B", n)
        out_reason = spec._make_array("B", n)
        out_missing = spec._make_array("B", n)
        self.query_into(times, series, mode, out_value, out_position,
                        out_right, out_kind, out_reason, out_missing)
        return spec.QueryResult(mode, out_value, out_position, out_right,
                                out_kind, out_reason, out_missing)

    def query_into(self, times, series, mode: Mode, out_value, out_position,
                   out_right, out_kind, out_reason, out_missing) -> None:
        """Fill caller supplied output columns (used by :class:`AlignIndex`)."""
        for i in range(len(times)):
            value, position, right, kind, reason, missing = self.query_one(
                times[i], series[i], mode)
            out_value[i] = value
            out_position[i] = position
            out_right[i] = right
            out_kind[i] = kind
            out_reason[i] = reason
            out_missing[i] = missing


def reference_query(timestamps, values, series, query_times, query_series,
                    mode: Mode = Mode.HOLD, gaps: Sequence[Gap] = (),
                    max_gap: float = 0.0) -> spec.QueryResult:
    """One-shot helper: build a reference index and answer a batch."""
    index = ReferenceIndex(timestamps, values, series, gaps, max_gap)
    return index.query(query_times, query_series, mode)

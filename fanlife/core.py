"""Left-truncated, right-censored competing-risks life table for fan batches.

Public entry point: :func:`analyze`.

Fixed conventions (also exposed as :data:`CONVENTIONS`)
-------------------------------------------------------
* Time is measured in discrete ticks of ``time_unit`` (day, hour, ...).
  Tick ``t`` denotes ``[t, t+1)`` on the input axis.
* A unit is **at risk at tick t** iff ``entry <= t <= exit``.  A unit that
  enters at ``t`` is in tick ``t``'s risk set; a unit that stops being
  followed at ``t`` (failure, censoring or transfer) is still in tick ``t``'s
  risk set and leaves afterwards.
* All records that share a tick are aggregated before any arithmetic.  There
  is no row order, so reordering the input cannot change the report and
  same-tick entry/failure/end-of-follow-up has exactly one meaning.
* ``y(t) = #{entry <= t <= exit}``; ``d_k(t)`` counts failures of cause ``k``
  at ``t``; ``S(t) = prod_{s<=t}(1 - d(s)/y(s))``;
  ``CIF_k(t) = sum_{s<=t} S(s-) d_k(s)/y(s)``.  Hence
  ``S(t) + sum_k CIF_k(t) = 1`` on every tick with ``y(t) > 0``.
* Left truncation is honoured: a unit with ``entry=e`` is absent from every
  risk set ``t<e``, so it cannot alter the report before it is recorded.
  Delayed entry does not create immortal time.
* Ticks with no unit at risk are *unidentifiable*: the cumulative quantities
  are reported as ``None`` with an explicit status, never as zero.  Times
  before the first entry or beyond the last exit are likewise unknown.

The estimator is the left-truncated Kaplan-Meier for all-cause survival and
the Aalen-Johansen cause-specific cumulative incidence for the competing
failure causes.  End of follow-up is right censoring; transfers are right
censoring by default (``transfer_as_event=True`` makes them a competing cause
so the effect of transfers can be checked separately).
"""

from __future__ import annotations

import math
from array import array
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from typing import Any, Iterator, Mapping, Sequence

import numpy as np

__all__ = [
    "CONVENTIONS",
    "FAILURE",
    "CENSORED",
    "TRANSFER",
    "Record",
    "BatchResult",
    "Analysis",
    "analyze",
    "canonical_outcome",
    "to_ticks",
]

FAILURE = "failure"
CENSORED = "censored"
TRANSFER = "transfer"
TRANSFER_CAUSE = "transfer"  # reserved competing cause name for transfers

_KIND_CENSORED = 0
_KIND_TRANSFER = 1
_KIND_FAILURE = 2

_UNIT_SECONDS = {
    "second": 1.0, "seconds": 1.0, "s": 1.0,
    "minute": 60.0, "minutes": 60.0, "min": 60.0,
    "hour": 3600.0, "hours": 3600.0, "h": 3600.0,
    "day": 86400.0, "days": 86400.0, "d": 86400.0,
    "week": 604800.0, "weeks": 604800.0, "w": 604800.0,
}

CONVENTIONS = {
    "time": "discrete ticks; tick t denotes the interval [t, t+1) in time_unit",
    "at_risk": "y(t) = #{unit : entry <= t <= exit}; entries at t are present, exits at t leave after t",
    "ties": "all records sharing one tick are aggregated before estimation; same-tick entry, failure, censoring and transfer follow this single rule regardless of row order",
    "estimator": "left-truncated Kaplan-Meier (all causes) and Aalen-Johansen cause-specific cumulative incidence",
    "censoring": "end of follow-up is right censoring; transfers are right censoring unless transfer_as_event=True",
    "identity": "S(t) + sum_k CIF_k(t) = 1 wherever y(t) > 0",
    "unknown_policy": "times outside the observed support are null with an explicit status, never 0",
    "axis": "times are mapped to ticks by a fixed increasing affine map, so a unit change or a global date shift only relabels the axis",
}


# ----------------------------------------------------------------------------
# Input normalisation
# ----------------------------------------------------------------------------


def _unit_scale(time_unit: str) -> float:
    key = time_unit.strip().lower()
    try:
        return _UNIT_SECONDS[key]
    except KeyError as exc:
        raise ValueError(
            f"unknown time_unit {time_unit!r}; use seconds/minutes/hours/days/weeks"
        ) from exc


def to_ticks(value: Any, time_unit: str = "days") -> float:
    """Map a numeric, date or datetime value to ticks in ``time_unit``.

    Numbers are taken to already be expressed in ``time_unit``.  Dates and
    datetimes are measured from the Unix epoch.  The map is fixed and
    increasing over the whole input, which is what makes both a change of
    time unit and a global shift of every date reversible.
    """
    scale = _unit_scale(time_unit)
    if isinstance(value, datetime):
        if value.tzinfo is None:
            delta = value - datetime(1970, 1, 1)
        else:
            delta = value.astimezone(timezone.utc) - datetime(
                1970, 1, 1, tzinfo=timezone.utc
            )
        return delta.total_seconds() / scale
    if isinstance(value, date):
        return (value - date(1970, 1, 1)).days * (86400.0 / scale)
    if isinstance(value, str):
        text = value.strip()
        if not text:
            raise ValueError("empty time value")
        try:
            return float(text)
        except ValueError:
            pass
        try:
            parsed: Any = datetime.fromisoformat(text)
        except ValueError:
            parsed = date.fromisoformat(text)
        return to_ticks(parsed, time_unit)
    if isinstance(value, bool):
        raise TypeError("boolean is not a valid time value")
    if isinstance(value, (int, float, np.integer, np.floating)):
        number = float(value)
        if not np.isfinite(number):
            raise ValueError(f"non-finite time value: {value!r}")
        return number
    raise TypeError(f"unsupported time value: {value!r}")


_TRUE_STATUS = {
    "1", "true", "t", "yes", "y", "failure", "failed", "fail", "event",
    "fault", "faulted", "broken", "damaged", "故障", "失效", "坏", "损坏",
    "是", "已故障", "有",
}
_TRANSFER_STATUS = {
    "transfer", "transferred", "move", "moved", "relocate", "relocated",
    "withdrawn", "withdraw", "left", "转出", "转移", "调离", "调走", "迁出",
}
_FALSE_STATUS = {
    "0", "false", "f", "no", "n", "censored", "censor", "end", "ended",
    "alive", "ok", "intact", "in_service", "inservice", "no_failure",
    "not_failed", "running", "未故障", "未失效", "在役", "完好", "正常",
    "否", "无", "结束", "结束跟踪",
}


def canonical_outcome(value: Any) -> str:
    """Map a status/outcome field to ``failure``, ``censored`` or ``transfer``."""
    if isinstance(value, bool):
        return FAILURE if value else CENSORED
    if isinstance(value, (int, np.integer)):
        if int(value) == 1:
            return FAILURE
        if int(value) == 0:
            return CENSORED
    if isinstance(value, str):
        text = value.strip().lower()
        if text in _TRUE_STATUS:
            return FAILURE
        if text in _TRANSFER_STATUS:
            return TRANSFER
        if text in _FALSE_STATUS:
            return CENSORED
    raise ValueError(
        f"unrecognised outcome/status {value!r}; expected failure/censored/transfer "
        "or one of the documented aliases"
    )


# Column aliases for CSV / JSONL / mapping input.
ID_KEYS = ("unit_id", "id", "device_id", "machine_id", "设备", "编号")
BATCH_KEYS = ("batch", "group", "cohort", "批", "批次", "批次号")
ENTRY_KEYS = ("entry", "start", "enter", "first_seen", "first_recorded",
              "entry_day", "entry_date", "纳入", "首次纳入", "开始")
EXIT_KEYS = ("exit", "end", "stop", "last_seen", "last_confirmed",
             "exit_day", "exit_date", "最后确认", "结束", "最后记录")
OUTCOME_KEYS = ("outcome", "status", "event", "failed", "failure",
                "是否故障", "结局", "状态")
CAUSE_KEYS = ("cause", "failure_cause", "reason", "fault_type", "category",
              "故障类别", "失效原因", "类别")


def _pick(row: Mapping[str, Any], keys: Sequence[str], *, required: bool = True) -> Any:
    for key in keys:
        if key in row:
            return row[key]
    lowered = {str(k).strip().lower(): v for k, v in row.items()}
    for key in keys:
        candidate = key.strip().lower()
        if candidate in lowered:
            return lowered[candidate]
    if required:
        raise ValueError(f"missing input field; tried aliases: {keys}")
    return None


def _optional(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


@dataclass(frozen=True)
class Record:
    """One fan's observation window.

    ``entry`` is the first time the unit appears in the records (delayed
    entry); ``exit`` the last time it was confirmed.  ``outcome`` is
    ``failure``/``censored``/``transfer``.  ``cause`` is required for failures
    and ignored otherwise.
    """

    unit_id: str
    batch: str
    entry: Any
    exit: Any
    outcome: str
    cause: str | None = None

    @classmethod
    def from_mapping(cls, row: Mapping[str, Any]) -> "Record":
        return cls(
            unit_id=str(_pick(row, ID_KEYS)),
            batch=str(_pick(row, BATCH_KEYS)),
            entry=_pick(row, ENTRY_KEYS),
            exit=_pick(row, EXIT_KEYS),
            outcome=_pick(row, OUTCOME_KEYS),
            cause=_optional(_pick(row, CAUSE_KEYS, required=False)),
        )


# ----------------------------------------------------------------------------
# Result objects
# ----------------------------------------------------------------------------


def _exact_count(
    sorted_values: np.ndarray, sorted_counts: np.ndarray, times: np.ndarray
) -> np.ndarray:
    """Failures at each queried tick, from a (tick, count) table."""
    out = np.zeros(times.size, dtype=np.int64)
    if sorted_values.size == 0:
        return out
    lo = np.searchsorted(sorted_values, times, side="left")
    hi = np.searchsorted(sorted_values, times, side="right")
    hit = hi > lo
    out[hit] = sorted_counts[lo[hit]]
    return out


def _risk_at(entry_sorted: np.ndarray, exit_sorted: np.ndarray, t: float) -> int:
    entered = int(np.searchsorted(entry_sorted, t, side="right"))
    left = int(np.searchsorted(exit_sorted, t, side="left"))
    return max(0, entered - left)


def _support_segments(entry: np.ndarray, exit_: np.ndarray) -> list[tuple[float, float]]:
    """Connected components of the union of [entry, exit] intervals."""
    if entry.size == 0:
        return []
    order = np.argsort(entry, kind="stable")
    starts = entry[order]
    ends = exit_[order]
    running_end = np.maximum.accumulate(ends)
    starts_new = np.empty(entry.size, dtype=bool)
    starts_new[0] = True
    starts_new[1:] = starts[1:] > running_end[:-1]
    first = np.flatnonzero(starts_new)
    seg_starts = starts[first]
    seg_ends = np.maximum.reduceat(ends, first)
    return [(float(a), float(b)) for a, b in zip(seg_starts, seg_ends)]


@dataclass
class BatchResult:
    name: str
    n_units: int
    failures_by_cause: dict[str, int]
    n_censored: int
    n_transferred: int
    entry_min: float
    entry_max: float
    exit_min: float
    exit_max: float
    support: list[tuple[float, float]]
    event_times: np.ndarray
    cause_times: dict[str, np.ndarray]   # per cause: ticks with a failure
    cause_counts: dict[str, np.ndarray]  # per cause: failures at each such tick
    survival: np.ndarray              # shape (n_events,)
    cif: dict[str, np.ndarray]        # each shape (n_events,)
    causes: tuple[str, ...]
    entry_sorted: np.ndarray = field(repr=False, compare=False)
    exit_sorted: np.ndarray = field(repr=False, compare=False)
    censored_exits: np.ndarray = field(repr=False, compare=False)
    transferred_exits: np.ndarray = field(repr=False, compare=False)
    ids: list[str] | None = field(default=None, repr=False, compare=False)

    # ---- scalar queries ---------------------------------------------------
    def status_at(self, t: float) -> str:
        """``identified``, ``no_at_risk`` (gap), ``before_first_entry`` or
        ``beyond_last_followup``."""
        t = float(t)
        if not self.support or t < self.support[0][0]:
            return "before_first_entry"
        if t > self.exit_max:
            return "beyond_last_followup"
        if not bool(self._identified_mask(np.array([t]))[0]):
            return "no_at_risk"
        return "identified"

    def at_risk(self, t: float) -> int:
        return _risk_at(self.entry_sorted, self.exit_sorted, float(t))

    def _event_index(self, t: float) -> int:
        return int(np.searchsorted(self.event_times, t, side="right")) - 1

    def survival_at(self, t: float) -> float | None:
        if self.status_at(t) != "identified":
            return None
        idx = self._event_index(float(t))
        return 1.0 if idx < 0 else float(self.survival[idx])

    def cif_at(self, t: float) -> dict[str, float | None]:
        if self.status_at(t) != "identified":
            return {cause: None for cause in self.causes}
        idx = self._event_index(float(t))
        return {
            cause: (0.0 if idx < 0 else float(self.cif[cause][idx]))
            for cause in self.causes
        }

    def horizon(self, t: float) -> dict[str, Any]:
        t = float(t)
        status = self.status_at(t)
        identified = status == "identified"
        survival = self.survival_at(t)
        cif = self.cif_at(t)
        total = (
            float(survival) + math.fsum(v for v in cif.values() if v is not None)
            if identified else None
        )
        return {
            "time": t,
            "status": status,
            "at_risk": self.at_risk(t),
            "survival": survival,
            "cif": cif,
            "probability_total": total,
            "comparable": identified,
        }

    # ---- per-tick series --------------------------------------------------
    def series(self, ticks: str = "events") -> Iterator[dict[str, Any]]:
        """Yield one row per tick, streaming (memory bounded by chunk size).

        ``ticks``: ``'events'`` (failure ticks), ``'exits'`` (any end of
        follow-up) or ``'all'`` (any entry or exit).  With id-level input
        (``keep_ids=True``, small tables) the row carries the exact unit ids,
        which makes the risk set and outcome counts auditable.
        """
        tick_times = self._choose_ticks(ticks)
        chunk = 250_000
        for start in range(0, tick_times.size, chunk):
            yield from self._series_block(tick_times[start:start + chunk])

    def _identified_mask(self, times: np.ndarray) -> np.ndarray:
        """True where the tick lies inside an observed segment (not a gap)."""
        if not self.support:
            return np.zeros(times.size, dtype=bool)
        starts = np.array([seg[0] for seg in self.support])
        ends = np.array([seg[1] for seg in self.support])
        idx = np.searchsorted(starts, times, side="right") - 1
        idx_clipped = np.clip(idx, 0, None)
        return (idx >= 0) & (times <= ends[idx_clipped])

    def _choose_ticks(self, ticks: str) -> np.ndarray:
        if ticks == "events":
            return self.event_times
        if ticks == "exits":
            return np.unique(np.concatenate([self.censored_exits, self.transferred_exits,
                                             self.event_times]))
        if ticks == "all":
            return np.unique(np.concatenate([self.entry_sorted, self.exit_sorted]))
        raise ValueError("ticks must be 'events', 'exits' or 'all'")

    def _series_block(self, times: np.ndarray) -> Iterator[dict[str, Any]]:
        y = (
            np.searchsorted(self.entry_sorted, times, side="right")
            - np.searchsorted(self.exit_sorted, times, side="left")
        )
        # Cumulative values only exist where some unit is at risk; elsewhere
        # they are unknown.  Carry that through as NaN rather than a fake 0.
        ev_idx = np.searchsorted(self.event_times, times, side="right") - 1
        surv = np.full(times.size, np.nan, dtype=np.float64)
        cif_values = {
            cause: np.full(times.size, np.nan, dtype=np.float64) for cause in self.causes
        }
        identified_mask = self._identified_mask(times)
        surv[identified_mask] = 1.0
        for cause in self.causes:
            cif_values[cause][identified_mask] = 0.0
        if self.event_times.size:
            present = identified_mask & (ev_idx >= 0)
            surv[present] = self.survival[ev_idx[present]]
            for cause in self.causes:
                cif_values[cause][present] = self.cif[cause][ev_idx[present]]

        def exact_count(sorted_values: np.ndarray) -> np.ndarray:
            if sorted_values.size == 0:
                return np.zeros(times.size, dtype=np.int64)
            lo = np.searchsorted(sorted_values, times, side="left")
            hi = np.searchsorted(sorted_values, times, side="right")
            return (hi - lo).astype(np.int64)

        d_cens = exact_count(self.censored_exits)
        d_trans = exact_count(self.transferred_exits)
        d_fail = {
            cause: _exact_count(self.cause_times[cause], self.cause_counts[cause], times)
            for cause in self.causes
        }

        for offset, t in enumerate(times):
            identified = bool(identified_mask[offset])
            if identified:
                survival: float | None = float(surv[offset])
                cif_row: dict[str, float | None] = {
                    cause: float(cif_values[cause][offset])
                    for cause in self.causes
                }
            else:
                survival = None
                cif_row = {cause: None for cause in self.causes}
            row: dict[str, Any] = {
                "time": float(t),
                "status": "identified" if identified else "no_at_risk",
                "at_risk": int(y[offset]),
                "failures": {
                    cause: int(d_fail[cause][offset]) for cause in self.causes
                },
                "censored": int(d_cens[offset]),
                "transferred": int(d_trans[offset]),
                "survival": survival,
                "cif": cif_row,
                "probability_total": (
                    None if survival is None else survival + math.fsum(
                        float(cif_values[c][offset]) for c in self.causes
                    )
                ),
            }
            if self.ids is not None:
                row["at_risk_ids"] = [
                    uid for uid, e, x in zip(self.ids, self._entry_unit, self._exit_unit)
                    if e <= t <= x
                ]
                row["failure_ids"] = {
                    cause: [self.ids[p] for p in np.flatnonzero(
                        (self._kind_unit == _KIND_FAILURE)
                        & (self._cause_unit == k)
                        & (self._exit_unit == t)
                    )]
                    for k, cause in enumerate(self.causes)
                }
                row["censored_ids"] = [
                    self.ids[p] for p in np.flatnonzero(
                        (self._kind_unit == _KIND_CENSORED) & (self._exit_unit == t)
                    )
                ]
                row["transferred_ids"] = [
                    self.ids[p] for p in np.flatnonzero(
                        (self._kind_unit == _KIND_TRANSFER) & (self._exit_unit == t)
                    )
                ]
            yield row

    # unit-level arrays are only retained when ids are retained
    _entry_unit: np.ndarray = field(default=None, repr=False, compare=False)
    _exit_unit: np.ndarray = field(default=None, repr=False, compare=False)
    _kind_unit: np.ndarray = field(default=None, repr=False, compare=False)
    _cause_unit: np.ndarray = field(default=None, repr=False, compare=False)


@dataclass
class Analysis:
    time_unit: str
    batches: dict[str, BatchResult]
    causes: tuple[str, ...]
    n_units: int
    transfer_as_event: bool

    def batch(self, name: str) -> BatchResult:
        return self.batches[name]

    def horizon(self, t: float) -> dict[str, Any]:
        rows = {name: b.horizon(t) for name, b in self.batches.items()}
        return {
            "time": float(t),
            "batches": rows,
            "comparable": all(row["comparable"] for row in rows.values()),
        }

    @property
    def common_support(self) -> list[tuple[float, float]]:
        """Times at which every batch has at least one unit at risk."""
        if not self.batches:
            return []
        common = list(next(iter(self.batches.values())).support)
        for batch in self.batches.values():
            common = _intersect_segments(common, batch.support)
            if not common:
                break
        return common


def _intersect_segments(
    left: list[tuple[float, float]], right: list[tuple[float, float]]
) -> list[tuple[float, float]]:
    result: list[tuple[float, float]] = []
    i = j = 0
    while i < len(left) and j < len(right):
        lo = max(left[i][0], right[j][0])
        hi = min(left[i][1], right[j][1])
        if lo <= hi:
            result.append((lo, hi))
        if left[i][1] < right[j][1]:
            i += 1
        else:
            j += 1
    return result


# ----------------------------------------------------------------------------
# Analysis
# ----------------------------------------------------------------------------


def analyze(
    records: Any,
    *,
    time_unit: str = "days",
    t0: float = 0.0,
    transfer_as_event: bool = False,
    left_truncation: bool = True,
    keep_ids: bool = False,
    max_units_for_ids: int = 10_000,
) -> Analysis:
    """Build the per-batch life table.

    Parameters
    ----------
    records:
        Iterable of :class:`Record` / mappings, or a path to CSV/JSONL/JSON.
    time_unit:
        seconds/minutes/hours/days/weeks.  Numeric times are interpreted in
        this unit; dates are converted from the epoch.
    t0:
        Origin of the tick grid.  A tick is ``floor((value - t0) / width)``,
        so two values selected into one tick share exactly one record.  The
        default ``0.0`` uses the absolute axis; any value (e.g. the batch's
        first recorded day) selects the same grid.  This is the only knob that
        can merge or split near-identical times, and it is global: never per
        batch or per row.
    transfer_as_event:
        Treat transfers as a competing cause named ``transfer`` instead of
        right censoring (a sensitivity check kept separate from failures).
    left_truncation:
        ``True`` (correct).  ``False`` reproduces the old report that assumed
        every unit was in service from day zero -- the classic delayed-entry /
        immortal-time bias, offered only for comparison.
    keep_ids:
        Retain unit ids for the short-record audit (guarded by
        ``max_units_for_ids``).  Per-tick series are always derivable from
        the retained sorted arrays; ids only add the unit-level listing.
    """
    _unit_scale(time_unit)
    if not math.isfinite(float(t0)):
        raise ValueError(f"t0 must be finite, got {t0!r}")

    entry_buf = array("d")
    exit_buf = array("d")
    batch_buf = array("i")
    kind_buf = array("b")
    cause_buf = array("h")
    id_list: list[str] | None = [] if keep_ids else None

    batch_names: dict[str, int] = {}
    cause_names: dict[str, int] = {}
    causes: list[str] = []
    n_read = 0

    for item in _iter_input(records):
        rec = item if isinstance(item, Record) else Record.from_mapping(item)
        start_raw = to_ticks(rec.entry, time_unit)
        stop_raw = to_ticks(rec.exit, time_unit)
        if stop_raw < start_raw:
            raise ValueError(
                f"unit {rec.unit_id!r} leaves ({stop_raw}) before it enters ({start_raw})"
            )
        start = _tick(start_raw, t0)
        stop = _tick(stop_raw, t0)
        kind = canonical_outcome(rec.outcome)
        if kind == FAILURE:
            code = _KIND_FAILURE
            cause = _optional(rec.cause) or "unspecified"
            if transfer_as_event and cause == TRANSFER_CAUSE:
                raise ValueError(
                    f"unit {rec.unit_id!r}: failure cause {cause!r} collides with "
                    "the reserved transfer cause; rename that failure cause or "
                    "leave transfer_as_event=False"
                )
        elif kind == TRANSFER:
            code = _KIND_FAILURE if transfer_as_event else _KIND_TRANSFER
            cause = TRANSFER_CAUSE if transfer_as_event else None
        else:
            code = _KIND_CENSORED
            cause = None

        batch_id = batch_names.setdefault(rec.batch, len(batch_names))
        if cause is not None:
            cause_id = cause_names.setdefault(cause, len(cause_names))
            if cause_id == len(causes):
                causes.append(cause)
        else:
            cause_id = -1

        entry_buf.append(start)
        exit_buf.append(stop)
        batch_buf.append(batch_id)
        kind_buf.append(code)
        cause_buf.append(cause_id)
        if id_list is not None:
            id_list.append(rec.unit_id)
            if len(id_list) > max_units_for_ids:
                raise ValueError(
                    f"more than {max_units_for_ids} units with keep_ids=True; "
                    "disable id auditing for large inputs"
                )
        n_read += 1

    if n_read == 0:
        return Analysis(time_unit, {}, (), 0, transfer_as_event)

    # Compact staging arrays (native byte order, no copy yet).  If the input was
    # appended in system byte order this shares the buffer; otherwise numpy
    # yields a read-only view.  Write access is needed only for the diagnostic.
    entry_all = np.frombuffer(entry_buf, dtype=np.float64)
    exit_all = np.frombuffer(exit_buf, dtype=np.float64)
    batch_all = np.frombuffer(batch_buf, dtype=np.int32)
    kind_all = np.frombuffer(kind_buf, dtype=np.int8)
    cause_all = np.frombuffer(cause_buf, dtype=np.int16)

    if not left_truncation:
        entry_all = _naive_entries(entry_all)

    results: dict[str, BatchResult] = {}
    for name, batch_id in sorted(batch_names.items(), key=lambda kv: kv[1]):
        mask = batch_all == batch_id
        if mask.all():
            sub_entry, sub_exit = entry_all, exit_all
            sub_kind, sub_cause = kind_all, cause_all
            sub_ids = id_list
        else:
            sub_entry, sub_exit = entry_all[mask], exit_all[mask]
            sub_kind, sub_cause = kind_all[mask], cause_all[mask]
            sub_ids = None if id_list is None else [u for u, m in zip(id_list, mask) if m]
        results[name] = _analyze_batch(
            name=name,
            entry=sub_entry,
            exit_=sub_exit,
            kind=sub_kind,
            cause_code=sub_cause,
            causes=causes,
            ids=sub_ids,
        )

    return Analysis(time_unit, results, tuple(causes), n_read, transfer_as_event)


def _tick(value: float, origin: float) -> float:
    """Floor a raw time onto the global tick grid anchored at ``origin``."""
    return math.floor(value - origin) + origin


def _naive_entries(entry: np.ndarray) -> np.ndarray:
    """Immortal-time diagnostic: assume every unit was present from day zero.

    This is exactly what the old report did: a unit whose first record is late
    is nevertheless counted as in service (and failure-free) before its record
    exists, which dilutes every early hazard.
    """
    return np.full_like(entry, float(entry.min()))


def _iter_input(source: Any) -> Iterator[Any]:
    if isinstance(source, Record) or isinstance(source, Mapping):
        return iter((source,))
    if isinstance(source, (str, bytes)) or hasattr(source, "__fspath__"):
        from .io import iter_records

        return iter_records(source)
    return iter(source)


def _analyze_batch(
    *,
    name: str,
    entry: np.ndarray,
    exit_: np.ndarray,
    kind: np.ndarray,
    cause_code: np.ndarray,
    causes: list[str],
    ids: list[str] | None,
) -> BatchResult:
    n = int(entry.size)
    failure = kind == _KIND_FAILURE
    censored = kind == _KIND_CENSORED
    transferred = kind == _KIND_TRANSFER

    event_times = np.unique(exit_[failure]) if failure.any() else np.empty(0)
    n_events = int(event_times.size)
    cause_times: dict[str, np.ndarray] = {}
    cause_counts: dict[str, np.ndarray] = {}
    for k, cause in enumerate(causes):
        selected = failure & (cause_code == k)
        if selected.any():
            ticks, counts = np.unique(exit_[selected], return_counts=True)
            cause_times[cause] = ticks
            cause_counts[cause] = counts.astype(np.int64)
        else:
            cause_times[cause] = np.empty(0, dtype=np.float64)
            cause_counts[cause] = np.empty(0, dtype=np.int64)

    entry_sorted = np.sort(entry)
    exit_sorted = np.sort(exit_)

    survival = np.empty(n_events, dtype=np.float64)
    cif = {cause: np.empty(n_events, dtype=np.float64) for cause in causes}
    if n_events:
        y = (
            np.searchsorted(entry_sorted, event_times, side="right")
            - np.searchsorted(exit_sorted, event_times, side="left")
        ).astype(np.float64)
        if np.any(y <= 0):
            raise AssertionError("internal error: event with an empty risk set")
        d_total = np.zeros(n_events, dtype=np.float64)
        for cause in causes:
            d_total += _exact_count(
                cause_times[cause], cause_counts[cause], event_times
            )
        if np.any(d_total > y + 1e-9):
            raise AssertionError("internal error: more failures than units at risk")
        survival = np.cumprod(1.0 - d_total / y)
        previous = np.concatenate(([1.0], survival[:-1]))
        for cause in causes:
            cif[cause] = np.cumsum(
                previous
                * (_exact_count(cause_times[cause], cause_counts[cause], event_times) / y)
            )

    result = BatchResult(
        name=name,
        n_units=n,
        failures_by_cause={
            cause: int(cause_counts[cause].sum()) for cause in causes
        },
        n_censored=int(censored.sum()),
        n_transferred=int(transferred.sum()),
        entry_min=float(entry.min()),
        entry_max=float(entry.max()),
        exit_min=float(exit_.min()),
        exit_max=float(exit_.max()),
        support=_support_segments(entry, exit_),
        event_times=event_times,
        cause_times=cause_times,
        cause_counts=cause_counts,
        survival=survival,
        cif=cif,
        causes=tuple(causes),
        entry_sorted=entry_sorted,
        exit_sorted=exit_sorted,
        censored_exits=np.sort(exit_[censored]),
        transferred_exits=np.sort(exit_[transferred]),
        ids=ids,
    )
    if ids is not None:
        result._entry_unit = entry
        result._exit_unit = exit_
        result._kind_unit = kind
        result._cause_unit = cause_code
    return result

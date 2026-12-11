"""ctypes bridge to the C++ core plus the public Python objects.

The public objects (:class:`Tariff`, :class:`Ledger`) own the conversions and
the shape of the returned data.  Everything below them is integer arithmetic.

Drop-in use from the day-shift Python code looks like this::

    from touledger import Ledger, Tariff

    tariff = Tariff([(0, 0.30), (8 * 3600, 0.70), (22 * 3600, 0.45)],
                    labels=["valley", "peak", "mid"])
    ledger = Ledger(tariff, device_classes={101: 0, 102: 1}, default_class=2)
    ledger.ingest(sessions)                     # iterable of sessions
    ledger.amend(corrections)                   # optional, batched
    report = ledger.report()                    # whole month
    for row in report.rows:
        print(row.cls, row.seg, row.kwh, row.amount, row.session_count)
"""

from __future__ import annotations

import ctypes
import os
import platform
import threading
import array as _arraymod
from dataclasses import dataclass, field
from typing import Iterable, Iterator, Mapping, Sequence

from touledger import units
from touledger._library import load_library

__all__ = [
    "Amendment",
    "Ledger",
    "Report",
    "ReportRow",
    "SessionRecord",
    "Tariff",
]

_DAY = 86400

# --- ctypes mirrors of include/touledger.h --------------------------------


class _TLStats(ctypes.Structure):
    _fields_ = [
        ("ingested", ctypes.c_int64),
        ("amendments", ctypes.c_int64),
        ("duplicate_amendments", ctypes.c_int64),
        ("rejected_amendments", ctypes.c_int64),
        ("sessions_recomputed", ctypes.c_int64),
        ("slices_removed", ctypes.c_int64),
        ("slices_added", ctypes.c_int64),
        ("cells_touched", ctypes.c_int64),
        ("session_count", ctypes.c_int64),
        ("total_energy_eu", ctypes.c_int64),
    ]


class _TLReportRow(ctypes.Structure):
    _fields_ = [
        ("day", ctypes.c_int64),
        ("cls", ctypes.c_int32),
        ("seg", ctypes.c_int32),
        ("energy_eu", ctypes.c_int64),
        ("amount_au", ctypes.c_int64),
        ("amount_cents", ctypes.c_int64),
        ("rounding_au", ctypes.c_int64),
        ("session_count", ctypes.c_int64),
    ]


class _TLReport(ctypes.Structure):
    _fields_ = [
        ("total_energy_eu", ctypes.c_int64),
        ("total_amount_au", ctypes.c_int64),
        ("total_amount_cents", ctypes.c_int64),
        ("rounding_au", ctypes.c_int64),
        ("session_count", ctypes.c_int64),
        ("day_begin", ctypes.c_int64),
        ("day_end", ctypes.c_int64),
        ("rows", ctypes.c_int64),
    ]


class _TLAlloc(ctypes.Structure):
    _fields_ = [
        ("day", ctypes.c_int64),
        ("seg", ctypes.c_int32),
        ("_pad", ctypes.c_int32),
        ("seconds", ctypes.c_int64),
        ("energy_eu", ctypes.c_int64),
    ]


class _TLSessionInfo(ctypes.Structure):
    _fields_ = [
        ("id", ctypes.c_int64),
        ("start", ctypes.c_int64),
        ("end", ctypes.c_int64),
        ("energy_eu", ctypes.c_int64),
        ("amendments", ctypes.c_int64),
        ("base_start", ctypes.c_int64),
        ("base_end", ctypes.c_int64),
        ("base_energy_eu", ctypes.c_int64),
        ("cls", ctypes.c_int32),
        ("n_slices", ctypes.c_int32),
    ]


class _TLDeltaRow(ctypes.Structure):
    _fields_ = [
        ("day", ctypes.c_int64),
        ("cls", ctypes.c_int32),
        ("seg", ctypes.c_int32),
        ("energy_eu_delta", ctypes.c_int64),
        ("amount_cents_delta", ctypes.c_int64),
        ("session_count_delta", ctypes.c_int64),
    ]


_lib_lock = threading.Lock()
_lib = None
_proto_done = False


def _library():
    global _lib, _proto_done
    with _lib_lock:
        if _lib is None:
            _lib = load_library()
        if not _proto_done:
            _declare(_lib)
            _proto_done = True
        return _lib


def _ptr(t):
    return ctypes.POINTER(t)


def _declare(lib):
    i32p = _ptr(ctypes.c_int32)
    i64p = _ptr(ctypes.c_int64)
    u8p = _ptr(ctypes.c_uint8)
    rp = _ptr(_TLReportRow)
    rep = _ptr(_TLReport)
    allocp = _ptr(_TLAlloc)
    info = _ptr(_TLSessionInfo)
    delta = _ptr(_TLDeltaRow)

    lib.tl_create.argtypes = [i32p, ctypes.c_int32, i64p, i64p, i32p,
                              ctypes.c_int32, ctypes.c_int32, ctypes.c_int32,
                              ctypes.c_int32]
    lib.tl_create.restype = ctypes.c_void_p
    lib.tl_destroy.argtypes = [ctypes.c_void_p]
    lib.tl_destroy.restype = None
    lib.tl_reserve.argtypes = [ctypes.c_void_p, ctypes.c_int64]
    lib.tl_reserve.restype = ctypes.c_int32
    lib.tl_ingest.argtypes = [ctypes.c_void_p, i64p, i64p, i64p, i64p, i64p,
                              ctypes.c_int64]
    lib.tl_ingest.restype = ctypes.c_int64
    lib.tl_amend.argtypes = [ctypes.c_void_p, i64p, i64p, i64p, u8p, i64p, i64p,
                             i64p, ctypes.c_int64]
    lib.tl_amend.restype = ctypes.c_int64
    lib.tl_report.argtypes = [ctypes.c_void_p, ctypes.c_int64, ctypes.c_int64,
                              ctypes.c_int32, ctypes.c_int32, rp, ctypes.c_int64,
                              rep]
    lib.tl_report.restype = ctypes.c_int64
    lib.tl_report_daily.argtypes = list(lib.tl_report.argtypes)
    lib.tl_report_daily.restype = ctypes.c_int64
    lib.tl_cell_query.argtypes = [ctypes.c_void_p, i32p, i32p, i64p, i64p,
                                  ctypes.c_int64, rp]
    lib.tl_cell_query.restype = ctypes.c_int64
    lib.tl_related.argtypes = [ctypes.c_void_p, ctypes.c_int32, ctypes.c_int32,
                               ctypes.c_int64, ctypes.c_int64, i64p,
                               ctypes.c_int64]
    lib.tl_related.restype = ctypes.c_int64
    lib.tl_alloc.argtypes = [ctypes.c_void_p, ctypes.c_int64, allocp,
                             ctypes.c_int64]
    lib.tl_alloc.restype = ctypes.c_int64
    lib.tl_session_get.argtypes = [ctypes.c_void_p, ctypes.c_int64, info]
    lib.tl_session_get.restype = ctypes.c_int32
    lib.tl_segment_at.argtypes = [ctypes.c_void_p, i64p, ctypes.c_int64, i32p]
    lib.tl_segment_at.restype = ctypes.c_int32
    lib.tl_segment_price.argtypes = [ctypes.c_void_p, ctypes.c_int32, i64p]
    lib.tl_segment_price.restype = ctypes.c_int32
    lib.tl_segment_bounds.argtypes = [ctypes.c_void_p, ctypes.c_int32, i32p, i32p]
    lib.tl_segment_bounds.restype = ctypes.c_int32
    lib.tl_segment_key.argtypes = [ctypes.c_void_p, ctypes.c_int32, ctypes.c_char_p,
                                   ctypes.c_int32]
    lib.tl_segment_key.restype = ctypes.c_int32
    lib.tl_outstanding.argtypes = [ctypes.c_void_p, i64p, i64p]
    lib.tl_outstanding.restype = ctypes.c_int32
    lib.tl_checkpoint.argtypes = [ctypes.c_void_p]
    lib.tl_checkpoint.restype = None
    lib.tl_changes.argtypes = [ctypes.c_void_p, delta, ctypes.c_int64]
    lib.tl_changes.restype = ctypes.c_int64
    lib.tl_get_stats.argtypes = [ctypes.c_void_p, _ptr(_TLStats)]
    lib.tl_get_stats.restype = None


_ERRORS = {
    -1: ValueError,
    -2: MemoryError,
    -3: KeyError,
    -4: LookupError,
    -5: ValueError,
}


def _check(rc, what):
    if rc < 0:
        raise _ERRORS.get(rc, RuntimeError)(f"{what} failed (code {rc})")
    return rc


# --- public value objects ------------------------------------------------


@dataclass(frozen=True)
class Tariff:
    """A daily repeating price table.

    ``segments`` is a sequence of ``(start_second_of_day, price)`` pairs with
    the first start equal to 0 and times strictly increasing.  Each segment
    runs until the next start, the last one to midnight.  ``labels`` is purely
    cosmetic: it never affects any total, so renaming a segment cannot move a
    single unit of energy.
    """

    segments: Sequence[tuple[int, float]]
    labels: Sequence[str] | None = None
    tz_offset: int = 0

    starts_pu: tuple[int, ...] = field(init=False, repr=False)
    prices_pu: tuple[int, ...] = field(init=False, repr=False)

    def __post_init__(self):
        starts: list[int] = []
        prices: list[int] = []
        for i, pair in enumerate(self.segments):
            if len(pair) != 2:
                raise ValueError("each segment must be (start_second, price)")
            start, price = pair
            start = int(start)
            if i == 0 and start != 0:
                raise ValueError("the first segment must start at second 0")
            if start < 0 or start >= _DAY:
                raise ValueError("segment starts must lie in [0, 86400)")
            if starts and start <= starts[-1]:
                raise ValueError("segment starts must be strictly increasing")
            starts.append(start)
            prices.append(units.units_from_price(price))
        if not starts:
            raise ValueError("a tariff needs at least one segment")
        object.__setattr__(self, "starts_pu", tuple(starts))
        object.__setattr__(self, "prices_pu", tuple(prices))
        if self.labels is not None and len(self.labels) != len(starts):
            raise ValueError("labels must match the number of segments")

    def __len__(self):
        return len(self.starts_pu)

    def label(self, seg: int) -> str:
        if self.labels is None:
            return f"segment-{seg}"
        return self.labels[seg]


@dataclass(frozen=True)
class SessionRecord:
    """One raw charging session, as reported by the work station."""

    id: int
    device: int
    start: int
    end: int
    energy_kwh: float


@dataclass(frozen=True)
class Amendment:
    """A correction to an already ingested session.

    ``fields`` names the columns carried by this correction: any of
    ``"start"``, ``"end"``, ``"energy"``.  ``at`` is the instant the correction
    was produced and ``seq`` breaks ties between corrections produced at the
    same instant.  The final state replays every correction on file in
    ``(at, seq, payload)`` order, so the result does not depend on how the
    corrections are batched.
    """

    id: int
    at: int
    seq: int = 0
    fields: Sequence[str] = ()
    start: int | None = None
    end: int | None = None
    energy_kwh: float | None = None


@dataclass(frozen=True)
class ReportRow:
    cls: int
    seg: int
    energy_eu: int
    amount_au: int
    amount_cents: int
    rounding_au: int
    session_count: int
    day: int = -1

    @property
    def kwh(self):
        return units.kwh_from_units(self.energy_eu)

    @property
    def amount(self):
        return units.amount_from_au(self.amount_au)

    @property
    def amount_from_cents(self):
        return units.amount_from_au(self.amount_cents * units.CENT_SCALE)

    def as_dict(self):
        return {
            "day": self.day,
            "cls": self.cls,
            "seg": self.seg,
            "energy_eu": self.energy_eu,
            "amount_au": self.amount_au,
            "amount_cents": self.amount_cents,
            "rounding_au": self.rounding_au,
            "session_count": self.session_count,
        }


@dataclass(frozen=True)
class Report:
    rows: tuple[ReportRow, ...]
    total_energy_eu: int
    total_amount_au: int
    total_amount_cents: int
    rounding_au: int
    session_count: int
    day_begin: int
    day_end: int

    @property
    def total_kwh(self):
        return units.kwh_from_units(self.total_energy_eu)

    @property
    def total_amount(self):
        return units.amount_from_au(self.total_amount_au)

    @property
    def total_amount_from_cents(self):
        return units.amount_from_au(self.total_amount_cents * units.CENT_SCALE)

    def __iter__(self) -> Iterator[ReportRow]:
        return iter(self.rows)

    def __len__(self) -> int:
        return len(self.rows)

    def row(self, cls: int, seg: int, day: int = -1) -> ReportRow | None:
        for r in self.rows:
            if r.cls == cls and r.seg == seg and r.day == day:
                return r
        return None

    def by_class(self):
        out: dict[int, list[ReportRow]] = {}
        for r in self.rows:
            out.setdefault(r.cls, []).append(r)
        return out


# --- the ledger -----------------------------------------------------------


def _i64_array(values) -> ctypes.Array:
    return (ctypes.c_int64 * len(values))(*values)


def _i32_array(values) -> ctypes.Array:
    return (ctypes.c_int32 * len(values))(*values)


def _u8_array(values) -> ctypes.Array:
    return (ctypes.c_uint8 * len(values))(*values)


def _i64_view(values) -> tuple:
    """Return ``(ctypes array, length)`` for a sequence of int64s.

    ``array('q')`` already has the exact C layout, so it is exposed as a
    zero-copy ctypes view instead of being copied element by element.
    """
    if isinstance(values, _arraymod.array) and values.itemsize == 8:
        return (ctypes.c_int64 * len(values)).from_buffer(values), len(values)
    return _i64_array(values), len(values)


def _i32_view(values) -> tuple:
    if isinstance(values, _arraymod.array) and values.itemsize == 4:
        return (ctypes.c_int32 * len(values)).from_buffer(values), len(values)
    return _i32_array(values), len(values)


def _u8_view(values) -> tuple:
    if isinstance(values, (bytes, bytearray)):
        return (ctypes.c_uint8 * len(values)).from_buffer_copy(values), len(values)
    if isinstance(values, _arraymod.array) and values.typecode == "B":
        return (ctypes.c_uint8 * len(values)).from_buffer(values), len(values)
    return _u8_array(values), len(values)


@dataclass(frozen=True)
class CellColumns:
    """Column-oriented result of :meth:`Ledger.cell_query`.

    ``energy_eu``, ``amount_au``, ``amount_cents``, ``rounding_au``,
    ``session_count`` and ``day`` are ``array`` columns in request order;
    ``cls`` / ``seg`` echo the request.  Iterating yields :class:`ReportRow`
    lazily, so callers that only need a few columns never pay for the rest.
    """

    energy_eu: "_arraymod.array"
    cls: "_arraymod.array"
    seg: "_arraymod.array"
    amount_au: "_arraymod.array"
    amount_cents: "_arraymod.array"
    rounding_au: "_arraymod.array"
    session_count: "_arraymod.array"

    def __len__(self) -> int:
        return len(self.energy_eu)

    @property
    def kwh(self):
        return [units.kwh_from_units(e) for e in self.energy_eu]

    def __iter__(self) -> Iterator[ReportRow]:
        for i in range(len(self)):
            yield ReportRow(cls=self.cls[i], seg=self.seg[i],
                            energy_eu=self.energy_eu[i],
                            amount_au=self.amount_au[i],
                            amount_cents=self.amount_cents[i],
                            rounding_au=self.rounding_au[i],
                            session_count=self.session_count[i])

    def rows(self) -> list[ReportRow]:
        return list(self)


_HAS_BITS = {"start": 1, "end": 2, "energy": 4}


class Ledger:
    """A live ledger: ingest batches, apply corrections, report.

    The object is not thread-safe for writes; after a batch has been applied,
    reads (:meth:`report`, :meth:`related`, :meth:`alloc`) may be taken from
    any thread while no write is in flight.
    """

    def __init__(self, tariff: Tariff, device_classes: Mapping[int, int] | None = None,
                 default_class: int | None = None, nclasses: int = 0):
        self.tariff = tariff
        devs = sorted((device_classes or {}).items())
        dev_ids = [d for d, _ in devs]
        dev_cls = [c for _, c in devs]
        if any(c < 0 for c in dev_cls):
            raise ValueError("device classes must be non-negative")
        if default_class is None:
            default_class = -1
        self._lib = _library()
        self._h = self._lib.tl_create(
            _i32_array(tariff.starts_pu), len(tariff.starts_pu),
            _i64_array(tariff.prices_pu),
            _i64_array(dev_ids) if dev_ids else None,
            _i32_array(dev_cls) if dev_cls else None,
            len(dev_ids), int(default_class), int(nclasses),
            int(tariff.tz_offset),
        )
        if not self._h:
            raise ValueError("could not create the ledger (invalid tariff/devices)")
        self._closed = False

    # -- lifecycle ------------------------------------------------------

    def close(self):
        if not self._closed:
            self._lib.tl_destroy(self._h)
            self._h = None
            self._closed = True

    def __del__(self):
        try:
            self.close()
        except Exception:
            pass

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def _handle(self):
        if self._closed:
            raise ValueError("ledger is closed")
        return self._h

    def reserve(self, n: int):
        _check(self._lib.tl_reserve(self._handle(), int(n)), "reserve")

    # -- writes ---------------------------------------------------------

    def ingest(self, sessions: Iterable[SessionRecord]):
        """Apply a batch of raw sessions.

        Batches may be arbitrary slices of the raw feed, in any order; replaying
        a batch is a no-op for the totals.  Existing IDs are replaced, and any
        corrections already on file stay attached to the new baseline.
        """
        rows = list(sessions)
        if not rows:
            return 0
        ids = [int(s.id) for s in rows]
        devs = [int(s.device) for s in rows]
        starts = [int(s.start) for s in rows]
        ends = [int(s.end) for s in rows]
        energies = [units.units_from_kwh(s.energy_kwh) for s in rows]
        a, b = _i64_view(ids)
        c, d = _i64_view(devs)
        e, f = _i64_view(starts)
        g, h = _i64_view(ends)
        i, j = _i64_view(energies)
        return _check(
            self._lib.tl_ingest(self._handle(), a, c, e, g, i, len(rows)),
            "ingest")

    def ingest_columns(self, ids, devices, starts, ends, energies_eu):
        """Ingest already-converted integer columns.

        This is the bulk path used by the benchmark and by any caller that
        already holds integer energy units: no per-record Python objects are
        built and the columns are passed to C unchanged.
        """
        n = len(ids)
        if n == 0:
            return 0
        cols = []
        for col in (ids, devices, starts, ends, energies_eu):
            if len(col) != n:
                raise ValueError("column lengths must match")
            cols.append(_i64_view(col)[0])
        return _check(
            self._lib.tl_ingest(self._handle(), cols[0], cols[1], cols[2],
                                cols[3], cols[4], n),
            "ingest_columns")

    def amend(self, corrections: Iterable[Amendment]):
        """Apply a batch of corrections.

        The final state of each session is its baseline with every distinct
        correction on file replayed in ``(at, seq, payload)`` order.  Splitting
        the corrections into different batches therefore cannot change the
        outcome; an exact repeat of a stored correction is ignored.
        """
        rows = list(corrections)
        if not rows:
            return 0
        ids, ats, seqs, has, starts, ends, energies = [], [], [], [], [], [], []
        for c in rows:
            fields = tuple(c.fields)
            bits = 0
            for name in fields:
                try:
                    bits |= _HAS_BITS[name]
                except KeyError:
                    raise ValueError(f"unknown amendment field {name!r}") from None
            if bits & 1 and c.start is None:
                raise ValueError("correction carries 'start' but no start value")
            if bits & 2 and c.end is None:
                raise ValueError("correction carries 'end' but no end value")
            if bits & 4 and c.energy_kwh is None:
                raise ValueError("correction carries 'energy' but no energy value")
            ids.append(int(c.id))
            ats.append(int(c.at))
            seqs.append(int(c.seq))
            has.append(bits)
            starts.append(int(c.start) if c.start is not None else 0)
            ends.append(int(c.end) if c.end is not None else 0)
            energies.append(
                units.units_from_kwh(c.energy_kwh)
                if c.energy_kwh is not None else 0)
        return _check(
            self._lib.tl_amend(self._handle(), _i64_array(ids), _i64_array(ats),
                               _i64_array(seqs), _u8_array(has),
                               _i64_array(starts), _i64_array(ends),
                               _i64_array(energies), len(rows)),
            "amend")

    def checkpoint(self):
        """Make the current state the baseline for :meth:`changes`."""
        self._lib.tl_checkpoint(self._handle())

    # -- reads ----------------------------------------------------------

    def _fill_report(self, fn, d0, d1, cls, seg):
        out = _TLReport()
        need = fn(self._handle(), d0, d1, cls, seg, None, 0, ctypes.byref(out))
        _check(need, "report")
        buf = (_TLReportRow * max(need, 1))()
        fn(self._handle(), d0, d1, cls, seg, buf, need, ctypes.byref(out))
        rows = tuple(
            ReportRow(
                cls=buf[i].cls, seg=buf[i].seg, energy_eu=buf[i].energy_eu,
                amount_au=buf[i].amount_au, amount_cents=buf[i].amount_cents,
                rounding_au=buf[i].rounding_au,
                session_count=buf[i].session_count, day=buf[i].day)
            for i in range(need))
        return Report(
            rows=rows, total_energy_eu=out.total_energy_eu,
            total_amount_au=out.total_amount_au,
            total_amount_cents=out.total_amount_cents,
            rounding_au=out.rounding_au, session_count=out.session_count,
            day_begin=out.day_begin, day_end=out.day_end)

    def report(self, day_begin: int | None = None, day_end: int | None = None,
               cls: int = -1, seg: int = -1) -> Report:
        """Aggregate per (device class, tariff segment) over ``[begin, end)``.

        Day numbers are local civil days (UTC seconds plus the tariff's
        ``tz_offset``, divided by 86400).  With no range the whole populated
        range is reported.  ``cls`` / ``seg`` restrict the report to one class
        or segment.
        """
        d0 = -1 if day_begin is None else int(day_begin)
        d1 = -1 if day_end is None else int(day_end)
        return self._fill_report(self._lib.tl_report, d0, d1, int(cls), int(seg))

    def report_daily(self, day_begin: int | None = None, day_end: int | None = None,
                     cls: int = -1, seg: int = -1) -> Report:
        """Same as :meth:`report`, but one row per ``(day, class, segment)``."""
        d0 = -1 if day_begin is None else int(day_begin)
        d1 = -1 if day_end is None else int(day_end)
        return self._fill_report(self._lib.tl_report_daily, d0, d1, int(cls),
                                 int(seg))

    def cell_query(self, queries: Sequence[tuple[int, int, int, int]]):
        """Answer many ``(cls, seg, day_begin, day_end)`` queries in one call.

        Returns a :class:`CellColumns` whose fields are ``array`` columns in
        request order.  Rows are built lazily through :meth:`CellColumns.rows`,
        so a 200k-query batch does not have to materialise 200k Python objects.
        """
        n = len(queries)
        if n == 0:
            return CellColumns(_arraymod.array("q"), _arraymod.array("i"),
                               _arraymod.array("i"), _arraymod.array("q"),
                               _arraymod.array("q"), _arraymod.array("q"),
                               _arraymod.array("q"))
        cls_col = _arraymod.array("i", [int(q[0]) for q in queries])
        seg_col = _arraymod.array("i", [int(q[1]) for q in queries])
        d0 = _arraymod.array("q", [int(q[2]) for q in queries])
        d1 = _arraymod.array("q", [int(q[3]) for q in queries])
        buf = (_TLReportRow * n)()
        _check(self._lib.tl_cell_query(self._handle(),
                                       _i32_view(cls_col)[0],
                                       _i32_view(seg_col)[0],
                                       _i64_view(d0)[0], _i64_view(d1)[0],
                                       n, buf),
               "cell_query")
        energies = _arraymod.array("q", [0]) * n
        amounts = _arraymod.array("q", [0]) * n
        cents_col = _arraymod.array("q", [0]) * n
        rounds = _arraymod.array("q", [0]) * n
        counts = _arraymod.array("q", [0]) * n
        for i in range(n):
            energies[i] = buf[i].energy_eu
            amounts[i] = buf[i].amount_au
            cents_col[i] = buf[i].amount_cents
            rounds[i] = buf[i].rounding_au
            counts[i] = buf[i].session_count
        return CellColumns(energies, cls_col, seg_col, amounts, cents_col, rounds,
                           counts)

    def related(self, cls: int, seg: int, day_begin: int | None = None,
                day_end: int | None = None) -> list[int]:
        """Session ids contributing to ``(cls, seg)`` in the given range."""
        d0 = -1 if day_begin is None else int(day_begin)
        d1 = -1 if day_end is None else int(day_end)
        h = self._handle()
        need = _check(self._lib.tl_related(h, int(cls), int(seg), d0, d1, None, 0),
                      "related")
        if need == 0:
            return []
        buf = (ctypes.c_int64 * need)()
        _check(self._lib.tl_related(h, int(cls), int(seg), d0, d1, buf, need),
               "related")
        return [buf[i] for i in range(need)]

    def alloc(self, session_id: int):
        """Current allocation of one session as ``(day, seg, seconds, energy_eu)``."""
        h = self._handle()
        need = _check(self._lib.tl_alloc(h, int(session_id), None, 0), "alloc")
        if need == 0:
            return []
        buf = (_TLAlloc * need)()
        _check(self._lib.tl_alloc(h, int(session_id), buf, need), "alloc")
        return [(buf[i].day, buf[i].seg, buf[i].seconds, buf[i].energy_eu)
                for i in range(need)]

    def session(self, session_id: int):
        info = _TLSessionInfo()
        _check(self._lib.tl_session_get(self._handle(), int(session_id),
                                        ctypes.byref(info)), "session")
        return info

    def segment_at(self, timestamps: Sequence[int]):
        n = len(timestamps)
        if n == 0:
            return []
        buf = (ctypes.c_int32 * n)()
        _check(self._lib.tl_segment_at(self._handle(), _i64_array(timestamps), n,
                                       buf), "segment_at")
        return [buf[i] for i in range(n)]

    def segment_price(self, seg: int):
        v = ctypes.c_int64()
        _check(self._lib.tl_segment_price(self._handle(), int(seg),
                                          ctypes.byref(v)), "segment_price")
        return v.value

    def segment_bounds(self, seg: int):
        a = ctypes.c_int32()
        b = ctypes.c_int32()
        _check(self._lib.tl_segment_bounds(self._handle(), int(seg),
                                           ctypes.byref(a), ctypes.byref(b)),
               "segment_bounds")
        return a.value, b.value

    def segment_key(self, seg: int) -> str:
        buf = ctypes.create_string_buffer(64)
        _check(self._lib.tl_segment_key(self._handle(), int(seg), buf, 64),
               "segment_key")
        return buf.value.decode("ascii")

    def outstanding(self):
        """``(energy_eu, session_count)`` over all live sessions."""
        e = ctypes.c_int64()
        c = ctypes.c_int64()
        _check(self._lib.tl_outstanding(self._handle(), ctypes.byref(e),
                                        ctypes.byref(c)), "outstanding")
        return e.value, c.value

    def changes(self):
        """Net per-cell change since the last :meth:`checkpoint`."""
        h = self._handle()
        need = _check(self._lib.tl_changes(h, None, 0), "changes")
        if need == 0:
            return []
        buf = (_TLDeltaRow * need)()
        _check(self._lib.tl_changes(h, buf, need), "changes")
        return [
            {
                "day": buf[i].day,
                "cls": buf[i].cls,
                "seg": buf[i].seg,
                "energy_eu": buf[i].energy_eu_delta,
                "amount_cents": buf[i].amount_cents_delta,
                "session_count": buf[i].session_count_delta,
            }
            for i in range(need)
        ]

    def stats(self):
        s = _TLStats()
        self._lib.tl_get_stats(self._handle(), ctypes.byref(s))
        return {name: getattr(s, name) for name, _ in s._fields_}

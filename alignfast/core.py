"""Public API for alignfast: an index over sensor timelines.

Typical use::

    from alignfast import AlignIndex

    index = AlignIndex(timestamps, values, series, gaps=[Gap(0, 10.0, 20.0)])
    result = index.query(query_times, query_series, mode="linear")
    result.values        # array('d')
    result.positions     # array('q'), original record indices
    result.missing       # array('B'), 1 where no reading exists

Inputs may be ``array.array`` (preferred: nothing is converted), a NumPy
array (conversion uses ``tobytes``), or any sequence of numbers.  The index
copies the data at build time, so mutating the original sequences afterwards
has no effect on results.

Threading
---------
Query batches are read-only and allocation free with respect to the index, so
several threads may query the same :class:`AlignIndex` concurrently.  The
constructed index is immutable; build a new one to load new data.
"""

from __future__ import annotations

import math
import threading
from array import array
from typing import Iterable, Optional, Sequence

from . import _native, spec
from .spec import Gap, Mode, QueryResult

__all__ = ["AlignIndex", "AlignBuildError", "native_available"]


class AlignBuildError(ValueError):
    """Raised when the native build rejects dataset invariants."""

    _MESSAGES = {
        1: "invalid argument (negative series id or inconsistent arrays)",
        2: "record timestamp must be finite",
        3: "declared gap must be finite and start <= end",
        4: "declared gap references a series with no records",
        5: "out of memory while building the index",
    }

    def __init__(self, code: int) -> None:
        self.code = code
        super().__init__(self._MESSAGES.get(code, f"native build error {code}"))


#: The native library is loaded once and shared by every index.
_NATIVE = _native.load_native()

#: Builds allocate per-index state only, but the ctypes call sequence is
#: serialised so concurrent builders cannot interleave a failing build's
#: error handling with another build.
_BUILD_LOCK = threading.Lock()


def native_available() -> bool:
    """True when the compiled fast path is loaded."""
    return _NATIVE is not None


def _numpy_column(values, typecode: str) -> Optional[array]:
    """Fast path for NumPy inputs: copy bytes, never iterate elements."""
    dtype = getattr(values, "dtype", None)
    if dtype is None or not hasattr(values, "tobytes"):
        return None
    target = "<f8" if typecode == "d" else "<i8"
    if dtype.str == target:
        out = array(typecode)
        out.frombytes(values.tobytes())
        return out
    if dtype.str == (">f8" if typecode == "d" else ">i8"):
        # Big-endian input must be converted element-wise; rare.
        return None
    if dtype.kind in ("f", "i", "u") and dtype.itemsize in (4, 8):
        # Widen/narrow through NumPy's own byte-order aware cast, then copy.
        converted = values.astype(target)
        out = array(typecode)
        out.frombytes(converted.tobytes())
        return out
    return None


def _to_double(values, what: str) -> array:
    if isinstance(values, array):
        return values if values.typecode == "d" else array("d", values)
    converted = _numpy_column(values, "d")
    if converted is not None:
        return converted
    try:
        return array("d", values)
    except TypeError as error:
        raise TypeError(f"{what} must be numeric (got {type(values)!r})") from error


def _to_int64(values, what: str) -> array:
    if isinstance(values, array):
        return values if values.typecode == "q" else array("q", values)
    converted = _numpy_column(values, "q")
    if converted is not None:
        return converted
    try:
        out = array("q", values)
    except (TypeError, OverflowError) as error:
        raise TypeError(f"{what} must be integers (got {type(values)!r})") from error
    return out


def _normalise_gaps(gaps: Iterable[Gap]) -> list[Gap]:
    result = []
    for gap in gaps:
        if not isinstance(gap, Gap):
            try:
                gap = Gap(*gap)
            except TypeError as error:
                raise TypeError(f"invalid gap {gap!r}") from error
        result.append(gap)
    return result


class AlignIndex:
    """Immutable index over one dataset of timestamped sensor readings.

    Parameters
    ----------
    timestamps, values, series :
        Equal length sequences.  ``series`` must contain non-negative
        integers; the largest id defines the range of valid series.  NaN
        readings are allowed and are reported as ``no_reading``.
    gaps :
        Declared discontinuities, each half-open ``[start, end)`` on one
        series.  Overlapping declarations are allowed.
    max_gap : float
        Any interval between adjacent records wider than this is treated as a
        discontinuity.  0 disables the rule.
    """

    def __init__(self, timestamps: Sequence[float], values: Sequence[float],
                 series: Sequence[int], gaps: Sequence[Gap] = (),
                 max_gap: float = 0.0, *, reference: bool = False) -> None:
        times = _to_double(timestamps, "timestamps")
        vals = _to_double(values, "values")
        sids = _to_int64(series, "series")
        if not (len(times) == len(vals) == len(sids)):
            raise ValueError("timestamps, values and series must be equal length")
        if not math.isfinite(max_gap) or max_gap < 0.0:
            raise ValueError("max_gap must be finite and >= 0")
        self._gaps = _normalise_gaps(gaps)
        self._max_gap = float(max_gap)
        self._n_records = len(times)
        self._use_native = _NATIVE is not None and not reference
        self._reference = None
        self._handle = None
        if self._use_native:
            error = _ctypes_int()
            with _BUILD_LOCK:
                handle = _NATIVE.build(times, vals, sids, self._gaps,
                                       self._max_gap, error)
            if not handle:
                raise AlignBuildError(error.value)
            self._handle = handle
        else:
            from .reference import ReferenceIndex
            self._reference = ReferenceIndex(times, vals, sids, self._gaps,
                                             self._max_gap)
        #: Number of distinct timeline entries after duplicate collapsing.
        self._n_distinct = None

    # -- introspection -------------------------------------------------

    @property
    def native(self) -> bool:
        """Whether this index is backed by the compiled fast path."""
        return self._use_native

    @property
    def n_records(self) -> int:
        return self._n_records

    @property
    def n_distinct(self) -> int:
        if self._n_distinct is None:
            if self._use_native and self._handle is not None:
                self._n_distinct = _NATIVE.n_records(self._handle)
            else:
                self._n_distinct = sum(
                    len(self._reference._series[sid][0])
                    for sid in self._reference.series_ids())
        return self._n_distinct

    @property
    def n_series(self) -> int:
        if self._use_native and self._handle is not None:
            return _NATIVE.n_series(self._handle)
        return self._reference.series_count

    def __repr__(self) -> str:
        backend = "native" if self._use_native else "python"
        return (f"<AlignIndex backend={backend} records={self._n_records} "
                f"distinct={self.n_distinct} series={self.n_series}>")

    def __del__(self):
        handle = getattr(self, "_handle", None)
        if handle and _NATIVE is not None:
            _NATIVE.free(handle)
            self._handle = None

    # -- query ---------------------------------------------------------

    def query(self, times: Sequence[float], series: Sequence[int],
              mode: Mode = Mode.HOLD) -> QueryResult:
        """Align a batch of queries.

        Returns a :class:`QueryResult` with all columns as ``array`` objects.
        An empty batch returns empty arrays of the same dtypes.
        """
        mode = Mode(mode)
        q_time = _to_double(times, "query times")
        q_series = _to_int64(series, "query series")
        if len(q_time) != len(q_series):
            raise ValueError("query times and series must be equal length")
        n = len(q_time)
        out_value = spec._make_array("d", n)
        out_position = spec._make_array("q", n)
        out_right = spec._make_array("q", n)
        out_kind = spec._make_array("B", n)
        out_reason = spec._make_array("B", n)
        out_missing = spec._make_array("B", n)
        if n:
            if self._use_native:
                code = _NATIVE.query(
                    self._handle, q_time, q_series, spec.mode_code(mode),
                    out_value, out_position, out_right,
                    out_kind, out_reason, out_missing)
                if code != 0:
                    raise RuntimeError(f"native query failed with code {code}")
            else:
                self._reference.query_into(
                    q_time, q_series, mode,
                    out_value, out_position, out_right,
                    out_kind, out_reason, out_missing)
        return QueryResult(mode, out_value, out_position, out_right,
                           out_kind, out_reason, out_missing)

    def query_one(self, time: float, series: int, mode: Mode = Mode.HOLD):
        """Answer a single query and return a plain tuple.

        ``(value, position, right_position, kind, reason, missing)`` - handy
        for interactive use and for the reference implementation parity tests.
        """
        result = self.query(array("d", [time]), array("q", [series]), mode)
        return (result.values[0], result.positions[0],
                result.right_positions[0], result.kinds[0],
                result.reasons[0], result.missing[0])


def _ctypes_int():
    import ctypes
    return ctypes.c_int(0)

"""Vectorised local statistics over a 2-D board of signed readings.

The public entry point is :func:`window_stats`.  It takes one board (with
missing readings marked by a mask and/or by sentinel values), a list of grid
points, per-point local window sizes and a global quantile list with optional
per-point selection, and returns the sample count, the extremes and the
requested quantiles for every point.  The heavy lifting runs inside a small
C++ extension; the Python layer only normalises arguments, allocates output
arrays and wraps the result.

Conventions
-----------
* Readings are integers (int8/16/32/64, uint8/16/32 or bool).  Missing
  readings never contribute: they are not counted and do not affect the
  extremes or the quantiles.  Repeated readings are counted once per cell.
* With ``half_sizes=(hr, hc)`` the window of point ``(r, c)`` is
  ``[r-hr, r+hr] x [c-hc, c+hc]`` (both ends inclusive).
* With ``sizes=(h, w)`` the window is
  ``[r-h//2, r-h//2+h) x [c-w//2, c-w//2+w)``.
* With ``bounds=(r0, r1, c0, c1)`` the window is that explicit half-open
  rectangle.
* Every rectangle is clipped to the board.  A window that lies wholly outside
  the board or wholly inside a missing region is *empty*: ``count == 0``,
  ``min == max == 0``, ``empty == True`` and every quantile is NaN.  A window
  that has readings but whose readings are all zero is *not* empty
  (``count > 0``, ``empty == False``), so the two cases are always
  distinguishable.
"""

from __future__ import annotations

import operator
import os

import numpy as np

__all__ = ["window_stats", "WindowStats", "QUANTILE_METHODS"]

# Keep in sync with the enum in src/windowstats.cpp.
QUANTILE_METHODS = (
    "inverted_cdf",
    "averaged_inverted_cdf",
    "closest_observation",
    "interpolated_inverted_cdf",
    "hazen",
    "weibull",
    "linear",
    "median_unbiased",
    "normal_unbiased",
    "lower",
    "higher",
    "midpoint",
    "nearest",
)
_METHOD_CODE = {name: i for i, name in enumerate(QUANTILE_METHODS)}

_DTYPE_CODES = {
    np.dtype(np.int8): 0,
    np.dtype(np.int16): 1,
    np.dtype(np.int32): 2,
    np.dtype(np.int64): 3,
    np.dtype(np.uint8): 4,
    np.dtype(np.uint16): 5,
    np.dtype(np.uint32): 6,
    np.dtype(np.bool_): 8,
}

_CORE = None


def _load_core():
    """Import the compiled core, building it on first use if necessary."""
    global _CORE
    if _CORE is not None:
        return _CORE
    try:
        from . import _core  # type: ignore

        _CORE = _core
        return _CORE
    except ImportError:
        pass
    from ._build import build_extension

    _CORE = build_extension()
    return _CORE


def _as_code(arr: np.ndarray, name: str) -> int:
    code = _DTYPE_CODES.get(arr.dtype)
    if code is None:
        raise TypeError(
            f"{name} must have an integer or bool dtype, got {arr.dtype!r}"
        )
    return code


class WindowStats:
    """Result of :func:`window_stats`.

    Attributes
    ----------
    count : (n,) int64
        Number of valid readings inside each window.
    min, max : (n,) int64
        Smallest and largest valid reading (0 when the window is empty).
    quantiles : (n, nq) float64
        Requested quantiles.  Column ``j`` holds the global quantile
        ``q_values[j]``.  Columns a point did not ask for (see ``lengths``)
        are NaN.
    empty : (n,) bool
        ``True`` when the window holds no valid reading at all.
    q_values : (nq,) float64
        Global quantile list, one column per entry of ``quantiles``.
    lengths : (n,) int64 or None
        Number of requested columns per point; ``None`` means every point
        requested every global quantile.
    rows, cols : (n,) int64
        Queried point coordinates, echoed back for convenience.
    method : str
        Quantile method used.
    """

    __slots__ = (
        "count",
        "min",
        "max",
        "quantiles",
        "empty",
        "q_values",
        "lengths",
        "rows",
        "cols",
        "method",
    )

    def __init__(self, count, min_, max_, quantiles, empty, q_values, lengths,
                 rows, cols, method):
        self.count = count
        self.min = min_
        self.max = max_
        self.quantiles = quantiles
        self.empty = empty
        self.q_values = q_values
        self.lengths = lengths
        self.rows = rows
        self.cols = cols
        self.method = method

    def __len__(self) -> int:
        return int(self.count.shape[0])

    def __repr__(self) -> str:  # pragma: no cover - cosmetic
        return (
            f"WindowStats(n={len(self)}, nq={self.quantiles.shape[1]}, "
            f"method={self.method!r}, "
            f"nonempty={int(np.count_nonzero(~self.empty))})"
        )

    def __getitem__(self, key):
        """Return one point as a plain dict."""
        if not isinstance(key, (int, np.integer)):
            raise TypeError("index with an integer position")
        idx = operator.index(key)
        if idx < 0:
            idx += len(self)
        if idx < 0 or idx >= len(self):
            raise IndexError("window statistics index out of range")
        n_valid = self.quantiles.shape[1] if self.lengths is None else int(self.lengths[idx])
        qs = {
            float(self.q_values[j]): float(self.quantiles[idx, j])
            for j in range(n_valid)
        }
        return {
            "row": int(self.rows[idx]),
            "col": int(self.cols[idx]),
            "count": int(self.count[idx]),
            "min": int(self.min[idx]),
            "max": int(self.max[idx]),
            "quantiles": qs,
            "empty": bool(self.empty[idx]),
        }

    def as_dict(self) -> dict:
        """Return every column as a dict of numpy arrays."""
        return {
            "rows": self.rows,
            "cols": self.cols,
            "count": self.count,
            "min": self.min,
            "max": self.max,
            "quantiles": self.quantiles,
            "q_values": self.q_values,
            "lengths": self.lengths,
            "empty": self.empty,
            "method": self.method,
        }

    def quantile(self, index):
        """Return column ``index`` of :attr:`quantiles`."""
        idx = operator.index(index)
        if idx < 0:
            idx += self.quantiles.shape[1]
        if idx < 0 or idx >= self.quantiles.shape[1]:
            raise IndexError("quantile column out of range")
        return self.quantiles[:, idx]


def _normalise_quantiles(quantiles):
    arr = np.asarray(quantiles, dtype=np.float64)
    if arr.ndim != 1 or arr.shape[0] == 0:
        raise ValueError("quantiles must be a non-empty one-dimensional sequence")
    if np.any(~np.isfinite(arr)) or np.any(arr < 0.0) or np.any(arr > 1.0):
        raise ValueError("quantiles must lie in [0, 1]")
    return arr


def _normalise_points(points, rows, cols):
    """Return (n, rows_view, cols_view) or (None, None, None) if absent."""
    if points is not None:
        if rows is not None or cols is not None:
            raise ValueError("pass points or rows/cols, not both")
        arr = np.asarray(points)
        if arr.ndim != 2 or arr.shape[1] != 2:
            raise ValueError("points must be an (n, 2) array")
        if arr.shape[0] == 0:
            empty = np.empty(0, dtype=np.int64)
            return 0, empty, empty
        _as_code(arr, "points")
        return arr.shape[0], arr[:, 0], arr[:, 1]
    if rows is None and cols is None:
        return None, None, None
    if rows is None or cols is None:
        raise ValueError("rows and cols must be provided together")
    rows_arr = np.asarray(rows)
    cols_arr = np.asarray(cols)
    if rows_arr.ndim != 1 or cols_arr.ndim != 1:
        raise ValueError("rows and cols must be one-dimensional")
    if rows_arr.shape[0] != cols_arr.shape[0]:
        raise ValueError("rows and cols must have the same length")
    _as_code(rows_arr, "rows")
    _as_code(cols_arr, "cols")
    if rows_arr.dtype != cols_arr.dtype:
        raise TypeError("rows and cols must share a dtype")
    if rows_arr.shape[0] == 0:
        empty = np.empty(0, dtype=np.int64)
        return 0, empty, empty
    return rows_arr.shape[0], rows_arr, cols_arr


def _normalise_columns(spec, n, nq):
    """Normalise per-point quantile selection into an (n, nq) int64 matrix.

    ``spec`` is ``None`` (every point asks for every global quantile) or a
    sequence of ``n`` items; each item is a sequence of subscripts into the
    global quantile list.  Items may have different lengths.  The returned
    matrix holds the subscript of each output column and ``-1`` past a point's
    own length.
    """
    if spec is None:
        return None, None
    if isinstance(spec, (str, bytes)):
        raise TypeError("quantiles_per_point must be a sequence of sequences")
    seq = list(spec)
    if len(seq) != n:
        raise ValueError(f"quantiles_per_point must have length {n}")
    columns = np.full((n, nq), -1, dtype=np.int64)
    lengths = np.zeros(n, dtype=np.int64)
    for i, item in enumerate(seq):
        if isinstance(item, (int, np.integer)):
            # Bare integer means "the first k global quantiles".
            idx = np.arange(int(item), dtype=np.int64)
        else:
            idx = np.asarray(list(item), dtype=np.int64)
        if idx.ndim != 1:
            raise ValueError(f"quantiles_per_point[{i}] must be one-dimensional")
        if idx.shape[0] > nq:
            raise ValueError(
                f"quantiles_per_point[{i}] asks for {idx.shape[0]} quantiles, "
                f"but only {nq} are available"
            )
        if idx.size and (idx.min() < 0 or idx.max() >= nq):
            raise ValueError(f"quantiles_per_point[{i}] has a subscript out of range")
        lengths[i] = idx.shape[0]
        columns[i, : idx.shape[0]] = idx
    return columns, lengths


def _build_qmatrix(q_values, columns):
    n, nq = columns.shape
    qmat = np.full((n, nq), np.nan, dtype=np.float64)
    valid = columns >= 0
    qmat[valid] = q_values[columns[valid]]
    return qmat


def _normalise_geometry(half_sizes, sizes, bounds, n):
    """Return the arguments accepted by the core's window-mode switch."""
    if bounds is not None:
        arr = np.asarray(bounds)
        if arr.ndim != 2 or arr.shape != (n, 4):
            raise ValueError("bounds must be an (n, 4) array")
        code = _as_code(arr, "bounds")
        return dict(bounds=arr, bounds_code=code, sizes=None, sizes_code=2,
                    half_rows=None, half_cols=None, half_code=2)
    if sizes is not None:
        arr = np.asarray(sizes)
        if arr.ndim == 0:
            arr = np.full((n, 2), _as_int(arr.item(), "sizes"), dtype=np.int64)
        elif arr.dtype.kind == "f" and not np.all(np.floor(arr) == arr):
            raise ValueError("sizes must hold whole numbers")
        elif arr.ndim == 1 and arr.shape[0] == 2:
            arr = np.tile(arr.astype(np.int64), (n, 1))
        if arr.ndim != 2 or arr.shape != (n, 2):
            raise ValueError("sizes must be a scalar, a pair or an (n, 2) array")
        if np.any(arr < 0):
            raise ValueError("sizes must be non-negative")
        code = _as_code(arr, "sizes")
        return dict(bounds=None, bounds_code=2, sizes=arr, sizes_code=code,
                    half_rows=None, half_cols=None, half_code=2)
    if half_sizes is None:
        return dict(bounds=None, bounds_code=2, sizes=None, sizes_code=2,
                    half_rows=0, half_cols=0, half_code=2)
    if np.ndim(half_sizes) == 0:
        hr = _as_int(half_sizes, "half_sizes")
        hc = hr
        if hr < 0:
            raise ValueError("half_sizes must be non-negative")
        return dict(bounds=None, bounds_code=2, sizes=None, sizes_code=2,
                    half_rows=hr, half_cols=hc, half_code=2)
    arr = np.asarray(half_sizes)
    if arr.dtype.kind == "f":
        if not np.all(np.floor(arr) == arr):
            raise ValueError("half_sizes must hold whole numbers")
    elif arr.dtype.kind not in "iu":
        raise TypeError("half_sizes must be integers")
    if arr.ndim == 1 and arr.shape[0] == 2:
        arr = np.tile(arr.astype(np.int64), (n, 1))
    if arr.ndim != 2 or arr.shape != (n, 2):
        raise ValueError("half_sizes must be a scalar or an (n, 2) array")
    if np.any(arr < 0):
        raise ValueError("half_sizes must be non-negative")
    code = _as_code(arr, "half_sizes")
    return dict(bounds=None, bounds_code=2, sizes=None, sizes_code=2,
                half_rows=arr[:, 0], half_cols=arr[:, 1], half_code=code)


def _as_int(value, name):
    if isinstance(value, (float, np.floating)):
        if not float(value).is_integer():
            raise ValueError(f"{name} must be a whole number, got {value!r}")
    try:
        return int(value)
    except (TypeError, ValueError):
        raise TypeError(f"{name} must be an integer")


def _normalise_mask(mask, values):
    if mask is None:
        return None
    arr = np.asarray(mask)
    if arr.ndim != 2:
        raise ValueError("mask must be two-dimensional")
    if arr.shape[0] < values.shape[0] or arr.shape[1] < values.shape[1]:
        raise ValueError("mask must cover values")
    if arr.dtype != np.uint8:
        arr = np.not_equal(arr, 0).view(np.uint8)
    # A contiguous uint8 view (or the caller's own array) can be handed to the
    # core without copying; otherwise materialise it once.
    if not arr.flags.c_contiguous:
        arr = np.ascontiguousarray(arr)
    return arr


def window_stats(
    values,
    *,
    mask=None,
    missing_values=None,
    points=None,
    rows=None,
    cols=None,
    half_sizes=None,
    sizes=None,
    bounds=None,
    quantiles=(0.5,),
    quantiles_per_point=None,
    method="linear",
    threads=None,
):
    """Compute count / min / max / quantiles for many local windows at once.

    Parameters
    ----------
    values : 2-D integer array
        The board of readings.
    mask : 2-D bool array, optional
        ``True`` marks a missing reading.  May be combined with
        ``missing_values``.
    missing_values : int or sequence of ints, optional
        One or more reading values that mean "no measurement".
    points : (n, 2) integer array, optional
        ``[row, col]`` of every queried point.  Alternatively ``rows`` and
        ``cols`` may be given separately.  The board is passed in full, so
        repeated batches over the same base board need no file on disk.
    half_sizes : int or (n, 2) integer array, optional
        Inclusive half extents ``(hr, hc)``.  A scalar applies to every point.
    sizes : int, pair or (n, 2) integer array, optional
        Full window extents; see the module docstring for the centring rule.
    bounds : (n, 4) integer array, optional
        Explicit half-open bounds ``(r0, r1, c0, c1)``; takes precedence over
        the other geometry arguments.
    quantiles : sequence of floats
        Global list of quantiles in ``[0, 1]``.  Column ``j`` of the result
        corresponds to ``quantiles[j]``.
    quantiles_per_point : sequence, optional
        Optional per-point selection, one item per point.  Each item is a
        sequence of subscripts into the global quantile list; a bare integer
        ``k`` is shorthand for ``range(k)``.  Item lengths may differ.  Output
        column ``j`` of point ``i`` holds the quantile selected by
        ``quantiles_per_point[i][j]``; columns past the item's length are NaN.
    method : str
        One of :data:`QUANTILE_METHODS`; ``"linear"`` matches
        ``numpy.quantile``'s default and every method matches numpy exactly.
    threads : int, optional
        Worker threads for the core.  Defaults to the CPU count, capped at 32
        and at the batch size.

    Returns
    -------
    WindowStats
    """
    q_values = _normalise_quantiles(quantiles)
    nq = q_values.shape[0]
    if method not in _METHOD_CODE:
        raise ValueError(
            f"unknown quantile method {method!r}; expected one of {QUANTILE_METHODS}"
        )

    values = np.asarray(values)
    if values.ndim != 2:
        raise ValueError("values must be a two-dimensional array")
    value_code = _as_code(values, "values")

    n, rows_view, cols_view = _normalise_points(points, rows, cols)
    if n is None:
        if bounds is None:
            raise ValueError("either points, rows/cols or bounds must be provided")
        bounds_arr = np.asarray(bounds)
        if bounds_arr.ndim != 2 or bounds_arr.shape[1] != 4:
            raise ValueError("bounds must be an (n, 4) array")
        n = bounds_arr.shape[0] if bounds_arr.size else 0
        rows_view = np.empty(n, dtype=np.int64)
        cols_view = np.empty(n, dtype=np.int64)

    mask_arr = _normalise_mask(mask, values)

    if missing_values is None:
        sentinels = None
    else:
        if np.isscalar(missing_values):
            missing_values = (missing_values,)
        sentinels = np.asarray(list(missing_values), dtype=np.int64)
        if sentinels.ndim != 1:
            raise ValueError("missing_values must be a scalar or a sequence")

    geometry = _normalise_geometry(half_sizes, sizes, bounds, n)

    columns, lengths = _normalise_columns(quantiles_per_point, n, nq)
    if columns is None:
        qmat = np.broadcast_to(q_values, (n, nq))
    else:
        qmat = _build_qmatrix(q_values, columns)

    out_count = np.empty(n, dtype=np.int64)
    out_min = np.empty(n, dtype=np.int64)
    out_max = np.empty(n, dtype=np.int64)
    out_q = np.empty((n, nq), dtype=np.float64)
    out_empty = np.empty(n, dtype=np.uint8)
    # Echo the queried coordinates back without copying them again: keep views
    # into the caller's point arrays (or the bounds' synthetic empty arrays).
    rows_out = np.asarray(rows_view)
    cols_out = np.asarray(cols_view)

    if n == 0:
        return WindowStats(out_count, out_min, out_max, out_q, out_empty.view(np.bool_),
                           q_values, lengths, rows_out, cols_out, method)

    if threads is None:
        threads = min(os.cpu_count() or 1, 32)
    threads = max(1, min(int(threads), 32, n))

    rows_code = _as_code(rows_view, "points")
    cols_code = _as_code(cols_view, "points")
    if rows_code != cols_code:
        raise TypeError("row and column arrays must share a dtype")

    _load_core().compute(
        values,
        value_code,
        mask_arr,
        None,       # points: rows/cols views cover this case
        2,
        rows_view,
        cols_view,
        rows_code,
        cols_code,
        geometry["half_rows"],
        geometry["half_cols"],
        geometry["half_code"],
        geometry["half_code"],
        geometry["bounds"],
        geometry["sizes"],
        geometry["bounds_code"],
        geometry["sizes_code"],
        qmat,
        n,
        nq,
        out_count,
        out_min,
        out_max,
        out_q,
        out_empty,
        sentinels,
        _METHOD_CODE[method],
        threads,
    )

    return WindowStats(
        count=out_count,
        min_=out_min,
        max_=out_max,
        quantiles=out_q,
        empty=out_empty.view(np.bool_),
        q_values=q_values,
        lengths=lengths,
        rows=rows_out,
        cols=cols_out,
        method=method,
    )

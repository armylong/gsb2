"""Independent Python references for toolscan.

Two deliberately separate implementations of the same contract:

* :func:`reference_scalar` — the direct "position by position, material point
  by material point" Python loop.  It shares no scan code with the C++ engine
  (only the result container and argument normalization).  This is both the
  correctness oracle for the unit tests and the speed-up yardstick required by
  the task.
* :func:`reference_numpy` — a vectorized grouped-shift checker used to verify
  complete full-sweep results at the 20M-point scale without running tens of
  billions of Python iterations.

Neither implementation is used by the native call path.
"""
from __future__ import annotations

from typing import Any

import numpy as np

from .api import ScanResult, normalize_valid

__all__ = ["reference_scalar", "reference_numpy", "scalar_row_signature"]

# Far below any key reachable from the supported signed-32-bit height domain
# (|H - T| <= 2^32 - 1), but safely inside int64.
_NEG_INF = np.int64(-(1 << 62))


def _profiles_list(tools: Any) -> list[np.ndarray]:
    if isinstance(tools, np.ndarray) and tools.ndim == 1:
        return [tools]
    if isinstance(tools, (list, tuple)) and len(tools) > 0 and \
            isinstance(tools[0], (list, tuple, np.ndarray)):
        return [np.asarray(t) for t in tools]
    return [np.asarray(tools)]


def _orientation_reverse(orientation: str | int) -> bool:
    if isinstance(orientation, str):
        return orientation.strip().lower() in (
            "reverse", "reversed", "foldback", "fold-back", "return")
    return int(orientation) == 1


def reference_scalar(
    heights: Any,
    tools: Any,
    q_tool: Any,
    q_pos: Any,
    *,
    valid: Any = None,
    missing: Any = None,
    origin: int = 0,
    spacing: int = 1,
    orientation: str | int = "forward",
) -> ScanResult:
    """Literal nested-loop oracle: for each query, each tool offset in turn.

    Heights and profiles are widened to Python ints (arbitrary precision), so
    the comparison itself cannot overflow.  Returns the same
    :class:`ScanResult` columns as the native entry point.
    """
    h_arr = np.asarray(heights)
    n = int(h_arr.shape[0])
    rev = _orientation_reverse(orientation)
    orient_name = "reverse" if rev else "forward"

    vmask = normalize_valid(valid, n, h_arr, missing)
    if vmask is None:
        valid_list = None  # None means "all stations valid"
    else:
        # uint8 0/1 list; truthiness is the validity test in the inner loop.
        valid_list = vmask.tolist()

    # tolist() yields exact Python ints for every supported integer dtype
    # (including int64 extremes); no fixed-width arithmetic in the oracle.
    h_list = np.asarray(heights).tolist()
    profiles = [np.asarray(t).tolist() for t in _profiles_list(tools)]
    qt_list = np.asarray(q_tool, dtype=np.int64).tolist()
    qp_list = np.asarray(q_pos, dtype=np.int64).tolist()
    q = len(qp_list)

    out_status = np.empty(q, dtype=np.uint8)
    out_safety = np.empty(q, dtype=np.int64)
    out_point = np.empty(q, dtype=np.int64)
    out_grid = np.empty(q, dtype=np.int64)
    out_offset = np.empty(q, dtype=np.int32)
    out_tie_cnt = np.empty(q, dtype=np.int32)
    out_tie = np.empty(q, dtype=np.uint8)
    qt_out = np.asarray(q_tool, dtype=np.int32)
    qp_out = np.asarray(q_pos, dtype=np.int64)

    for qi in range(q):
        tid = int(qt_list[qi])
        p = int(qp_list[qi])
        t = profiles[tid]
        w = len(t)

        best_key: int | None = None
        best_z = -1
        best_i = -1
        best_k = -1
        tie_cnt = 0

        for k in range(w):
            z = p + k
            if z < 0 or z >= n:
                continue
            i = n - 1 - z if rev else z
            if valid_list is not None and not valid_list[i]:
                continue
            key = h_list[i] - t[k]
            if best_key is None or key > best_key:
                best_key = key
                best_z = z
                best_i = i
                best_k = k
                tie_cnt = 1
            elif key == best_key:
                tie_cnt += 1
                if z < best_z:
                    best_z = z
                    best_i = i
                    best_k = k

        if best_key is None:
            out_status[qi] = 1
            out_safety[qi] = 0
            out_point[qi] = -1
            out_grid[qi] = -1
            out_offset[qi] = -1
            out_tie_cnt[qi] = 0
            out_tie[qi] = 0
        else:
            out_status[qi] = 0
            # Supported domain is signed-32-bit records, where -best_key is
            # exactly representable in int64.
            out_safety[qi] = np.int64(-best_key)
            out_point[qi] = best_i
            out_grid[qi] = best_z
            out_offset[qi] = best_k
            out_tie_cnt[qi] = tie_cnt
            out_tie[qi] = 1 if tie_cnt >= 2 else 0

    return ScanResult(
        tool_id=qt_out, move=qp_out, status=out_status, safety=out_safety,
        point_index=out_point, point_grid=out_grid, offset=out_offset,
        tie_count=out_tie_cnt, tie=out_tie, origin=int(origin),
        spacing=int(spacing), orientation=orient_name,
    )


def reference_numpy(
    heights: Any,
    tools: Any,
    q_tool: Any,
    q_pos: Any,
    *,
    valid: Any = None,
    missing: Any = None,
    origin: int = 0,
    spacing: int = 1,
    orientation: str | int = "forward",
) -> ScanResult:
    """Vectorized independent checker (group queries by tool, shift offsets).

    All arithmetic is int64 and exact for the supported signed-32-bit height
    /profile domain.  Unlike the scalar oracle this uses NumPy reductions,
    giving a genuinely separate implementation for full-scale reconciliation.
    """
    h_arr = np.ascontiguousarray(heights)
    n = int(h_arr.shape[0])
    rev = _orientation_reverse(orientation)
    orient_name = "reverse" if rev else "forward"

    vmask = normalize_valid(valid, n, h_arr, missing)
    if vmask is None:
        valid_bool = np.ones(n, dtype=bool)
    else:
        valid_bool = vmask.astype(bool, copy=False)

    profiles = [np.asarray(t, dtype=np.int64) for t in _profiles_list(tools)]
    qt = np.asarray(q_tool, dtype=np.int32)
    qp = np.asarray(q_pos, dtype=np.int64)
    q = int(qp.shape[0])

    out_status = np.empty(q, dtype=np.uint8)
    out_safety = np.empty(q, dtype=np.int64)
    out_point = np.empty(q, dtype=np.int64)
    out_grid = np.empty(q, dtype=np.int64)
    out_offset = np.empty(q, dtype=np.int32)
    out_tie_cnt = np.empty(q, dtype=np.int32)
    out_tie = np.empty(q, dtype=np.uint8)

    for tid, t in enumerate(profiles):
        rows = np.flatnonzero(qt == tid)
        if rows.size == 0:
            continue
        p = qp[rows].astype(np.int64, copy=False)
        w = int(t.shape[0])
        k = np.arange(w, dtype=np.int64)
        z = p[:, None] + k[None, :]                 # R x W physical grids
        in_bounds = (z >= 0) & (z < n)
        zc = np.clip(z, 0, max(n - 1, 0))
        idx = (n - 1 - zc) if rev else zc
        cand_valid = in_bounds & valid_bool[idx]
        hv = h_arr[idx].astype(np.int64, copy=False)
        keys = hv - t[None, :]
        keys_m = np.where(cand_valid, keys, _NEG_INF)

        best = keys_m.max(axis=1)
        has = best > (_NEG_INF // 2)
        win_k = np.argmax(keys_m, axis=1).astype(np.int32)  # first max = leftmost
        tie_cnt = (keys_m == best[:, None]).sum(axis=1).astype(np.int32)

        r_idx = np.arange(rows.size)
        win_z = z[r_idx, win_k.astype(np.intp)]
        win_i = (n - 1 - win_z) if rev else win_z
        win_safety = -best

        ok_rows = rows[has]
        out_status[ok_rows] = 0
        out_safety[ok_rows] = win_safety[has]
        out_point[ok_rows] = win_i[has]
        out_grid[ok_rows] = win_z[has]
        out_offset[ok_rows] = win_k[has]
        tc = tie_cnt[has]
        out_tie_cnt[ok_rows] = tc
        out_tie[ok_rows] = (tc >= 2).astype(np.uint8)

        empty_rows = rows[~has]
        out_status[empty_rows] = 1
        out_safety[empty_rows] = 0
        out_point[empty_rows] = -1
        out_grid[empty_rows] = -1
        out_offset[empty_rows] = -1
        out_tie_cnt[empty_rows] = 0
        out_tie[empty_rows] = 0

    return ScanResult(
        tool_id=qt, move=qp, status=out_status, safety=out_safety,
        point_index=out_point, point_grid=out_grid, offset=out_offset,
        tie_count=out_tie_cnt, tie=out_tie, origin=int(origin),
        spacing=int(spacing), orientation=orient_name,
    )


def scalar_row_signature(res: ScanResult, i: int) -> tuple:
    """Scalar row signature usable by tests comparing single vs batch."""
    return res.column_signature(i)

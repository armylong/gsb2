"""Public Python API for toolscan.

The computational contract (see README "计算口径"):

* ``heights[i]`` is the integer material height at probe station ``i`` in
  recording order; ``valid[i] == 0`` marks a missing measurement.
* Each tool is a 1-D integer cross-section profile ``T[k]`` of width ``W``;
  offset ``k`` is the profile position towards physical +x.
* A move coordinate ``p`` is the physical-grid coordinate of profile offset
  0.  Offset ``k`` therefore lands on physical grid ``z = p + k``.
* With ``orientation="forward"`` array index ``i == z``; with
  ``orientation="reverse"`` (a fold-back / return-pass recording)
  ``i == N - 1 - z``.  The same physical move on a reversed recording yields
  the same ``point_grid`` / ``point_x``.
* The winner maximises the exact key ``H[i] - T[k]``; ties are resolved by
  the smallest physical grid ``z`` (leftmost physical point), which is
  independent of recording direction and of single-vs-batch calls.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Sequence

import numpy as np

from ._native import (
    ORIENT_FORWARD,
    ORIENT_REVERSE,
    STATUS_EMPTY,
    STATUS_OK,
    ToolScanError,
    dtype_code,
    engine,
)

__all__ = [
    "ScanResult",
    "ScanRow",
    "scan",
    "scan_queries",
    "scan_one",
    "moves_from_range",
    "ToolScanError",
]

_INT_DTYPES = (np.integer, bool)


def _as_integer_array(value: Any, name: str, dtype: np.dtype | None = None
                      ) -> np.ndarray:
    arr = np.asarray(value)
    if arr.dtype.kind not in ("i", "u", "b"):
        raise ToolScanError(
            f"{name} must be an integer (or boolean) array, got dtype {arr.dtype}"
        )
    if dtype is not None:
        arr = arr.astype(dtype, copy=False)
    return np.ascontiguousarray(arr)


def normalize_moves(moves: Any) -> np.ndarray:
    """Normalize the ``moves`` argument to a contiguous int64 position array.

    Accepted forms:

    * array-like of integer positions (explicit move list);
    * a 2-tuple ``(start, stop)`` -> ``np.arange(start, stop)`` (half open);
    * a 3-tuple ``(start, stop, step)`` -> ``np.arange(start, stop, step)``.

    An empty result (e.g. ``(10, 10)`` or ``(10, 0, -1)`` with a positive
    step) is a valid empty movement range.
    """
    if isinstance(moves, tuple) and len(moves) in (2, 3):
        start, stop = int(moves[0]), int(moves[1])
        step = int(moves[2]) if len(moves) == 3 else 1
        if step == 0:
            raise ToolScanError("move range step must be non-zero")
        return np.arange(start, stop, step, dtype=np.int64)
    arr = _as_integer_array(moves, "moves", dtype=np.int64)
    if arr.ndim != 1:
        raise ToolScanError("moves must be a 1-D array of positions")
    return arr


def normalize_tools(tools: Any) -> tuple[np.ndarray, np.ndarray, np.ndarray, int]:
    """Pack one tool profile or a sequence of profiles into C ABI tables.

    Returns ``(tool_width int32[K], tool_start int64[K], tool_prof int32[L],
    K)``.  Tool profiles are small (benchmark max width 129) and are
    normalized to signed int32; values outside int32 are rejected.
    """
    if isinstance(tools, np.ndarray) and tools.ndim == 1:
        profiles = [tools]
    elif isinstance(tools, (list, tuple)) and len(tools) > 0 and \
            isinstance(tools[0], (list, tuple, np.ndarray)):
        profiles = list(tools)
    elif isinstance(tools, (list, tuple)) and len(tools) == 0:
        profiles = []
    else:
        # A single array-like profile passed as a list of ints.
        profiles = [np.asarray(tools)]

    widths = np.empty(len(profiles), dtype=np.int32)
    starts = np.empty(len(profiles), dtype=np.int64)
    packed: list[np.ndarray] = []
    offset = 0
    for t, prof in enumerate(profiles):
        arr = np.asarray(prof)
        if arr.dtype.kind not in ("i", "u", "b") or arr.ndim != 1:
            raise ToolScanError(
                f"tool {t} must be a 1-D integer cross-section profile"
            )
        if arr.size == 0:
            raise ToolScanError(f"tool {t} has an empty profile (width must be >= 1)")
        info = np.iinfo(np.int32)
        if arr.size and (int(arr.min()) < info.min or int(arr.max()) > info.max):
            raise ToolScanError(
                f"tool {t} profile values must fit signed int32 "
                f"(got range [{int(arr.min())}, {int(arr.max())}])"
            )
        p32 = np.ascontiguousarray(arr.astype(np.int32, copy=True))
        widths[t] = p32.shape[0]
        starts[t] = offset
        packed.append(p32)
        offset += p32.shape[0]
    prof = np.concatenate(packed) if packed else np.empty(0, dtype=np.int32)
    return widths, starts, prof, len(profiles)


def normalize_valid(valid: Any, n: int, heights: np.ndarray,
                    missing: Any) -> np.ndarray | None:
    if valid is None and missing is None:
        return None
    if missing is None:
        # Fast zero-copy path: a uint8/bool mask already has one byte per
        # station and the C++ core treats only == 0 as missing.
        v = np.asarray(valid)
        if v.shape != (n,):
            raise ToolScanError(f"valid mask must have shape ({n},), got {v.shape}")
        if v.dtype == np.uint8 or v.dtype == np.bool_:
            return np.ascontiguousarray(v)
        return np.ascontiguousarray((v != 0).astype(np.uint8))
    mask = np.ones(n, dtype=np.uint8)
    if valid is not None:
        v = np.asarray(valid)
        if v.shape != (n,):
            raise ToolScanError(f"valid mask must have shape ({n},), got {v.shape}")
        mask = (v != 0).astype(np.uint8, copy=False)
    if missing is not None:
        sentinels = missing if isinstance(missing, (list, tuple, np.ndarray)) \
            else [missing]
        for mv in sentinels:
            mask[heights == mv] = 0
    return np.ascontiguousarray(mask)


def _orientation_code(orientation: str | int) -> int:
    if isinstance(orientation, str):
        key = orientation.strip().lower()
        if key in ("forward", "fwd", "normal"):
            return ORIENT_FORWARD
        if key in ("reverse", "reversed", "foldback", "fold-back", "return"):
            return ORIENT_REVERSE
        raise ToolScanError(
            f"orientation must be 'forward' or 'reverse', got {orientation!r}"
        )
    if int(orientation) in (ORIENT_FORWARD, ORIENT_REVERSE):
        return int(orientation)
    raise ToolScanError("orientation must be 'forward' or 'reverse'")


@dataclass(frozen=True)
class ScanRow:
    """One query's result (immutable, Python-native scalar values)."""

    tool_id: int
    move: int
    status: int          # 0 = ok, 1 = empty
    safety: int          # signed clearance T[k*] - H[i*]
    point_index: int     # winning index into the passed height array (-1 empty)
    point_grid: int      # winning physical grid coordinate (-1 empty)
    offset: int          # winning profile offset k* (-1 empty)
    tie_count: int
    tie: bool
    x: int               # physical coordinate origin + spacing*point_grid

    @property
    def ok(self) -> bool:
        return self.status == STATUS_OK

    @property
    def empty(self) -> bool:
        return self.status == STATUS_EMPTY


class ScanResult:
    """Columnar results of one :func:`scan` / :func:`scan_queries` call.

    All array columns are NumPy arrays of length Q in query order.  The object
    is the timed Python-side read-back boundary; no results are copied out of
    the native buffers beyond the arrays themselves (which were allocated by
    the Python wrapper and filled in place by C++).
    """

    def __init__(self, *, tool_id: np.ndarray, move: np.ndarray,
                 status: np.ndarray, safety: np.ndarray,
                 point_index: np.ndarray, point_grid: np.ndarray,
                 offset: np.ndarray, tie_count: np.ndarray,
                 tie: np.ndarray, origin: int, spacing: int,
                 orientation: str):
        self.tool_id = tool_id
        self.move = move
        self.status = status
        self.safety = safety
        self.point_index = point_index
        self.point_grid = point_grid
        self.offset = offset
        self.tie_count = tie_count
        self.tie = tie.astype(bool, copy=False)
        self.origin = int(origin)
        self.spacing = int(spacing)
        self.orientation = orientation

    def __len__(self) -> int:
        return int(self.status.shape[0])

    @property
    def ok_mask(self) -> np.ndarray:
        return self.status == STATUS_OK

    @property
    def empty_mask(self) -> np.ndarray:
        return self.status == STATUS_EMPTY

    def physical_x(self) -> np.ndarray:
        """Physical coordinates ``origin + spacing * point_grid``.

        Empty rows (``point_grid == -1``) are reported as ``-1``.
        """
        x = (np.int64(self.origin) +
             np.int64(self.spacing) * self.point_grid.astype(np.int64))
        x = x.astype(np.int64, copy=False)
        x[self.point_grid < 0] = -1
        return x

    @property
    def point_x(self) -> np.ndarray:
        return self.physical_x()

    def row(self, i: int) -> ScanRow:
        i = int(i)
        x_arr = self.physical_x()
        return ScanRow(
            tool_id=int(self.tool_id[i]),
            move=int(self.move[i]),
            status=int(self.status[i]),
            safety=int(self.safety[i]),
            point_index=int(self.point_index[i]),
            point_grid=int(self.point_grid[i]),
            offset=int(self.offset[i]),
            tie_count=int(self.tie_count[i]),
            tie=bool(self.tie[i]),
            x=int(x_arr[i]),
        )

    def __getitem__(self, i: int) -> ScanRow:
        return self.row(i)

    def rows(self) -> list[ScanRow]:
        return [self.row(i) for i in range(len(self))]

    def signature(self) -> tuple:
        """Order-sensitive exact signature used by equivalence checks."""
        return (
            self.tool_id.tobytes(), self.move.tobytes(),
            self.status.tobytes(), self.safety.tobytes(),
            self.point_index.tobytes(), self.point_grid.tobytes(),
            self.offset.tobytes(), self.tie_count.tobytes(),
            self.tie.tobytes(),
        )

    def column_signature(self, i: int) -> tuple:
        """Scalar signature of one row, for single-vs-batch comparison."""
        return (
            int(self.status[i]), int(self.safety[i]),
            int(self.point_index[i]), int(self.point_grid[i]),
            int(self.offset[i]), int(self.tie_count[i]),
            bool(self.tie[i]), int(self.physical_x()[i]),
        )

    def as_dict(self) -> dict[str, Any]:
        return {
            "tool_id": self.tool_id.tolist(),
            "move": self.move.tolist(),
            "status": self.status.tolist(),
            "safety": self.safety.tolist(),
            "point_index": self.point_index.tolist(),
            "point_grid": self.point_grid.tolist(),
            "offset": self.offset.tolist(),
            "tie_count": self.tie_count.tolist(),
            "tie": self.tie.tolist(),
            "point_x": self.point_x.tolist(),
            "origin": self.origin,
            "spacing": self.spacing,
            "orientation": self.orientation,
        }

    def __repr__(self) -> str:
        n_tie = int(self.tie.sum())
        n_empty = int(self.empty_mask.sum())
        return (f"ScanResult(Q={len(self)}, ok={len(self) - n_empty}, "
                f"empty={n_empty}, tied={n_tie}, "
                f"orientation={self.orientation!r})")


def _scan_packed(
    heights: np.ndarray,
    h: np.ndarray,
    hcode: int,
    vmask: np.ndarray | None,
    widths: np.ndarray,
    starts: np.ndarray,
    prof: np.ndarray,
    k_tools: int,
    qt: np.ndarray,
    qp: np.ndarray,
    *,
    origin: int,
    spacing: int,
    orient_code: int,
    orient_name: str,
    threads: int,
    eng: Any,
) -> ScanResult:
    lib = eng if eng is not None else engine()
    out = lib.scan(
        heights=h,
        height_dtype_code=hcode,
        valid=vmask,
        tool_width=widths,
        tool_start=starts,
        tool_prof=prof,
        q_tool=qt,
        q_pos=qp,
        orientation=orient_code,
        threads=int(threads),
    )
    return ScanResult(
        tool_id=qt,
        move=qp,
        status=out.status,
        safety=out.safety,
        point_index=out.point_index,
        point_grid=out.point_grid,
        offset=out.offset,
        tie_count=out.tie_count,
        tie=out.tie,
        origin=int(origin),
        spacing=int(spacing),
        orientation=orient_name,
    )


def scan_queries(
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
    threads: int = 0,
    eng: Any = None,
) -> ScanResult:
    """Run an explicit mixed-tool query batch (the single C++ call boundary).

    ``q_tool[q]`` selects a packed tool and ``q_pos[q]`` is the physical-grid
    move coordinate.  All queries share one height map.  This is the most
    flexible entry: arbitrary per-query tool widths and positions, including
    positions far outside the map edges.
    """
    if int(spacing) <= 0:
        raise ToolScanError("spacing must be a positive integer")
    orient_code = _orientation_code(orientation)
    orient_name = "reverse" if orient_code == ORIENT_REVERSE else "forward"

    h = _as_integer_array(heights, "heights")
    hcode = dtype_code(h)
    widths, starts, prof, k_tools = normalize_tools(tools)
    vmask = normalize_valid(valid, h.shape[0], h, missing)

    qt = _as_integer_array(q_tool, "q_tool", dtype=np.int32)
    qp = _as_integer_array(q_pos, "q_pos", dtype=np.int64)
    if qt.shape != qp.shape or qt.ndim != 1:
        raise ToolScanError("q_tool and q_pos must be 1-D arrays of equal length")
    q = qp.shape[0]
    if q > 0 and (int(qt.min()) < 0 or int(qt.max()) >= k_tools):
        raise ToolScanError(f"q_tool ids must be in [0, {k_tools - 1}]")

    return _scan_packed(
        heights=h, h=h, hcode=hcode, vmask=vmask,
        widths=widths, starts=starts, prof=prof, k_tools=k_tools,
        qt=qt, qp=qp, origin=origin, spacing=spacing,
        orient_code=orient_code, orient_name=orient_name,
        threads=threads, eng=eng,
    )


def scan(
    heights: Any,
    tools: Any,
    moves: Any,
    *,
    valid: Any = None,
    missing: Any = None,
    origin: int = 0,
    spacing: int = 1,
    orientation: str | int = "forward",
    threads: int = 0,
    eng: Any = None,
) -> ScanResult:
    """Scan one height map with one or more tools over a shared move range.

    ``tools`` is a single profile array or a sequence of profile arrays
    (different widths / contours are mixed in ONE native call).  ``moves`` is
    an explicit position array or a ``(start, stop[, step])`` half-open range
    tuple; the same move list is applied to every tool and rows are ordered
    tool-major (all moves of tool 0, then tool 1, ...).

    For per-tool different move ranges or fully explicit queries use
    :func:`scan_queries`.  A single position is exactly :func:`scan_one` and
    its row is bit-for-bit the same as the matching row of a batch.
    """
    if int(spacing) <= 0:
        raise ToolScanError("spacing must be a positive integer")
    orient_code = _orientation_code(orientation)
    orient_name = "reverse" if orient_code == ORIENT_REVERSE else "forward"

    h = _as_integer_array(heights, "heights")
    hcode = dtype_code(h)
    widths, starts, prof, k_tools = normalize_tools(tools)
    if k_tools == 0:
        raise ToolScanError("at least one tool profile is required")
    vmask = normalize_valid(valid, h.shape[0], h, missing)
    mv = normalize_moves(moves)
    p = mv.shape[0]
    if p == 0:
        q_tool = np.empty(0, dtype=np.int32)
        q_pos = np.empty(0, dtype=np.int64)
    else:
        q_tool = np.repeat(np.arange(k_tools, dtype=np.int32), p)
        q_pos = np.tile(mv, k_tools)
    return _scan_packed(
        heights=h, h=h, hcode=hcode, vmask=vmask,
        widths=widths, starts=starts, prof=prof, k_tools=k_tools,
        qt=q_tool, qp=q_pos, origin=origin, spacing=spacing,
        orient_code=orient_code, orient_name=orient_name,
        threads=threads, eng=eng,
    )


def scan_one(
    heights: Any,
    tool: Any,
    move: int,
    *,
    valid: Any = None,
    missing: Any = None,
    origin: int = 0,
    spacing: int = 1,
    orientation: str | int = "forward",
    threads: int = 1,
    eng: Any = None,
) -> ScanResult:
    """Evaluate a single tool at a single move position (Q == 1).

    This is the unit-position entry point.  It runs the same native kernel as
    a whole batch, so for identical local conditions its coordinate and status
    equal the corresponding batch row.
    """
    q_tool = np.zeros(1, dtype=np.int32)
    q_pos = np.asarray([int(move)], dtype=np.int64)
    return scan_queries(
        heights, [tool], q_tool, q_pos,
        valid=valid, missing=missing, origin=origin, spacing=spacing,
        orientation=orientation, threads=threads, eng=eng,
    )

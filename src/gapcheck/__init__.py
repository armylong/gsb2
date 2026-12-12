"""Batch longest-missing-segment queries on a circular marked webbing roll.

See README.md for the exact semantics.  The heavy lifting lives in the C++
extension ``gapcheck._core``; this module only normalizes inputs.
"""

from __future__ import annotations

import numpy as np

from ._core import Roll as _CppRoll

__all__ = ["Roll"]
__version__ = "0.1.0"


def _as_i32(a, name: str) -> np.ndarray:
    """Return `a` as a C-contiguous int32 array, preserving byte order.

    Native- and big-endian 32-bit integer arrays are accepted as-is (the C++
    core byteswaps big-endian input on read); anything else that is not
    already an int32 array is converted, and genuine dtype mismatches raise.
    """
    if isinstance(a, np.ndarray):
        if a.dtype.kind != "i" or a.dtype.itemsize != 4:
            raise TypeError(f"{name}: expected an int32 array, got dtype {a.dtype}")
        return np.ascontiguousarray(a)
    return np.ascontiguousarray(a, dtype=np.int32)


class Roll:
    """One webbing roll: marks, disabled segments, reference point, direction.

    Parameters
    ----------
    length : int
        Number of integer positions on the roll (positions 0 .. length-1,
        circular along the reading direction).
    marks : int32 array-like, shape (n,)
        Positions of the valid readings (the "marks"). Unsorted and duplicate
        entries are fine. Native or big-endian int32.
    disabled : int32 array-like, shape (k, 2) or (2k,)
        Inclusive [start, end] temporarily-unavailable segments in original
        roll coordinates (0 <= start <= end < length, non-wrapping).
    ref_point : int
        Reference position recorded with the roll; fixes the tie order.
    direction : +1 or -1
        Reading direction recorded with the roll.
    """

    def __init__(self, length, marks, disabled, ref_point=0, direction=1):
        marks = _as_i32(marks, "marks")
        disabled = _as_i32(disabled, "disabled")
        if disabled.ndim == 2:
            if disabled.shape[1] != 2:
                raise ValueError("disabled must have shape (k, 2)")
        elif disabled.ndim != 1:
            raise ValueError("disabled must be a (k, 2) or flat (2k,) array")
        self._roll = _CppRoll(int(length), marks, disabled, int(ref_point), int(direction))

    def query(self, ids, starts, ranges, min_lens):
        """Run a batch of queries.

        All four arguments are equal-length int32 arrays (native or
        big-endian): query id, start position, search range, minimum
        acceptable length. Returns a dict of int32 arrays:

        * ``counts`` — per query (input order), how many result rows it has;
        * ``id``, ``end1``, ``end2``, ``length`` — flat result rows, one per
          reported segment. Rows of one query are contiguous; ties follow the
          reference-point / reading-direction order. ``end1``/``end2`` are the
          two mark positions of the segment in reading direction, in original
          roll coordinates.
        """
        return self._roll.query(
            _as_i32(ids, "ids"),
            _as_i32(starts, "starts"),
            _as_i32(ranges, "ranges"),
            _as_i32(min_lens, "min_lens"),
        )

    @property
    def num_gaps(self):
        """Number of missing-point segments on the roll."""
        return self._roll.num_gaps

    def gaps(self):
        """(starts, lengths) int32 arrays of all segments, in reading coordinates."""
        return self._roll.gaps()

"""Shared helpers for the toolscan unittest suite."""
from __future__ import annotations

import pathlib
import sys

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import toolscan as ts  # noqa: E402

COLUMNS = ("status", "safety", "point_index", "point_grid", "offset",
           "tie_count", "tie")


def assert_results_equal(tc, a, b, columns=COLUMNS) -> None:
    tc.assertEqual(len(a), len(b), "result lengths differ")
    for c in columns:
        x = getattr(a, c)
        y = getattr(b, c)
        if c == "tie":
            x = np.asarray(x, dtype=bool)
            y = np.asarray(y, dtype=bool)
        if not np.array_equal(x, y):
            diff = np.flatnonzero(np.asarray(x) != np.asarray(y))
            i = int(diff[0]) if diff.size else -1
            tc.fail(f"column {c} mismatch at first row {i}: "
                    f"native={np.asarray(x)[i] if i >= 0 else '?'} "
                    f"oracle={np.asarray(y)[i] if i >= 0 else '?'}")


def packed_cartesian(tools, moves):
    """Build the (q_tool, q_pos) arrays for the tool-major cartesian scan."""
    k = len(tools)
    p = len(moves)
    q_tool = np.repeat(np.arange(k, dtype=np.int32), p)
    q_pos = np.tile(np.asarray(moves, dtype=np.int64), k)
    return q_tool, q_pos

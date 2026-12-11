"""toolscan — Python-callable C++ component for tool collision scanning.

Find, for every tool movement position, the highest material point relative
to a stepped tool cross-section, with overflow-safe integer comparison,
canonical physical-coordinate tie breaking, missing-station handling and
out-of-map movement ranges.

Quick start::

    import numpy as np
    from toolscan import scan

    heights = np.array([...], dtype=np.int32)   # probe height row
    valid   = np.array([...], dtype=np.uint8)  # 1 = measured
    tools   = [np.array([...], dtype=np.int32)] # one or many profiles
    moves   = np.array([...], dtype=np.int64)  # physical-grid positions

    result = scan(heights, tools, moves, valid=valid)
    print(result.safety, result.point_x, result.tie)

The native engine is built automatically by ``tools/build_native.py`` on first
import if the shared library is missing.
"""
from __future__ import annotations

from ._native import ToolScanError, engine
from .api import ScanResult, ScanRow, scan, scan_one, scan_queries
from .reference import reference_numpy, reference_scalar
from .synth import (
    BENCH_WIDTHS,
    N_FULL,
    WIDTH_MAX,
    WIDTH_SUM,
    Workload,
    make_gate_moves,
    make_height_map,
    make_tools,
    make_workload,
)

__version__ = "1.0.0"

__all__ = [
    "__version__",
    "scan",
    "scan_one",
    "scan_queries",
    "ScanResult",
    "ScanRow",
    "reference_scalar",
    "reference_numpy",
    "engine",
    "ToolScanError",
    "Workload",
    "make_workload",
    "make_height_map",
    "make_tools",
    "make_gate_moves",
    "BENCH_WIDTHS",
    "WIDTH_SUM",
    "WIDTH_MAX",
    "N_FULL",
]

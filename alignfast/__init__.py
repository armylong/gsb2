"""alignfast - fast, exact alignment of timestamped sensor readings.

The slow path lives in :mod:`alignfast.reference`; the fast path is the C++
core in ``native/align_core.cpp`` reached through :mod:`alignfast._native`.
Both share the vocabulary in :mod:`alignfast.spec` and implement the same
rules, so results can be compared bit for bit.
"""

from .spec import (
    Gap,
    Mode,
    KIND_EXACT,
    KIND_HOLD,
    KIND_INTERP,
    KIND_MISSING,
    REASON_OK,
    REASON_BEFORE_START,
    REASON_AFTER_END,
    REASON_GAP,
    REASON_NO_READING,
    REASON_NO_SERIES,
    REASON_BAD_TIME,
    KIND_NAMES,
    REASON_NAMES,
    QueryResult,
)
from .core import AlignIndex, AlignBuildError, native_available
from .reference import ReferenceIndex, reference_query

__version__ = "1.0.0"

__all__ = [
    "AlignIndex",
    "AlignBuildError",
    "Gap",
    "Mode",
    "QueryResult",
    "ReferenceIndex",
    "reference_query",
    "native_available",
    "KIND_EXACT",
    "KIND_HOLD",
    "KIND_INTERP",
    "KIND_MISSING",
    "REASON_OK",
    "REASON_BEFORE_START",
    "REASON_AFTER_END",
    "REASON_GAP",
    "REASON_NO_READING",
    "REASON_NO_SERIES",
    "REASON_BAD_TIME",
    "KIND_NAMES",
    "REASON_NAMES",
]

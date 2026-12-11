"""Shared vocabulary for alignfast: modes, status codes and result container.

Everything public lives here so the native fast path and the pure Python
reference agree on one vocabulary.
"""

from __future__ import annotations

from array import array
from dataclasses import dataclass
from enum import Enum
from typing import Iterable

__all__ = [
    "Mode",
    "MODE_HOLD",
    "MODE_LINEAR",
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
    "Gap",
    "QueryResult",
]


class Mode(str, Enum):
    """How a reading is produced between two surrounding records."""

    HOLD = "hold"      # carry the previous record forward
    LINEAR = "linear"  # linear interpolation between the two records


MODE_HOLD = Mode.HOLD
MODE_LINEAR = Mode.LINEAR
#: Native wire codes, mirrored in native/align_core.h.
_MODE_TO_CODE = {Mode.HOLD: 0, Mode.LINEAR: 1}


def mode_code(mode) -> int:
    """Normalise a user supplied mode (Mode or str) to the native code."""
    if isinstance(mode, Mode):
        return _MODE_TO_CODE[mode]
    try:
        return _MODE_TO_CODE[Mode(mode)]
    except (ValueError, KeyError) as error:
        raise ValueError(f"unknown mode {mode!r}; expected 'hold' or 'linear'") from error


#: Result kind, aligned with native/align_core.h.
KIND_EXACT = 0
KIND_HOLD = 1
KIND_INTERP = 2
KIND_MISSING = 3

#: Why a query has no usable reading, aligned with native/align_core.h.
REASON_OK = 0
REASON_BEFORE_START = 1
REASON_AFTER_END = 2
REASON_GAP = 3
REASON_NO_READING = 4
REASON_NO_SERIES = 5
REASON_BAD_TIME = 6

KIND_NAMES = {
    KIND_EXACT: "exact",
    KIND_HOLD: "hold",
    KIND_INTERP: "interp",
    KIND_MISSING: "missing",
}

REASON_NAMES = {
    REASON_OK: "ok",
    REASON_BEFORE_START: "before_start",
    REASON_AFTER_END: "after_end",
    REASON_GAP: "gap",
    REASON_NO_READING: "no_reading",
    REASON_NO_SERIES: "no_series",
    REASON_BAD_TIME: "bad_time",
}


@dataclass(frozen=True)
class Gap:
    """A declared discontinuity on one series, half-open ``[start, end)``."""

    series: int
    start: float
    end: float

    def __post_init__(self):
        if not isinstance(self.series, int) or self.series < 0:
            raise ValueError("gap series must be a non-negative integer")
        if not (self.start == self.start and self.end == self.end):
            raise ValueError("gap bounds must not be NaN")
        if self.start > self.end:
            raise ValueError("gap start must not be after gap end")


def _make_array(typecode: str, size: int) -> "array":
    """Zero-filled array without boxing ``size`` Python objects."""
    if size <= 0:
        return array(typecode)
    return array(typecode, bytes(_ELEMENT_BYTES[typecode] * size))


_ELEMENT_BYTES = {"d": 8, "q": 8, "B": 1}


def _copy_array(typecode: str, seq: Iterable) -> "array":
    if isinstance(seq, array) and seq.typecode == typecode:
        return seq
    return array(typecode, seq)


class QueryResult:
    """Arrays returned by a query batch.

    Every array has the same length as the submitted query batch:

    ``values``          reading (NaN when ``missing`` is set to 1)
    ``positions``       original input index of the source record, -1 if none
    ``right_positions`` input index of the second interpolation record, -1 if
                        the sample needed only one record
    ``kinds``           KIND_EXACT / KIND_HOLD / KIND_INTERP / KIND_MISSING
    ``reasons``         REASON_* code explaining a missing sample
    ``missing``         1 when no reading could be produced, else 0

    All fields are ``array.array`` instances, so a 500k-row answer costs a
    few MB and never boxes one Python float per row.
    """

    __slots__ = ("mode", "values", "positions", "right_positions",
                 "kinds", "reasons", "missing")

    def __init__(self, mode: Mode, values: "array", positions: "array",
                 right_positions: "array", kinds: "array", reasons: "array",
                 missing: "array") -> None:
        self.mode = mode
        self.values = values
        self.positions = positions
        self.right_positions = right_positions
        self.kinds = kinds
        self.reasons = reasons
        self.missing = missing

    def __len__(self) -> int:
        return len(self.values)

    def __repr__(self) -> str:
        return (f"<QueryResult n={len(self)} mode={self.mode.value} "
                f"missing={sum(self.missing)}>")

    def as_dict(self) -> dict:
        """Convert every column to plain Python lists (slow, for inspection)."""
        return {
            "mode": self.mode.value,
            "values": self.values.tolist(),
            "positions": self.positions.tolist(),
            "right_positions": self.right_positions.tolist(),
            "kinds": self.kinds.tolist(),
            "reasons": self.reasons.tolist(),
            "missing": self.missing.tolist(),
        }

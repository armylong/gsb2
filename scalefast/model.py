"""Public data model for scalefast.

The engine compares calibrated increments as exact signed integer
fixed-point values. Calibration is the affine map

    weight = offset + gain * raw

When float ``gain``/``offset`` are supplied they are converted once,
deterministically (decimal rounding to ``decimals`` places), into integer
fixed-point coefficients ``gain_q``/``offset_q``. Tests and adversarial
probes can also pass integer coefficients directly to make the arithmetic
provably exact at signed-integer boundaries.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal, ROUND_HALF_EVEN
import math
from typing import Sequence

from ._native import (
    MODE_ABS_MAX,
    MODE_SIGNED_MAX,
    MODE_SIGNED_MIN,
    MISSING_COMPLETE,
    MISSING_PAIR,
    STATUS_NO_WINDOW,
    STATUS_OK,
)

MODE_CODES = {
    "signed_max": MODE_SIGNED_MAX,
    "signed_min": MODE_SIGNED_MIN,
    "abs_max": MODE_ABS_MAX,
}
MODE_NAMES = {v: k for k, v in MODE_CODES.items()}
POLICY_CODES = {
    "pair": MISSING_PAIR,
    "complete": MISSING_COMPLETE,
}
POLICY_NAMES = {v: k for k, v in POLICY_CODES.items()}


def format_fixed(q: int, decimals: int) -> str:
    """Render an integer fixed-point value as an exact decimal string."""
    if decimals <= 0:
        return str(int(q))
    scale = 10 ** decimals
    sign = "-" if q < 0 else ""
    aq = abs(int(q))
    return f"{sign}{aq // scale}.{aq % scale:0{decimals}d}"


@dataclass(frozen=True)
class Calibration:
    """Per-segment calibration.

    Either provide ``gain``/``offset`` as decimal-ish floats (converted with
    :data:`decimals` resolution) or provide explicit integer
    ``gain_q``/``offset_q`` in units of ``10**-decimals``.
    """

    gain: float | None = None
    offset: float = 0.0
    decimals: int = 6
    gain_q: int | None = None
    offset_q: int | None = None

    @classmethod
    def integer(cls, gain_q: int, offset_q: int = 0, decimals: int = 0) -> "Calibration":
        """Exact integer fixed-point calibration (no float conversion)."""
        return cls(decimals=decimals, gain_q=int(gain_q), offset_q=int(offset_q))

    def fixed(self) -> tuple[int, int, int]:
        gq, oq = self.coeffs_at(self.decimals)
        return gq, oq, int(self.decimals)

    def coeffs_at(self, decimals: int) -> tuple[int, int]:
        """Return (gain_q, offset_q) expressed at a shared batch quantum."""
        d = int(decimals)
        if d < 0 or d > 12:
            raise ValueError("decimals must be in [0, 12]")
        if self.gain_q is not None:
            # Explicit integer coefficients are already in the caller's
            # chosen batch quantum.
            return int(self.gain_q), int(self.offset_q if self.offset_q is not None else 0)
        if self.gain is None:
            raise ValueError("Calibration needs gain=... or gain_q=...")
        if not (math.isfinite(float(self.gain)) and math.isfinite(float(self.offset))):
            raise ValueError("calibration gain/offset must be finite numbers")
        quantum = Decimal(10) ** d
        gq = int(
            (Decimal(str(self.gain)) * quantum).to_integral_value(
                rounding=ROUND_HALF_EVEN
            )
        )
        oq = int(
            (Decimal(str(self.offset)) * quantum).to_integral_value(
                rounding=ROUND_HALF_EVEN
            )
        )
        if abs(gq) * (1 << 31) >= (1 << 63) or abs(oq) >= (1 << 63):
            raise ValueError("fixed-point calibration coefficients exceed int64 range")
        return gq, oq


@dataclass(frozen=True)
class Segment:
    """A contiguous half-open global index range ``[start, end)``.

    ``segment_id`` and ``port`` are integer labels echoed in every result so
    that two loading ports multiplexed in one batch stay independently
    attributable and checkable.
    """

    start: int
    end: int
    calibration: Calibration
    segment_id: int = 0
    port: int = 0

    def __post_init__(self) -> None:
        if not isinstance(self.start, int) or not isinstance(self.end, int):
            raise TypeError("segment start/end must be ints")
        if self.start < 0 or self.end <= self.start:
            raise ValueError(f"invalid segment range [{self.start}, {self.end})")
        if not isinstance(self.calibration, Calibration):
            raise TypeError("segment.calibration must be a Calibration")


@dataclass(frozen=True)
class Tie:
    """One tied occurrence of the winning extremum for a (segment, span)."""

    start: int          # global start index of the interval
    end: int            # global end index (start + span)
    delta_q: int        # signed calibrated increment in fixed units
    delta_text: str     # exact decimal rendering


@dataclass(frozen=True)
class SpanResult:
    span: int
    mode: str
    policy: str
    status: str                 # "ok" | "no_window"
    best_delta_q: int | None
    best_delta: float | None    # float convenience rendering
    best_text: str | None       # exact decimal rendering
    best_key_q: int | None      # comparator key (delta, or abs(delta))
    best_start: int | None
    best_end: int | None
    gap_count: int              # invalid positions inside the best interval
    ties: tuple[Tie, ...] = field(default_factory=tuple)

    @property
    def tie_count(self) -> int:
        return len(self.ties)

    def tie_starts(self) -> tuple[int, ...]:
        return tuple(t.start for t in self.ties)


@dataclass(frozen=True)
class SegmentReport:
    segment_id: int
    port: int
    start: int
    end: int
    gain_q: int
    offset_q: int
    decimals: int
    spans: tuple[SpanResult, ...]

    def span(self, w: int) -> SpanResult:
        for r in self.spans:
            if r.span == w:
                return r
        raise KeyError(f"span {w} not in report")

    def as_rows(self) -> list[dict]:
        rows = []
        for r in self.spans:
            rows.append({
                "segment_id": self.segment_id,
                "port": self.port,
                "start": self.start,
                "end": self.end,
                "span": r.span,
                "status": r.status,
                "best_delta_text": r.best_text,
                "best_start": r.best_start,
                "best_end": r.best_end,
                "tie_count": r.tie_count,
                "tie_starts": r.tie_starts(),
                "gap_count": r.gap_count,
            })
        return rows


@dataclass(frozen=True)
class BatchReport:
    spans: tuple[int, ...]
    mode: str
    policy: str
    decimals: int
    segments: tuple[SegmentReport, ...]

    def segment(self, segment_id: int) -> SegmentReport:
        for s in self.segments:
            if s.segment_id == segment_id:
                return s
        raise KeyError(f"segment_id {segment_id} not found")

    def by_port(self, port: int) -> tuple[SegmentReport, ...]:
        return tuple(s for s in self.segments if s.port == port)

    def all_rows(self) -> list[dict]:
        rows: list[dict] = []
        for s in self.segments:
            rows.extend(s.as_rows())
        return rows

    def tie_order_signature(self) -> list[tuple]:
        """Compact exact signature used by alignment/equivalence checks."""
        sig = []
        for s in self.segments:
            for r in s.spans:
                sig.append((
                    s.segment_id, r.span, r.status, r.best_delta_q,
                    r.best_key_q,
                    tuple((t.start, t.delta_q) for t in r.ties),
                ))
        return sig


def status_name(code: int) -> str:
    return "ok" if code == STATUS_OK else "no_window"


def make_span_result(span: int, mode_code: int, policy_code: int,
                    status_code: int, best_delta_q: int | None,
                    best_start: int | None, best_end: int | None,
                    gap_count: int, ties: Sequence[Tie],
                    decimals: int) -> SpanResult:
    mode = MODE_NAMES.get(mode_code, "signed_max")
    policy = POLICY_NAMES.get(policy_code, "pair")
    if status_code == STATUS_NO_WINDOW or best_delta_q is None:
        return SpanResult(
            span=int(span), mode=mode, policy=policy, status="no_window",
            best_delta_q=None, best_delta=None, best_text=None,
            best_key_q=None, best_start=None, best_end=None,
            gap_count=int(gap_count), ties=tuple(ties),
        )
    best_delta_q = int(best_delta_q)
    key = abs(best_delta_q) if mode_code == MODE_ABS_MAX else best_delta_q
    text = format_fixed(best_delta_q, decimals)
    return SpanResult(
        span=int(span), mode=mode, policy=policy, status="ok",
        best_delta_q=best_delta_q,
        best_delta=best_delta_q / (10 ** decimals) if decimals else float(best_delta_q),
        best_text=text,
        best_key_q=int(key),
        best_start=int(best_start), best_end=int(best_end),
        gap_count=int(gap_count), ties=tuple(ties),
    )

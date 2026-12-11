"""Deterministic industrial-scale workload for benchmarks and the memory probe.

The generator models the described line: one signed raw stream with a validity
mask, several loading ports multiplexed into consecutive calibration segments
(including handoff boundaries), and three recalibration rounds ("每换一套尺度
算一遍"). Invalid positions carry the dangerous zero sentinel in ``raw`` so
that a zero-filling implementation would produce bogus jumps; correct mask
handling is required.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .model import Calibration, Segment

# Thirty window spans: small adjacent lags up to a long multi-thousand sample
# span (endpoint distance W; interval covers W+1 positions).
DEFAULT_SPANS: list[int] = [
    1, 2, 3, 4, 5, 8, 12, 16, 24, 32,
    48, 64, 96, 128, 192, 256, 384, 512, 768, 1024,
    1536, 2048, 3072, 4096, 6144, 8192, 12288, 16384, 24576, 32768,
]

# Irregular segment fractions (sum == 1) so boundaries do not line up with
# chunk or window grids.
_SEG_FRACTIONS = [0.13, 0.11, 0.15, 0.09, 0.12, 0.14, 0.10, 0.16]
_PORT_PATTERN = [1, 2, 1, 2, 2, 1, 2, 1]
_BASE_GAIN_Q = [1200, 900, 1500, 700, 2000, 1100, 1300, 800]   # D=6
_BASE_OFFSET_Q = [-500_000, 120_000, -300_000, 700_000, 0,
                  -90_000, 400_000, -150_000]
_DECIMALS = 6


@dataclass
class Workload:
    n: int
    raw: np.ndarray          # int32, signed counts (invalid slots may be 0)
    valid: np.ndarray        # uint8, 1 = observed
    spans: list[int]
    rounds: list[list[Segment]]   # three calibration sets, same ranges/ports
    boundaries: list[int]
    seed: int

    def round_segments(self, r: int) -> list[Segment]:
        return self.rounds[r]


def segment_boundaries(n: int, fractions: list[float] | None = None) -> list[int]:
    fractions = fractions or _SEG_FRACTIONS
    total = sum(fractions)
    bounds = [0]
    acc = 0.0
    for f in fractions[:-1]:
        acc += f
        bounds.append(int(round(n * acc / total)))
    bounds.append(n)
    # Guarantee strictly increasing non-empty segments.
    fixed = [bounds[0]]
    for b in bounds[1:]:
        b = max(b, fixed[-1] + 1)
        fixed.append(min(b, n))
    fixed[-1] = n
    return fixed


def _round_calibrations(r: int) -> list[Calibration]:
    cals = []
    for i in range(len(_SEG_FRACTIONS)):
        # Three genuinely different scale sets (integer fixed-point exact).
        gq = _BASE_GAIN_Q[i] + r * (100 + 37 * i)
        oq = _BASE_OFFSET_Q[i] + r * (1_000 - 137 * i)
        cals.append(Calibration.integer(gq, oq, decimals=_DECIMALS))
    return cals


def generate_workload(n: int = 50_000_000, seed: int = 71134,
                      spans: list[int] | None = None,
                      missing_rate: float = 0.008) -> Workload:
    if n <= 0:
        raise ValueError("n must be positive")
    spans = list(spans or DEFAULT_SPANS)
    rng = np.random.default_rng(seed)
    bounds = segment_boundaries(n)
    nseg = len(bounds) - 1

    # Full signed int32 count stream (generated as uint32 then reinterpreted).
    raw = rng.integers(0, 1 << 32, size=n, dtype=np.uint32).view(np.int32)

    # Inject a few sharp, structured ramps per segment so the scan has real
    # high-change events in addition to the random background.
    for si in range(nseg):
        a, b = bounds[si], bounds[si + 1]
        length = b - a
        if length < 8192:
            continue
        for _ in range(2):
            win = int(rng.choice([512, 1024, 2048, 4096]))
            if length <= win + 10:
                continue
            pos = a + int(rng.integers(10, length - win - 10))
            v0 = int(rng.integers(-1_000_000_000, 1_000_000_000))
            step = int(rng.choice([-6000, -4000, 3000, 5000, 8000]))
            ramp = (v0 + step * np.arange(win + 1, dtype=np.int64))
            ramp = np.clip(ramp, -2_000_000_000, 2_000_000_000).astype(np.int32)
            raw[pos:pos + win + 1] = ramp

    # Validity mask: random sparse gaps plus a handful of contiguous outages.
    valid = (rng.random(n) > missing_rate).astype(np.uint8)
    for _ in range(max(1, n // 250_000)):
        run = int(rng.integers(1, 6))
        pos = int(rng.integers(0, n - run))
        valid[pos:pos + run] = 0

    # Emulate the field export that stores missing slots as raw == 0. The
    # engine must consult `valid` and never score these zeros.
    raw[valid == 0] = 0

    rounds: list[list[Segment]] = []
    for r in range(3):
        cals = _round_calibrations(r)
        segs = []
        for si in range(nseg):
            segs.append(Segment(
                start=bounds[si], end=bounds[si + 1],
                calibration=cals[si],
                segment_id=100 + si,          # stable unique ids
                port=_PORT_PATTERN[si % len(_PORT_PATTERN)],
            ))
        rounds.append(segs)

    return Workload(n=n, raw=raw, valid=valid, spans=spans,
                    rounds=rounds, boundaries=bounds, seed=seed)

"""Built-in reproducibility and memory self-checks.

These back the two hardest requirements:

* **Recomputation at scale.**  :func:`run_selfcheck` feeds a fixed input
  (deterministic LCG-generated readings) through the review engine and
  reports wall time and peak extra memory.  The same input is then
  re-run split into independently built shards that are merged, and the
  two reviews must agree exactly on verdicts and to ~1e-9 on numbers.
  A cross-unit control with a scale span of 1e9 (V vs nV) is run on
  the same fixed data and must produce the same conclusions.

* **Bounded extra memory.**  The engine stores mergeable moments per
  station, never readings, so peak memory is measured with
  :mod:`tracemalloc` and checked against the 48 MB budget rather than
  assumed.

Run it with::

    python -m inspection_review selfcheck --readings 2000000
"""

from __future__ import annotations

import math
import sys
import time
import tracemalloc
from typing import Any, Dict, List, Optional, Tuple

from .engine import Review, ReviewBuilder
from .units import get_unit

MEMORY_BUDGET_MB = 48.0

# physical setup of the fixed input (canonical units: V)
REFERENCE_V = 5.0
TOLERANCE_V = 0.05
STATIONS = ("A", "B", "C", "D")
# (bias [V], sd [V], share of readings)
STATION_PARAMS = {
    "A": (0.010, 0.012, 0.40),
    "B": (-0.006, 0.010, 0.30),
    "C": (0.004, 0.008, 0.20),
    "D": (0.030, 0.004, 0.10),
}
# a genuine scale span well beyond 1e6 between the two presentations
INPUT_UNIT_LOW = "V"
INPUT_UNIT_HIGH = "nV"
SCALE_SPAN = get_unit(INPUT_UNIT_LOW).scale / get_unit(INPUT_UNIT_HIGH).scale


def _lcg(seed: int):
    state = seed & 0xFFFFFFFF
    while True:
        state = (1103515245 * state + 12345) & 0x7FFFFFFF
        yield state / 0x7FFFFFFF


def _normal_pair(gen) -> Tuple[float, float]:
    u1 = next(gen) or 1e-12
    u2 = next(gen)
    r = math.sqrt(-2.0 * math.log(u1))
    return r * math.cos(2.0 * math.pi * u2), r * math.sin(2.0 * math.pi * u2)


def fixed_readings(n: int, seed: int = 500):
    """Yield ``(station, canonical_value)`` for exactly ``n`` readings.

    The sequence is fully determined by ``n`` and ``seed``; no values
    are retained, so this streams in constant memory.
    """
    gen = _lcg(seed)
    counts = {s: int(round(STATION_PARAMS[s][2] * n)) for s in STATIONS}
    # assign the rounding remainder to the largest station
    counts[STATIONS[0]] += n - sum(counts.values())
    index = 0
    for station in STATIONS:
        bias, sd, _share = STATION_PARAMS[station]
        for _ in range(counts[station]):
            z, _unused = _normal_pair(gen)
            yield station, REFERENCE_V + bias + sd * z
            index += 1
    # exact count is guaranteed by construction; assert defensively
    if index != n:  # pragma: no cover
        raise AssertionError(f"generated {index} readings, expected {n}")


def build_stream(
    n: int,
    input_unit: str = INPUT_UNIT_LOW,
    display_unit: str = "V",
    tolerance_v: Optional[float] = TOLERANCE_V,
    reference_v: Optional[float] = REFERENCE_V,
    seed: int = 500,
) -> ReviewBuilder:
    """Feed ``fixed_readings`` through a builder in the given unit."""
    unit = get_unit(input_unit)
    builder = ReviewBuilder(
        confidence=0.95,
        reference=reference_v / unit.scale if reference_v is not None else None,
        reference_unit=input_unit,
        tolerance=tolerance_v / unit.scale if tolerance_v is not None else None,
        tolerance_unit=input_unit,
        display_unit=display_unit,
    )
    for station, value_canonical in fixed_readings(n, seed=seed):
        builder.add_reading(value_canonical / unit.scale, station, input_unit)
    return builder


def build_sharded(
    n: int,
    shards: int = 7,
    input_unit: str = INPUT_UNIT_LOW,
    display_unit: str = "V",
) -> ReviewBuilder:
    """Same fixed input, split into ``shards`` independently built streams.

    Shard ``s`` receives readings ``s, s+shards, s+2*shards, ...``, so the
    concatenation of the shards is the fixed input itself.  A merged
    review must therefore equal the single-stream review; this is the
    reproducibility check for split/merge.
    """
    unit = get_unit(input_unit)
    merged = ReviewBuilder(
        confidence=0.95,
        reference=REFERENCE_V / unit.scale,
        reference_unit=input_unit,
        tolerance=TOLERANCE_V / unit.scale,
        tolerance_unit=input_unit,
        display_unit=display_unit,
    )
    parts = []
    for shard in range(shards):
        parts.append(
            ReviewBuilder(
                confidence=0.95,
                reference=REFERENCE_V / unit.scale,
                reference_unit=input_unit,
                tolerance=TOLERANCE_V / unit.scale,
                tolerance_unit=input_unit,
                display_unit=display_unit,
            )
        )
    for i, (station, value_canonical) in enumerate(fixed_readings(n)):
        parts[i % shards].add_reading(value_canonical / unit.scale, station, input_unit)
    for part in parts:
        merged.merge(part)
    return merged


def _canonical(review: Review) -> Dict[str, Any]:
    """A unit-independent, display-independent view for comparisons."""
    d = review.to_dict()
    d.pop("unit", None)
    d.pop("canonical_unit", None)
    return d


def _close(a: float, b: float, rel: float = 1e-9) -> bool:
    return abs(a - b) <= rel * max(1.0, abs(a), abs(b))


def _compare(left: Dict[str, Any], right: Dict[str, Any]) -> List[str]:
    """Compare verdicts exactly and numbers to a relative tolerance."""
    problems: List[str] = []
    for side in ("stations",):
        la, lb = left[side], right[side]
        if len(la) != len(lb):
            problems.append(f"station count {len(la)} != {len(lb)}")
            continue
        for sa, sb in zip(la, lb):
            if sa["group"] != sb["group"]:
                problems.append(f"station order: {sa['group']} != {sb['group']}")
            if sa["verdict"] != sb["verdict"]:
                problems.append(
                    f"{sa['group']}: verdict {sa['verdict']} != {sb['verdict']}"
                )
            if sa["n"] != sb["n"]:
                problems.append(f"{sa['group']}: n {sa['n']} != {sb['n']}")
            for key in ("mean", "deviation"):
                if not _close(sa[key], sb[key]):
                    problems.append(
                        f"{sa['group']}.{key}: {sa[key]} != {sb[key]}"
                    )
            for key in ("low", "high", "width"):
                va, vb = sa["interval"].get(key), sb["interval"].get(key)
                if (va is None) != (vb is None):
                    problems.append(f"{sa['group']}.{key} presence differs")
                elif va is not None and not _close(va, vb):
                    problems.append(f"{sa['group']}.{key}: {va} != {vb}")
            pa, pb = sa["pass_rate"], sb["pass_rate"]
            if (pa is None) != (pb is None):
                problems.append(f"{sa['group']}.pass_rate presence differs")
            elif pa is not None and not _close(pa, pb, rel=1e-9):
                problems.append(
                    f"{sa['group']}.pass_rate: {pa} != {pb}"
                )
    ga, gb = left["global"], right["global"]
    if ga["verdict"] != gb["verdict"]:
        problems.append(f"global verdict {ga['verdict']} != {gb['verdict']}")
    for key in ("mean", "deviation", "pass_rate"):
        if ga[key] is not None and gb[key] is not None and not _close(ga[key], gb[key]):
            problems.append(f"global.{key}: {ga[key]} != {gb[key]}")
    return problems


def run_selfcheck(readings: int) -> int:
    if readings < 1:
        sys.stderr.write("error: --readings must be positive\n")
        return 2
    t0 = time.perf_counter()

    # --- pass 1: the whole fixed input, under memory tracing ----------
    tracemalloc.start()
    base = tracemalloc.get_traced_memory()[0]
    t_first = time.perf_counter()
    whole = build_stream(readings).finalize()
    t_first_done = time.perf_counter()
    peak = tracemalloc.get_traced_memory()[1] - base
    tracemalloc.stop()

    # --- pass 2: same input as independently built, merged shards ----
    t_split = time.perf_counter()
    merged = build_sharded(readings).finalize()
    t_split_done = time.perf_counter()

    # --- pass 3: same physical input, unit scale span 1e9 --------------
    t_unit = time.perf_counter()
    high = build_stream(readings, input_unit=INPUT_UNIT_HIGH,
                        display_unit="V").finalize()
    t_unit_done = time.perf_counter()

    # --- comparisons ---------------------------------------------------
    problems: List[str] = []
    split_problems = _compare(_canonical(whole), _canonical(merged))
    problems.extend(f"split/merge: {p}" for p in split_problems)
    unit_problems = _compare(_canonical(whole), _canonical(high))
    problems.extend(f"unit control: {p}" for p in unit_problems)

    peak_mb = peak / (1024 * 1024)
    if peak_mb > MEMORY_BUDGET_MB:
        problems.append(
            f"peak extra memory {peak_mb:.1f} MB exceeds budget "
            f"{MEMORY_BUDGET_MB} MB"
        )

    # global verdict summary
    g = whole.to_dict()["global"]
    station_verdicts = {
        s["group"]: (s["verdict"], s["variance"], s["n"])
        for s in whole.to_dict()["stations"]
    }

    elapsed = {
        "whole": t_first_done - t_first,
        "split_merge": t_split_done - t_split,
        "unit_control": t_unit_done - t_unit,
        "total": time.perf_counter() - t0,
    }
    summary = {
        "readings": readings,
        "unit_scale_span": f"{SCALE_SPAN:.0e}",
        "peak_extra_memory_mb": round(peak_mb, 3),
        "memory_budget_mb": MEMORY_BUDGET_MB,
        "elapsed_seconds": {k: round(v, 3) for k, v in elapsed.items()},
        "global": {
            "n": g["n"],
            "verdict": g["verdict"],
            "variance": g["variance"],
            "deviation": g["deviation"],
            "pass_rate": g["pass_rate"],
            "interval": g["interval"],
        },
        "stations": station_verdicts,
        "checks": {
            "split_merge_consistent": not split_problems,
            "unit_control_consistent": not unit_problems,
            "memory_within_budget": peak_mb <= MEMORY_BUDGET_MB,
        },
        "problems": problems,
    }

    import json

    json.dump(summary, sys.stdout, indent=2, ensure_ascii=False)
    sys.stdout.write("\n")

    if problems:
        for p in problems:
            sys.stderr.write(f"FAIL: {p}\n")
        return 1
    return 0


__all__ = [
    "MEMORY_BUDGET_MB", "SCALE_SPAN", "build_stream", "build_sharded",
    "fixed_readings", "run_selfcheck",
]

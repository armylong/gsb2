"""Synthetic, deterministic demo data for the review tool.

The scenario mirrors the real failure being fixed:

* instruments are calibrated in a few batches of very unequal size;
* the merged report averaged the batch means, letting one tiny batch
  dominate the headline pass rate;
* a second copy of the same numbers is expressed in a different unit,
  which flipped a verdict.

The generator is a small LCG instead of :mod:`random` so the demo data
are byte-identical across Python versions.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List

REFERENCE_KPA = 100.0
TOLERANCE_KPA = 0.05

STATIONS = {
    # station: (true mean deviation from reference [kPa], true sd [kPa], batch sizes)
    "P01": (0.020, 0.008, [900, 900, 700, 6]),
    "P02": (-0.004, 0.006, [500]),
    "P03": (0.055, 0.010, [40, 40, 30]),
}


def _lcg(seed: int):
    state = seed & 0xFFFFFFFF
    while True:
        state = (1103515245 * state + 12345) & 0x7FFFFFFF
        yield state / 0x7FFFFFFF


def _normal(gen) -> float:
    """Box-Muller from two uniforms (deterministic)."""
    u1 = next(gen) or 1e-12
    u2 = next(gen)
    return math.sqrt(-2.0 * math.log(u1)) * math.cos(2.0 * math.pi * u2)


def demo_records() -> List[Dict[str, Any]]:
    gen = _lcg(20240117)
    records: List[Dict[str, Any]] = []
    for station, (bias, sd, batches) in STATIONS.items():
        for size in batches:
            for _ in range(size):
                records.append(
                    {
                        "kind": "record",
                        "station": station,
                        "unit": "kPa",
                        "value": round(REFERENCE_KPA + bias + sd * _normal(gen), 6),
                    }
                )
    # P04: a station whose summaries arrive without variance info
    for size, mean in ((300, 100.004), (40, 100.004)):
        records.append(
            {
                "kind": "batch",
                "station": "P04",
                "unit": "kPa",
                "n": size,
                "mean": mean,
            }
        )
    # P05: a perfectly constant station (variance exactly zero)
    for _ in range(25):
        records.append(
            {
                "kind": "record",
                "station": "P05",
                "unit": "kPa",
                "value": 100.050,
            }
        )
    return records


def demo_batches() -> Dict[str, Any]:
    """A per-batch import of the same scenario (summary rows).

    The point of this view is the aggregation trap: ``P01`` is dominated
    by a 6-reading batch, which equal-weight averaging lets distort the
    station and global headlines.  ``P04`` arrives without any variance
    information, and ``P05`` is perfectly constant.
    """
    gen = _lcg(777001)
    batches = []
    for station, (bias, sd, sizes) in STATIONS.items():
        for size in sizes:
            mean = REFERENCE_KPA + bias
            vals = [mean + sd * _normal(gen) for _ in range(size)]
            batch = {
                "kind": "batch",
                "station": station,
                "unit": "kPa",
                "n": size,
                "mean": round(sum(vals) / size, 9),
            }
            if size > 1:
                batch["variance"] = round(
                    sum((v - batch["mean"]) ** 2 for v in vals) / (size - 1), 12
                )
            batch["min"] = round(min(vals), 6)
            batch["max"] = round(max(vals), 6)
            batches.append(batch)
    return {
        "report": {
            "title": "per-batch import",
            "unit": "kPa",
            "reference": REFERENCE_KPA,
            "tolerance": TOLERANCE_KPA,
        },
        "batches": batches,
    }
    return {
        "report": {
            "title": "calibration merge review",
            "unit": "kPa",
            "reference": REFERENCE_KPA,
            "tolerance": TOLERANCE_KPA,
        },
        "records": demo_records(),
    }


def demo_payload() -> Dict[str, Any]:
    return {
        "report": {
            "title": "calibration merge review",
            "unit": "kPa",
            "reference": REFERENCE_KPA,
            "tolerance": TOLERANCE_KPA,
        },
        "records": demo_records(),
    }


def demo_payload_in_unit(unit_name: str) -> Dict[str, Any]:
    """Same physical data expressed in ``unit_name`` (compare verdicts)."""
    from .units import get_unit

    source = get_unit("kPa")
    target = get_unit(unit_name)
    if target.dimension != source.dimension:
        raise ValueError(f"{unit_name!r} is not a pressure unit")

    # canonical (MPa) values
    reference_c = source.to_canonical(REFERENCE_KPA)
    tolerance_c = TOLERANCE_KPA * source.scale

    payload = demo_payload()
    payload["report"]["unit"] = target.name
    payload["report"]["reference"] = target.from_canonical(reference_c)
    payload["report"]["tolerance"] = tolerance_c / target.scale
    for row in payload["records"]:
        row["unit"] = target.name
        if "value" in row:
            row["value"] = target.from_canonical(source.to_canonical(row["value"]))
        if "mean" in row:
            row["mean"] = target.from_canonical(source.to_canonical(row["mean"]))
    return payload

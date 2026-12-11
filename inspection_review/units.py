"""Unit handling for calibration readings.

A report may present the same physical data in different units.  A
percentage deviation and a parts-per-million deviation of the same
error are *the same error*; a review tool must not let the unit choice
flip a pass/fail verdict.  Every threshold is therefore converted into
the reading unit before it is compared, and conversions are done in one
place so that the global and per-station paths agree.

Both offset units (temperatures) and scale units are supported.  A
reading is converted to the canonical unit of its dimension, and the
tolerance is converted with the same affine map (so a tolerance is
scaled, never offset).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, Optional


@dataclass(frozen=True)
class Unit:
    name: str
    dimension: str
    scale: float          # value_in_canonical = (value + offset) * scale
    offset: float = 0.0
    aliases: tuple = ()

    def to_canonical(self, value: float) -> float:
        return (value + self.offset) * self.scale

    def from_canonical(self, value: float) -> float:
        return value / self.scale - self.offset

    def convert_to(self, value: float, target: "Unit") -> float:
        if target.dimension != self.dimension:
            raise ValueError(
                f"cannot convert {self.name!r} ({self.dimension}) "
                f"to {target.name!r} ({target.dimension})"
            )
        return target.from_canonical(self.to_canonical(value))

    def scale_tolerance(self, magnitude: float) -> float:
        """Convert a tolerance magnitude (a difference) to this unit."""
        # A difference transforms as value/scale; the offset cancels.
        return magnitude / self.scale

    def from_canonical_delta(self, delta: float) -> float:
        """Convert a canonical *difference* to this unit (no offset)."""
        return delta / self.scale

    def to_canonical_delta(self, delta: float) -> float:
        """Convert a difference in this unit to canonical (no offset)."""
        return delta * self.scale


# canonical unit per dimension is scale == 1 and offset == 0
_UNIT_TABLE = [
    # temperature: canonical degC
    Unit("degC", "temperature", 1.0, 0.0, ("c", "°c", "celsius", "摄氏度")),
    Unit("degF", "temperature", 5.0 / 9.0, -32.0, ("f", "°f", "fahrenheit", "华氏度")),
    # C = (R - 491.67) * 5/9 ; -273.15 C = 0 K = 491.67 R
    Unit("degR", "temperature", 5.0 / 9.0, -491.67,
         ("r", "°r", "rankine", "兰氏度")),
    Unit("K", "temperature", 1.0, -273.15, ("k", "kelvin", "开尔文")),
    # relative error: canonical percent
    Unit("percent", "ratio", 1.0, 0.0, ("%", "pct", "百分号", "百分比")),
    Unit("ppm", "ratio", 1.0e-4, 0.0, ("parts_per_million",)),
    Unit("ppb", "ratio", 1.0e-7, 0.0, ("parts_per_billion",)),
    Unit("unity", "ratio", 100.0, 0.0, ("1", "fraction", "ratio", "无量纲")),
    # pressure: canonical MPa
    Unit("MPa", "pressure", 1.0, 0.0, ("mpa",)),
    Unit("kPa", "pressure", 1.0e-3, 0.0, ("kpa",)),
    Unit("Pa", "pressure", 1.0e-6, 0.0, ("pa", "pascal", "帕")),
    Unit("hPa", "pressure", 1.0e-4, 0.0, ("hpa",)),
    Unit("bar", "pressure", 0.1, 0.0, ()),
    Unit("psi", "pressure", 0.006894757293168361, 0.0, ()),
    # length / displacement: canonical mm
    Unit("mm", "length", 1.0, 0.0, ()),
    Unit("um", "length", 1.0e-3, 0.0, ("µm", "μm", "micrometre", "micron")),
    Unit("nm", "length", 1.0e-6, 0.0, ("nanometre", "nanometer")),
    Unit("m", "length", 1.0e3, 0.0, ()),
    Unit("km", "length", 1.0e6, 0.0, ("kilometre", "kilometer")),
    # mass: canonical g
    Unit("g", "mass", 1.0, 0.0, ()),
    Unit("kg", "mass", 1.0e3, 0.0, ()),
    Unit("mg", "mass", 1.0e-3, 0.0, ()),
    # electrical: canonical V
    Unit("V", "voltage", 1.0, 0.0, ("v", "volt")),
    Unit("mV", "voltage", 1.0e-3, 0.0, ("mv", "millivolt")),
    Unit("uV", "voltage", 1.0e-6, 0.0, ("uv", "µv", "μv", "microvolt")),
    Unit("nV", "voltage", 1.0e-9, 0.0, ("nv", "nanovolt")),
    # time: canonical s
    Unit("s", "time", 1.0, 0.0, ("sec", "second", "秒")),
    Unit("ms", "time", 1.0e-3, 0.0, ("毫秒",)),
    Unit("min", "time", 60.0, 0.0, ()),
    # frequency: canonical Hz
    Unit("Hz", "frequency", 1.0, 0.0, ("hz",)),
    Unit("kHz", "frequency", 1.0e3, 0.0, ("khz",)),
    Unit("MHz", "frequency", 1.0e6, 0.0, ("mhz",)),
    # dimensionless count / raw reading
    Unit("unit", "count", 1.0, 0.0, ("", "1x", "count", "个", "次", "读数")),
]

UNIT_INDEX: Dict[str, Unit] = {}
for _u in _UNIT_TABLE:
    UNIT_INDEX[_u.name.lower()] = _u
    for _a in _u.aliases:
        UNIT_INDEX.setdefault(_a.lower(), _u)

# ``unit`` is also accepted as a bare dimensionless reading, which is the
# common case for a voltage/current instrument's raw counts.
CANONICAL_UNIT = "unit"


def get_unit(name: Optional[str]) -> Unit:
    if name is None or name.strip() == "":
        return UNIT_INDEX[CANONICAL_UNIT]
    key = name.strip().lower()
    unit = UNIT_INDEX.get(key)
    if unit is None:
        raise LookupError(f"unknown unit {name!r}")
    return unit


def try_get_unit(name: Optional[str]) -> Optional[Unit]:
    try:
        return get_unit(name)
    except LookupError:
        return None

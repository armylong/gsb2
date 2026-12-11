"""The review engine: per-station and global conclusions.

Pipeline: canonicalise units -> accumulate readings/summaries with
mergeable moments -> compute deviation, interval and verdict -> compare
the pooled estimate against the naive "average of batch means" that
caused the original report to be skewed.

Two properties are load-bearing:

* **Split/merge invariance.**  Every accumulator is a mergeable moment,
  so the same input split into any number of shards or batches yields
  the same moments (up to rounding that is cleaned by
  :func:`round_significant`).  The global view is exactly the merge of
  the station views.
* **Unit invariance.**  All data and tolerances are converted to the
  canonical unit of their dimension before any arithmetic.  Expressed
  in another unit, the same physical data yields the same canonical
  numbers and the same verdicts (deviations are scale conversions;
  only absolute readings get the affine offset).

Memory is O(number of stations + batches), never O(readings): only the
per-station moment accumulators are retained.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Dict, Iterable, List, Optional, Tuple

from .schema import GLOBAL_STATION, Dataset
from .stats import (
    Moment,
    Series,
    round_significant,
    t_interval,
    wilson_interval,
)
from .units import Unit, get_unit

PASS = "pass"
FAIL = "fail"
INDETERMINATE = "indeterminate"
NO_TOLERANCE = "no-tolerance"
NO_DATA = "no-data"

_CANONICAL_BY_DIMENSION = {
    "temperature": "degC",
    "ratio": "percent",
    "pressure": "MPa",
    "length": "mm",
    "mass": "g",
    "voltage": "V",
    "time": "s",
    "frequency": "Hz",
    "count": "unit",
}


class ReviewError(ValueError):
    """Raised when a review cannot be built from the supplied input."""


# ---------------------------------------------------------------------
# context: units, reference, tolerance
# ---------------------------------------------------------------------
@dataclass
class Context:
    canonical: Unit
    display: Unit
    reference: float            # canonical
    tolerance: Optional[float]  # canonical magnitude
    confidence: float
    reference_source: str

    def to_display(self, value: Optional[float], delta: bool = False) -> Optional[float]:
        """Canonical -> display; ``delta`` skips the affine offset."""
        if value is None:
            return None
        if delta:
            return value / self.display.scale
        return self.display.from_canonical(value)


def canonical_for_dimension(dimension: str) -> Unit:
    name = _CANONICAL_BY_DIMENSION.get(dimension)
    if name is None:
        raise ReviewError(f"no canonical unit known for dimension {dimension!r}")
    return get_unit(name)


def _check_confidence(confidence: float) -> float:
    value = float(confidence)
    if not 0.0 < value < 1.0:
        raise ReviewError("confidence must be strictly between 0 and 1")
    return value


def _check_tolerance(value: Optional[float]) -> Optional[float]:
    if value is None:
        return None
    if not math.isfinite(value) or value <= 0:
        raise ReviewError("tolerance must be a positive finite number")
    return abs(float(value))


def _same_cutoff(a: Optional[float], b: Optional[float]) -> bool:
    if a is None or b is None:
        return a is b
    return abs(a - b) <= 1e-12 * max(1.0, abs(a), abs(b))


# ---------------------------------------------------------------------
# per-station accumulation
# ---------------------------------------------------------------------
@dataclass
class BatchShape:
    """Diagnostics about how unevenly a station's readings were batched."""

    batches: int = 0
    bulk_batches: int = 0        # imported summaries with n > 1
    min_batch: Optional[int] = None
    max_batch: Optional[int] = None
    equal_weight_mean: Optional[float] = None  # mean of batch means (naive)
    _naive: Moment = field(default_factory=Moment)

    def add(self, n: int, mean: float) -> None:
        self.batches += 1
        if n > 1:
            self.bulk_batches += 1
        self.min_batch = n if self.min_batch is None else min(self.min_batch, n)
        self.max_batch = n if self.max_batch is None else max(self.max_batch, n)
        self._naive.add(mean)
        self.equal_weight_mean = self._naive.mean

    def merge(self, other: "BatchShape") -> None:
        self.batches += other.batches
        self.bulk_batches += other.bulk_batches
        if other.min_batch is not None:
            self.min_batch = (
                other.min_batch if self.min_batch is None
                else min(self.min_batch, other.min_batch)
            )
        if other.max_batch is not None:
            self.max_batch = (
                other.max_batch if self.max_batch is None
                else max(self.max_batch, other.max_batch)
            )
        self._naive.merge(other._naive)
        self.equal_weight_mean = self._naive.mean if self._naive.n else None

    @property
    def imbalance(self) -> Optional[float]:
        if not self.min_batch or not self.max_batch:
            return None
        return self.max_batch / self.min_batch


class StationAccumulator:
    """Mergeable summary of one station's readings."""

    __slots__ = (
        "station", "reference", "series", "shape",
        "within_exact", "within_low", "within_high",
    )

    def __init__(self, station: str, reference: float) -> None:
        self.station = station
        self.reference = reference
        self.series = Series()
        self.shape = BatchShape()
        self.within_exact = 0   # readings known to be in tolerance
        self.within_low = 0     # guaranteed lower count
        self.within_high = 0    # guaranteed upper count

    # -- ingestion ---------------------------------------------------
    def _count_reading(self, value: float, tolerance: Optional[float]) -> None:
        if tolerance is None:
            return
        inside = abs(value - self.reference) <= tolerance
        self.within_exact += int(inside)
        self.within_low += int(inside)
        self.within_high += int(inside)

    def add_reading(self, value: float, tolerance: Optional[float]) -> None:
        self.series.add(value, variance_known=True)
        self.shape.add(1, value)
        self._count_reading(value, tolerance)

    def add_bulk(
        self,
        n: int,
        mean: float,
        m2: Optional[float],
        tolerance: Optional[float],
        minimum: Optional[float] = None,
        maximum: Optional[float] = None,
    ) -> None:
        if n <= 0:
            return
        self.series.add_summary(n, mean, m2, minimum, maximum)
        self.shape.add(n, mean)
        if tolerance is None:
            return
        tol = tolerance
        ref = self.reference
        if minimum is not None and maximum is not None:
            low = min(minimum, maximum)
            high = max(minimum, maximum)
            if low >= ref - tol and high <= ref + tol:
                self.within_low += n
                self.within_high += n
            elif high < ref - tol or low > ref + tol:
                pass  # entirely outside
            else:
                self.within_high += n
        else:
            self.within_high += n

    def merge(self, other: "StationAccumulator") -> None:
        self.series.merge(other.series)
        self.shape.merge(other.shape)
        self.within_exact += other.within_exact
        self.within_low += other.within_low
        self.within_high += other.within_high


# ---------------------------------------------------------------------
# result objects
# ---------------------------------------------------------------------
@dataclass
class Interval:
    low: Optional[float]      # canonical, absolute reading
    high: Optional[float]
    method: str               # 't', 'constant', 'point', 'unavailable'
    confidence: Optional[float]

    @property
    def width(self) -> Optional[float]:
        if self.low is None or self.high is None:
            return None
        return self.high - self.low

    def to_dict(self, ctx: Context) -> Dict[str, object]:
        return {
            "low": _num(ctx, self.low),
            "high": _num(ctx, self.high),
            "width": _num(ctx, self.width, delta=True),
            "method": self.method,
            "confidence": self.confidence,
        }


@dataclass
class GroupResult:
    name: str
    unit: str
    n: int
    batches: int
    mean: Optional[float]                 # canonical
    deviation: Optional[float]            # canonical
    sd: Optional[float]                   # canonical (known subset only)
    variance_status: str                  # 'complete' | 'partial' | 'none'
    interval: Interval
    tolerance: Optional[float]
    verdict: str
    verdict_note: str
    pass_rate: Optional[float]
    pass_rate_bounds: Optional[Tuple[float, float]]
    observed_range: Optional[Tuple[float, float]]
    constant: bool
    known_count: int
    unknown_count: int
    comparison: Optional[Dict[str, object]]
    notes: List[str] = field(default_factory=list)

    def to_dict(self, ctx: Context) -> Dict[str, object]:
        d: Dict[str, object] = {
            "group": self.name,
            "unit": self.unit,
            "n": self.n,
            "batches": self.batches,
            "mean": _num(ctx, self.mean),
            "deviation": _num(ctx, self.deviation, delta=True),
            "sd": _num(ctx, self.sd, delta=True),
            "variance": self.variance_status,
            "interval": self.interval.to_dict(ctx),
            "tolerance": _num(ctx, self.tolerance, delta=True),
            "verdict": self.verdict,
            "verdict_note": self.verdict_note,
            "pass_rate": _round(self.pass_rate),
            "pass_rate_bounds": (
                None if self.pass_rate_bounds is None else
                [_round(self.pass_rate_bounds[0]), _round(self.pass_rate_bounds[1])]
            ),
            "range": (
                None if self.observed_range is None else
                [_num(ctx, self.observed_range[0]), _num(ctx, self.observed_range[1])]
            ),
            "constant": self.constant,
            "known": self.known_count,
            "unknown": self.unknown_count,
            "notes": list(self.notes),
        }
        if self.comparison is not None:
            d["batch_comparison"] = self.comparison
        return d


@dataclass
class Review:
    context: Context
    stations: List[GroupResult]
    global_result: GroupResult
    total_n: int
    notes: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict[str, object]:
        return {
            "unit": self.context.display.name,
            "canonical_unit": self.context.canonical.name,
            "reference": _num(self.context, self.context.reference),
            "reference_source": self.context.reference_source,
            "tolerance": _num(self.context, self.context.tolerance, delta=True),
            "confidence": self.context.confidence,
            "total_n": self.total_n,
            "stations": [s.to_dict(self.context) for s in self.stations],
            "global": self.global_result.to_dict(self.context),
            "notes": list(self.notes),
        }


def _num(ctx: Context, value: Optional[float], delta: bool = False) -> Optional[float]:
    """Convert canonical -> display and round for stable, split-independent output."""
    if value is None:
        return None
    return round_significant(ctx.to_display(value, delta=delta), 10)


def _round(value: Optional[float]) -> Optional[float]:
    return round_significant(value, 10)


# ---------------------------------------------------------------------
# building
# ---------------------------------------------------------------------
class ReviewBuilder:
    """Streaming-friendly review builder.

    Feed readings or batch summaries in any order, then call
    :meth:`finalize`.  Dimensions and units are established lazily from
    the first ingested value, so ``reference``/``tolerance`` given in a
    unit of the same dimension are converted exactly once.
    """

    def __init__(
        self,
        confidence: float = 0.95,
        reference: Optional[float] = None,
        reference_unit: Optional[str] = None,
        tolerance: Optional[float] = None,
        tolerance_unit: Optional[str] = None,
        display_unit: Optional[str] = None,
    ) -> None:
        self.confidence = _check_confidence(confidence)
        self.reference = reference
        self.reference_unit = reference_unit
        self.tolerance = _check_tolerance(tolerance)
        self.tolerance_unit = tolerance_unit
        self.display_unit = display_unit
        self._stations: Dict[str, StationAccumulator] = {}
        self._units_seen: set = set()
        self._dimension: Optional[str] = None
        self._reference_c: Optional[float] = None
        self._tolerance_c: Optional[float] = None
        self._reference_given = False
        self._tolerance_given = False
        self._n = 0

    # -- lazy resolution of unit/reference/tolerance -----------------
    def _establish(self, unit: Unit) -> None:
        if self._dimension is None:
            self._dimension = unit.dimension
        elif self._dimension != unit.dimension:
            raise ReviewError(
                "input mixes incompatible dimensions: "
                f"{self._dimension!r} and {unit.dimension!r}"
            )
        self._units_seen.add(unit.name)

        if not self._reference_given:
            if self.reference is not None:
                ref_unit = get_unit(self.reference_unit or unit.name)
                if ref_unit.dimension != unit.dimension:
                    raise ReviewError(
                        f"reference unit {ref_unit.name!r} ({ref_unit.dimension}) "
                        f"does not match data dimension {unit.dimension!r}"
                    )
                self._reference_c = ref_unit.to_canonical(self.reference)
                self._reference_given = True
            else:
                self._reference_c = 0.0

        if not self._tolerance_given:
            if self.tolerance is not None:
                tol_unit = get_unit(self.tolerance_unit or unit.name)
                if tol_unit.dimension != unit.dimension:
                    raise ReviewError(
                        f"tolerance unit {tol_unit.name!r} ({tol_unit.dimension}) "
                        f"does not match data dimension {unit.dimension!r}"
                    )
                # a tolerance is a difference: scale it, never apply an offset
                self._tolerance_c = self.tolerance * tol_unit.scale
                self._tolerance_given = True
            else:
                self._tolerance_c = None

    def _station(self, name: str) -> StationAccumulator:
        acc = self._stations.get(name)
        if acc is None:
            acc = StationAccumulator(name, self._reference_c or 0.0)
            self._stations[name] = acc
        return acc

    # -- ingestion ---------------------------------------------------
    def add_reading(
        self,
        value: float,
        station: str = GLOBAL_STATION,
        unit: Optional[str] = None,
    ) -> None:
        unit_obj = get_unit(unit)
        self._establish(unit_obj)
        self._station(station).add_reading(
            unit_obj.to_canonical(float(value)), self._tolerance_c
        )
        self._n += 1

    def add_batch(
        self,
        n: int,
        mean: float,
        station: str = GLOBAL_STATION,
        m2: Optional[float] = None,
        unit: Optional[str] = None,
        minimum: Optional[float] = None,
        maximum: Optional[float] = None,
    ) -> None:
        if int(n) <= 0:
            raise ReviewError("batch sample count must be positive")
        unit_obj = get_unit(unit)
        self._establish(unit_obj)
        self._station(station).add_bulk(
            int(n),
            unit_obj.to_canonical(float(mean)),
            m2,
            self._tolerance_c,
            None if minimum is None else unit_obj.to_canonical(float(minimum)),
            None if maximum is None else unit_obj.to_canonical(float(maximum)),
        )
        self._n += int(n)

    # -- convenience -------------------------------------------------
    def load_dataset(self, dataset: Dataset) -> None:
        """Load a parsed dataset, resolving metadata before any row.

        Pre-resolving matters for split invariance: a shard that holds
        no ``reference`` row but does hold a tolerance (or vice versa)
        must still resolve the same canonical cutoffs as the whole.
        """
        reference = self.reference if self.reference is not None else dataset.reference
        ref_unit = self.reference_unit or dataset.reference_unit
        if reference is not None:
            if self.reference is None:
                self.reference = reference
                self.reference_unit = ref_unit
            self._prepare_reference(reference, ref_unit, dataset)
        tolerance = self.tolerance if self.tolerance is not None else dataset.tolerance
        tol_unit = self.tolerance_unit or dataset.tolerance_unit
        if tolerance is not None:
            if self.tolerance is None:
                self.tolerance = tolerance
                self.tolerance_unit = tol_unit
            self._prepare_tolerance(tolerance, tol_unit, dataset)
        if dataset.default_unit:
            self._establish(get_unit(dataset.default_unit))
        for r in dataset.readings:
            self.add_reading(r.value, r.station, r.unit or dataset.default_unit)
        for b in dataset.batches:
            self.add_batch(
                b.n, b.mean, b.station, b.m2, b.unit or dataset.default_unit,
                b.minimum, b.maximum,
            )

    def _prepare_reference(self, value: float, unit_name: Optional[str],
                           dataset: Dataset) -> None:
        if unit_name is None and dataset.default_unit is None:
            return  # unit unknown until the first row; resolve lazily
        resolved_name = unit_name or dataset.default_unit
        unit = get_unit(resolved_name)
        if dataset.default_unit:
            data_unit = get_unit(dataset.default_unit)
            if unit.dimension != data_unit.dimension:
                raise ReviewError(
                    f"reference unit {unit.name!r} ({unit.dimension}) does "
                    f"not match data dimension {data_unit.dimension!r}"
                )
            self._dimension = data_unit.dimension
        self._reference_c = unit.to_canonical(value)
        self._reference_given = True

    def _prepare_tolerance(self, value: float, unit_name: Optional[str],
                           dataset: Dataset) -> None:
        _check_tolerance(value)
        if unit_name is None and dataset.default_unit is None:
            return  # unit unknown until the first row; resolve lazily
        resolved_name = unit_name or dataset.default_unit
        unit = get_unit(resolved_name)
        if dataset.default_unit:
            data_unit = get_unit(dataset.default_unit)
            if unit.dimension != data_unit.dimension:
                raise ReviewError(
                    f"tolerance unit {unit.name!r} ({unit.dimension}) does "
                    f"not match data dimension {data_unit.dimension!r}"
                )
            self._dimension = data_unit.dimension
        # tolerance is a magnitude: scale only, never apply an offset
        self._tolerance_c = value * unit.scale
        self._tolerance_given = True

    def load_rows(self, rows: Iterable[Dict[str, object]]) -> None:
        """Stream raw schema rows (already-decoded JSON objects)."""
        from .schema import iter_rows

        for kind, payload in iter_rows(rows):
            if kind == "record":
                self.add_reading(
                    payload["value"], payload["station"], payload.get("unit")
                )
            else:
                self.add_batch(
                    payload["n"], payload["mean"], payload["station"],
                    payload.get("m2"), payload.get("unit"),
                    payload.get("minimum"), payload.get("maximum"),
                )

    def merge(self, other: "ReviewBuilder") -> "ReviewBuilder":
        """Merge a shard builder (associativity / split invariance)."""
        if (
            self._dimension is not None and other._dimension is not None
            and self._dimension != other._dimension
        ):
            raise ReviewError("cannot merge shards of different dimensions")
        self._units_seen |= other._units_seen
        self._dimension = self._dimension or other._dimension

        # A shard that saw data resolved its reference/tolerance against
        # the unit it saw; adopt those canonical values so the merged
        # cutoffs match the shards' own counting.
        if not self._reference_given and other._reference_given:
            self._reference_c = other._reference_c
            self._reference_given = True
        elif self._reference_given and other._reference_given:
            if not _same_cutoff(self._reference_c, other._reference_c):
                raise ReviewError(
                    "cannot merge shards resolved against different references"
                )
        if not self._tolerance_given and other._tolerance_given:
            self._tolerance_c = other._tolerance_c
            self._tolerance_given = True
        elif self._tolerance_given and other._tolerance_given:
            if not _same_cutoff(self._tolerance_c, other._tolerance_c):
                raise ReviewError(
                    "cannot merge shards resolved against different tolerances"
                )

        for name, acc in other._stations.items():
            target = self._stations.get(name)
            if target is None:
                self._stations[name] = acc
            else:
                target.merge(acc)
        self._n += other._n
        return self

    # -- finalisation ------------------------------------------------
    def finalize(self) -> Review:
        if not self._stations:
            raise ReviewError("no data to review")
        dimension = self._dimension or "count"
        canonical = canonical_for_dimension(dimension)
        if self._units_seen:
            display = self.display_unit or sorted(self._units_seen)[0]
        else:
            display = self.display_unit or canonical.name
        display_unit = get_unit(display)
        if display_unit.dimension != canonical.dimension:
            raise ReviewError(
                f"display unit {display!r} ({display_unit.dimension}) does not "
                f"match data dimension {canonical.dimension!r}"
            )
        ctx = Context(
            canonical=canonical,
            display=display_unit,
            reference=self._reference_c if self._reference_c is not None else 0.0,
            # keep the canonical tolerance; the mapping is exact enough
            # that a factor-of-10000 unit change cannot flip a verdict
            tolerance=self._tolerance_c,
            confidence=self.confidence,
            reference_source=(
                "explicit" if self._reference_given else "assumed-zero"
            ),
        )

        glob = StationAccumulator(GLOBAL_STATION, ctx.reference)
        stations: List[GroupResult] = []
        for name in sorted(self._stations):
            if name == GLOBAL_STATION:
                continue
            acc = self._stations[name]
            glob.merge(acc)
            stations.append(_result_for(name, acc, ctx))
        glob.merge(self._stations.get(GLOBAL_STATION, StationAccumulator("g", ctx.reference)))
        global_result = _result_for("global", glob, ctx)

        notes: List[str] = []
        if ctx.reference_source == "assumed-zero":
            notes.append(
                "no reference/nominal value supplied; deviation is measured "
                "from zero (readings are treated as already-relative)"
            )
        if ctx.tolerance is None:
            notes.append("no tolerance supplied; pass/fail is not evaluated")
        unknown = [s.name for s in stations if s.unknown_count]
        if unknown:
            notes.append("variance information missing for: " + ", ".join(unknown))
        if not stations:
            notes.append("no named stations; only a global summary is available")

        return Review(
            context=ctx,
            stations=stations,
            global_result=global_result,
            total_n=self._n,
            notes=notes,
        )


def _result_for(name: str, acc: StationAccumulator, ctx: Context) -> GroupResult:
    series = acc.series
    n = series.n
    mean = series.mean if n else None
    deviation = None if mean is None else mean - ctx.reference
    sd = series.known.sd if series.known.n >= 2 else None

    if series.variance_complete:
        variance_status = "complete"
    elif series.known.n >= 2:
        variance_status = "partial"
    else:
        variance_status = "none"

    interval = _interval_for(series, n, ctx)
    verdict, verdict_note = _verdict_for(
        deviation, interval, ctx.tolerance, n, series, ctx.reference
    )

    pass_rate, pass_bounds = _pass_stats(acc, series, n, ctx)

    notes = _notes_for(series, acc, n, ctx)
    comparison = _batch_comparison(acc, ctx)

    return GroupResult(
        name=name,
        unit=ctx.display.name,
        n=n,
        batches=acc.shape.batches,
        mean=mean,
        deviation=deviation,
        sd=sd,
        variance_status=variance_status,
        interval=interval,
        tolerance=ctx.tolerance,
        verdict=verdict,
        verdict_note=verdict_note,
        pass_rate=pass_rate,
        pass_rate_bounds=pass_bounds,
        observed_range=series.observed_range,
        constant=series.constant,
        known_count=series.known.n,
        unknown_count=series.n_unknown,
        comparison=comparison,
        notes=notes,
    )


def _pass_stats(acc: StationAccumulator, series: Series, n: int, ctx: Context):
    """Pass rate and, separately, its determinable bounds.

    ``pass_rate`` is a single number only when the whole group is
    decidable from what arrived: every reading is an individual value
    (variance-known or a single-reading summary).  Otherwise the honest
    statement is the bound ``[low/n, high/n]``, computed from exact
    values and from batch ranges (``min``/``max``) where summaries carry
    them.
    """
    tol = ctx.tolerance
    if tol is None or n == 0:
        return None, None
    low = acc.within_low
    high = acc.within_high
    lo_rate = round_significant(low / n, 10)
    hi_rate = round_significant(high / n, 10)
    if acc.within_exact == n:
        # every contributing value was an individual reading
        wi = wilson_interval(acc.within_exact, n, ctx.confidence)
        return lo_rate, (round_significant(wi[0], 10), round_significant(wi[1], 10))
    if low == high:
        return lo_rate, (lo_rate, hi_rate)
    return None, (lo_rate, hi_rate)


def _interval_for(series: Series, n: int, ctx: Context) -> Interval:
    if n == 0:
        return Interval(None, None, "unavailable", None)
    if n == 1:
        return Interval(series.mean, series.mean, "point", None)
    if not series.variance_complete or series.known.n < 2:
        return Interval(None, None, "unavailable", None)
    variance = series.known.variance
    if variance == 0.0:
        return Interval(series.mean, series.mean, "constant", ctx.confidence)
    lo, hi = t_interval(series.mean, series.known.m2, n, ctx.confidence)
    return Interval(lo, hi, "t", ctx.confidence)


def _verdict_for(
    deviation: Optional[float],
    interval: Interval,
    tol: Optional[float],
    n: int,
    series: Series,
    reference: float,
) -> Tuple[str, str]:
    if n == 0:
        return NO_DATA, "no samples"
    if tol is None:
        return NO_TOLERANCE, "no tolerance supplied"
    if interval.method == "t" and interval.low is not None:
        low = interval.low - reference
        high = interval.high - reference
        if low >= -tol and high <= tol:
            return PASS, f"{interval.confidence:.0%} interval lies within +/-{tol:g}"
        if low > tol or high < -tol:
            return FAIL, (
                f"{interval.confidence:.0%} interval lies entirely outside "
                f"+/-{tol:g}"
            )
        return INDETERMINATE, (
            f"interval spans the tolerance boundary +/-{tol:g}; more data needed"
        )
    if interval.method == "constant":
        if abs(deviation) <= tol:
            return PASS, "all samples identical and inside tolerance"
        return FAIL, "all samples identical and outside tolerance"
    if interval.method == "point":
        if abs(deviation) <= tol:
            return PASS, "single sample inside tolerance (no spread available)"
        return FAIL, "single sample outside tolerance"
    # variance unavailable: the mean itself may already decide it
    if abs(deviation) > tol:
        return FAIL, (
            "point mean exceeds tolerance; the interval cannot be computed "
            "because variance information is missing"
        )
    observed = series.observed_range
    if observed is not None:
        lo, hi = observed
        if lo >= reference - tol and hi <= reference + tol:
            return PASS, (
                "every observed value is inside tolerance; the mean is exact "
                "even though its variance is unknown"
            )
    return INDETERMINATE, (
        "variance information is missing, so the mean's interval cannot be "
        "bounded; only an observed-range check is possible"
    )


def _notes_for(series: Series, acc: StationAccumulator, n: int,
               ctx: Context) -> List[str]:
    notes: List[str] = []
    if n == 0:
        return notes
    if n == 1:
        notes.append(
            "only one observation: the mean is a point estimate; no interval "
            "or pass rate beyond the point can be determined"
        )
    if series.n_unknown:
        notes.append(
            f"{series.n_unknown} of {n} samples arrived as summaries without "
            "variance (M2/variance/sd); the mean is exact but the deviation "
            "interval is not determinable"
        )
    if series.constant and n > 1:
        notes.append(
            "all samples identical: variance is exactly zero, so the "
            "interval degenerates to the mean; any real spread is below the "
            "reporting resolution"
        )
    if series.n_unknown and series.known.n >= 2:
        notes.append(
            "spread from the variance-known subset is shown for diagnosis "
            "only; it is not a valid interval for the whole group"
        )
    if acc.shape.bulk_batches >= 2 and acc.shape.imbalance is not None:
        if acc.shape.imbalance >= 3.0:
            notes.append(
                f"batch sizes span {acc.shape.min_batch}..{acc.shape.max_batch} "
                f"({acc.shape.imbalance:.0f}x); the pooled estimate weights "
                "each reading once, unlike a per-batch average"
            )
    if ctx.tolerance is not None and n > 1 and acc.within_low != acc.within_high:
        notes.append(
            f"pass rate is only bounded to [{acc.within_low}/{n}, "
            f"{acc.within_high}/{n}] because individual unknown-variance "
            "batch values are unavailable"
        )
    return notes


def _batch_comparison(acc: StationAccumulator, ctx: Context) -> Optional[Dict[str, object]]:
    """Compare the pooled mean with the naive mean-of-batch-means.

    This diagnostic separates a real deviation from a reporting
    aggregation artefact: with very unequal batch sizes, the mean of
    batch means is a different estimator and can cross a tolerance
    boundary even when the pooled mean does not.  Only genuine
    multi-reading batches are considered -- single readings are not
    "batches" in the sense that caused the original error.
    """
    shape = acc.shape
    if shape.bulk_batches < 2 or shape.equal_weight_mean is None:
        return None
    pooled = acc.series.mean
    naive = shape.equal_weight_mean
    d_pooled = pooled - ctx.reference
    d_naive = naive - ctx.reference
    c_pooled = None if ctx.tolerance is None else bool(abs(d_pooled) > ctx.tolerance)
    c_naive = None if ctx.tolerance is None else bool(abs(d_naive) > ctx.tolerance)
    return {
        "batches": shape.batches,
        "smallest_batch": shape.min_batch,
        "largest_batch": shape.max_batch,
        "imbalance_ratio": _round(shape.imbalance),
        "pooled_deviation": _num(ctx, d_pooled, delta=True),
        "equal_batch_deviation": _num(ctx, d_naive, delta=True),
        "gap": _num(ctx, naive - pooled, delta=True),
        "verdict_differs": None if c_pooled is None else c_pooled != c_naive,
        "note": (
            "pooled estimate weights every reading once; mean-of-batch-means "
            "weights each batch equally and is what a per-batch average "
            "would report"
        ),
    }


# ---------------------------------------------------------------------
# one-shot helpers
# ---------------------------------------------------------------------
def review_dataset(
    dataset: Dataset,
    confidence: float = 0.95,
    reference: Optional[float] = None,
    reference_unit: Optional[str] = None,
    tolerance: Optional[float] = None,
    tolerance_unit: Optional[str] = None,
    display_unit: Optional[str] = None,
) -> Review:
    builder = ReviewBuilder(
        confidence=confidence,
        reference=reference if reference is not None else dataset.reference,
        reference_unit=reference_unit or dataset.reference_unit,
        tolerance=tolerance if tolerance is not None else dataset.tolerance,
        tolerance_unit=tolerance_unit or dataset.tolerance_unit,
        display_unit=display_unit,
    )
    builder.load_dataset(dataset)
    return builder.finalize()


def split_dataset(dataset: Dataset, shards: int) -> List[Dataset]:
    """Split a dataset into ``shards`` independent pieces (by row index).

    Every shard is independently reviewable; merging the shard builders
    must reproduce the review of the whole.  Used by the reproducibility
    tests and by callers doing parallel processing.
    """
    if shards < 1:
        raise ValueError("shards must be >= 1")

    def carve(items):
        return [items[i::shards] for i in range(shards)]

    reading_parts = carve(dataset.readings)
    batch_parts = carve(dataset.batches)
    return [
        Dataset(
            readings=reading_parts[i],
            batches=batch_parts[i],
            default_unit=dataset.default_unit,
            tolerance=dataset.tolerance,
            tolerance_unit=dataset.tolerance_unit,
            reference=dataset.reference,
            reference_unit=dataset.reference_unit,
            title=dataset.title,
        )
        for i in range(shards)
    ]


__all__ = [
    "PASS", "FAIL", "INDETERMINATE", "NO_TOLERANCE", "NO_DATA",
    "Context", "GroupResult", "Interval", "Review", "ReviewBuilder",
    "ReviewError", "review_dataset", "split_dataset", "canonical_for_dimension",
]

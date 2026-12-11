"""Dataset generators shared by tests and benchmarks."""

from __future__ import annotations

import random
from array import array
from dataclasses import dataclass, field
from typing import List, Sequence, Tuple

from alignfast import Gap


@dataclass
class Dataset:
    timestamps: array
    values: array
    series: array
    gaps: List[Gap] = field(default_factory=list)
    max_gap: float = 0.0

    def __post_init__(self):
        self.timestamps = _doubles(self.timestamps)
        self.values = _doubles(self.values)
        self.series = _ints(self.series)

    def __len__(self):
        return len(self.timestamps)

    def copy_with(self, *, timestamps=None, values=None, series=None,
                  gaps=None, max_gap=None) -> "Dataset":
        return Dataset(
            self.timestamps if timestamps is None else timestamps,
            self.values if values is None else values,
            self.series if series is None else series,
            self.gaps if gaps is None else gaps,
            self.max_gap if max_gap is None else max_gap,
        )


def _doubles(values) -> array:
    return values if isinstance(values, array) and values.typecode == "d" \
        else array("d", values)


def _ints(values) -> array:
    return values if isinstance(values, array) and values.typecode == "q" \
        else array("q", values)


def _interpolate(values: Sequence[float], origin: float, step: float) -> array:
    return array("d", (origin + i * step for i in range(len(values))))


def build_dataset(
    *,
    series_count: int = 3,
    records_per_series: int = 1000,
    start: float = 0.0,
    step: float = 1.0,
    duplicate_fraction: float = 0.0,
    nan_fraction: float = 0.0,
    gaps_per_series: int = 0,
    max_gap: float = 0.0,
    seed: int = 0,
    shuffle: bool = True,
    huge_sentinel: bool = False,
) -> Dataset:
    """Generate a dataset that covers every input category.

    Timestamps on each series are ``start + k*step``; with
    ``duplicate_fraction > 0`` some slots repeat the previous timestamp, which
    produces duplicate-time runs in the upload.  Gaps are declared as
    ``[start_marker, end_marker)`` that may include an existing record, sit
    between records, or straddle a record boundary.
    """
    rng = random.Random(seed)
    times: List[float] = []
    values: List[float] = []
    sids: List[int] = []
    gaps: List[Gap] = []
    for sid in range(series_count):
        k = 0
        while k < records_per_series:
            t = start + k * step + sid * 0.25  # slight per-series offset
            value = float((sid + 1) * 1000 + k)
            if rng.random() < nan_fraction:
                value = float("nan")
            times.append(t)
            values.append(value)
            sids.append(sid)
            if k > 0 and rng.random() < duplicate_fraction:
                # One to three repeats of the same timestamp, distinct values.
                for rep in range(rng.randint(1, 3)):
                    times.append(t)
                    values.append(value + 0.5 * (rep + 1))
                    sids.append(sid)
            k += 1
        if gaps_per_series:
            span = records_per_series * step
            for g in range(gaps_per_series):
                gap_start = start + span * (g + 1) / (gaps_per_series + 1)
                # Vary the boundary style: 0.5 = between records, -0.5/0.5
                # straddles a record, 0.0 includes the record itself.
                gap_start += rng.choice((-0.5, 0.0, 0.5)) * step
                gap_end = gap_start + rng.choice((0.5, 1.5, 4.0)) * step
                gaps.append(Gap(sid, gap_start, gap_end))
    if shuffle:
        order = list(range(len(times)))
        rng.shuffle(order)
        times = [times[i] for i in order]
        values = [values[i] for i in order]
        sids = [sids[i] for i in order]
    if huge_sentinel:
        # A far-away sentinel record that must never be selected for queries
        # inside the main range.
        times.append(1e18)
        values.append(123456.0)
        sids.append(0)
    return Dataset(times, values, sids, gaps, max_gap)


def build_large_dataset(records: int = 1_000_000, series_count: int = 8,
                        seed: int = 7) -> Dataset:
    """A million-record dataset with duplicates, NaNs and discontinuities."""
    per_series = records // series_count
    return build_dataset(
        series_count=series_count,
        records_per_series=per_series,
        step=0.5,
        duplicate_fraction=0.02,
        nan_fraction=0.002,
        gaps_per_series=3,
        max_gap=50.0,
        seed=seed,
        huge_sentinel=True,
    )


def build_queries(dataset: Dataset, count: int, seed: int = 1,
                  include_edges: bool = True, unique: bool = False,
                  ) -> Tuple[array, array]:
    """Mixed queries: exact times, middles, duplicates, gaps and endpoints."""
    rng = random.Random(seed)
    times: List[float] = []
    sids: List[int] = []
    unique_times: List[float] = []
    n_series = int(max(dataset.series)) + 1 if len(dataset) else 0
    span = (max(dataset.timestamps) if len(dataset) else 0.0)
    series_times = {}
    for sid in range(n_series):
        series_times[sid] = sorted(
            dataset.timestamps[i]
            for i in range(len(dataset))
            if dataset.series[i] == sid and dataset.timestamps[i] < 1e17
        )
    for _ in range(count):
        if n_series == 0:
            times.append(float("nan"))
            sids.append(0)
            continue
        sid = rng.randrange(n_series)
        stamps = series_times[sid]
        category = rng.random()
        if not stamps:
            times.append(span * rng.random())
            sids.append(sid)
            continue
        if category < 0.25:
            times.append(rng.choice(stamps))           # exact hit
        elif category < 0.60:
            k = rng.randrange(len(stamps))
            if k + 1 < len(stamps):
                lo, hi = stamps[k], stamps[k + 1]
                times.append(lo + (hi - lo) * rng.random())  # between
            else:
                times.append(stamps[k])
        elif category < 0.70:
            k = rng.choice([0, len(stamps) - 1])
            eps = rng.choice((-1e-9, 0.0, 1e-9))
            times.append(stamps[k] + eps)              # near endpoints
        elif category < 0.78:
            times.append(stamps[0] - 100.0)             # before start
        elif category < 0.86:
            times.append(stamps[-1] + 100.0)            # after end
        elif category < 0.92:
            times.append(stamps[rng.randrange(len(stamps))] + 0.25)
        elif category < 0.96:
            times.append(float("nan"))
        elif category < 0.98:
            times.append(float("inf"))
        else:
            times.append(float("-inf"))
        sids.append(sid)
    if include_edges:
        times.extend([float("nan"), float("inf"), float("-inf")])
        sids.extend([0, 0, 0])
    if unique:
        # "Mixed queries" must have distinct times (NaN compares unequal).
        seen = {}
        kept_times: List[float] = []
        kept_sids: List[int] = []
        for q, sid in zip(times, sids):
            if q == q and (sid, q) in seen:
                continue
            seen[(sid, q)] = True
            kept_times.append(q)
            kept_sids.append(sid)
        times, sids = kept_times, kept_sids
    return _doubles(times), _ints(sids)

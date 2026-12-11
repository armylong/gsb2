"""Dense-grid counterpart of the event-time estimator.

Used as an independent cross-check: the same data quantised onto integer
ticks can be counted with ``bincount``/``cumsum`` instead of event-time
``searchsorted``.  The two implementations must agree exactly.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass
class GridCounts:
    at_risk: np.ndarray            # (T,) y(t)
    failures: dict[int, np.ndarray]  # cause -> (T,) d_cause(t)
    censored: np.ndarray           # (T,)
    transferred: np.ndarray        # (T,)
    times: np.ndarray              # (T,) tick labels


def count_grid(
    times: np.ndarray,
    entry: np.ndarray,
    exit_: np.ndarray,
    kind: np.ndarray,
    cause: np.ndarray,
) -> GridCounts:
    """Count risk sets on a grid.  ``entry``/``exit_`` must index ``times``.

    Semantics match the event-time estimator: a unit is at risk at tick ``t``
    iff ``entry <= t <= exit``.
    """
    T = int(times.size)
    starts = np.zeros(T + 1, dtype=np.int64)
    np.add.at(starts, entry, 1)              # arrive at entry
    np.add.at(starts, np.minimum(exit_ + 1, T), -1)  # leave after exit
    at_risk = np.cumsum(starts[:T])

    codes = sorted({int(k) for k in np.unique(cause) if k >= 0})
    failures = {k: np.zeros(T, dtype=np.int64) for k in codes}
    is_failure = kind == 2
    for k in codes:
        np.add.at(failures[k], exit_[is_failure & (cause == k)], 1)
    censored = np.zeros(T, dtype=np.int64)
    np.add.at(censored, exit_[kind == 0], 1)
    transferred = np.zeros(T, dtype=np.int64)
    np.add.at(transferred, exit_[kind == 1], 1)
    return GridCounts(at_risk, failures, censored, transferred, times)


def estimate_grid(counts: GridCounts) -> tuple[np.ndarray, dict[int, np.ndarray]]:
    y = counts.at_risk.astype(np.float64)
    total = np.zeros_like(y)
    for values in counts.failures.values():
        total += values
    with np.errstate(divide="ignore", invalid="ignore"):
        hazard = np.where(y > 0, total / y, 0.0)
        survival = np.cumprod(1.0 - hazard)
        previous = np.concatenate(([1.0], survival[:-1]))
        cif = {
            k: np.cumsum(np.where(y > 0, previous * (v / y), 0.0))
            for k, v in counts.failures.items()
        }
    return survival, cif

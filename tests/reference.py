"""Independent, deliberately slow reference implementation used by the tests.

It collects each window cell by cell, removes missing readings, sorts the
remainder and reads the quantile with numpy.  It is the yardstick both for
correctness and for the speed-up measurements.
"""

from __future__ import annotations

import numpy as np


def reference_stats(
    values,
    points,
    half_sizes,
    quantiles,
    mask=None,
    missing_values=None,
    method="linear",
):
    values = np.asarray(values)
    points = np.asarray(points)
    quantiles = np.asarray(quantiles, dtype=np.float64)
    n = points.shape[0]
    nq = quantiles.shape[0]

    half_sizes = np.asarray(half_sizes)
    if half_sizes.ndim == 0:
        half_sizes = np.full((n, 2), int(half_sizes))
    elif half_sizes.ndim == 1:
        half_sizes = np.tile(half_sizes.astype(np.int64), (n, 1))

    rows, cols = values.shape
    count = np.zeros(n, dtype=np.int64)
    vmin = np.zeros(n, dtype=np.int64)
    vmax = np.zeros(n, dtype=np.int64)
    qout = np.full((n, nq), np.nan, dtype=np.float64)

    missing = np.zeros((rows, cols), dtype=bool)
    if mask is not None:
        missing |= np.asarray(mask, dtype=bool)[:rows, :cols]
    if missing_values is not None:
        mvs = missing_values if np.ndim(missing_values) else [missing_values]
        for mv in mvs:
            missing |= values == mv

    for i in range(n):
        pr, pc = int(points[i, 0]), int(points[i, 1])
        hr, hc = int(half_sizes[i, 0]), int(half_sizes[i, 1])
        r0 = max(0, pr - hr)
        r1 = min(rows, pr + hr + 1)
        c0 = max(0, pc - hc)
        c1 = min(cols, pc + hc + 1)
        if r0 >= r1 or c0 >= c1:
            continue
        block = values[r0:r1, c0:c1]
        bad = missing[r0:r1, c0:c1]
        vals = block[~bad].astype(np.int64).ravel()
        count[i] = vals.size
        if vals.size:
            vmin[i] = vals.min()
            vmax[i] = vals.max()
            qout[i, :] = np.quantile(vals, quantiles, method=method)
    return {
        "count": count,
        "min": vmin,
        "max": vmax,
        "quantiles": qout,
        "empty": count == 0,
    }

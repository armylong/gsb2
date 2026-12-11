# windowstats

A small C++ helper with a Python interface for computing **local count,
extremes and quantiles** over a two-dimensional board of signed readings, for
millions of overlapping windows at once.

It is aimed at measurement rigs where a probe scans a whole plate, readings
are reported as 16-bit signed values (with holes where the scan was masked),
and every change of the acceptance criteria requires re-evaluating hundreds of
thousands of neighbouring windows.  Instead of gathering and sorting each
window in Python, the whole batch is handed to C++ once; the Python layer only
validates arguments, allocates result arrays and wraps them.

## Install

The package builds its extension on first import using the system C++ compiler
(no pybind11 needed; it targets the CPython C API directly).

```
python -m pip install .        # or just put the repository on sys.path
```

If you skip the build step, `import windowstats` compiles `src/windowstats.cpp`
into `windowstats/` on first use and caches the result.  Set `CXX` to choose a
compiler.

## Quick start

```python
import numpy as np
from windowstats import window_stats

board = np.random.default_rng(0).integers(-32768, 32767, size=(4000, 6000),
                                         dtype=np.int16)
missing = board == -32768                    # e.g. masked / no reading
points = np.column_stack([np.arange(1000) % 4000, np.arange(1000) % 6000])
half = np.full((len(points), 2), 4)          # 9x9 windows

result = window_stats(board, points=points, half_sizes=half,
                      quantiles=[0.05, 0.5, 0.95],
                      mask=missing)

result.count        # (n,) int64   valid readings per window
result.min, result.max
result.quantiles    # (n, 3) float64
result.empty        # (n,) bool    window had no valid reading at all
result[0]           # {'row':.., 'col':.., 'count':.., 'min':.., ...}
```

## What is supported

* **Missing readings** — a boolean `mask` (`True` = missing) and/or one or more
  sentinel values via `missing_values=` (e.g. `-32768`).  Missing readings are
  never counted and never affect the extremes or quantiles.  Repeated values
  are counted once per cell, as they should be.
* **Window shapes** — `half_sizes=(hr, hc)` gives the inclusive rectangle
  `[r-hr, r+hr] x [c-hc, c+hc]`; `sizes=(h, w)` gives a centred full-size
  window; `bounds=(r0, r1, c0, c1)` gives an explicit half-open rectangle.
  Windows are clipped to the board; a window wholly outside the board or
  wholly inside a masked region is reported as empty.
* **Extremes of the 16-bit range** — `-32768` and `32767` are ordinary readings
  unless you list them in `missing_values`.  A window whose readings are all
  zero has `count > 0`, `empty == False`; an empty window has `count == 0`,
  `empty == True`, `min == max == 0` and `nan` quantiles, so the two are always
  distinguishable.
* **Mixed batches** — one call may mix window sizes (`half_sizes` of shape
  `(n, 2)`), and quantile selections per point (`quantiles_per_point`), with a
  shared global `quantiles` list.  A single-point call returns exactly the same
  row as the corresponding entry of a large batch.
* **Quantile methods** — all of numpy's: `inverted_cdf`,
  `averaged_inverted_cdf`, `closest_observation`, `interpolated_inverted_cdf`,
  `hazen`, `weibull`, `linear` (default), `median_unbiased`,
  `normal_unbiased`, `lower`, `higher`, `midpoint`, `nearest`.  Results match
  `numpy.quantile` to the last bit, including int64 values beyond 2**53.
* **dtypes** — int8/16/32/64, uint8/16/32 and bool.  The board is passed in
  full; repeated batches over the same base board need no file on disk.
* **Empty and repeated calls** — a zero-length batch returns zero-length
  arrays; the core keeps no global state, so repeated or concurrent calls are
  safe.

## Memory and speed

The core allocates per-thread scratch only, not per window:

* small windows (≤ 65 536 cells) are gathered into a per-thread buffer whose
  size is capped at 512 KiB;
* large 8/16-bit windows use a 65 536-bin histogram (256 KiB per thread);
* large 32/64-bit windows use a narrowing selector that also uses 256 KiB of
  counters plus the same gather buffer.

So the extra memory beyond the caller's board and the returned result arrays is
a few megabytes, independent of the window count.  The benchmark
(`benchmarks/bench_overlap.py`) runs 60 000 000 cells / 5 000 000 heavily
overlapping queries and reports both the wall time and the resident-memory
delta; see the repository history for the recorded numbers.

## Running the tests

```
python -m pytest tests            # if pytest is installed
python tests/run_tests.py         # otherwise
```

`benchmarks/bench_overlap.py --small` runs a quick sanity benchmark;
`benchmarks/bench_overlap.py` runs the full 60M / 5M case.

## Layout

```
windowstats/
  api.py             Python wrapper, argument validation, result object
  _build.py          on-demand compilation of the C++ core
  src/windowstats.cpp  the C++ core (CPython C API, releases the GIL)
tests/
  reference.py       slow, independent reference implementation
  test_windowstats.py
benchmarks/bench_overlap.py
```

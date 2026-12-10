#!/usr/bin/env python3
"""Generate the figures quoted in README.md from the sample stream.

Run this from anywhere: ``python3 examples/generate_sample_stats.py``.  The
numbers are deterministic (a fixed-seed standard-library RNG), so the README
stays reproducible.
"""

from __future__ import annotations

import json
import math
import os
import random
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from hstats import QuantileSketch, Stats, WeightedStats  # noqa: E402


def naive_variance(values):
    n = len(values)
    total = sum(values)
    squares = sum(value * value for value in values)
    return squares / n - (total / n) ** 2


def main():
    random.seed(20240517)
    count = 200_000
    base = 1e15
    values = [base + random.random() * 10.0 for _ in range(count)]

    stats = Stats()
    started = time.perf_counter()
    for value in values:
        stats.add(value)
    elapsed = time.perf_counter() - started

    print(json.dumps(
        {
            "count": count,
            "strict_time_s": round(elapsed, 3),
            "mean": stats.mean(),
            "variance_exact_float": float(stats.variance_exact()),
            "variance_rounded_once": stats.variance(),
            "naive_sum_of_squares_variance": naive_variance(values),
            "stddev": stats.stddev(),
        },
        indent=2,
    ))

    # A shift the values absorb exactly leaves the variance bit-for-bit.
    shifted = Stats()
    for value in values:
        shifted.add(value - base)
    print("bit-exact shift invariance:", shifted.variance() == stats.variance())

    # Scaling is exact when the product is exact (here: a power of two).
    scaled = Stats()
    factor = 2.0 ** -500
    for value in values:
        scaled.add(value * factor)
    print("bit-exact scale invariance:", scaled.stddev() / factor == stats.stddev())


if __name__ == "__main__":
    main()

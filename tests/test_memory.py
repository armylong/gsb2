"""Large-input checks: memory bound and streaming behaviour.

Run via ``pytest -m memory``.  The million-unit case allocates compact staging
arrays + per-batch sorted copies; peak extra memory must stay under 160 MB.
"""

from __future__ import annotations

import gc
import resource
import sys
import tracemalloc

import numpy as np
import pytest

from fanlife import Record, analyze

pytestmark = pytest.mark.memory


def _records(n: int, batches: int = 4, seed: int = 0):
    rng = np.random.default_rng(seed)
    entry = rng.integers(0, 400, size=n)
    life = rng.integers(0, 900, size=n)
    exit_ = entry + life
    outcome = rng.choice(np.array(["failure", "censored", "transfer"], dtype=object),
                         size=n, p=[0.35, 0.5, 0.15])
    cause = rng.choice(np.array(["bearing", "motor", "electrical", "seal"], dtype=object),
                       size=n)
    batch = rng.integers(0, batches, size=n)
    for i in range(n):
        is_failure = outcome[i] == "failure"
        yield Record(
            unit_id=str(i),
            batch=f"b{batch[i]}",
            entry=int(entry[i]),
            exit=int(exit_[i]),
            outcome=str(outcome[i]),
            cause=str(cause[i]) if is_failure else None,
        )


def _peak_mb() -> float:
    raw = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    # Linux reports KiB, macOS reports bytes.
    return raw / (1024.0 * 1024.0) if sys.platform == "darwin" else raw / 1024.0


def test_million_units_extra_memory_under_160mb():
    # Warm any one-off imports so the measurement covers the analysis itself.
    analyze(_records(1000))
    gc.collect()
    before = _peak_mb()
    tracemalloc.start()
    tracemalloc.reset_peak()
    start_traced = tracemalloc.get_traced_memory()[0]

    result = analyze(_records(1_000_000))

    current, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    after = _peak_mb()

    assert result.n_units == 1_000_000
    assert len(result.batches) == 4
    # Trace-based extra allocation (best signal, excludes numpy's small caches).
    assert (peak - start_traced) / 1024 / 1024 < 160
    # RSS-based, allowing for the generator and interpreter churn.
    assert after - before < 160

    # streaming series does not accumulate rows
    for batch in result.batches.values():
        count = sum(1 for _ in batch.series("events"))
        assert count == batch.event_times.size


@pytest.mark.parametrize("causes,batches", [(2, 1), (10, 1), (10, 8), (20, 4)])
def test_many_causes_and_batches_stay_under_the_budget(causes, batches):
    analyze(_records(1000))
    gc.collect()
    tracemalloc.start()
    tracemalloc.reset_peak()
    base = tracemalloc.get_traced_memory()[0]
    result = analyze(_mixed_causes(1_000_000, causes, batches))
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    assert result.n_units == 1_000_000
    assert (peak - base) / 1024 / 1024 < 160


def _mixed_causes(n, causes, batches):
    rng = np.random.default_rng(2)
    entry = rng.integers(0, 400, size=n)
    exit_ = entry + rng.integers(0, 1000, size=n)
    outcome = rng.choice(np.array(["failure", "censored"], dtype=object),
                         size=n, p=[0.9, 0.1])
    cause = rng.choice(np.array([f"c{i}" for i in range(causes)], dtype=object), size=n)
    batch = rng.integers(0, batches, size=n)
    for i in range(n):
        yield Record(str(i), f"b{batch[i]}", int(entry[i]), int(exit_[i]),
                     str(outcome[i]),
                     str(cause[i]) if outcome[i] == "failure" else None)


def test_streaming_series_is_bounded():
    gc.collect()
    tracemalloc.start()
    tracemalloc.reset_peak()
    base = tracemalloc.get_traced_memory()[0]
    result = analyze(_records(250_000))
    consumed = 0
    for batch in result.batches.values():
        for _row in batch.series("all"):
            consumed += 1
    current, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    assert consumed > 0
    assert (peak - base) / 1024 / 1024 < 160

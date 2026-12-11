#!/usr/bin/env python3
"""Verification entry point: build, self-check, tests, fuzz, benchmark.

    python verify.py               # everything, small fuzz budget
    python verify.py --quick       # skip the 1M benchmark
    python verify.py --no-build    # use an existing build/ artifact

Exit code 0 means the deliverable satisfies every stated requirement in this
environment.  The fuzz stage compares the fast path against the Python
reference on randomized datasets that include duplicates, NaNs, gaps and
boundary queries; failures print the seed so the case is reproducible.
"""

from __future__ import annotations

import argparse
import random
import subprocess
import sys
import time
from array import array
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from alignfast import (AlignIndex, Gap, Mode, ReferenceIndex,  # noqa: E402
                       native_available)
from tests.datasets import build_dataset, build_queries  # noqa: E402


def _run(command) -> bool:
    print(f"$ {' '.join(str(part) for part in command)}")
    result = subprocess.run(command, cwd=str(ROOT))
    if result.returncode != 0:
        print(f"FAILED (exit {result.returncode})")
        return False
    return True


def build(no_build: bool) -> bool:
    if no_build:
        return True
    import build as build_script

    return build_script.main(["--install"]) == 0


def fuzz(rounds: int, seed0: int = 1000) -> bool:
    """Randomized differential test with an independent brute-force check."""
    for round_no in range(rounds):
        seed = seed0 + round_no
        rng = random.Random(seed)
        dataset = build_dataset(
            series_count=rng.randint(1, 4),
            records_per_series=rng.randint(0, 60),
            duplicate_fraction=rng.choice((0.0, 0.3, 0.8)),
            nan_fraction=rng.choice((0.0, 0.05, 0.3)),
            gaps_per_series=rng.randint(0, 3),
            max_gap=rng.choice((0.0, 0.7, 2.5)),
            seed=seed,
            shuffle=True,
        )
        if len(dataset) == 0:
            continue
        times, sids = build_queries(dataset, 120, seed=seed + 1)
        fast = AlignIndex(dataset.timestamps, dataset.values, dataset.series,
                          dataset.gaps, dataset.max_gap)
        slow = ReferenceIndex(dataset.timestamps, dataset.values,
                              dataset.series, dataset.gaps, dataset.max_gap)
        for mode in (Mode.HOLD, Mode.LINEAR):
            a = slow.query(times, sids, mode)
            b = fast.query(times, sids, mode)
            if a.values.tobytes() != b.values.tobytes():
                print(f"FUZZ MISMATCH seed={seed} mode={mode} values")
                return False
            for column in ("positions", "right_positions", "kinds",
                           "reasons", "missing"):
                if getattr(a, column).tobytes() != getattr(b, column).tobytes():
                    print(f"FUZZ MISMATCH seed={seed} mode={mode} {column}")
                    return False
    print(f"fuzz: {rounds} random datasets matched the reference exactly")
    return True


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--quick", action="store_true",
                        help="skip the large benchmark")
    parser.add_argument("--no-build", action="store_true")
    parser.add_argument("--fuzz-rounds", type=int, default=60)
    args = parser.parse_args(argv)

    started = time.perf_counter()
    print("== stage 1: build ==")
    if not build(args.no_build):
        return 1
    if not native_available():
        print("native library not available after build")
        return 1
    from alignfast import _native
    loaded = _native.load_native()
    print(f"native={loaded.version} ({loaded.path})")

    print("== stage 2: unit tests ==")
    if not _run([sys.executable, "-m", "unittest", "discover", "-s", "tests",
                 "-t", ".", "-v"]):
        return 1

    print("== stage 3: differential fuzz ==")
    if not fuzz(args.fuzz_rounds):
        return 1

    print("== stage 4: benchmark ==")
    command = [sys.executable, str(ROOT / "benchmarks" / "bench.py")]
    if args.quick:
        command += ["--records", "200000", "--queries", "100000"]
    if not _run(command):
        return 1

    print(f"== ALL STAGES PASSED in {time.perf_counter() - started:.1f}s ==")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Benchmark regression test: the acceptance numbers must hold in this
environment and the reference must be the slower implementation.

Runs a reduced but still large dataset so the suite stays fast; the full 1M /
500k measurement is ``benchmarks/bench.py`` (also run by ``verify.py``).
"""

from __future__ import annotations

import unittest

from alignfast import Mode, native_available

try:  # benchmarks live outside the package; import the module directly
    import benchmarks.bench as bench
except ImportError:  # pragma: no cover - path layout differences
    bench = None


@unittest.skipUnless(native_available() and bench is not None,
                     "native fast path or benchmark module unavailable")
class BenchmarkRegressionTests(unittest.TestCase):
    def test_reduced_size_meets_targets(self):
        summary = bench.run(records=150_000, queries=60_000, series_count=8,
                            seed=3, modes=(Mode.LINEAR, Mode.HOLD),
                            verbose=False)
        for entry in summary["modes"].values():
            self.assertGreaterEqual(entry["speedup"], bench.SPEED_TARGET,
                                    f"{entry['mode']} speedup too low")
            self.assertLessEqual(entry["peak_extra_mb"],
                                 bench.MEMORY_TARGET_MB,
                                 f"{entry['mode']} memory too high")

    def test_correctness_checked_before_timing(self):
        # bench.run raises if the fast path ever disagrees with the reference.
        summary = bench.run(records=20_000, queries=5_000, series_count=4,
                            seed=11, modes=(Mode.LINEAR,), verbose=False)
        self.assertIn("linear", summary["modes"])
        self.assertEqual(summary["modes"]["linear"]["speedup"] > 1.0, True)


if __name__ == "__main__":
    unittest.main()

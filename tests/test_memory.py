"""Requirement 5: the component's own resident extra memory stays under the
160 MB budget, including across sharded calls whose granularity changes."""
import unittest

import numpy as np

from scalefast import (
    analyze_batch,
    analyze_position_sharded,
    engine,
    generate_workload,
)

LIMIT_BYTES = 160 * 1024 * 1024


class TestMemoryBudget(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # 2 M readings is enough to exercise multi-MB buffers and many ties
        # paths while keeping the unit suite fast; the 50 M probe lives in
        # bench/memory_probe.py and bench/benchmark.py.
        cls.wl = generate_workload(n=2_000_000, seed=71134)

    def test_monolithic_tracked_extra_under_160mb(self):
        eng = engine()
        eng.tracked_reset()
        rep = analyze_batch(
            self.wl.raw, self.wl.valid, self.wl.rounds[0],
            self.wl.spans, threads=1, eng=eng)
        peak = eng.tracked_peak_bytes()
        self.assertGreater(peak, 0)
        self.assertLess(peak, LIMIT_BYTES,
                        msg=f"native tracked peak {peak / 1e6:.1f} MB >= 160 MB")
        # Results are real and every OK group reports at least one tie.
        self.assertEqual(len(rep.segments), len(self.wl.rounds[0]))
        total_ties = 0
        for s in rep.segments:
            for r in s.spans:
                if r.status == "ok":
                    self.assertGreaterEqual(r.tie_count, 1)
                    total_ties += r.tie_count
        self.assertGreater(total_ties, 0)

    def test_sharded_calls_do_not_accumulate_and_stay_bounded(self):
        eng = engine()
        for chunk in (50_000, 250_000, 1_000_000):
            eng.tracked_reset()
            rep = analyze_position_sharded(
                self.wl.raw, self.wl.valid, self.wl.rounds[0],
                self.wl.spans, chunk_size=chunk, threads=1, eng=eng)
            peak = eng.tracked_peak_bytes()
            self.assertLess(peak, LIMIT_BYTES,
                            msg=f"chunk={chunk} peak {peak / 1e6:.1f} MB")
            self.assertEqual(len(rep.segments), 8)

    def test_process_rss_within_reasonable_budget_on_2m(self):
        import resource
        analyze_batch(self.wl.raw, self.wl.valid, self.wl.rounds[0],
                     self.wl.spans, threads=1)
        rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        # macOS reports ru_maxrss in bytes; Linux in KiB. Normalize.
        if __import__("sys").platform == "darwin":
            rss_bytes = rss
        else:
            rss_bytes = rss * 1024
        # Interpreter + NumPy + the 2 M input arrays (~10 MB) are caller/host
        # baseline; the hard component budget is the tracked counter above.
        self.assertLess(rss_bytes, 2 * 1024 ** 3)


if __name__ == "__main__":
    unittest.main(verbosity=2)

"""The 2-million-reading recompute, memory budget, and unit-span control.

This is the executable form of requirement 5.  The self-check itself is
run at the full size; the unit tests run it at a size that keeps CI fast
but exercises every path (single stream, merged shards, cross-unit
control, peak-memory measurement).
"""

import json
import os
import subprocess
import sys
import unittest

from inspection_review.selfcheck import (
    MEMORY_BUDGET_MB,
    SCALE_SPAN,
    build_sharded,
    build_stream,
    fixed_readings,
)


class TestFixedInput(unittest.TestCase):
    def test_stream_is_deterministic(self):
        a = [v for _, v in fixed_readings(1000)]
        b = [v for _, v in fixed_readings(1000)]
        self.assertEqual(a, b)

    def test_stream_has_exact_count(self):
        self.assertEqual(len(list(fixed_readings(1000))), 1000)
        self.assertEqual(len(list(fixed_readings(20001))), 20001)

    def test_stations_are_all_present(self):
        stations = {s for s, _ in fixed_readings(1000)}
        self.assertEqual(stations, {"A", "B", "C", "D"})

    def test_unit_span_exceeds_a_million(self):
        self.assertGreaterEqual(SCALE_SPAN, 1e6)


class TestReproducibility(unittest.TestCase):
    """At a reduced size, verify the three consistency properties."""

    def setUp(self):
        self.n = 50000
        self.whole = build_stream(self.n).finalize()
        self.merged = build_sharded(self.n).finalize()
        self.high = build_stream(
            self.n, input_unit="nV", display_unit="V"
        ).finalize()

    def _canon(self, review):
        d = review.to_dict()
        d.pop("unit", None)
        d.pop("canonical_unit", None)
        return d

    def test_split_merge_same_verdicts_and_numbers(self):
        a, b = self._canon(self.whole), self._canon(self.merged)
        self.assertEqual(
            [s["verdict"] for s in a["stations"]],
            [s["verdict"] for s in b["stations"]],
        )
        self.assertEqual(a["global"]["verdict"], b["global"]["verdict"])
        self.assertEqual(a["global"]["n"], b["global"]["n"])
        for x, y in zip(a["stations"], b["stations"]):
            self.assertAlmostEqual(x["mean"], y["mean"], places=9)
            self.assertAlmostEqual(x["deviation"], y["deviation"], places=9)
            self.assertAlmostEqual(x["interval"]["low"],
                                   y["interval"]["low"], places=9)

    def test_unit_span_does_not_change_conclusions(self):
        a, b = self._canon(self.whole), self._canon(self.high)
        self.assertEqual(
            [s["verdict"] for s in a["stations"]],
            [s["verdict"] for s in b["stations"]],
        )
        self.assertEqual(a["global"]["verdict"], b["global"]["verdict"])
        for x, y in zip(a["stations"], b["stations"]):
            self.assertAlmostEqual(x["deviation"], y["deviation"], places=9)
        self.assertEqual(a["global"]["n"], b["global"]["n"])


class TestSelfCheckCli(unittest.TestCase):
    def test_full_selfcheck_contract_at_ci_size(self):
        env = dict(os.environ)
        repo = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        env["PYTHONPATH"] = repo + os.pathsep + env.get("PYTHONPATH", "")
        result = subprocess.run(
            [sys.executable, "-m", "inspection_review", "selfcheck",
             "--readings", "200000"],
            capture_output=True, text=True, env=env, cwd=repo, timeout=180,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        summary = json.loads(result.stdout)
        self.assertEqual(summary["readings"], 200000)
        self.assertEqual(summary["global"]["n"], 200000)
        self.assertLessEqual(summary["peak_extra_memory_mb"], MEMORY_BUDGET_MB)
        self.assertTrue(summary["checks"]["split_merge_consistent"])
        self.assertTrue(summary["checks"]["unit_control_consistent"])
        self.assertTrue(summary["checks"]["memory_within_budget"])
        self.assertEqual(summary["problems"], [])


if __name__ == "__main__":
    unittest.main()

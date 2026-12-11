"""Memory / alignment smoke tests at reduced scale.

The full 20M-point / 120 MiB gate is enforced by ``bench/memory_probe.py``
(run as a fresh subprocess by ``bench/benchmark.py`` and ``scripts/verify.sh``).
This module keeps an in-suite fast check that the probe's accounting and
chunk-alignment logic works and stays well under the budget at small scale.
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "bench"))

import memory_probe  # noqa: E402


class TestMemoryProbeSmoke(unittest.TestCase):
    def test_small_scale_probe_passes_and_aligns(self):
        rep = memory_probe.run_checks(
            n=200_000, p=5_000, rounds=2,
            chunk_sizes=(10_000,), sweep_chunk_moves=20_000,
            verbose=False)
        self.assertEqual(rep["verdict"], "PASS", rep)
        self.assertTrue(rep["chunk_alignment_ok"])
        self.assertTrue(rep["rss_memory_ok"])
        self.assertTrue(rep["highwater_memory_ok"])
        self.assertLess(rep["rss_extra_peak_mib"], memory_probe.LIMIT_MIB)
        # The small run still sweeps the complete edge-to-edge range.
        self.assertGreater(rep["full_sweep_rows"], 0)
        self.assertEqual(rep["tools"], 8)
        self.assertEqual(rep["widths"], [1, 17, 33, 49, 65, 81, 97, 129])


if __name__ == "__main__":
    unittest.main(verbosity=2)

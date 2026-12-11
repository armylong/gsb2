"""Requirement 3 and 4: parallel batches, reuse, and the slow oracle.

* Several query groups answer from the same dataset concurrently, and a warm
  index must agree with a freshly built (cold) one.
* The pure Python implementation must be usable on its own, without the
  compiled library, for every input category.
"""

from __future__ import annotations

import math
import os
import random
import subprocess
import sys
import threading
import unittest
from array import array
from pathlib import Path

import alignfast
from alignfast import AlignIndex, Gap, Mode, ReferenceIndex, reference_query
from alignfast.reference import ReferenceIndex as DirectReference

from .datasets import build_dataset, build_queries
from .helpers import assert_results_equal, check_invariants

ROOT = Path(__file__).resolve().parent.parent


class ParallelAndReuseTests(unittest.TestCase):
    def test_many_groups_same_dataset(self):
        dataset = build_dataset(series_count=4, records_per_series=300,
                                duplicate_fraction=0.3, nan_fraction=0.05,
                                gaps_per_series=2, max_gap=5.0, seed=9)
        shared = AlignIndex(dataset.timestamps, dataset.values,
                            dataset.series, dataset.gaps, dataset.max_gap)
        rng = random.Random(99)
        groups = []
        for group in range(6):
            times, sids = build_queries(dataset, 800, seed=rng.randrange(10**6))
            groups.append((times, sids))
        # Cold runs: each group gets its own fresh index.
        cold = [AlignIndex(dataset.timestamps, dataset.values,
                           dataset.series, dataset.gaps,
                           dataset.max_gap).query(times, sids, Mode.LINEAR)
                for times, sids in groups]
        # Warm runs: one shared index, concurrent threads, interleaved order.
        warm = [None] * len(groups)
        failures = []

        def worker(slot):
            try:
                times, sids = groups[slot]
                warm[slot] = shared.query(times, sids, Mode.LINEAR)
            except BaseException as error:  # pragma: no cover
                failures.append((slot, error))

        workers = [threading.Thread(target=worker, args=(slot,))
                   for slot in range(len(groups))]
        for worker_thread in workers:
            worker_thread.start()
        for worker_thread in workers:
            worker_thread.join()
        self.assertEqual(failures, [])
        for expected, actual in zip(cold, warm):
            assert_results_equal(self, expected, actual, "shared index")
            check_invariants(self, actual)

    def test_reuse_after_other_queries(self):
        dataset = build_dataset(series_count=2, records_per_series=100,
                                duplicate_fraction=0.2, seed=4)
        index = AlignIndex(dataset.timestamps, dataset.values,
                           dataset.series, dataset.gaps, dataset.max_gap)
        times, sids = build_queries(dataset, 300, seed=4)
        baseline = index.query(times, sids, Mode.HOLD)
        # Fire unrelated batches in between; the index state must not drift.
        for seed in range(5):
            other_times, other_sids = build_queries(dataset, 300, seed=100 + seed)
            index.query(other_times, other_sids, Mode.LINEAR)
        again = index.query(times, sids, Mode.HOLD)
        assert_results_equal(self, baseline, again, "reuse")

    def test_index_is_immutable_after_build(self):
        timestamps = array("d", [0.0, 1.0])
        values = array("d", [10.0, 20.0])
        series = array("q", [0, 0])
        index = AlignIndex(timestamps, values, series)
        timestamps[1] = 5.0
        values[1] = 99.0
        self.assertEqual(index.query_one(0.5, 0, Mode.LINEAR)[0], 15.0)


class ReferenceUsableAloneTests(unittest.TestCase):
    """The slow implementation must run with no native artifact involved."""

    def test_import_and_run_without_native(self):
        # Spawn a clean interpreter that cannot see the built library.
        code = r"""
import sys
sys.path.insert(0, %r)
import alignfast
from alignfast import AlignIndex, Mode, reference_query
from alignfast.reference import ReferenceIndex

# Hide the compiled artifact for this interpreter only.
import alignfast.core as core
core._NATIVE = None

index = AlignIndex([0.0, 10.0], [0.0, 100.0], [0, 0], reference=True)
assert not index.native
assert index.query_one(2.5, 0, Mode.LINEAR)[0] == 25.0
assert index.query_one(101.0, 0, Mode.LINEAR)[5] == 1

result = reference_query([0.0, 10.0], [0.0, 100.0], [0, 0],
                         [2.5, 7.5], [0, 0], mode='linear')
assert result.values.tolist() == [25.0, 75.0]
print('reference-ok')
""" % str(ROOT)
        environment = dict(os.environ)
        environment.pop("ALIGNFAST_LIB", None)
        completed = subprocess.run([sys.executable, "-c", code],
                                   capture_output=True, text=True,
                                   env=environment, cwd=str(ROOT))
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("reference-ok", completed.stdout)

    @unittest.skipUnless(alignfast.native_available(),
                         "native fast path not built")
    def test_forced_reference_matches_native_on_every_case(self):
        dataset = build_dataset(series_count=3, records_per_series=60,
                                duplicate_fraction=0.4, nan_fraction=0.1,
                                gaps_per_series=2, max_gap=3.0, seed=31)
        times, sids = build_queries(dataset, 500, seed=31)
        native = AlignIndex(dataset.timestamps, dataset.values,
                            dataset.series, dataset.gaps, dataset.max_gap)
        python = AlignIndex(dataset.timestamps, dataset.values,
                            dataset.series, dataset.gaps, dataset.max_gap,
                            reference=True)
        for mode in (Mode.HOLD, Mode.LINEAR):
            assert_results_equal(self, python.query(times, sids, mode),
                                 native.query(times, sids, mode), str(mode))

    def test_module_entry_point(self):
        # The reference can be driven from the command line without any build.
        completed = subprocess.run(
            [sys.executable, str(ROOT / "examples" / "align_cli.py"),
             "--reference-only", "--sample"],
            capture_output=True, text=True, cwd=str(ROOT),
            env={**os.environ, "PYTHONPATH": str(ROOT)})
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("missing", completed.stdout)


class ReferenceCorrectnessOnHandCasesTests(unittest.TestCase):
    """The oracle itself must be right, not merely consistent with the fast path."""

    def test_reference_hand_checked(self):
        index = DirectReference([0.0, 10.0, 10.0, 20.0],
                                [0.0, 10.0, 999.0, 100.0],
                                [0, 0, 0, 0], [Gap(0, 4.0, 6.0)])
        self.assertEqual(index.query_one(5.0, 0, Mode.HOLD),
                         (math.nan, -1, -1, 3, 3, 1))
        self.assertEqual(index.query_one(10.0, 0, Mode.LINEAR)[0], 999.0)
        self.assertEqual(index.query_one(10.0, 0, Mode.LINEAR)[1], 2)
        self.assertEqual(index.query_one(25.0, 0, Mode.LINEAR)[4], 2)
        self.assertEqual(index.query_one(15.0, 0, Mode.LINEAR)[0], 549.5)


if __name__ == "__main__":
    unittest.main()

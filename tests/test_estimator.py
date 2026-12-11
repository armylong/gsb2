import unittest
from rdreview.estimator import (
    DESCRIPTIVE,
    INSUFFICIENT,
    SUPPORTED,
    estimate_endpoint,
)
from rdreview.records import BatchTable


def add_batch(table, batch, a_severities, b_severities):
    for value in a_severities:
        taken = 1
        table.add_box(batch, "A", int(round(value * taken)), taken, 1)
    for value in b_severities:
        taken = 1
        table.add_box(batch, "B", int(round(value * taken)), taken, 1)


class EstimatorTest(unittest.TestCase):
    def test_batch_is_replicate(self):
        table = BatchTable()
        add_batch(table, "B1", [1, 0, 0], [0, 0, 0])
        add_batch(table, "B2", [0, 1, 0], [0, 0, 0])
        add_batch(table, "B3", [0, 0, 1], [0, 0, 0])
        add_batch(table, "B4", [1, 1, 0], [0, 0, 1])
        result = estimate_endpoint(table, "severity")
        self.assertEqual(result.status, SUPPORTED)
        self.assertEqual(result.k_paired_batches, 4)
        self.assertEqual(result.df, 3)
        self.assertAlmostEqual(result.estimate, 1.0 / 3.0, places=9)
        self.assertLess(result.ci_low, result.estimate)
        self.assertGreater(result.ci_high, result.estimate)

    def test_repeats_do_not_shrink_interval(self):
        """Repeating the same faces must not tighten the interval."""
        from rdreview.records import RawRecord, aggregate

        plan = [
            ("B1", [1, 0], [0, 0]),
            ("B2", [0, 1], [0, 0]),
            ("B3", [1, 0], [0, 1]),
            ("B4", [0, 0], [0, 0]),
        ]
        raw = []
        for batch, a, b in plan:
            for index, value in enumerate(a):
                raw.append(RawRecord(batch, f"A{index}", "F1", "A", bool(value)))
                if value:
                    raw.extend(
                        RawRecord(batch, f"A{index}", "F1", "A", bool(value))
                        for _ in range(3)
                    )
            for index, value in enumerate(b):
                raw.append(RawRecord(batch, f"B{index}", "F1", "B", bool(value)))
        folded, _ = aggregate(raw)
        reference = BatchTable()
        for batch, a, b in plan:
            for value in a:
                reference.add_box(batch, "A", int(value), 1, 1)
            for value in b:
                reference.add_box(batch, "B", int(value), 1, 1)
        folded_result = estimate_endpoint(folded, "severity")
        reference_result = estimate_endpoint(reference, "severity")
        self.assertAlmostEqual(folded_result.estimate, reference_result.estimate, places=12)
        self.assertAlmostEqual(folded_result.ci_low, reference_result.ci_low, places=12)
        self.assertAlmostEqual(folded_result.ci_high, reference_result.ci_high, places=12)

    def test_single_arm_batches_excluded(self):
        table = BatchTable()
        add_batch(table, "B1", [1, 0], [0, 0])
        add_batch(table, "B2", [0, 1], [0, 1])
        add_batch(table, "B3", [1, 1, 0], [])
        result = estimate_endpoint(table, "severity")
        self.assertEqual(result.k_paired_batches, 2)
        self.assertIn("B3", result.excluded_batches)
        self.assertTrue(any("单臂" in w for w in result.warnings))
        # descriptive arm mean still uses B3's boxes
        # box-weighted arm mean: B1 has 2 A-boxes, B2 has 2, B3 has 3
        self.assertAlmostEqual(result.arm_rates["A"], (1 + 1 + 2) / 7, places=9)

    def test_one_batch_is_descriptive_only(self):
        table = BatchTable()
        add_batch(table, "B1", [1, 0, 0], [0, 0, 0])
        result = estimate_endpoint(table, "severity")
        self.assertEqual(result.status, DESCRIPTIVE)
        self.assertEqual(result.k_paired_batches, 1)
        self.assertIsNotNone(result.ci_low)

    def test_no_paired_batches_is_insufficient(self):
        table = BatchTable()
        add_batch(table, "B1", [1, 0], [])
        add_batch(table, "B2", [], [1, 1])
        result = estimate_endpoint(table, "severity")
        self.assertEqual(result.status, INSUFFICIENT)
        self.assertIsNone(result.estimate)

    def test_degenerate_guard(self):
        table = BatchTable()
        # identical contrasts across batches: plain t would give zero width
        add_batch(table, "B1", [1, 0], [0, 0])
        add_batch(table, "B2", [1, 0], [0, 0])
        result = estimate_endpoint(table, "severity")
        self.assertTrue(result.degenerate_guard_used)
        self.assertGreater(result.ci_high - result.ci_low, 0.0)

    def test_outlier_batch_is_reported_not_hidden(self):
        table = BatchTable()
        add_batch(table, "B1", [0, 0, 0], [0, 0, 0])
        add_batch(table, "B2", [0, 0, 1], [0, 0, 0])
        add_batch(table, "B3", [0, 0, 0], [0, 1, 0])
        add_batch(table, "B4", [0, 0, 0], [0, 0, 0])
        add_batch(table, "B5", [0, 0, 0], [0, 0, 0])
        add_batch(table, "B6", [0, 0, 0], [0, 1, 1])
        add_batch(table, "B7", [1, 1, 1], [0, 0, 0])  # extreme batch
        result = estimate_endpoint(table, "severity")
        # The extreme batch ranks first by influence even when the conservative
        # default screen does not flag it: its effect is on display.
        self.assertEqual(result.influence[0].batch, "B7")
        shift = result.influence[0].shift_if_removed
        self.assertGreater(abs(shift), 0.1)
        row = next(item for item in result.influence if item.batch == "B7")
        self.assertAlmostEqual(row.shift_if_removed, result.estimate - row.leave_one_out_estimate)
        self.assertGreater(row.studentized_residual, 2.0)
        # influence rows are ordered by how much they move the estimate
        shifts = [abs(item.shift_if_removed) for item in result.influence]
        self.assertEqual(shifts, sorted(shifts, reverse=True))

    def test_screen_flags_an_extreme_batch(self):
        table = BatchTable()
        for index in range(8):
            add_batch(table, f"N{index}", [0, 0, 0, 0], [0, 0, 0, 0])
        add_batch(table, "OUT", [1, 1, 1, 1], [0, 0, 0, 0])
        # explicit screen threshold so the test does not depend on k-dependent
        # defaults; the default remains more conservative.
        result = estimate_endpoint(table, "severity", outlier_z=2.5)
        self.assertIn("OUT", result.excluded_batches)
        self.assertIsNotNone(result.sensitivity_estimate)
        self.assertGreater(abs(result.sensitivity_estimate - result.estimate), 0.05)

    def test_impossible_single_box_arm_is_descriptive(self):
        table = BatchTable()
        add_batch(table, "B1", [1], [0])
        add_batch(table, "B2", [0], [0])
        result = estimate_endpoint(table, "any")
        self.assertEqual(result.status, SUPPORTED)
        self.assertEqual(result.k_paired_batches, 2)
        # per-batch intervals should be absent: 1 box per arm
        self.assertTrue(all(row.status != SUPPORTED for row in result.batches))

    def test_endpoint_any_uses_boxes(self):
        table = BatchTable()
        add_batch(table, "B1", [1, 0, 0], [0, 0, 0])
        add_batch(table, "B2", [1, 0, 0], [0, 0, 0])
        severity = estimate_endpoint(table, "severity")
        any_result = estimate_endpoint(table, "any")
        # each box has one face: severity and any-damage coincide here
        self.assertAlmostEqual(severity.estimate, 1.0 / 3.0, places=12)
        self.assertAlmostEqual(any_result.estimate, 1.0 / 3.0, places=12)

    def test_estimate_all_returns_both(self):
        table = BatchTable()
        add_batch(table, "B1", [1, 0], [0, 0])
        add_batch(table, "B2", [0, 1], [0, 0])
        from rdreview.estimator import estimate_all

        results = estimate_all(table)
        self.assertEqual(set(results), {"severity", "any"})


if __name__ == "__main__":
    unittest.main()

import unittest

from rdreview.records import RawRecord, RecordError, aggregate, parse_flag, normalize_arm


class RecordParsingTest(unittest.TestCase):
    def test_flags(self):
        for value in ("1", "true", "YES", "是", "返检", 1, True):
            self.assertTrue(parse_flag(value), value)
        for value in ("0", "false", "No", "否", "ok", 0, False, ""):
            self.assertFalse(parse_flag(value), value)
        with self.assertRaises(RecordError):
            parse_flag("maybe")

    def test_arm_aliases(self):
        self.assertEqual(normalize_arm("包装A"), "A")
        self.assertEqual(normalize_arm(" arm_b "), "B")
        self.assertEqual(normalize_arm("新版", {"新版": "A"}), "A")
        with self.assertRaises(RecordError):
            normalize_arm("C")


class AggregationTest(unittest.TestCase):
    def _toy(self):
        return [
            RawRecord("B1", "X1", "F1", "A", False),
            RawRecord("B1", "X1", "F2", "A", True),
            RawRecord("B1", "X1", "F3", "A", False),
            RawRecord("B1", "X2", "F1", "A", False),
            RawRecord("B1", "Y1", "F1", "B", False),
            RawRecord("B1", "Y2", "F1", "B", True),
            RawRecord("B2", "X1", "F1", "A", True),
            RawRecord("B2", "Y1", "F1", "B", False),
        ]

    def test_repeats_on_a_face_collapse(self):
        records = [
            RawRecord("B1", "X1", "F1", "A", False),
            RawRecord("B1", "X1", "F1", "A", True),
            RawRecord("B1", "X1", "F1", "A", True),
        ]
        table, stats = aggregate(records)
        self.assertEqual(stats.records, 3)
        self.assertEqual(stats.boxes, 1)
        acc = table.batches["B1"].arms["A"]
        # one box, one distinct face, damaged once
        self.assertEqual(acc.boxes, 1)
        self.assertEqual(acc.tested_faces, 1)
        self.assertEqual(acc.damaged_faces, 1)
        self.assertEqual(float(acc.mean("severity")), 1.0)
        self.assertEqual(float(acc.mean("any")), 1.0)

    def test_box_is_unit_not_record(self):
        table, stats = aggregate(self._toy())
        self.assertEqual(stats.boxes, 6)
        self.assertEqual(stats.batches, 2)
        acc = table.batches["B1"].arms["A"]
        self.assertEqual(acc.boxes, 2)
        # X1: 1 of 3 faces damaged, X2: 0 of 1 -> mean severity 1/6
        self.assertEqual(float(acc.mean("severity")), 1.0 / 6.0)
        # any-damage: X1 damaged, X2 not -> 1/2
        self.assertEqual(float(acc.mean("any")), 0.5)

    def test_order_independent(self):
        records = self._toy()
        baseline, _ = aggregate(records)
        for permuted in (
            list(reversed(records)),
            records[::2] + records[1::2],
        ):
            table, _ = aggregate(permuted)
            self.assertEqual(
                {b: {a: (s.boxes, s.severity_sum) for a, s in t.arms.items()} for b, t in baseline.batches.items()},
                {b: {a: (s.boxes, s.severity_sum) for a, s in t.arms.items()} for b, t in table.batches.items()},
            )

    def test_conflicting_packaging_rejected(self):
        records = [
            RawRecord("B1", "X1", "F1", "A", False),
            RawRecord("B1", "X1", "F2", "B", False),
        ]
        with self.assertRaises(RecordError):
            aggregate(records)

    def test_zero_tested_faces_ignored(self):
        table, stats = aggregate([])
        self.assertEqual(stats.boxes, 0)
        self.assertEqual(stats.records, 0)


if __name__ == "__main__":
    unittest.main()

import json
import random
import tempfile
import unittest
from pathlib import Path

from rdreview.estimator import estimate_all
from rdreview.records import RawRecord, aggregate, aggregate_paths
from rdreview.report import build_report, render_summary


def make_records(seed: int = 3, batches: int = 12):
    rng = random.Random(seed)
    records = []
    for b in range(batches):
        batch = f"B{b:03d}"
        batch_level = rng.gauss(0, 0.4)
        for arm in ("A", "B"):
            for j in range(rng.randint(2, 5)):
                box = f"{arm}{b:03d}-{j:02d}"
                p = min(max(0.15 + 0.05 * (arm == "A") + 0.03 * batch_level, 0.01), 0.9)
                faces = [f"F{idx}" for idx in range(4) if rng.random() < p]
                order = list(range(4))
                rng.shuffle(order)
                for idx in order:
                    face = f"F{idx}"
                    trials = 1 + (rng.random() < 0.4) + (rng.random() < 0.1)
                    hit = f"F{idx}" in faces
                    for _ in range(trials):
                        records.append(
                            RawRecord(batch, box, face, arm, bool(hit and rng.random() < 0.8))
                        )
    return records


class InvarianceTest(unittest.TestCase):
    def _signature(self, records):
        table, stats = aggregate(records)
        results = estimate_all(table)
        return {
            endpoint: (
                None if result.estimate is None else round(result.estimate, 12),
                None if result.ci_low is None else round(result.ci_low, 12),
                None if result.ci_high is None else round(result.ci_high, 12),
                result.k_paired_batches,
            )
            for endpoint, result in results.items()
        }, (stats.records, stats.boxes, stats.batches)

    def test_record_order_invariance(self):
        records = make_records()
        baseline = self._signature(records)
        rng = random.Random(99)
        for _ in range(5):
            shuffled = records[:]
            rng.shuffle(shuffled)
            self.assertEqual(self._signature(shuffled), baseline)

    def test_box_and_batch_relabelling_invariance(self):
        records = make_records(seed=5, batches=10)
        baseline = self._signature(records)
        # deterministic relabelling: batches and boxes renamed consistently
        batch_map = {f"B{i:03d}": f"LOT-{1000 - i * 7}" for i in range(10)}
        box_map = {}
        renamed = []
        for record in records:
            new_batch = batch_map[record.batch]
            new_box = box_map.setdefault(
                (record.batch, record.box), f"UNIT-{len(box_map):05d}"
            )
            renamed.append(
                RawRecord(new_batch, new_box, record.face, record.packaging, record.reinspected)
            )
        self.assertEqual(self._signature(renamed), baseline)

    def test_file_split_invariance(self):
        records = make_records(seed=8, batches=9)
        baseline = self._signature(records)
        # split across files at arbitrary points, then aggregate the same way
        with tempfile.TemporaryDirectory() as tmp:
            paths = []
            chunks = [records[: len(records) // 3], records[len(records) // 3 : 2 * len(records) // 3], records[2 * len(records) // 3 :]]
            for index, chunk in enumerate(chunks):
                path = Path(tmp) / f"part{index}.csv"
                with open(path, "w", encoding="utf-8", newline="") as handle:
                    handle.write("batch,box,face,packaging,reinspected\n")
                    for record in chunk:
                        handle.write(
                            f"{record.batch},{record.box},{record.face},"
                            f"{record.packaging},{int(record.reinspected)}\n"
                        )
                paths.append(str(path))
            table, stats = aggregate_paths(paths)
            for endpoint, result in estimate_all(table).items():
                est, lo, hi, k = baseline[0][endpoint]
                self.assertEqual(round(result.estimate, 12), est)
                self.assertEqual(round(result.ci_low, 12), lo)
                self.assertEqual(round(result.ci_high, 12), hi)
                self.assertEqual(result.k_paired_batches, k)
            self.assertEqual((stats.records, stats.boxes, stats.batches), baseline[1])

    def test_repeats_are_not_independent_units(self):
        # one batch, boxes with repeats on the same face
        records = []
        for j in range(6):
            for _ in range(4):
                records.append(RawRecord("B1", f"X{j}", "F1", "A", j == 0))
                records.append(RawRecord("B1", f"Y{j}", "F1", "B", False))
        table, stats = aggregate(records)
        self.assertEqual(stats.boxes, 12)
        self.assertEqual(table.batches["B1"].arms["A"].boxes, 6)
        # the repeated positive trials are one damaged face on one box
        self.assertEqual(table.batches["B1"].arms["A"].damaged_faces, 1)
        self.assertEqual(table.batches["B1"].arms["A"].tested_faces, 6)


class ReportTest(unittest.TestCase):
    def test_report_marks_supported_targets(self):
        records = make_records()
        table, stats = aggregate(records)
        report = build_report(table, stats, estimate_all(table))
        for endpoint in ("severity", "any"):
            payload = report["endpoints"][endpoint]
            self.assertEqual(payload["status"], "supported")
            self.assertEqual(report["targets"][endpoint]["status"], "supported")
        text = render_summary(report)
        self.assertIn("配对批次", text)
        json.dumps(report)

    def test_single_arm_only_report_is_insufficient(self):
        records = [
            RawRecord("B1", "X1", "F1", "A", True),
            RawRecord("B2", "Y1", "F1", "B", False),
        ]
        table, stats = aggregate(records)
        report = build_report(table, stats, estimate_all(table))
        for endpoint in ("severity", "any"):
            self.assertEqual(report["endpoints"][endpoint]["status"], "insufficient")
            self.assertIn("B1", report["endpoints"][endpoint]["single_arm_batches"])
        text = render_summary(report)
        self.assertIn("insufficient", text)

    def test_outlier_visible_in_report(self):
        records = []
        rng = random.Random(4)
        for b in range(10):
            for j in range(4):
                records.append(RawRecord(f"B{b}", f"A{j}", "F1", "A", False))
                records.append(RawRecord(f"B{b}", f"B{j}", "F1", "B", False))
        # one batch with a strong signal on A
        for j in range(4):
            records.append(RawRecord("OUT", f"A{j}", "F1", "A", True))
            records.append(RawRecord("OUT", f"B{j}", "F1", "B", False))
        table, stats = aggregate(records)
        report = build_report(table, stats, estimate_all(table))
        payload = report["endpoints"]["severity"]
        flagged = [row["batch"] for row in payload["influence"] if row["flagged_outlier"]]
        self.assertIn("OUT", flagged)
        self.assertIn("OUT", payload["sensitivity_excluding_flagged"]["excluded_batches"])
        # the extreme batch heads the influence ranking regardless of screening
        self.assertEqual(payload["influence"][0]["batch"], "OUT")


if __name__ == "__main__":
    unittest.main()

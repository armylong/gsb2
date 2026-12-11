import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _write_csv(path: Path, rows: list[str]) -> None:
    path.write_text(
        "batch,box,face,packaging,reinspected\n" + "\n".join(rows) + "\n",
        encoding="utf-8",
    )


class CliTest(unittest.TestCase):
    def test_review_writes_report(self):
        rows = []
        for b in range(6):
            for arm in ("A", "B"):
                for j in range(3):
                    for face in ("F1", "F2"):
                        hit = 1 if (arm == "A" and j == 0 and face == "F1") else 0
                        rows.append(f"L{b},{arm}{j},{face},{arm},{hit}")
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = Path(tmp) / "in.csv"
            out_path = Path(tmp) / "out.json"
            _write_csv(csv_path, rows)
            proc = subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "rdreview",
                    "review",
                    str(csv_path),
                    "--output",
                    str(out_path),
                ],
                cwd=ROOT,
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertIn("配对批次", proc.stdout)
            report = json.loads(out_path.read_text(encoding="utf-8"))
            self.assertEqual(report["endpoints"]["severity"]["k_paired_batches"], 6)
            self.assertEqual(report["targets"]["severity"]["status"], "supported")

    def test_manifest_and_aliases(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmpdir = Path(tmp)
            first = tmpdir / "a.csv"
            second = tmpdir / "b.csv"
            rows_a = []
            rows_b = []
            for b in range(4):
                for arm_label, arm in (("甲", "A"), ("乙", "B")):
                    for j in range(3):
                        line = f"L{b},{arm}{j},F1,{arm_label},0"
                        (rows_a if j % 2 == 0 else rows_b).append(line)
            _write_csv(first, rows_a)
            _write_csv(second, rows_b)
            manifest = tmpdir / "manifest.json"
            manifest.write_text(
                json.dumps({"files": [{"path": "a.csv"}, {"path": "b.csv"}]}),
                encoding="utf-8",
            )
            out_path = tmpdir / "out.json"
            proc = subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "rdreview",
                    "review",
                    "--manifest",
                    str(manifest),
                    "--arm-alias",
                    "甲=A",
                    "--arm-alias",
                    "乙=B",
                    "--output",
                    str(out_path),
                ],
                cwd=ROOT,
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            report = json.loads(out_path.read_text(encoding="utf-8"))
            self.assertEqual(report["ingestion"]["records"], 24)
            self.assertEqual(report["endpoints"]["severity"]["k_paired_batches"], 4)

    def test_bad_input_returns_nonzero(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "bad.csv"
            path.write_text("batch,box\nx,y\n", encoding="utf-8")
            proc = subprocess.run(
                [sys.executable, "-m", "rdreview", "review", str(path)],
                cwd=ROOT,
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 2)
            self.assertIn("输入错误", proc.stderr)

    def test_simulate_is_reproducible(self):
        args = [
            sys.executable,
            "-m",
            "rdreview",
            "simulate",
            "--replicates",
            "20",
            "--seed",
            "5",
            "--scenario",
            "baseline-null",
        ]
        first = subprocess.run(args, cwd=ROOT, capture_output=True, text=True)
        second = subprocess.run(args, cwd=ROOT, capture_output=True, text=True)
        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(json.loads(first.stdout), json.loads(second.stdout))


if __name__ == "__main__":
    unittest.main()

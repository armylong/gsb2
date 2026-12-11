import json
import os
import subprocess
import sys
import tempfile
import unittest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class TestCli(unittest.TestCase):
    def test_demo_command_writes_report(self):
        with tempfile.TemporaryDirectory() as td:
            out = os.path.join(td, "demo")
            proc = subprocess.run(
                [sys.executable, "-m", "falseaudit", "demo", "--out", out],
                cwd=REPO_ROOT, capture_output=True, text=True, timeout=120)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertTrue(os.path.exists(os.path.join(out, "report", "report.txt")))
            with open(os.path.join(out, "report", "report.json"), encoding="utf-8") as fh:
                rep = json.load(fh)
            self.assertAlmostEqual(rep["line"]["false_duration_hat_seconds"], 520.0, places=4)
            self.assertAlmostEqual(rep["line"]["false_time_rate"], 520 / 169200, places=9)
            for f in ("disputes.csv", "strata.csv", "audit_alarm_weights.csv"):
                self.assertTrue(os.path.exists(os.path.join(out, "report", f)))

    def test_simulate_then_analyze_config(self):
        with tempfile.TemporaryDirectory() as td:
            data = os.path.join(td, "data")
            proc = subprocess.run(
                [sys.executable, "-m", "falseaudit", "simulate", "--kind", "curated",
                 "--out", data], cwd=REPO_ROOT, capture_output=True, text=True, timeout=120)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            cfg = os.path.join(data, "config.json")
            self.assertTrue(os.path.exists(cfg))
            out = os.path.join(td, "out")
            proc = subprocess.run(
                [sys.executable, "-m", "falseaudit", "analyze", "--config", cfg,
                 "--out", out], cwd=REPO_ROOT, capture_output=True, text=True, timeout=120)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            with open(os.path.join(out, "report.json"), encoding="utf-8") as fh:
                rep = json.load(fh)
            self.assertAlmostEqual(rep["line"]["false_duration_hat_seconds"], 520.0, places=4)

    def test_missing_required_input_exits_2(self):
        with tempfile.TemporaryDirectory() as td:
            bad = os.path.join(td, "nope.csv")
            with open(bad, "w", encoding="utf-8") as fh:
                fh.write("a,b,c\n1,2,3\n")
            proc = subprocess.run(
                [sys.executable, "-m", "falseaudit", "analyze",
                 "--alarms", bad, "--out", os.path.join(td, "o")],
                cwd=REPO_ROOT, capture_output=True, text=True, timeout=60)
            self.assertEqual(proc.returncode, 2)
            self.assertIn("缺少必需输入", proc.stderr)

    def test_help(self):
        proc = subprocess.run([sys.executable, "-m", "falseaudit", "--help"],
                              cwd=REPO_ROOT, capture_output=True, text=True, timeout=60)
        self.assertEqual(proc.returncode, 0)
        self.assertIn("analyze", proc.stdout)


if __name__ == "__main__":
    unittest.main()

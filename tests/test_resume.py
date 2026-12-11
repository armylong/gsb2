"""持久化班次：真实子进程的暂停/续跑/硬崩溃恢复/对账测试。"""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, str(ROOT))

from colorbatch import make_shift, reference_batch, write_jsonl  # noqa: E402

PY = sys.executable
CBATCH = ROOT / "cbatch.py"
INITIAL = (0.9875, 0.18)


def run_cli(*args, cwd=ROOT, check=True):
    proc = subprocess.run(
        [PY, "-I", str(CBATCH), *args],
        cwd=str(cwd), capture_output=True, text=True, timeout=180,
    )
    if check and proc.returncode != 0:
        raise AssertionError(
            f"CLI 失败: {' '.join(args)}\nrc={proc.returncode}\n"
            f"stdout={proc.stdout[-2000:]}\nstderr={proc.stderr[-2000:]}")
    return proc


def parse_cbresult(stdout):
    for line in stdout.splitlines():
        if line.startswith("CBATCH_RESULT "):
            return json.loads(line[len("CBATCH_RESULT "):])
    raise AssertionError(f"未找到 CBATCH_RESULT: {stdout[-1000:]}")


class TestResumeSubprocess(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="cbatch_test_")
        self.dir = Path(self.tmp.name)
        self.data = make_shift(seed=31337, n_samples=48,
                               n_duplicate_receipts=12, n_conflicts=0,
                               n_all_missing=4)
        self.input = self.dir / "shift.jsonl"
        write_jsonl(self.input, self.data.receipts)
        self.ref = reference_batch(self.data.canonical, *INITIAL)

    def tearDown(self):
        self.tmp.cleanup()

    def _assert_report_matches_reference(self, run_dir):
        report = json.loads((run_dir / "report.json").read_text(encoding="utf-8"))
        by_id = json.loads((run_dir / "results_by_id.json").read_text(encoding="utf-8"))
        self.assertLess(abs(report["updated_params"]["gain"]
                            - self.ref.updated[0]), 1e-5)
        self.assertLess(abs(report["updated_params"]["offset"]
                            - self.ref.updated[1]), 1e-5)
        self.assertEqual(set(by_id), set(self.ref.per_id))
        max_diff = 0.0
        for sid, rr in self.ref.per_id.items():
            got = by_id[sid]
            self.assertEqual(got["status"], rr["status"])
            self.assertEqual(got["valid_count"], rr["valid_count"])
            for a, b in zip(got["calibrated"], rr["calibrated"]):
                if a is None or b is None:
                    self.assertEqual(a is None, b is None)
                else:
                    max_diff = max(max_diff, abs(a - b))
            for k in ("bias", "mae", "rmse", "max_abs"):
                a = got["metrics"][k]
                b = rr["metrics"][k]
                if a is None:
                    self.assertIsNone(b)
                else:
                    max_diff = max(max_diff, abs(a - b))
        self.assertLess(max_diff, 1e-9)
        return report

    def test_stop_continue_with_changed_partition_and_workers(self):
        run_dir = self.dir / "run_stop"
        p = run_cli("run", "--input", str(self.input), "--run-dir", str(run_dir),
                    "--batch-size", "7", "--workers", "1",
                    "--stop-after-batches", "3")
        res = parse_cbresult(p.stdout)
        self.assertEqual(res["status"], "paused")
        self.assertEqual(res["samples_done"], 21)

        # 换批大小与进程数续跑，结果仍与同一初始值的逐条参考对齐。
        p2 = run_cli("resume", "--run-dir", str(run_dir),
                     "--batch-size", "11", "--workers", "2")
        res2 = parse_cbresult(p2.stdout)
        self.assertEqual(res2["status"], "completed")
        self.assertTrue(res2["reconcile"]["ok"])
        report = self._assert_report_matches_reference(run_dir)
        self.assertEqual(report["counts"]["unique_samples"], 48)
        self.assertEqual(report["counts"]["all_missing"], 4)
        self.assertEqual(report["counts"]["duplicate_receipts"], 12)

        # 再续跑一次是幂等 no-op，参数不变。
        before = (run_dir / "report.json").read_text(encoding="utf-8")
        p3 = run_cli("resume", "--run-dir", str(run_dir),
                     "--batch-size", "3", "--workers", "1")
        after = (run_dir / "report.json").read_text(encoding="utf-8")
        self.assertEqual(parse_cbresult(p3.stdout)["status"], "completed")
        self.assertEqual(json.loads(before)["updated_params"],
                         json.loads(after)["updated_params"])

    def test_hard_crash_after_commit_then_resume(self):
        run_dir = self.dir / "run_crash"
        p = run_cli("run", "--input", str(self.input), "--run-dir", str(run_dir),
                    "--batch-size", "5", "--workers", "1",
                    "--crash-after-batch", "2", check=False)
        self.assertEqual(p.returncode, 70)  # 故障注入的硬退出
        st = json.loads(run_cli("status", "--run-dir", str(run_dir)).stdout)
        self.assertEqual(st["batches_done"], 2)
        self.assertEqual(st["samples_done"], 10)

        p2 = run_cli("resume", "--run-dir", str(run_dir),
                     "--batch-size", "4", "--workers", "2")
        self.assertEqual(parse_cbresult(p2.stdout)["status"], "completed")
        self._assert_report_matches_reference(run_dir)
        recon = json.loads(run_cli("reconcile", "--run-dir", str(run_dir)).stdout)
        self.assertTrue(recon["ok"], recon)
        self.assertEqual(recon["checked_samples"], 48)

    def test_run_dir_refuses_overwrite(self):
        run_dir = self.dir / "run_once"
        run_cli("run", "--input", str(self.input), "--run-dir", str(run_dir),
                "--batch-size", "8")
        p = run_cli("run", "--input", str(self.input), "--run-dir", str(run_dir),
                    check=False)
        self.assertNotEqual(p.returncode, 0)

    def test_late_arrival_ingest_then_resume(self):
        first = make_shift(seed=4242, n_samples=20, n_duplicate_receipts=0,
                           n_conflicts=0, n_all_missing=1)
        first_path = self.dir / "first.jsonl"
        write_jsonl(first_path, first.receipts)
        run_dir = self.dir / "run_late"

        p = run_cli("run", "--input", str(first_path), "--run-dir", str(run_dir),
                    "--batch-size", "6", "--stop-after-batches", "2")
        r = parse_cbresult(p.stdout)
        self.assertEqual(r["status"], "paused")
        self.assertEqual(r["samples_done"], 12)  # 两批各 6 条

        # 晚到文件：5 个全新样本 + 1 条既有样本的完全相同回执。
        late_new = [
            {"sample_id": f"LATE-{i}",
             "readings": [10.0 + i, 11.0 + i, 12.0 + i],
             "references": [20.0 + 2 * i, 22.0 + 2 * i, 24.0 + 2 * i],
             "missing": [False, False, False]}
            for i in range(5)]
        late_path = self.dir / "late.jsonl"
        write_jsonl(late_path, late_new + [dict(first.canonical[0])])

        p = run_cli("ingest", "--run-dir", str(run_dir),
                    "--input", str(late_path))
        r = parse_cbresult(p.stdout)
        self.assertEqual(r["outcome"], "ingested")
        self.assertEqual(r["status"], "paused")  # 台账仍处于暂停态
        self.assertEqual(r["samples_total"], 25)          # 20 + 5 新编号
        self.assertEqual(r["receipts_total"], 26)         # 20 旧回执 + 6 晚到行
        self.assertEqual(r["duplicate_extra"], 1)         # 那条既有样本的重复
        self.assertEqual(r["samples_pending"], 13)       # 8 旧待办 + 5 新

        p = run_cli("resume", "--run-dir", str(run_dir), "--batch-size", "4")
        r = parse_cbresult(p.stdout)
        self.assertEqual(r["status"], "completed")
        self.assertTrue(r["reconcile"]["ok"], r["reconcile"])
        self.assertEqual(r["counts"]["unique_samples"], 25)
        self.assertEqual(r["counts"]["duplicate_receipts"], 1)

        report = json.loads((run_dir / "report.json").read_text(encoding="utf-8"))
        by_id = json.loads((run_dir / "results_by_id.json").read_text(encoding="utf-8"))
        ref = reference_batch(first.canonical + late_new, *INITIAL)
        self.assertLess(abs(report["updated_params"]["gain"] - ref.updated[0]), 1e-9)
        self.assertLess(abs(report["updated_params"]["offset"] - ref.updated[1]), 1e-9)
        self.assertEqual(set(by_id), set(ref.per_id))
        # 先已确认的 12 条结果不受晚到追加影响（编号与结果仍在且可对账）。
        for rec in first.canonical[:12]:
            self.assertIn(rec["sample_id"], by_id)


if __name__ == "__main__":
    unittest.main(verbosity=2)

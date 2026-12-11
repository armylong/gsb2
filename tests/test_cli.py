"""命令行冒烟：generate / review / ingest+report 状态工作流。"""

import tempfile
import unittest
from pathlib import Path

from ceramic_review.cli import main


class TestCli(unittest.TestCase):
    def test_version(self):
        with self.assertRaises(SystemExit) as cm:
            main(["--version"])
        self.assertEqual(cm.exception.code, 0)

    def test_generate_review_and_state_workflow(self):
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            gen_out = td / "data"
            rc = main(["generate", "--out", str(gen_out), "--pieces", "1200",
                       "--stations", "8", "--shards", "2", "--seed", "7"])
            self.assertEqual(rc, 0)
            bundle = gen_out / "bundle"
            self.assertTrue((bundle / "judgments").exists())
            self.assertTrue((bundle / "manual_review.csv").exists())
            self.assertTrue((bundle / "sampling_plan.csv").exists())

            # 一次性 review
            review_out = td / "review1"
            rc = main(["review", "--bundle", str(bundle), "--out", str(review_out),
                       "--bootstrap", "20"])
            self.assertEqual(rc, 0)
            self.assertTrue((review_out / "report.md").exists())
            self.assertTrue((review_out / "report.json").exists())
            self.assertTrue((review_out / "paired_review.csv").exists())

            # 分批录入：ingest 落状态，再 report
            state = td / "state.json"
            jfiles = sorted((bundle / "judgments").glob("*.csv"))
            rc = main(["ingest", "--judgments", *[str(p) for p in jfiles],
                       "--manual", str(bundle / "manual_review.csv"),
                       "--state", str(state)])
            self.assertEqual(rc, 0)
            self.assertTrue(state.exists())
            report_out = td / "review2"
            rc = main(["report", "--state", str(state),
                       "--composition", str(bundle / "composition.csv"),
                       "--plan", str(bundle / "sampling_plan.csv"),
                       "--out", str(report_out), "--bootstrap", "20"])
            self.assertEqual(rc, 0)
            self.assertTrue((report_out / "station_metrics.csv").exists())

    def test_missing_input_returns_error(self):
        rc = main(["review", "--judgments", "/nonexistent/xxx.csv",
                   "--out", str(Path(tempfile.mkdtemp()) / "r")])
        self.assertEqual(rc, 1)


if __name__ == "__main__":
    unittest.main()

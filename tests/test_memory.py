"""内存预算测试：流式台账在中等规模长短混杂数据上的额外峰值 RSS。

口径与验收一致：以“开始处理前的进程历史峰值 RSS”为基线，
只计本次流式处理新增的高水位（macOS ru_maxrss 单位为字节）。
"""

import os
import resource
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from colorbatch.core import Calibration  # noqa: E402
from colorbatch.store import ShiftStore  # noqa: E402
from colorbatch.synthetic import write_stream_jsonl  # noqa: E402

BUDGET_BYTES = 128 * 1024 * 1024


def peak_rss() -> int:
    rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return int(rss) if sys.platform == "darwin" else int(rss) * 1024


class TestMemoryBudget(unittest.TestCase):
    def test_streaming_shift_under_128mb_extra(self):
        tmp = tempfile.TemporaryDirectory(prefix="cbatch_mem_")
        try:
            tmpdir = Path(tmp.name)
            input_path = tmpdir / "mem.jsonl"
            info = write_stream_jsonl(
                input_path, n_samples=6000, seed=424242,
                min_len=1, max_len=200, missing_rate=0.05, all_missing=30)
            self.assertGreater(info["points"], 300_000)

            run_dir = tmpdir / "run"
            base = peak_rss()
            with ShiftStore(run_dir, create=True) as store:
                store.init_state(Calibration(0.9875, 0.18))
                n_lines = store.ingest_jsonl(input_path)
                n_unique = store.canonicalize()
                self.assertEqual(n_lines, 6000)
                self.assertEqual(n_unique, 6000)
                result = store.process(Calibration(0.9875, 0.18),
                                       batch_size=128, workers=1)
                self.assertEqual(result["status"], "completed")
                recon = store.reconcile()
                self.assertTrue(recon["ok"], recon)
            extra = peak_rss() - base
            print(f"\n[memory] points={info['points']} "
                  f"extra_peak_rss={extra / 1024 / 1024:.1f} MiB "
                  f"budget=128 MiB")
            self.assertLess(extra, BUDGET_BYTES,
                            f"额外峰值内存 {extra/1024/1024:.1f} MiB 超过 128 MiB")
        finally:
            tmp.cleanup()


if __name__ == "__main__":
    unittest.main(verbosity=2)

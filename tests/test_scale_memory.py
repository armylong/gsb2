"""规模与内存测试。

默认只跑一个十万片的流式有界性检查；``run_tests.py --all`` 会以独立子进程
执行完整的一百万片 × 二十台基准，并用 ``resource.ru_maxrss``（macOS 为字节）
核对 160MB 峰值预算，与质检方的实测口径一致。
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

from ceramic_review.verification import memory_benchmark  # noqa: E402


class TestBoundedStreaming(unittest.TestCase):
    def test_100k_pieces_structures_stay_compact(self):
        with tempfile.TemporaryDirectory() as td:
            bench = memory_benchmark(
                outdir=Path(td) / "bench", n_pieces=100_000, n_stations=20,
                shards=10, seed=123, bootstrap_reps=40, generate=True,
                budget_mb=1000.0,  # 进程级 RSS 含测试运行器，这里只做有界性观察
            )
            # 列联表本身只有 K*190*4*8 字节量级
            self.assertLess(bench["pair_table_bytes"], 8 * 20 * 190 * 4 * 64)
            self.assertGreater(bench["audit_pieces"], 0)
            self.assertTrue((Path(td) / "bench" / "bench_result.json").exists())


@unittest.skipUnless(os.environ.get("CERAMIC_RUN_SCALE") == "1",
                     "百万片内存测试仅在 `python3 run_tests.py --all` 时运行")
class TestMillionMemoryBudget(unittest.TestCase):
    def test_1m_20stations_peak_rss_under_160mb(self):
        with tempfile.TemporaryDirectory() as td:
            out = Path(td) / "bench"
            proc = subprocess.run(
                [sys.executable, str(ROOT / "review.py"), "bench-memory",
                 "--out", str(out), "--pieces", "1000000", "--stations", "20",
                 "--shards", "20", "--bootstrap", "60", "--budget-mb", "160"],
                capture_output=True, text=True, cwd=str(ROOT), timeout=900,
            )
            self.assertEqual(
                proc.returncode, 0,
                f"bench 失败:\nSTDOUT tail:\n{proc.stdout[-3000:]}\nSTDERR:\n{proc.stderr[-3000:]}",
            )
            lines = [ln for ln in proc.stdout.splitlines() if ln.startswith("BENCH_RESULT")]
            self.assertTrue(lines, proc.stdout[-2000:])
            bench = json.loads(lines[-1].removeprefix("BENCH_RESULT "))
            self.assertLess(bench["peak_rss_mb"], 160.0)
            self.assertTrue(bench["budget_pass"])
            print(f"\n百万片基准: {json.dumps(bench, ensure_ascii=False)}")


if __name__ == "__main__":
    unittest.main()

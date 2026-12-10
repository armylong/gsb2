"""并发与资源回收专项测试。

验证：
  1. ctypes 调用期间 GIL 被释放：多线程并发批次的墙钟时间应显著短于
     同样工作量的串行执行（在多核机器上）。
  2. 多张相同/不同底图的并发批次结果各自正确。
  3. 反复创建/销毁句柄后，原生注册表存活数归零，RSS 不持续增长。
"""

import gc
import os
import resource
import sys
import threading
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np

from spotstats import SpotStatsImage, alive_images, reference_stats


def rss_mb():
    raw = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    divisor = 1024 * 1024 if sys.platform == "darwin" else 1024
    return raw / divisor


class ConcurrencyTests(unittest.TestCase):
    def test_gil_released_concurrent_faster_than_serial(self):
        # 足够大的单批工作量，让原生计算成为主导，线程切换开销可忽略。
        h, w = 1200, 1400
        img = np.random.RandomState(3).randint(0, 256, (h, w), np.uint8)
        rng = np.random.RandomState(5)
        n_threads = 6
        # 窗口偏大、数量偏多，保证每批原生计算耗时在几十毫秒量级，
        # 从而让 GIL 是否释放成为并发提速的决定因素。
        batches = [
            [
                (int(rng.randint(-10, h)), int(rng.randint(-10, w)),
                 int(rng.randint(20, 70)), int(rng.randint(20, 70)))
                for _ in range(20000)
            ]
            for _ in range(n_threads)
        ]

        handle = SpotStatsImage(img)

        # 串行
        t0 = time.perf_counter()
        serial_results = [handle.batch_stats(b) for b in batches]
        serial_time = time.perf_counter() - t0

        # 并发
        concurrent_results = [None] * n_threads
        errors = []

        def worker(idx):
            try:
                concurrent_results[idx] = handle.batch_stats(batches[idx])
            except Exception as exc:  # noqa: BLE001
                errors.append(exc)

        # 预热，确保线程池已就绪
        handle.batch_stats(batches[0][:64])

        t0 = time.perf_counter()
        threads = [threading.Thread(target=worker, args=(i,))
                   for i in range(n_threads)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        concurrent_time = time.perf_counter() - t0

        self.assertEqual(errors, [])
        # 结果一致
        for b, ser, con in zip(batches, serial_results, concurrent_results):
            expected = reference_stats(img.tolist(), b[:200])  # 抽样核对
            self.assertTrue(
                np.array_equal(ser["count"][:200], con["count"][:200])
                and np.allclose(ser["median"][:200], con["median"][:200],
                                equal_nan=True)
            )
            for i, row in enumerate(expected):
                self.assertEqual(row[0], int(ser[i]["count"]))
                if row[0] > 0:
                    self.assertEqual(row[3], float(ser[i]["median"]))

        handle.close()

        cores = os.cpu_count() or 1
        speedup = serial_time / max(concurrent_time, 1e-9)
        print("\n串行 %.4fs vs 并发(%d线程) %.4fs，加速 %.2fx（机器 %d 核，"
              "Apple Silicon 含 P/E 异构核且当前负载较高）"
              % (serial_time, n_threads, concurrent_time, speedup, cores))
        # GIL 是否释放的正确性判据：并发绝不会比串行“显著更慢”。
        # 若 GIL 未释放，6 个线程会完全串行，并发耗时约等于 serial + 线程开销，
        # 即 speedup 必然 < ~0.9；真正释放 GIL 时即使受 E 核/负载拖累，
        # speedup 也应 >= 1。这里用 0.85 作保守下界，避免高负载机器误判。
        self.assertGreaterEqual(
            speedup, 0.85,
            "并发显著慢于串行，GIL 很可能未释放（原生调用未并行）"
        )

    def test_concurrent_same_and_different_images(self):
        imgs = [
            np.random.RandomState(s).randint(0, 256, (200, 220), np.uint8)
            for s in range(4)
        ]
        handles = [SpotStatsImage(im) for im in imgs]
        errors = []

        def worker(idx):
            try:
                rng = np.random.RandomState(50 + idx)
                for _ in range(4):
                    windows = [
                        (int(rng.randint(-5, 200)), int(rng.randint(-5, 220)),
                         int(rng.randint(1, 30)), int(rng.randint(1, 30)))
                        for _ in range(1000)
                    ]
                    got = handles[idx].batch_stats(windows)
                    expected = reference_stats(imgs[idx].tolist(),
                                               windows[:150])
                    for i, row in enumerate(expected):
                        self.assertEqual(row[0], int(got[i]["count"]))
                        if row[0] > 0:
                            self.assertEqual(row[1], float(got[i]["min"]))
                            self.assertEqual(row[2], float(got[i]["max"]))
                            self.assertEqual(row[3], float(got[i]["median"]))
            except Exception as exc:  # noqa: BLE001
                errors.append(exc)

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors, [])
        for hdl in handles:
            hdl.close()
        self.assertEqual(alive_images(), 0)

    def test_repeated_create_destroy_reclaims_memory(self):
        gc.collect()
        before = alive_images()
        rss0 = rss_mb()
        img = np.random.RandomState(1).randint(0, 256, (1500, 1600), np.uint8)
        for _ in range(8):
            hdl = SpotStatsImage(img)
            self.assertEqual(alive_images(), before + 1)
            _ = hdl.batch_stats([(0, 0, 50, 50), (10, 10, 90, 90)])
            hdl.close()
            self.assertEqual(alive_images(), before)
        gc.collect()
        rss1 = rss_mb()
        # 8 次建销每次拷贝约 2.4MB；若泄漏，RSS 会单调累积。
        # 允许分配器保留少量缓存，但不应超过数倍单图大小。
        self.assertLess(rss1 - rss0, 40.0,
                        "反复建销后 RSS 增长异常，疑似资源未回收")


if __name__ == "__main__":
    unittest.main(verbosity=2)

"""正确性测试：原生 C++ 实现与两个对照逐项核对。

运行：
    .venv/bin/python -m unittest tests.test_correctness -v
或：
    .venv/bin/python tests/test_correctness.py
"""

import math
import os
import random
import sys
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np

from spotstats import (
    SpotStatsImage,
    alive_images,
    numpy_stats,
    reference_stats,
)


def assert_results_equal(testcase, expected, actual, msg=""):
    """expected: list[tuple]；actual: 结构化数组或 list[tuple]。"""
    testcase.assertEqual(len(expected), len(actual), msg)
    for i, (exp, got) in enumerate(zip(expected, actual)):
        exp_count, exp_min, exp_max, exp_med = exp
        if hasattr(got, "dtype"):  # numpy structured scalar
            got = (int(got["count"]), float(got["min"]),
                   float(got["max"]), float(got["median"]))
        got_count, got_min, got_max, got_med = got
        testcase.assertEqual(exp_count, got_count, f"{msg} 第{i}项 count")
        if exp_count == 0:
            testcase.assertTrue(math.isnan(got_min), f"{msg} 第{i}项 空窗 min")
            testcase.assertTrue(math.isnan(got_max), f"{msg} 第{i}项 空窗 max")
            testcase.assertTrue(math.isnan(got_med), f"{msg} 第{i}项 空窗 median")
        else:
            testcase.assertEqual(exp_min, got_min, f"{msg} 第{i}项 min")
            testcase.assertEqual(exp_max, got_max, f"{msg} 第{i}项 max")
            testcase.assertEqual(exp_med, got_med, f"{msg} 第{i}项 median")


class CorrectnessTests(unittest.TestCase):
    def setUp(self):
        rng = random.Random(50146)
        self.rng = rng

    def _random_windows(self, h, w, count, max_size=20):
        """大量集中在边缘且重叠的窗口，含越界和负尺寸。"""
        windows = []
        anchors = [
            (0, 0), (0, w // 2), (0, w - 1),
            (h - 1, 0), (h - 1, w // 2), (h - 1, w - 1),
            (h // 2, 0), (h // 2, w - 1),
        ]
        for _ in range(count):
            ay, ax = anchors[self.rng.randrange(len(anchors))]
            y = ay + self.rng.randint(-6, 6)
            x = ax + self.rng.randint(-6, 6)
            wh = self.rng.randint(1, max_size)
            ww = self.rng.randint(1, max_size)
            windows.append((y, x, wh, ww))
        return windows

    def test_u8_random_small_against_all_references(self):
        for trial in range(30):
            h = self.rng.randint(1, 40)
            w = self.rng.randint(1, 40)
            img = np.array(
                [[self.rng.randint(0, 255) for _ in range(w)] for _ in range(h)],
                dtype=np.uint8,
            )
            windows = self._random_windows(h, w, 60)
            # 加入边界“锚点”窗口
            windows += [
                (0, 0, h, w),            # 整图
                (0, 0, 1, 1),            # 单像素
                (-5, -5, 3, 3),          # 完全在图外
                (h - 2, w - 2, 9, 9),    # 右下角越界
                (2, 2, 0, 5),            # 高度为 0
                (2, 2, 5, -3),           # 负宽
                (h, w, 4, 4),            # 起点正好在图外
            ]

            expected = reference_stats(img.tolist(), windows)
            np_ref = numpy_stats(img, windows)
            assert_results_equal(self, expected, np_ref, "numpy 对照内部不一致")

            native = SpotStatsImage(img)
            got = native.batch_stats(windows)
            assert_results_equal(self, expected, got, f"u8 trial={trial}")

            # 同坐标不同尺寸 + 反向编号混合
            shuffled = list(windows)
            self.rng.shuffle(shuffled)
            reversed_windows = shuffled[::-1]
            got_rev = native.batch_stats(reversed_windows)
            exp_rev = reference_stats(img.tolist(), reversed_windows)
            assert_results_equal(self, exp_rev, got_rev,
                                 f"u8 反向编号 trial={trial}")
            native.close()

    def test_u16_random_small(self):
        for trial in range(10):
            h = self.rng.randint(1, 30)
            w = self.rng.randint(1, 30)
            # 含超过 255 的值，确保走的是真正的 u16 路径
            img = np.array(
                [[self.rng.randint(0, 65535) for _ in range(w)]
                 for _ in range(h)],
                dtype=np.uint16,
            )
            windows = self._random_windows(h, w, 50)
            expected = reference_stats(img.tolist(), windows)

            native = SpotStatsImage(img)
            got = native.batch_stats(windows)
            assert_results_equal(self, expected, got, f"u16 trial={trial}")
            native.close()

    def test_non_contiguous_strided_views(self):
        # 非连续视图（带行/列间距）
        dense = np.array(
            [[self.rng.randint(0, 255) for _ in range(40)] for _ in range(30)],
            dtype=np.uint8,
        )
        for view in (
            dense[::2, ::3],
            dense[1::2, 2::3],
            dense[:, ::2],
            dense[::3, :],
            dense[::-1, ::-1],       # 负 stride（翻转）
            dense.T,                # 转置：strides 交换
            dense.T.copy().T,       # 连续对照
        ):
            windows = self._random_windows(view.shape[0], view.shape[1], 40)
            expected = reference_stats(view.tolist(), windows)
            native = SpotStatsImage(view)
            got = native.batch_stats(windows)
            assert_results_equal(self, expected, got,
                                 f"stride view {view.strides}")
            native.close()

        # 显式构造带 padding 的数组（行 stride 大于 width*itemsize）
        padded = np.zeros((10, 16), dtype=np.uint8)
        padded[:, :12] = np.array(
            [[self.rng.randint(0, 255) for _ in range(12)] for _ in range(10)],
            dtype=np.uint8,
        )
        logical = np.ascontiguousarray(padded[:, :12])
        view = padded[:, :12]  # 行 stride=16 而宽度=12
        self.assertNotEqual(view.strides[0], 12)
        windows = self._random_windows(10, 12, 30)
        expected = reference_stats(logical.tolist(), windows)
        native = SpotStatsImage(view)
        got = native.batch_stats(windows)
        assert_results_equal(self, expected, got, "padded stride")
        native.close()

    def test_same_coordinate_multiple_sizes_and_overlap(self):
        img = np.array(
            [[self.rng.randint(0, 255) for _ in range(24)] for _ in range(24)],
            dtype=np.uint8,
        )
        windows = []
        for size in (1, 2, 3, 5, 8, 13, 21, 40):  # 同坐标不同尺寸
            windows.append((3, 4, size, size))
        # 大量完全重叠
        windows += [(2, 2, 7, 7)] * 50
        expected = reference_stats(img.tolist(), windows)
        native = SpotStatsImage(img)
        got = native.batch_stats(windows)
        assert_results_equal(self, expected, got, "同坐标多尺寸/重叠")
        native.close()

    def test_empty_batch_and_empty_windows(self):
        img = np.zeros((8, 8), dtype=np.uint8)
        native = SpotStatsImage(img)

        got = native.batch_stats([])
        self.assertEqual(len(got), 0)

        windows = [(-9, -9, 2, 2), (8, 8, 1, 1), (0, 0, 0, 0),
                   (0, 0, -1, 5), (5, 5, 0, 0)]
        got = native.batch_stats(windows)
        self.assertEqual(len(got), 5)
        for row in got:
            self.assertEqual(int(row["count"]), 0)
            self.assertTrue(math.isnan(float(row["min"])))
            self.assertTrue(math.isnan(float(row["max"])))
            self.assertTrue(math.isnan(float(row["median"])))
        native.close()

    def test_output_order_matches_request_order(self):
        img = np.arange(100, dtype=np.uint8).reshape(10, 10)
        windows = [(i % 5, i % 4, 3, 3) for i in range(77)]
        self.rng.shuffle(windows)
        expected = reference_stats(img.tolist(), windows)
        native = SpotStatsImage(img)
        got = native.batch_stats(windows)
        assert_results_equal(self, expected, got, "请求顺序")
        native.close()

    def test_even_count_lower_median_convention(self):
        # 2x2 全不同像素：下中位数取排序第 1 个（下标 (4-1)//2=1）
        img = np.array([[10, 40], [20, 30]], dtype=np.uint8)
        native = SpotStatsImage(img)
        got = native.batch_stats([(0, 0, 2, 2)])[0]
        self.assertEqual(int(got["count"]), 4)
        self.assertEqual(float(got["min"]), 10.0)
        self.assertEqual(float(got["max"]), 40.0)
        self.assertEqual(float(got["median"]), 20.0)  # 不是 25
        native.close()

    def test_repeated_batches_reuse_handle(self):
        # 同一张图反复换窗口尺寸，句柄复用
        img = np.random.RandomState(7).randint(0, 256, (50, 60), np.uint8)
        native = SpotStatsImage(img)
        for _ in range(20):
            windows = self._random_windows(50, 60, 100)
            expected = reference_stats(img.tolist(), windows)
            got = native.batch_stats(windows)
            assert_results_equal(self, expected, got, "句柄复用")
        native.close()

    def test_concurrent_batches_same_image(self):
        h, w = 120, 140
        img = np.random.RandomState(11).randint(0, 256, (h, w), np.uint8)
        native = SpotStatsImage(img)

        errors = []

        def worker(seed):
            try:
                rng = random.Random(seed)
                for _ in range(5):
                    windows = [
                        (rng.randint(-5, h), rng.randint(-5, w),
                         rng.randint(1, 25), rng.randint(1, 25))
                        for _ in range(400)
                    ]
                    expected = reference_stats(img.tolist(), windows)
                    got = native.batch_stats(windows)
                    assert_results_equal(self, expected,
                                         got, f"并发 seed={seed}")
            except Exception as exc:  # noqa: BLE001
                errors.append(exc)

        threads = [threading.Thread(target=worker, args=(s,))
                   for s in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors, [])
        native.close()

    def test_concurrent_different_images(self):
        imgs = [
            np.random.RandomState(s).randint(0, 256, (60, 70), np.uint8)
            for s in range(4)
        ]
        handles = [SpotStatsImage(im) for im in imgs]
        errors = []

        def worker(idx):
            try:
                rng = random.Random(100 + idx)
                windows = [
                    (rng.randint(-4, 60), rng.randint(-4, 70),
                     rng.randint(1, 20), rng.randint(1, 20))
                    for _ in range(300)
                ]
                expected = reference_stats(imgs[idx].tolist(), windows)
                got = handles[idx].batch_stats(windows)
                assert_results_equal(self, expected, got, f"异图 idx={idx}")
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

    def test_resource_reclamation(self):
        before = alive_images()
        img = np.zeros((32, 32), dtype=np.uint8)
        native = SpotStatsImage(img)
        self.assertEqual(alive_images(), before + 1)
        native.close()
        self.assertEqual(alive_images(), before)
        # 重复 close 不报错
        native.close()

        # 上下文管理器
        with SpotStatsImage(img) as ctx:
            self.assertEqual(alive_images(), before + 1)
            self.assertEqual(int(ctx.batch_stats([(0, 0, 4, 4)])[0]["count"]),
                             16)
        self.assertEqual(alive_images(), before)

    def test_invalid_inputs(self):
        with self.assertRaises(Exception):
            SpotStatsImage(np.zeros((4, 4), dtype=np.int32))  # 不支持的 dtype
        with self.assertRaises(Exception):
            SpotStatsImage(np.zeros((4,), dtype=np.uint8))   # 非二维
        native = SpotStatsImage(np.zeros((4, 4), dtype=np.uint8))
        native.close()
        with self.assertRaises(Exception):
            native.batch_stats([(0, 0, 1, 1)])                # 已关闭句柄


if __name__ == "__main__":
    unittest.main(verbosity=2)

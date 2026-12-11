"""CSV 流式入口、百万级规模的内存约束、高权重与极短窗口、规定小样精度。"""

import csv
import os
import tempfile
import tracemalloc
import unittest

import numpy as np

from crosscal import solve_arrays, make_readings, random_crossover
from crosscal.io_csv import solve_csv


def write_csv(path, meter, position, window, time, value, sigma):
    with open(path, "w", newline="", encoding="utf-8") as fh:
        wr = csv.writer(fh)
        wr.writerow(["meter", "position", "window", "time", "value", "sigma"])
        for row in zip(meter, position, window, time, value, sigma):
            wr.writerow(row)


def lower_minus_upper(result):
    """取"下层 − 上层"位置差，不依赖引擎内部的对比方向命名。"""
    con = next(c for c in result.position_diffs()
               if set(c.name.split("位置差 ")[1].split(" − "))
               == {"上层", "下层"})
    sign = 1.0 if con.name.startswith("位置差 下层") else -1.0
    return sign * con.estimate


class TestCSVStreaming(unittest.TestCase):

    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.data = random_crossover(n_meters=4, n_windows=15, seed=21)

    def _path(self, name="r.csv"):
        return os.path.join(self.tmp, name)

    def test_csv_matches_array_entry(self):
        d = self.data
        path = self._path()
        write_csv(path, d["meter"], d["position"], d["window"],
                  d["time"], d["value"], d["sigma"])
        res_csv = solve_csv(path)
        res_arr = solve_arrays(d["meter"], d["position"], d["window"],
                               d["time"], d["value"], sigma=d["sigma"])
        np.testing.assert_allclose(res_csv.beta, res_arr.beta, atol=1e-12)
        np.testing.assert_allclose(res_csv.eigvals, res_arr.eigvals,
                                   atol=1e-12, rtol=1e-10)
        self.assertEqual(res_csv.rank, res_arr.rank)
        self.assertEqual(res_csv.n_obs, res_arr.n_obs)
        # 可估对比一致
        for a, b in zip(res_csv.position_diffs(), res_arr.position_diffs()):
            self.assertEqual(a.name, b.name)
            self.assertAlmostEqual(a.estimate, b.estimate, places=12)

    def test_csv_small_chunk_matches_large_chunk(self):
        """分块大小不影响结果（验证两遍扫描对分块切窗不敏感）。"""
        d = self.data
        path = self._path("chunk.csv")
        write_csv(path, d["meter"], d["position"], d["window"],
                  d["time"], d["value"], d["sigma"])
        r_small = solve_csv(path, chunk_bytes=4096)
        r_big = solve_csv(path, chunk_bytes=64 * 1024 * 1024)
        np.testing.assert_allclose(r_small.beta, r_big.beta, atol=1e-12)
        self.assertEqual(r_small.rank, r_big.rank)

    def test_csv_weight_column(self):
        d = self.data
        path = self._path("w.csv")
        with open(path, "w", newline="", encoding="utf-8") as fh:
            wr = csv.writer(fh)
            wr.writerow(["meter", "position", "window", "time",
                         "value", "weight"])
            w = 1.0 / d["sigma"] ** 2
            for row in zip(d["meter"], d["position"], d["window"],
                           d["time"], d["value"], w):
                wr.writerow(row)
        res_w = solve_csv(path)
        res_s = solve_arrays(d["meter"], d["position"], d["window"],
                             d["time"], d["value"], sigma=d["sigma"])
        np.testing.assert_allclose(res_w.beta, res_s.beta, atol=1e-12)


class TestPrescribedSmallSampleAccuracy(unittest.TestCase):
    """需求 5：具有已知参数差的规定小样，绝对误差 ≤ 1e-5 度。"""

    def test_absolute_error_budget(self):
        cells = [
            {"meter": "A", "position": "上层", "window": "W0", "time": 0.0,
             "repeats": 10, "dt": 0.1},
            {"meter": "B", "position": "下层", "window": "W0", "time": 0.0,
             "repeats": 10, "dt": 0.1},
            {"meter": "A", "position": "下层", "window": "W1", "time": 10.0,
             "repeats": 10, "dt": 0.1},
            {"meter": "B", "position": "上层", "window": "W1", "time": 10.0,
             "repeats": 10, "dt": 0.1},
        ]
        params = {"alpha": 20.0,
                  "meter_bias": {"A": 0.12345, "B": -0.06789},
                  "position_effect": {"上层": 0.0, "下层": 0.03125},
                  "drift_rate": {"A": 0.0021, "B": -0.0013},
                  "window_mean": {"W0": 0.0, "W1": 0.27},
                  "default_sigma": 1e-6}
        data = make_readings(cells, params, noise=False)
        res = solve_arrays(data["meter"], data["position"], data["window"],
                           data["time"], data["value"], sigma=data["sigma"])
        truth_p = 0.03125
        truth_m = -0.06789 - 0.12345
        truth_d = -0.0013 - 0.0021
        p = {c.name: c for c in res.position_diffs()}
        m = {c.name: c for c in res.meter_offsets()}
        dr = {c.name: c for c in res.drift_rates()}
        self.assertLessEqual(
            abs(lower_minus_upper(res) - truth_p), 1e-5)
        self.assertLessEqual(
            abs(m["表偏移 B − A @t=0"].estimate - truth_m), 1e-5)
        self.assertLessEqual(
            abs(dr["漂移率差 B − A"].estimate - truth_d), 1e-7)


class TestHighWeightAndShortWindows(unittest.TestCase):
    """小量超高权重记录 + 极短测量窗口，数值稳健性。"""

    def test_few_very_high_weight_records(self):
        rng = np.random.default_rng(0)
        n_normal = 2000
        # 普通记录 σ=0.01；20 条超高权重 σ=1e-5（权重比 1e6 倍）
        cells = []
        meter = []
        position = []
        window = []
        time = []
        sigma = []
        for i in range(n_normal):
            w = f"W{i % 20}"
            m = "A" if i % 2 == 0 else "B"
            p = "上层" if i % 3 else "下层"
            meter.append(m)
            position.append(p)
            window.append(w)
            time.append(float(i % 20))
            sigma.append(0.01)
        # 高权重锚点记录
        for i in range(20):
            meter.append("A" if i % 2 else "B")
            position.append("下层" if i % 2 else "上层")
            window.append(f"W{i % 20}")
            time.append(float(i % 20) + 0.01)
            sigma.append(1e-5)
        meter = np.array(meter)
        position = np.array(position)
        window = np.array(window)
        time = np.array(time)
        sigma = np.array(sigma)
        truth = {"alpha": 20.0,
                 "meter_bias": {"A": 0.05, "B": -0.02},
                 "position_effect": {"上层": 0.0, "下层": 0.01}}
        value = np.array([
            truth["alpha"] + truth["meter_bias"][m]
            + truth["position_effect"][p]
            for m, p in zip(meter, position)])
        value = value + rng.normal(0, sigma)
        res = solve_arrays(meter, position, window, time, value,
                           sigma=sigma, fit_drift=False)
        # 高权重下位置差应非常接近真值
        self.assertLess(
            abs(lower_minus_upper(res) - 0.01), 1e-3)

    def test_extremely_short_windows(self):
        # 每个窗口跨度仅 1e-6 时间单位，仍能完成静态校准
        cells = [
            {"meter": "A", "position": "上层", "window": "W0", "time": 0.0},
            {"meter": "B", "position": "下层", "window": "W0", "time": 1e-6},
            {"meter": "A", "position": "下层", "window": "W1", "time": 1.0},
            {"meter": "B", "position": "上层", "window": "W1", "time": 1.0 + 1e-6},
        ]
        params = {"alpha": 20.0,
                  "meter_bias": {"A": 0.1, "B": 0.02},
                  "position_effect": {"上层": 0.0, "下层": 0.015},
                  "window_mean": {"W0": 0.0, "W1": 0.1}}
        data = make_readings(cells, params, noise=False)
        res = solve_arrays(data["meter"], data["position"], data["window"],
                           data["time"], data["value"], sigma=data["sigma"],
                           fit_drift=False)
        self.assertAlmostEqual(lower_minus_upper(res), 0.015, places=9)


class TestMillionScaleMemory(unittest.TestCase):
    """百万级读数：额外内存受限下可运行，结果与小规模一致正确。"""

    def test_peak_memory_under_budget(self):
        rng = np.random.default_rng(3)
        n = 1_000_000
        n_win = 50_000
        # 整数编码模拟生产环境的 ID 输入（字符串 unique 是额外开销，
        # 真实管线通常先编码再进算法）
        mi = rng.integers(0, 4, n).astype(np.int64)
        pi = rng.integers(0, 2, n).astype(np.int64)
        wi = np.arange(n, dtype=np.int64) % n_win
        time = rng.uniform(0, 100, n)
        sigma = np.full(n, 0.01)
        bias = np.array([0.04, -0.01, 0.02, -0.03])
        peff = np.array([0.0, 0.012])
        value = 20.0 + bias[mi] + peff[pi] + rng.normal(0, sigma)

        # 输入数组已在内存中，作为基线；只统计拟合算法的额外峰值
        tracemalloc.start()
        baseline, _ = tracemalloc.get_traced_memory()
        res = solve_arrays(mi, pi, wi, time, value,
                           sigma=sigma, fit_drift=False, encoded=True,
                           chunk_bytes=8 * 1024 * 1024)
        _, peak = tracemalloc.get_traced_memory()
        tracemalloc.stop()
        extra_peak = peak - baseline

        # 核心聚合矩阵很小（参数 ~7、窗口数组 5 万×少量），
        # 分块临时数组受 chunk_bytes 限制，算法额外内存远低于 192MB
        self.assertLess(extra_peak, 192 * 1024 * 1024)
        # 结果仍然正确：pos0 − pos1 = -0.012
        con = next(c for c in res.position_diffs()
                   if set(c.name.split("位置差 ")[1].split(" − "))
                   == {"pos0", "pos1"})
        sign = 1.0 if con.name.startswith("位置差 pos1") else -1.0
        self.assertLess(abs(sign * con.estimate - 0.012), 1e-3)
        self.assertEqual(res.n_obs, n)

    def test_csv_three_pass_memory(self):
        """CSV 路径不把读数驻留内存，峰值由分类表+聚合数组决定。"""
        rng = np.random.default_rng(4)
        n = 200_000
        n_win = 5_000
        tmp = tempfile.mkdtemp()
        path = os.path.join(tmp, "big.csv")
        meters = ["A", "B"]
        positions = ["上层", "下层"]
        with open(path, "w", newline="", encoding="utf-8") as fh:
            wr = csv.writer(fh)
            wr.writerow(["meter", "position", "window", "time",
                         "value", "sigma"])
            for i in range(n):
                # 表与位置独立随机，保证交叉、可估
                m = meters[rng.integers(2)]
                p = positions[rng.integers(2)]
                w = f"W{i % n_win}"
                t = i % n_win
                y = 20.0 + (0.05 if m == "A" else -0.02) + (
                    0.012 if p == "下层" else 0.0)
                wr.writerow([m, p, w, t, y, 0.01])
        tracemalloc.start()
        res = solve_csv(path, chunk_bytes=4 * 1024 * 1024)
        _, peak = tracemalloc.get_traced_memory()
        tracemalloc.stop()
        self.assertLess(peak, 192 * 1024 * 1024)
        self.assertEqual(res.n_obs, n)
        self.assertTrue(all(c.estimable for c in res.position_diffs()))


if __name__ == "__main__":
    unittest.main()

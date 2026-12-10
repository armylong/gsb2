"""固定混合负载基准：1200 万像素底图 + 一万个集中在边缘且大量重叠的窗口。

对照：
  - reference_stats：纯 Python（标准库，无 numpy）——题目指定的普通对照
  - numpy_stats：numpy 向量化对照，作为第二参照
  - SpotStatsImage.batch_stats：C++ 高速实现

端到端口径：每组各自做一次完整调用并计时（含输入转换与结果封装），
取多次运行的中位数，避免偶发抖动。

内存口径：用 resource.getrusage 记录进程峰值常驻内存，比较“建图+批次
前后”的增量，统计 C++ 路径的峰值额外占用（要求 <= 192 MB）。

运行：
    .venv/bin/python tests/benchmark.py
"""

import gc
import os
import random
import resource
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import numpy as np

from spotstats import (
    SpotStatsImage,
    numpy_stats,
    reference_stats,
)

IMAGE_H, IMAGE_W = 4000, 3000          # 1200 万像素
N_WINDOWS = 10_000
WINDOW_SIZES = (15, 25, 41, 61)
JITTER = 4
MEMORY_LIMIT_MB = 192.0
SPEEDUP_TARGET = 12.0
SEED = 50146


def build_workload():
    """固定随机种子，生成可复现的混合负载。"""
    rng = random.Random(SEED)
    img = np.array(
        np.random.RandomState(SEED).randint(0, 256, (IMAGE_H, IMAGE_W)),
        dtype=np.uint8,
    )
    # 边缘锚点：四条边 + 四个角，窗口在锚点附近小幅抖动 -> 大量重叠。
    anchors = []
    for _ in range(4):
        anchors += [
            (0, rng.randrange(IMAGE_W)),
            (IMAGE_H - 1, rng.randrange(IMAGE_W)),
            (rng.randrange(IMAGE_H), 0),
            (rng.randrange(IMAGE_H), IMAGE_W - 1),
        ]
    anchors += [(0, 0), (0, IMAGE_W - 1),
                (IMAGE_H - 1, 0), (IMAGE_H - 1, IMAGE_W - 1)]

    windows = []
    for i in range(N_WINDOWS):
        ay, ax = anchors[i % len(anchors)]
        size = WINDOW_SIZES[i % len(WINDOW_SIZES)]
        y = ay + rng.randint(-JITTER, JITTER)
        x = ax + rng.randint(-JITTER, JITTER)
        windows.append((y, x, size, size))
    rng.shuffle(windows)  # 打乱顺序，覆盖反向/乱序编号
    return img, windows


def median_time(fn, rounds):
    times = []
    for _ in range(rounds):
        gc.collect()
        t0 = time.perf_counter()
        result = fn()
        times.append(time.perf_counter() - t0)
    return float(np.median(times)), result


def peak_rss_mb():
    # ru_maxrss：macOS 单位为字节，Linux 单位为 KB。
    raw = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    divisor = 1024 * 1024 if sys.platform == "darwin" else 1024
    return raw / divisor


def results_close(a, b):
    """结构化数组/列表逐项比对（NaN 也视为相等）。"""
    if len(a) != len(b):
        return False
    for ra, rb in zip(a, b):
        if hasattr(rb, "dtype"):
            rb = (int(rb["count"]), float(rb["min"]), float(rb["max"]),
                  float(rb["median"]))
        ca, cma, cxa, cda = (int(ra[0]), float(ra[1]), float(ra[2]),
                             float(ra[3]))
        cb, cmb, cxb, cdb = (int(rb[0]), float(rb[1]), float(rb[2]),
                             float(rb[3]))
        if ca != cb:
            return False
        if ca == 0:
            if not (np.isnan(cma) and np.isnan(cmb) and
                    np.isnan(cxa) and np.isnan(cxb) and
                    np.isnan(cda) and np.isnan(cdb)):
                return False
        elif (cma, cxa, cda) != (cmb, cxb, cdb):
            return False
    return True


def main():
    print("构建固定负载：%dx%d (%d 万像素), %d 个边缘重叠窗口"
          % (IMAGE_H, IMAGE_W, IMAGE_H * IMAGE_W // 10_000, N_WINDOWS))
    img, windows = build_workload()
    img_list = img.tolist()

    # ---- 先做一致性校验（全量 1 万个窗口）----
    print("\n[1/4] 功能一致性校验（全量窗口，纯 Python 对照 vs C++）...")
    t0 = time.perf_counter()
    expected = reference_stats(img_list, windows)
    ref_time = time.perf_counter() - t0
    print("      纯 Python 对照耗时 %.3f s（同时作为基准计时）" % ref_time)

    handle = SpotStatsImage(img)
    got = handle.batch_stats(windows)
    if not results_close(expected, got):
        print("失败：C++ 结果与纯 Python 对照不一致")
        sys.exit(1)
    np_ref = numpy_stats(img, windows)
    if not results_close(expected, np_ref):
        print("失败：numpy 对照与纯 Python 对照不一致")
        sys.exit(1)
    print("      三套实现逐项一致（count/min/max/median，含空窗口 NaN）。")

    # ---- 纯 Python 基准：再补一轮取中位数（2 轮，控制总时长）----
    print("\n[2/4] 纯 Python 对照计时（2 轮取中位数）...")
    py_median, _ = median_time(lambda: reference_stats(img_list, windows), 2)
    print("      纯 Python 中位数耗时 %.3f s" % py_median)

    # ---- numpy 参照 ----
    print("\n[3/4] numpy 对照计时（3 轮取中位数）...")
    np_median, _ = median_time(lambda: numpy_stats(img, windows), 3)
    print("      numpy 中位数耗时 %.3f s" % np_median)

    # ---- C++ 高速实现 + 峰值内存 ----
    print("\n[4/4] C++ 高速实现计时（5 轮取中位数）+ 峰值内存...")
    gc.collect()
    rss_before = peak_rss_mb()
    # 建图本身也算进端到端的额外内存（图像拷贝 12 MB）。
    fast_handle = SpotStatsImage(img)
    cpp_median, cpp_result = median_time(
        lambda: fast_handle.batch_stats(windows), 5
    )
    rss_after = peak_rss_mb()
    extra_mb = rss_after - rss_before
    print("      C++ 中位数耗时 %.4f s" % cpp_median)
    print("      批次峰值额外常驻内存 %.2f MB（限值 %.0f MB）"
          % (extra_mb, MEMORY_LIMIT_MB))

    speedup_py = py_median / cpp_median
    speedup_np = np_median / cpp_median
    print("\n================ 结果汇总 ================")
    print("纯 Python 对照 : %8.3f s" % py_median)
    print("numpy 对照     : %8.3f s" % np_median)
    print("C++ 高速实现   : %8.4f s" % cpp_median)
    print("加速比(对纯Python) : %.1fx  （目标 >= %.0fx）"
          % (speedup_py, SPEEDUP_TARGET))
    print("加速比(对numpy)    : %.1fx" % speedup_np)
    print("峰值额外内存       : %.2f MB（限值 %.0f MB）"
          % (extra_mb, MEMORY_LIMIT_MB))

    ok_speed = speedup_py >= SPEEDUP_TARGET
    ok_mem = extra_mb <= MEMORY_LIMIT_MB
    print("\n判定：速度 %s；内存 %s"
          % ("达标" if ok_speed else "未达标",
             "达标" if ok_mem else "未达标"))

    fast_handle.close()
    handle.close()
    if not (ok_speed and ok_mem):
        sys.exit(2)


if __name__ == "__main__":
    main()

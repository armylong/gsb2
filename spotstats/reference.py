"""对照实现：纯 Python（标准库）与 numpy 向量化版本。

两个对照与 C++ 核心遵循完全相同的语义：
  - 窗口与图像取交集，交集为空 -> count=0，min/max/median 为 NaN；
  - 中位数为下中位数：排序后下标 floor((count-1)/2) 的元素；
  - 输出顺序严格等于请求顺序。
"""

from __future__ import annotations

import math
from typing import List, Sequence, Tuple

Window = Tuple[int, int, int, int]
Result = Tuple[int, float, float, float]

_NAN = math.nan


def reference_stats(
    image: Sequence[Sequence[int]],
    windows: Sequence[Window],
) -> List[Result]:
    """纯 Python 对照实现（只用标准库，无 numpy）。

    参数
    ----
    image:
        嵌套序列 ``image[y][x]``，元素为整数灰度值。
    windows:
        ``(y, x, height, width)`` 四元组序列，可任意越界/重叠/反向编号。

    返回
    ----
    与请求等长的列表，每项为 ``(count, min, max, median)``。
    用字典直方图统计，逻辑直白，便于逐项核对。
    """
    height = len(image)
    width = len(image[0]) if height > 0 else 0

    results: List[Result] = []
    for y, x, win_h, win_w in windows:
        ya = max(y, 0)
        yb = min(y + win_h, height)
        xa = max(x, 0)
        xb = min(x + win_w, width)

        if yb <= ya or xb <= xa:
            results.append((0, _NAN, _NAN, _NAN))
            continue

        histogram: dict = {}
        mn = None
        mx = None
        count = 0
        for yy in range(ya, yb):
            row = image[yy]
            for xx in range(xa, xb):
                v = row[xx]
                histogram[v] = histogram.get(v, 0) + 1
                count += 1
                if mn is None or v < mn:
                    mn = v
                if mx is None or v > mx:
                    mx = v

        target_rank = (count - 1) // 2
        cumulative = 0
        median = None
        for value in sorted(histogram):
            cumulative += histogram[value]
            if cumulative > target_rank:
                median = value
                break

        results.append((count, float(mn), float(mx), float(median)))

    return results


def numpy_stats(image, windows: Sequence[Window]):
    """numpy 向量化对照，返回与原生层同构的结构化数组。

    每个窗口用切片取交集后，以 numpy 聚合 min/max、排序取下中位数。
    窗口循环本身仍是 Python 级别的，这正是它与 C++ 核心的差距来源。
    """
    import numpy as np

    arr = np.asarray(image)
    if arr.ndim != 2:
        raise ValueError("只支持二维灰度图")
    height, width = arr.shape
    windows = list(windows)

    dtype = np.dtype([
        ("count", np.int64),
        ("min", np.float64),
        ("max", np.float64),
        ("median", np.float64),
    ])
    out = np.empty(len(windows), dtype=dtype)

    for i, (y, x, win_h, win_w) in enumerate(windows):
        ya = max(y, 0)
        yb = min(y + win_h, height)
        xa = max(x, 0)
        xb = min(x + win_w, width)

        if yb <= ya or xb <= xa:
            out[i] = (0, _NAN, _NAN, _NAN)
            continue

        region = arr[ya:yb, xa:xb]
        flat = np.ravel(region)
        count = int(flat.size)
        ordered = np.sort(flat)
        median = float(ordered[(count - 1) // 2])
        out[i] = (
            count,
            float(flat.min()),
            float(flat.max()),
            median,
        )

    return out

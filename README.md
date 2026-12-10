# spotstats — 显微图窗口局部统计的 C++ 高速实现

对一张灰度大图反复查询成千上万个窗口的**有效像素数、最小值、最大值、中位数**。
计算核心用 C++17 写成，通过纯 C ABI + `ctypes` 暴露给 Python，**零外部运行时
依赖**（不需要 pybind11；ctypes 调用期间自动释放 GIL，支持多线程并发批次）。

## 目录结构

```
src/spotstats_core.cpp   C++ 核心：句柄注册表 + 全局线程池 + 直方图中位数
spotstats/native.py      ctypes 绑定，SpotStatsImage
spotstats/reference.py   两个对照：纯 Python（标准库）与 numpy 向量化
tests/test_correctness.py  功能正确性（三套实现逐项核对）
tests/test_concurrency.py  GIL 释放 / 并发批次 / 资源回收
tests/benchmark.py         固定混合负载的速度与内存基准
build.sh                 一键编译共享库
```

## 构建

```bash
./build.sh                 # 生成 spotstats/libspotstats.dylib（Linux 为 .so）
```

只用系统自带 C++ 编译器，无需安装任何第三方头文件或库。

## 快速上手

```python
import numpy as np
from spotstats import SpotStatsImage, reference_stats

image = np.random.randint(0, 256, (4000, 3000), dtype=np.uint8)  # 1200 万像素
windows = [
    (0, 0, 31, 31),       # (y, x, height, width)
    (-5, -5, 10, 10),     # 越界：只统计与图像的交集
    (3998, 2998, 20, 20), # 右下角越界
    (0, 0, 0, 5),         # 空窗口 -> count=0，其余 NaN
]

with SpotStatsImage(image) as stats:
    out = stats.batch_stats(windows)   # 输出顺序严格等于请求顺序
    for row, win in zip(out, windows):
        print(win, row["count"], row["min"], row["max"], row["median"])

# 纯 Python 对照（无 numpy 也能跑），结果逐项一致
expected = reference_stats(image.tolist(), windows)
```

`batch_stats` 返回 numpy 结构化数组，字段为
`count(int64)、min(float64)、max(float64)、median(float64)`。
同一张 `SpotStatsImage` 可反复对不同尺寸、不同坐标的窗口发起批次，
底层只在构造时拷贝一次图像。

## 语义约定

- **越界处理**：每个窗口与图像矩形求交集，统计交集内像素；交集为空
  （完全在图外、或高/宽 ≤ 0）时返回 `count=0`，`min/max/median` 为 `NaN`。
- **中位数**：取下中位数，即交集像素排序后下标 `floor((count-1)/2)` 的元素；
  偶数个像素时不取两个中间值的平均。三套实现遵循同一约定。
- **顺序**：允许窗口重叠、反向/乱序编号、空窗口、同坐标不同尺寸，
  输出顺序严格按请求顺序。
- **带间距区域**：构造接受任意 numpy 视图（转置、翻转、跨步、带 padding 的
  非连续数组），按其带符号字节 stride 逐元素读取，并重建成内部连续缓冲；
  之后所有批次都走最快的连续路径。
- **数据类型**：支持 `uint8` 与 `uint16`。

## 实现要点

- `uint8` 中位数：每线程一个 256-bin 直方图，`O(n+256)`，窗口间复用、零分配。
- `uint16` 中位数：每线程代戳（generation stamp）稀疏直方图 + touched 列表，
  避免每窗口清零 65536 项；对 touched 排序取下中位数。
- 全局固定线程池分块并行；句柄用 `shared_ptr` 注册管理，批次运行期间即使
  关闭句柄，底层图像也会保活到计算结束，之后内存立即回收。
- Apple Silicon 上池大小默认取性能核数（`hw.perflevel0.physicalcpu`），
  避免把任务摊到能效核反而降速。

## 并发与资源回收

`ctypes` 在外部函数调用期间释放 GIL，因此多个 Python 线程可同时对同一张或
不同张底图发起批次（见 `tests/test_concurrency.py`）。批次结束后调用
`close()`（或退出 `with` 块）即释放 C++ 侧拷贝的图像内存；
`alive_images()` 可查看当前存活句柄数。

## 性能（固定混合负载）

负载：4000×3000（1200 万像素）uint8 底图，10000 个集中在四条边与四角、
带 ±4 像素抖动、4 种尺寸（15/25/41/61）大量重叠的窗口。

在 10 核 Apple Silicon（4 性能核 + 6 能效核）上实测：

| 实现 | 端到端中位数耗时 | 相对纯 Python |
| --- | --- | --- |
| 纯 Python 对照（标准库） | ~0.26 s | 1.0× |
| numpy 向量化对照 | ~0.10 s | ~2.5× |
| **C++ 高速实现** | **~0.0025 s** | **~100×** |

- 端到端加速比要求 ≥ 12×，实测约 **100×**。
- 批次峰值额外常驻内存约 **12 MB**（主要为 1200 万像素图像的一份拷贝），
  限值 192 MB。

复现：

```bash
.venv/bin/python tests/benchmark.py        # 含三套实现的全量一致性校验
.venv/bin/python tests/test_correctness.py
.venv/bin/python tests/test_concurrency.py
```

> 说明：numpy 已安装在仓库本地 `.venv` 中（已被 .gitignore 忽略），仅用于
> 对照与基准；核心库本身和纯 Python 对照不依赖 numpy。

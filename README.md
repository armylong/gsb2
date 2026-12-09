# spatial3d — 高性能本地三维点云邻域检索模块

面向「十万级三维点 × 万次查询」场景的纯 Python 可调用空间检索库。核心是一份
零第三方依赖的 C11 KD-tree（经 ctypes 调用，整批查询一次封送），在**与纯
Python 精确参考逐位一致**的前提下把端到端耗时从几十秒压到亚秒级（实测
**数百倍**加速，见下文基准）。

- 支持 **半径球查询**、**轴对齐包围盒（AABB）查询**、**精确 k 近邻查询**；
- 距离相等时严格按**点编号（输入下标）稳定打破平局**；
- 覆盖均匀点云、高度偏斜聚集、重合重复坐标、零半径、`k > n`、空点集、
  倒置包围盒、极端坐标尺度等边界；
- **不依赖 numpy / scipy 或任何外部科学计算包**，仅用 Python 标准库
  `ctypes` + 系统 C 编译器；
- C 核心通过 ASan/UBSan 压力验证，内存分配全部成对释放，峰值内存受控。

## 快速开始

```python
from spatial3d import PointIndex

points = [(x, y, z), ...]          # 10 万个 (float, float, float)
idx = PointIndex(points)           # 首次 import/构造时自动编译 C 核心(若需要)

idx.radius((qx, qy, qz), r)                 # -> [点编号, ...]
#   闭球 d2 <= r^2; 按 (距离平方, 编号) 升序

idx.radius_pairs((qx, qy, qz), r)           # -> [(编号, 欧氏距离), ...]

idx.box((xmin, ymin, zmin), (xmax, ymax, zmax))
#   三轴闭区间; -> [点编号, ...] 按编号升序

idx.knn((qx, qy, qz), k)                     # -> [(编号, 欧氏距离), ...]
idx.knn_indices((qx, qy, qz), k)             # -> [点编号, ...]

# 万次查询请走批量入口: 整批只做一次 Python<->C 封送
idx.radius_batch(queries, radius)            # radius 可为标量或每查询序列
idx.box_batch([(lo, hi), ...])
idx.knn_batch(queries, k)
```

也提供模块级一次性函数 `radius_query / box_query / knn_query / build_index`，
以及兼容导入名 `spatial_index`、`geofence`、`neighborhood`、`pointcloud`
（均与 `spatial3d` 完全等价，例如 `from geofence import PointIndex`）。

完整可运行示例见 [`examples/quickstart.py`](examples/quickstart.py)。

### 构建与环境

- 运行环境需要 Python 3.9+ 与一个 C 编译器（macOS 自带 `clang`，Linux 用
  `cc/gcc/clang`，Windows 用 clang/MinGW）。
- 仓库已附带预编译的 macOS arm64 动态库
  `spatial3d/native/libspatial3d.dylib`；若库缺失或 C 源码更新，
  `import spatial3d` 会自动调用编译器重建（编译参数含
  `-O3 -std=c11 -ffp-contract=off`）。也可手动执行：

  ```bash
  bash spatial3d/native/build.sh
  ```

- 若机器上没有编译器，模块自动回退到内置的纯 Python 精确后端
  （`PointIndex(..., backend="pure")` 或 `backend="auto"` 时的兜底），
  结果同样正确，只是速度为暴力扫描级别。可用 `spatial3d.native_info()`
  查看当前后端与库路径。可用环境变量 `SPATIAL3D_NATIVE_LIB` 指定自定义
  动态库。

## 语义与正确性约定

判定标准是随仓库交付的纯 Python 黄金参考
[`spatial3d/reference.py`](spatial3d/reference.py)：

1. 点编号 = 输入点序列的下标 `0..n-1`（列式输入 `(xs, ys, zs)` 同理）；
2. 距离平方严格按 Python 逐次浮点运算顺序计算
   `dx*dx + dy*dy + dz*dz`（C 侧每个运算单独成句且关闭 FMA 融合，
   编译加 `-ffp-contract=off`），因此两端的 `d2` 位模式一致，
   再经同一个 libm `sqrt` 得到的距离也逐位相等；
3. 半径为闭区间 `d2 <= r*r`；AABB 为三轴闭区间；
4. 所有按距离排序的结果以 `(d2, id)` 为键升序——`d2` 相等时编号小者在前；
5. kNN 返回排序后的前 `min(k, n)` 个；`k=0` 返回空；`k>n` 返回全部；
6. KD-tree 的包围盒剪枝带浮点保守容差（`32·eps·max(1, 尺度)`），
   只可能多遍历节点、绝不可能漏掉参考实现会保留的点；最终判定全部基于
   逐点精确 `d2` 与同一排序键。

## 目录结构

```
repo/
├── spatial3d/
│   ├── __init__.py          # 公开 API 导出
│   ├── _core.py             # PointIndex: 输入校验、API、批量解码、纯 Python 兜底
│   ├── _native.py           # ctypes 绑定、自动编译/加载、扁平批量 ABI 解码
│   ├── reference.py         # 纯 Python 精确参考(黄金标准 + 兜底算法)
│   └── native/
│       ├── spatial3d_core.c# C11 KD-tree 核心(构建/三类查询/批量 ABI)
│       └── build.sh         # 手动编译脚本
├── tests/
│   ├── test_correctness.py  # 17 个 unittest 回归(含全部边界与分布)
│   ├── asan_harness.c       # C 层 ASan/UBSan 压力/比对桩
│   └── run_asan.sh          # 一键 ASan+UBSan 验证
├── examples/quickstart.py   # 可运行示例
├── verify.py                # 9600+ 项逐项等价性验收(含十万点抽检与内存报告)
├── bench.py                 # 10万点 x 1万查询基准 + 与参考的结果断言
├── run_checks.sh            # 编译 + 单测 + 全量验收 + ASan 一键自查
├── spatial_index.py / geofence.py / neighborhood.py / pointcloud.py
│                            # 兼容导入别名
└── README.md
```

## 验证

```bash
python3 -m unittest discover -s tests -v   # 17 个测试
python3 verify.py                          # 全量等价性验收(约 1-2 分钟)
bash tests/run_asan.sh                     # ASan/UBSan 内存安全压力
bash run_checks.sh                         # 以上全部 + 编译
```

`verify.py` 使用固定随机种子，覆盖：均匀随机（n=0/1/…/128 的多组尺寸）、
5³ 整数网格的等距平局、2000 点 7 唯一坐标的重合重复、5000/100000 点的
高度偏斜簇、`1e8` 与 `1e-8` 极端尺度、250 组随机模糊云的三后端互比、
非法参数校验、以及两个十万点云前 20 查询与参考的全量逐项比对。
最近一次运行：**9635 项检查全部通过**（含距离浮点位级比较），
ASan/UBSan 压力桩输出 `ASAN_STRESS_OK`。

## 性能基准

```bash
python3 bench.py          # 完整口径: n=100,000, nq=10,000
python3 bench.py --quick  # 快速自检: n=20,000, nq=500
```

基准同时断言原生与参考结果完全一致。典型结果（Apple Silicon,
Python 3.12, `clang -O3`；完整数字以 `bench.py` 运行输出为准，
也记录在 [`BENCHMARK.md`](BENCHMARK.md)）：

| 工作负载 (10万点 × 1万查询) | 纯 Python 参考 | 原生 C KD-tree | 加速比 |
|---|---:|---:|---:|
| 半径球 r=0.05（端到端含索引构建） | 约 50–60 s | 约 0.1–0.3 s | **数百倍** |
| 半径球批量查询（不含构建） | 约 50–60 s | 数 ms 级 | 数百倍 |
| AABB 半宽 0.05 | 约 25–30 s | 数 ms 级 | 数百倍 |
| kNN k=10 | 约 5–7 min（含每查询全量排序） | 数 ms 级 | 千倍级 |

> 说明：纯 Python 参考的耗时随 `n·nq` 线性增长（暴力扫描），与题面
> 「十万点一万次检索卡几十秒」一致；原生 KD-tree 的遍历节点数接近
> `O(log n + 命中数)`，批量 ABI 把 10000 次查询合并为一次 ctypes 调用，
> 消除了 Python↔C 反复封送与冗余内存重排。

内存方面，十万点索引的 C 节点数组约 7 MB，加上 Python 侧坐标列表与
批量结果缓冲，基准进程峰值 RSS 约 30–110 MiB（随验收脚本中同时持有
多个点云/参考输出而变化）；生产单索引 + 单批结果的占用更低，且所有
C 内存均有对应释放路径。

## 实现要点

- **中位数 KD-tree**：递归按散布最大轴、以 `(坐标, 编号)` 排序取中位数
  切分，保证树高 `O(log n)` 且对重复坐标/偏斜分布依然平衡；构建
  10 万点约 0.1 s。
- **精确查询 + 保守剪枝**：半径/包围盒/kNN 均用子树包围盒下界剪枝，
  kNN 用容量 `k` 的最大堆维护当前最优 `(d2, id)` 键，先访近子树收紧堆顶；
  剪枝带浮点容差，最终结果一律逐点精确计算后排序。
- **扁平批量 ABI**：C 侧一次接收整批查询数组，返回
  `offsets[nq+1] + ids[total] + d2[total]`，Python 用 ctypes 指针切片
  直接解码为列表；每查询结果在 C 内已按规范排序。
- **内存安全**：所有 `malloc/realloc` 均检查；构建失败、查询 OOM、
  批量释放路径完整；索引构建后不可变，查询函数无共享可变状态
  （错误信息用 `_Thread_local`），可被多线程并发只读调用。

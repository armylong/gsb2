#!/usr/bin/env python3
"""spatial3d 快速上手示例: 三种查询 + 批量 + 边界输入。"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from spatial3d import PointIndex, native_info

print("native:", native_info())

points = [
    (0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0), (1.0, 1.0, 1.0), (0.0, 0.0, 0.0),  # 与 0 号重合
]
idx = PointIndex(points)
print("index:", idx)

q = (0.0, 0.0, 0.0)
print("\n半径 r=1 (编号, 欧氏距离), 距离相等按编号稳定排序:")
print(" ", idx.radius_pairs(q, 1.0))

print("\n包围盒 [0,1]^3 内的点编号(按编号升序):")
print(" ", idx.box((0.0, 0.0, 0.0), (1.0, 1.0, 1.0)))

print("\nk=3 精确近邻:")
print(" ", idx.knn(q, 3))

print("\n零半径(返回与查询点完全重合的全部点):")
print(" ", idx.radius(q, 0.0))

print("\nk 大于总点数(返回全部并排序):")
print(" ", idx.knn(q, 10_000))

print("\n批量查询(一次封送处理整批):")
queries = [q, (1.0, 1.0, 1.0)]
print(" radius_batch:", idx.radius_batch(queries, 1.0))
print(" knn_batch:", idx.knn_batch(queries, 2))
boxes = [((-0.1, -0.1, -0.1), (0.5, 0.5, 0.5)),
         ((0.0, 0.0, 0.0), (1.0, 1.0, 1.0))]
print(" box_batch:", idx.box_batch(boxes))

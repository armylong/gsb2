"""坏点修复: 只用「确认安全」的邻域像素插值。

安全约束
--------
1. 捐赠像素排除坏点表里所有 candidate/confirmed/manual 点 (rejected 是人工认定的正常点, 可用)。
2. 8 邻域优先; 邻域全被排除时逐圈扩大搜索环, 直到取到安全捐赠。
3. 画面边缘只在图像实际边界内取捐赠, 不做镜像/填充编造像素。
4. 每个点的捐赠来源都会记录, 两个坏点相邻时不会互相拿值。
"""

from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np

from .model import DefectTable, PixelDefect

NEIGH8 = ((-1, -1), (0, -1), (1, -1), (-1, 0), (1, 0), (-1, 1), (0, 1), (1, 1))


@dataclass
class RepairInfo:
    """单个点的修复来源, 供 UI 审计。"""

    x: int
    y: int
    donor_coords: list[tuple[int, int]] = field(default_factory=list)
    ring: int = 0              # 实际用到的搜索环 (0 = 8 邻域)
    edge: bool = False         # 是否处于画面边缘
    expanded: bool = False     # 是否因为邻域被坏点占满而扩大了搜索


def _build_donor_map(
    width: int, height: int, targets: list[PixelDefect], excluded: set[tuple[int, int]]
) -> dict[tuple[int, int], RepairInfo]:
    """为每个待修点预算安全捐赠坐标。"""
    infos: dict[tuple[int, int], RepairInfo] = {}
    for d in targets:
        x, y = d.x, d.y
        info = RepairInfo(x=x, y=y, edge=(x in (0, width - 1) or y in (0, height - 1)))
        ring = 0
        while True:
            donors: list[tuple[int, int]] = []
            for dy in range(-ring - 1, ring + 2):
                for dx in range(-ring - 1, ring + 2):
                    if max(abs(dx), abs(dy)) != ring + 1:
                        continue
                    nx, ny = x + dx, y + dy
                    if not (0 <= nx < width and 0 <= ny < height):
                        continue  # 边缘: 越界位置直接跳过, 不编造
                    if (nx, ny) in excluded:
                        continue  # 另一个坏点/候选: 绝不作为捐赠
                    donors.append((nx, ny))
            if donors or ring >= max(width, height):
                info.donor_coords = donors
                info.ring = ring
                info.expanded = ring > 0
                break
            ring += 1
        if not info.donor_coords:
            # 理论上只有整幅图全是坏点才会走到, 退化为同列/同行最远点并标注
            info.donor_coords = [(max(0, min(width - 1, x)), 0 if y != 0 else height - 1)]
            info.expanded = True
        infos[(x, y)] = info
    return infos


def repair_frame(
    frame: np.ndarray,
    table: DefectTable,
    infos: dict[tuple[int, int], RepairInfo] | None = None,
) -> tuple[np.ndarray, dict[tuple[int, int], RepairInfo]]:
    """修复一帧, 返回 (新帧, 捐赠信息)。原帧不修改。"""
    targets = table.target_points()
    if infos is None:
        infos = _build_donor_map(table.width, table.height, targets,
                                 table.donor_excluded_coords())
    out = frame.copy()
    # 按环数从小到大修: 即使两个坏点相邻, 先修的点也不会被后修的点当捐赠
    # (捐赠坐标已预算且来自原始安全集, 这里直接按预算取均值)
    for d in sorted(targets, key=lambda p: (infos[(p.x, p.y)].ring, p.y, p.x)):
        info = infos[(d.x, d.y)]
        vals = np.array([frame[y, x] for (x, y) in info.donor_coords], dtype=np.float32)
        out[d.y, d.x] = np.round(vals.mean(axis=0)).astype(np.uint8)
    return out, infos


def build_infos(table: DefectTable) -> dict[tuple[int, int], RepairInfo]:
    return _build_donor_map(
        table.width, table.height, table.target_points(), table.donor_excluded_coords()
    )


def diff_visual(before: np.ndarray, after: np.ndarray, mask: np.ndarray | None = None) -> np.ndarray:
    """修复前后差值可视化。

    未改动区域显示中性灰 (128); 修暗了 (原值更亮) 偏红, 修亮了偏蓝;
    差值幅度放大 4 倍便于观察, 只在 mask 处保留彩色, 其余压成灰。
    """
    delta = after.astype(np.int16) - before.astype(np.int16)  # 正=补亮, 负=压暗
    gray_delta = delta.mean(axis=2)
    amp = np.clip(np.abs(gray_delta) * 4, 0, 127).astype(np.uint8)
    pos = np.where(gray_delta > 0, amp, 0).astype(np.uint8)   # 补亮 -> 蓝
    neg = np.where(gray_delta < 0, amp, 0).astype(np.uint8)   # 压暗 -> 红
    vis = np.empty_like(before)
    vis[:, :, 0] = 128 + pos
    vis[:, :, 1] = 128
    vis[:, :, 2] = 128 + neg
    if mask is not None:
        m3 = cv2.dilate(mask.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
        out = np.full_like(before, 128)
        out[m3] = vis[m3]
        return out
    return vis


def overlay_markers(
    frame: np.ndarray,
    table: DefectTable,
    show_candidates: bool = True,
    show_objects: bool = False,
    show_highlights: bool = False,
) -> np.ndarray:
    """在画面上叠加坏点/候选/物体/高光框, 返回新帧。"""
    out = frame.copy()
    color = {
        "confirmed": (0, 200, 0),    # 绿
        "manual": (0, 200, 0),
        "candidate": (0, 200, 255),  # 黄
        "rejected": (160, 160, 160), # 灰
    }
    if show_candidates:
        for d in table.defects.values():
            c = color.get(d.status, (255, 255, 255))
            cv2.drawMarker(out, (d.x, d.y), c, cv2.MARKER_TILTED_CROSS, markerSize=9, thickness=1)
            if d.status == "rejected":
                cv2.circle(out, (d.x, d.y), 5, c, 1)
    if show_objects:
        for obj in table.objects:
            x, y, w, h = obj["bbox"]
            cv2.rectangle(out, (x, y), (x + w, y + h), (0, 128, 255), 1)
            cv2.putText(out, "OBJ", (x, max(12, y - 2)),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.35, (0, 128, 255), 1)
    if show_highlights:
        for ev in table.highlights:
            x, y, w, h = ev["bbox"]
            cv2.rectangle(out, (x, y), (x + w, y + h), (255, 128, 0), 1)
    return out

"""工程数据模型: 坏点表、候选状态与 JSON 存取。

状态说明
--------
status:
    candidate  检测出的候选, 尚未人工裁决
    confirmed  人工确认, 导出时会被修复
    rejected   人工否决的误报, 不修复, 但其像素值可作为修复用的邻域捐赠
    manual     人工补点, 与 confirmed 同等对待
kind:
    hot        持续偏亮
    dark       持续偏暗
    unknown    人工补点等无法判定极性的点
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

VALID_KINDS = ("hot", "dark", "unknown")
VALID_STATUS = ("candidate", "confirmed", "rejected", "manual")
# 导出时真正被修复的状态
TARGET_STATUS = ("confirmed", "manual")
# 不能作为邻域捐赠值的状态 (rejected 已被人工认定为正常像素, 允许捐赠)
DONOR_EXCLUDED_STATUS = ("candidate", "confirmed", "manual")


@dataclass
class PixelDefect:
    """单个像素位置上的异常记录。"""

    x: int
    y: int
    kind: str = "unknown"
    status: str = "candidate"
    support: int = 0          # 证据成立的帧数
    total_frames: int = 0     # 参与统计的总帧数
    mean_delta: float = 0.0   # 相对局部背景的平均差, 正=偏亮, 负=偏暗
    score: float = 0.0        # 综合评分 |mean_delta| * support_ratio
    inactive_segments: list = field(default_factory=list)  # [[起, 止], ...] 证据不明显的帧段
    note: str = ""

    @property
    def key(self) -> tuple[int, int]:
        return (self.x, self.y)

    @property
    def support_ratio(self) -> float:
        return self.support / self.total_frames if self.total_frames else 0.0

    def to_dict(self) -> dict:
        return {
            "x": self.x,
            "y": self.y,
            "kind": self.kind,
            "status": self.status,
            "support": self.support,
            "total_frames": self.total_frames,
            "mean_delta": round(self.mean_delta, 3),
            "score": round(self.score, 3),
            "inactive_segments": self.inactive_segments,
            "note": self.note,
        }

    @classmethod
    def from_dict(cls, d: dict) -> "PixelDefect":
        return cls(
            x=int(d["x"]),
            y=int(d["y"]),
            kind=d.get("kind", "unknown"),
            status=d.get("status", "candidate"),
            support=int(d.get("support", 0)),
            total_frames=int(d.get("total_frames", 0)),
            mean_delta=float(d.get("mean_delta", 0.0)),
            score=float(d.get("score", 0.0)),
            inactive_segments=[list(map(int, s)) for s in d.get("inactive_segments", [])],
            note=d.get("note", ""),
        )


@dataclass
class DefectTable:
    """一个视频对应的完整坏点工程。"""

    source_path: str
    width: int
    height: int
    frame_count: int
    fps: float
    # (x, y) -> PixelDefect
    defects: dict[tuple[int, int], PixelDefect] = field(default_factory=dict)
    # 长时间停住的亮/暗物体 (大连通域), 仅展示不修复
    objects: list[dict] = field(default_factory=list)
    # 移动高光事件 (短暂、空间成块), 仅展示不修复
    highlights: list[dict] = field(default_factory=list)
    params: dict = field(default_factory=dict)

    # ---- 增删改 ----------------------------------------------------------
    def add(self, defect: PixelDefect, overwrite: bool = True) -> None:
        if not (0 <= defect.x < self.width and 0 <= defect.y < self.height):
            raise ValueError(f"像素坐标越界: ({defect.x}, {defect.y})")
        if defect.kind not in VALID_KINDS or defect.status not in VALID_STATUS:
            raise ValueError("非法 kind/status")
        if not overwrite and defect.key in self.defects:
            return
        self.defects[defect.key] = defect

    def get(self, x: int, y: int) -> Optional[PixelDefect]:
        return self.defects.get((x, y))

    def remove(self, x: int, y: int) -> None:
        self.defects.pop((x, y), None)

    # ---- 查询视图 --------------------------------------------------------
    def points_by_status(self, statuses: tuple[str, ...]) -> list[PixelDefect]:
        return [d for d in self.defects.values() if d.status in statuses]

    def target_points(self) -> list[PixelDefect]:
        """导出时要修复的点。"""
        return self.points_by_status(TARGET_STATUS)

    def donor_excluded_coords(self) -> set[tuple[int, int]]:
        """修复时禁止作为捐赠值的坐标 (所有尚未被否决的已知异常点)。"""
        return {d.key for d in self.points_by_status(DONOR_EXCLUDED_STATUS)}

    # ---- 持久化 ----------------------------------------------------------
    def to_dict(self) -> dict:
        return {
            "version": 1,
            "source_path": self.source_path,
            "width": self.width,
            "height": self.height,
            "frame_count": self.frame_count,
            "fps": self.fps,
            "params": self.params,
            "defects": [d.to_dict() for d in sorted(self.defects.values(), key=lambda v: (v.y, v.x))],
            "objects": self.objects,
            "highlights": self.highlights,
        }

    def save(self, path: str | Path) -> None:
        Path(path).write_text(
            json.dumps(self.to_dict(), ensure_ascii=False, indent=2), encoding="utf-8"
        )

    @classmethod
    def from_dict(cls, d: dict) -> "DefectTable":
        table = cls(
            source_path=d["source_path"],
            width=int(d["width"]),
            height=int(d["height"]),
            frame_count=int(d["frame_count"]),
            fps=float(d["fps"]),
            objects=list(d.get("objects", [])),
            highlights=list(d.get("highlights", [])),
            params=dict(d.get("params", {})),
        )
        for item in d.get("defects", []):
            defect = PixelDefect.from_dict(item)
            table.defects[defect.key] = defect
        return table

    @classmethod
    def load(cls, path: str | Path) -> "DefectTable":
        return cls.from_dict(json.loads(Path(path).read_text(encoding="utf-8")))

"""工程保存/读取与带热点标注的导出。"""

from __future__ import annotations

import json
from dataclasses import dataclass

import numpy as np
from PySide6.QtCore import QPointF, QRectF, Qt
from PySide6.QtGui import (
    QColor,
    QImage,
    QPainter,
    QPen,
)

from .imaging import to_qimage
from .models import GenConfig, RegionRecord, json_sanitize

PROJECT_VERSION = 1

# 结论 → 标注颜色
VERDICT_COLOR = {
    "two_spot": QColor(46, 160, 67),       # 绿
    "one_spot": QColor(37, 99, 235),       # 蓝
    "ambiguous": QColor(214, 158, 46),     # 琥珀
    "failed": QColor(214, 60, 60),         # 红
}


@dataclass
class Project:
    source_path: str | None
    gen_config: GenConfig | None
    image: np.ndarray
    regions: list[RegionRecord]
    display_flip_x: bool = False
    display_flip_y: bool = False

    def to_dict(self) -> dict:
        return {
            "version": PROJECT_VERSION,
            "source_path": self.source_path,
            "gen_config": self.gen_config.to_dict() if self.gen_config else None,
            "display_flip_x": self.display_flip_x,
            "display_flip_y": self.display_flip_y,
            "regions": [r.to_dict() for r in self.regions],
        }


def save_project(path: str, project: Project) -> None:
    with open(path, "w", encoding="utf-8") as f:
        json.dump(json_sanitize(project.to_dict()), f, ensure_ascii=False, indent=2)


def load_project(path: str) -> dict:
    """只读取工程元数据（图像需另外载入）。"""
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    if data.get("version") != PROJECT_VERSION:
        raise ValueError(f"不支持的工程版本: {data.get('version')}")
    data["gen_config"] = (
        GenConfig.from_dict(data["gen_config"]) if data.get("gen_config") else None
    )
    data["regions"] = [RegionRecord.from_dict(r) for r in data.get("regions", [])]
    return data


def _draw_cross(painter: QPainter, x: float, y: float, size: float, color: QColor) -> None:
    pen = QPen(color)
    pen.setWidthF(1.2)
    painter.setPen(pen)
    painter.drawLine(QPointF(x - size, y), QPointF(x + size, y))
    painter.drawLine(QPointF(x, y - size), QPointF(x, y + size))


def export_annotated(
    path: str,
    image: np.ndarray,
    regions: list[RegionRecord],
    chosen: dict[str, str] | None = None,
    scale: int = 6,
) -> None:
    """导出带 ROI 框、中心十字和 σ 圆圈的标注图。

    chosen: region_id -> "one" | "two"，默认按 recommendation 选。
    """
    base = to_qimage(image).scaled(
        image.shape[1] * scale,
        image.shape[0] * scale,
        Qt.AspectRatioMode.IgnoreAspectRatio,
        Qt.TransformationMode.FastTransformation,
    )
    out = QImage(base.size(), QImage.Format_ARGB32)
    out.fill(Qt.black)
    painter = QPainter(out)
    painter.drawImage(0, 0, base)
    painter.setRenderHint(QPainter.RenderHint.Antialiasing)

    font = painter.font()
    font.setPointSize(max(8, scale + 3))
    painter.setFont(font)

    for rec in regions:
        if rec.result is None:
            continue
        res = rec.result
        verdict = res.recommendation
        color = VERDICT_COLOR.get(verdict, QColor(200, 200, 200))
        pen = QPen(color)
        pen.setWidthF(max(1.0, scale * 0.35))
        painter.setPen(pen)
        r = rec.roi
        painter.drawRect(QRectF(r.x0 * scale, r.y0 * scale, r.width * scale, r.height * scale))

        pick = (chosen or {}).get(rec.region_id)
        if pick == "one" or (pick is None and verdict in ("one_spot", "failed", "ambiguous")):
            fit = res.one
        else:
            fit = res.two if verdict == "two_spot" else res.one
        if fit is None or not fit.success:
            continue

        for i, sp in enumerate(fit.spots):
            cx, cy = sp.cx * scale, sp.cy * scale
            _draw_cross(painter, cx, cy, 2.2 * scale, color)
            painter.drawEllipse(QPointF(cx, cy), sp.sigma * scale, sp.sigma * scale)
            label = f"{rec.name}#{i + 1}" if fit.n_spots > 1 else rec.name
            painter.drawText(QPointF(cx + 2.5 * scale, cy - 2.5 * scale), label)

        if verdict == "ambiguous":
            painter.drawText(
                QPointF(r.x0 * scale + 2, r.y0 * scale - max(3, scale * 0.8)),
                f"{rec.name}: 不确定",
            )

    painter.end()
    if not out.save(path):
        raise RuntimeError(f"导出失败: {path}")

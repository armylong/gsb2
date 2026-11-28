"""用 Pillow 把正面/背面版面渲染成打样页 PNG。

渲染只接受物理规格（毫米）+ DPI，导出像素尺寸完全由二者决定；
GUI 预览缩放不经过这里，因此改预览比例不会改变打样尺寸。
"""

from __future__ import annotations

import json
from dataclasses import dataclass

from PIL import Image, ImageDraw

from .cards import validate_record
from .fonts import load_font
from .layout import Placement
from .model import CardRecord, FlipMode, Issue, PageSpec
from .units import mm_to_px

PAPER = (255, 255, 255)
INK = (20, 20, 20)
TRIM_COLOR = (200, 40, 40)          # 实际裁切线：红
BLEED_COLOR = (40, 110, 200)        # 出血框：蓝
EMPTY_COLOR = (150, 150, 150)
ISSUE_COLOR = (214, 58, 38)
OVERLAP_COLOR = (214, 58, 38)
REG_COLOR = (18, 90, 60)
TRACE_FRONT = (32, 96, 220)
TRACE_BACK = (200, 90, 30)


@dataclass
class ComposeOptions:
    show_trim: bool = True
    show_bleed_box: bool = True
    show_reg_marks: bool = True
    show_labels: bool = True
    show_scale_bar: bool = True
    reg_inset: float = 4.0     # 校对标距纸边距离（毫米）


def _dashed_rect(d: ImageDraw.ImageDraw, box_px: tuple[int, int, int, int],
                 color, dash: int = 10, gap: int = 7, width: int = 1) -> None:
    x0, y0, x1, y1 = box_px

    def line(p0, p1):
        d.line((p0[0], p0[1], p1[0], p1[1]), fill=color, width=width)

    def dashed_h(y):
        x = x0
        while x < x1:
            line((x, y), (min(x + dash, x1), y))
            x += dash + gap

    def dashed_v(x):
        y = y0
        while y < y1:
            line((x, y), (x, min(y + dash, y1)))
            y += dash + gap

    dashed_h(y0); dashed_h(y1); dashed_v(x0); dashed_v(x1)


def _px_box(box_mm, dpi):
    x0, y0, x1, y1 = box_mm
    return (mm_to_px(x0, dpi), mm_to_px(y0, dpi),
            mm_to_px(x1, dpi), mm_to_px(y1, dpi))


def _draw_registration_mark(d: ImageDraw.ImageDraw, cx: int, cy: int,
                            r: int, color) -> None:
    """十字线 + 同心圆的偏移校对标。"""
    d.line((cx - r * 2, cy, cx + r * 2, cy), fill=color, width=2)
    d.line((cx, cy - r * 2, cx, cy + r * 2), fill=color, width=2)
    d.ellipse((cx - r, cy - r, cx + r, cy + r), outline=color, width=2)
    d.ellipse((cx - r // 2, cy - r // 2, cx + r // 2, cy + r // 2),
              outline=color, width=1)


def _draw_scale_bar(d: ImageDraw.ImageDraw, x_mm: float, y_mm: float,
                    dpi: int) -> None:
    """10 mm 黑白相间比例尺（5 格 x 2mm）。"""
    h = mm_to_px(1.2, dpi)
    cell = mm_to_px(2, dpi)
    x = mm_to_px(x_mm, dpi)
    y = mm_to_px(y_mm, dpi)
    for i in range(5):
        fill = INK if i % 2 == 0 else PAPER
        d.rectangle((x + i * cell, y, x + (i + 1) * cell, y + h),
                    fill=fill, outline=INK, width=1)
    font = load_font(max(10, mm_to_px(2.6, dpi)))
    d.text((x, y + h + 2), "10 mm", fill=INK, font=font)


def _paste_card(img: Image.Image, record: CardRecord, side: str,
                placement: Placement, spec: PageSpec) -> None:
    path = record.front_path if side == "front" else record.back_path
    if path is None:
        return
    with Image.open(path) as card:
        card = card.convert("RGB")
        if side == "back" and placement.rotated_back:
            card = card.rotate(180)
        ax, ay, _, _ = _px_box(placement.artwork_box, spec.dpi)
        img.paste(card, (ax, ay))


def _draw_issue_badge(d: ImageDraw.ImageDraw, box_px, text: str, dpi: int) -> None:
    x0, y0, x1, y1 = box_px
    font = load_font(max(11, mm_to_px(3.0, dpi)))
    pad = mm_to_px(0.8, dpi)
    bbox = d.textbbox((0, 0), text, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    bx0, by0 = x0 + pad, y0 + pad
    bx1, by1 = bx0 + tw + 2 * pad, by0 + th + 2 * pad
    d.rectangle((bx0, by0, bx1, by1), fill=ISSUE_COLOR)
    d.text((bx0 + pad, by0 + pad - bbox[1]), text, fill=PAPER, font=font)


def compose_page(spec: PageSpec,
                 records: list[CardRecord],
                 placements: list[Placement],
                 side: str,
                 mode: FlipMode,
                 options: ComposeOptions | None = None,
                 nudge: tuple[float, float] = (0.0, 0.0),
                 trace: tuple[float, float] | None = None,
                 trace_counterpart: tuple[float, float] | None = None
                 ) -> Image.Image:
    """渲染一面打样页。side: 'front' / 'back'。"""
    options = options or ComposeOptions()
    dpi = spec.dpi
    pw, ph = mm_to_px(spec.page_w, dpi), mm_to_px(spec.page_h, dpi)
    img = Image.new("RGB", (pw, ph), PAPER)
    d = ImageDraw.Draw(img)
    rec_by_slot = {r.card_id - 1: r for r in records}
    font_label = load_font(max(11, mm_to_px(3.0, dpi)))
    font_head = load_font(max(12, mm_to_px(3.6, dpi)))

    # ---- 出血重叠检测：相邻含出血框相交即警告 ----
    overlap_slots: set[int] = set()
    for i, a in enumerate(placements):
        for b in placements[i + 1:]:
            ax0, ay0, ax1, ay1 = a.artwork_box
            bx0, by0, bx1, by1 = b.artwork_box
            if ax0 < bx1 and bx0 < ax1 and ay0 < by1 and by0 < ay1:
                overlap_slots.update((a.slot, b.slot))

    for p in placements:
        ab = _px_box(p.artwork_box, dpi)
        tb = _px_box(p.trim_box, dpi)
        rec = rec_by_slot.get(p.slot)

        if rec is None:
            # 没有任何卡占这个槽位：虚线空框，标明槽号，不挪动后续卡
            _dashed_rect(d, ab, EMPTY_COLOR)
            if options.show_labels:
                d.text((ab[0] + 4, ab[1] + 4), f"#{p.slot + 1} 空",
                       fill=EMPTY_COLOR, font=font_label)
            continue

        issues = validate_record(rec, spec)
        if p.slot in overlap_slots and Issue.BLEED_OVERLAP not in issues:
            issues = issues + [Issue.BLEED_OVERLAP]
        missing = (side == "front" and rec.missing_front) or \
                  (side == "back" and rec.missing_back)

        if missing:
            _dashed_rect(d, ab, EMPTY_COLOR)
            if options.show_labels:
                d.text((ab[0] + 4, ab[1] + 4),
                       f"#{rec.card_id} 缺{'正' if side == 'front' else '背'}面",
                       fill=ISSUE_COLOR, font=font_label)
        else:
            _paste_card(img, rec, side, p, spec)

        # 出血框（蓝实线）与实际裁切线（红虚线）
        if options.show_bleed_box:
            d.rectangle(ab, outline=BLEED_COLOR, width=1)
        if options.show_trim:
            _dashed_rect(d, tb, TRIM_COLOR, dash=12, gap=8, width=2)
            # 裁切外角线（在出血框外的缝里）
            tick = mm_to_px(1.6, dpi)
            for cx, cy, sx, sy in ((tb[0], tb[1], -1, -1),
                                   (tb[2], tb[1], 1, -1),
                                   (tb[0], tb[3], -1, 1),
                                   (tb[2], tb[3], 1, 1)):
                d.line((cx, cy, cx + sx * tick, cy), fill=TRIM_COLOR, width=2)
                d.line((cx, cy, cx, cy + sy * tick), fill=TRIM_COLOR, width=2)

        if p.slot in overlap_slots:
            _draw_issue_badge(d, ab, "出血重叠", dpi)
        elif issues and not missing:
            _draw_issue_badge(d, ab, "；".join(i.value for i in issues), dpi)
        elif options.show_labels:
            d.text((ab[0] + 3, ab[3] - mm_to_px(4.2, dpi)),
                   f"#{rec.card_id}", fill=(60, 60, 60), font=font_label)

    # ---- 偏移校对标（背面随整页微调一起移动）----
    if options.show_reg_marks:
        r = mm_to_px(2.2, dpi)
        inset = options.reg_inset
        nx, ny = nudge if side == "back" else (0.0, 0.0)
        positions = ((inset, inset), (spec.page_w - inset, inset),
                     (inset, spec.page_h - inset),
                     (spec.page_w - inset, spec.page_h - inset))
        for px_mm, py_mm in positions:
            cx = mm_to_px(px_mm + nx, dpi)
            cy = mm_to_px(py_mm + ny, dpi)
            _draw_registration_mark(d, cx, cy, r, REG_COLOR)

    # ---- 页眉/页脚信息 ----
    head = (f"{'正面' if side == 'front' else '背面'}  |  {mode.label}  |  "
            f"{spec.page_w:g}x{spec.page_h:g}mm  |  DPI {dpi}")
    if side == "back" and (nudge[0] or nudge[1]):
        head += f"  |  背面微调 dx={nudge[0]:+.2f}mm dy={nudge[1]:+.2f}mm"
    d.text((mm_to_px(spec.margin, dpi), mm_to_px(1.5, dpi)),
           head, fill=INK, font=font_head)
    d.text((pw - mm_to_px(60, dpi), mm_to_px(1.5, dpi)),
           "红虚线=实际裁切  蓝框=出血", fill=(110, 110, 110), font=font_label)
    if options.show_scale_bar:
        _draw_scale_bar(d, spec.margin, spec.page_h - 5.5, dpi)

    # ---- 同点翻纸追踪（GUI 交互层也可叠加；导出时如带 trace 一并画）----
    if trace is not None:
        color = TRACE_FRONT if side == "front" else TRACE_BACK
        cx, cy = mm_to_px(trace[0], dpi), mm_to_px(trace[1], dpi)
        rr = mm_to_px(1.4, dpi)
        d.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), outline=color, width=3)
        d.line((cx - rr * 2, cy, cx + rr * 2, cy), fill=color, width=2)
        d.line((cx, cy - rr * 2, cx, cy + rr * 2), fill=color, width=2)
    if trace_counterpart is not None:
        color = TRACE_BACK if side == "front" else TRACE_FRONT
        cx, cy = mm_to_px(trace_counterpart[0], dpi), mm_to_px(trace_counterpart[1], dpi)
        rr = mm_to_px(1.0, dpi)
        d.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), outline=color, width=2)
    return img


def export_png(img: Image.Image, path: str, spec: PageSpec,
               side: str, mode: FlipMode,
               nudge: tuple[float, float], records: list[CardRecord]) -> None:
    """保存 PNG，写入物理 DPI 与可回读的拼版元数据（tEXt）。"""
    meta = {
        "page_w_mm": spec.page_w, "page_h_mm": spec.page_h,
        "margin_mm": spec.margin, "gap_mm": spec.gap,
        "trim_w_mm": spec.trim_w, "trim_h_mm": spec.trim_h,
        "bleed_mm": spec.bleed, "columns": spec.columns, "rows": spec.rows,
        "dpi": spec.dpi, "side": side, "flip_mode": mode.value,
        "nudge_x_mm": nudge[0], "nudge_y_mm": nudge[1],
        "card_ids": [r.card_id for r in records],
    }
    img.save(path, dpi=(spec.dpi, spec.dpi),
             pnginfo=_png_info("imposition_spec", json.dumps(meta)))


def _png_info(key: str, value: str):
    from PIL import PngImagePlugin
    info = PngImagePlugin.PngInfo()
    info.add_text(key, value)
    return info

"""导出页回读校验。

流程模拟真实打样验收：重新打开导出的两张 PNG -> 读像素密度 ->
按页面上标明的裁切框把每张卡裁出来 -> 检查四角 L 标与条码卡号 ->
量四角校对标相对理论位置的偏移，给出对不齐的程度。
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

from PIL import Image

from .layout import _vertical_axis, back_placements, front_placements
from .model import FlipMode, PageSpec
from .sample import (bit_cell_centers_px, encode_card_id, l_corner_points_px,
                     l_outside_points_px)
from .units import mm_to_px, px_to_mm

SPEC_TEXT_KEY = "imposition_spec"
DARK_THRESHOLD = 120     # RGB 均值低于此值视为标记墨色


@dataclass
class CardCheck:
    card_id: int
    slot: int
    side: str
    present: bool
    decoded_id: int | None = None
    id_ok: bool = False
    corners_ok: list[bool] = field(default_factory=list)
    rotated_back: bool = False
    note: str = ""

    @property
    def ok(self) -> bool:
        return self.present and self.id_ok and all(self.corners_ok)


@dataclass
class PageReport:
    path: str
    side: str
    dpi: tuple[int, int]
    dpi_ok: bool
    size_px: tuple[int, int]
    expected_size_px: tuple[int, int]
    size_ok: bool
    nudge_measured_mm: tuple[float, float]
    reg_residuals_mm: list[tuple[float, float]]
    cards: list[CardCheck]

    @property
    def ok(self) -> bool:
        return (self.dpi_ok and self.size_ok
                and all(c.ok for c in self.cards if c.present))


@dataclass
class VerificationReport:
    front: PageReport
    back: PageReport

    @property
    def ok(self) -> bool:
        return self.front.ok and self.back.ok


def _is_dark(px) -> bool:
    return sum(px[:3]) / 3 < DARK_THRESHOLD


def _dark_at(img: Image.Image, x: int, y: int, tolerant: bool = False) -> bool:
    """取点判深色；旋转 180° 摆版会产生亚像素偏移，容忍模式下查 3x3 邻域。"""
    if not tolerant:
        return _is_dark(img.getpixel((x, y)))
    for yy in (y - 1, y, y + 1):
        for xx in (x - 1, x, x + 1):
            if 0 <= xx < img.width and 0 <= yy < img.height and _is_dark(img.getpixel((xx, yy))):
                return True
    return False


def _read_spec(path: str) -> tuple[dict, Image.Image]:
    img = Image.open(path)
    raw = img.text.get(SPEC_TEXT_KEY) if hasattr(img, "text") else None
    if not raw:
        raise ValueError(f"{path} 缺少拼版元数据 {SPEC_TEXT_KEY}，不是本工具导出的打样页")
    return json.loads(raw), img


def _spec_from_meta(meta: dict) -> PageSpec:
    return PageSpec(
        page_w=meta["page_w_mm"], page_h=meta["page_h_mm"],
        margin=meta["margin_mm"], gap=meta["gap_mm"],
        trim_w=meta["trim_w_mm"], trim_h=meta["trim_h_mm"],
        bleed=meta["bleed_mm"], columns=meta["columns"], rows=meta["rows"],
        dpi=meta["dpi"],
    )


def _check_card(img: Image.Image,
                artwork_box_px: tuple[int, int, int, int],
                trim_box_px: tuple[int, int, int, int],
                bleed_px: int,
                expected_id: int, slot: int, side: str,
                rotated_back: bool, dpi: int) -> CardCheck:
    # 以含出血框原点为基准裁卡：卡片文件就是按这个原点贴上去的，
    # 不能用独立取整的 trim 原点（mm->px 分别取整会有 1px 漂移）
    ax0, ay0, ax1, ay1 = artwork_box_px
    card = img.crop((ax0, ay0, ax1, ay1)).convert("RGB")
    if rotated_back:
        # 短边翻时背面被旋转 180° 摆版；验卡前转回去，保证标记朝向与正面一致
        card = card.rotate(180)
    w, h = card.size
    chk = CardCheck(card_id=expected_id, slot=slot, side=side, present=True,
                    rotated_back=rotated_back)

    # 标记几何定义在成品框局部坐标，换算到含出血图坐标要平移一个出血量
    def shift(pt):
        return pt[0] + bleed_px, pt[1] + bleed_px

    # ---- 四角 L 标：臂内点与角尖都应为深色 ----
    corners = []
    for inner, tip in zip(l_corner_points_px(w - 2 * bleed_px,
                                             h - 2 * bleed_px, dpi),
                          l_outside_points_px(w - 2 * bleed_px,
                                              h - 2 * bleed_px, dpi)):
        corners.append(_dark_at(card, *shift(inner), rotated_back)
                       and _dark_at(card, *shift(tip), rotated_back))
    chk.corners_ok = corners

    # ---- 条码：保护格 + 4 位卡号（保护格本身即可确认条框存在与朝向）----
    trim_w, trim_h = w - 2 * bleed_px, h - 2 * bleed_px
    centers = [shift(c) for c in bit_cell_centers_px(trim_w, trim_h, dpi)]
    bits = [1 if _dark_at(card, c[0], c[1], rotated_back) else 0
            for c in centers]
    expected = encode_card_id(expected_id)
    if bits != expected:
        chk.note = f"条码 {bits} 与期望 {expected} 不符"
        return chk
    chk.decoded_id = int("".join(str(b) for b in bits[1:5]), 2)
    chk.id_ok = chk.decoded_id == expected_id
    return chk


def _measure_registration(img: Image.Image, spec: PageSpec,
                          search_shift: tuple[float, float] = (0.0, 0.0)
                          ) -> tuple[tuple[float, float], list[tuple[float, float]]]:
    """量四个校对标中心相对页面角部理论零位的实际偏移（毫米）。

    校对标在正面固定画在距纸边 inset 处；背面随整页微调平移，
    search_shift 即导出时写入的微调量，用来把搜索窗放到移动后的标上，
    但返回的偏移始终相对页面零位，因此背面平均值就是实测微调量。
    """
    dpi = spec.dpi
    inset = 4.0
    positions = ((inset, inset), (spec.page_w - inset, inset),
                 (inset, spec.page_h - inset),
                 (spec.page_w - inset, spec.page_h - inset))
    offsets: list[tuple[float, float]] = []
    for px_mm, py_mm in positions:
        # 搜索中心跟随预期微调；基准（ex/ey 的零位部分）仍用于算偏移
        base_x, base_y = mm_to_px(px_mm, dpi), mm_to_px(py_mm, dpi)
        ex = base_x + mm_to_px(search_shift[0], dpi)
        ey = base_y + mm_to_px(search_shift[1], dpi)

        def centroid(win_mm: float):
            win = mm_to_px(win_mm, dpi)
            xs, ys = [], []
            for yy in range(max(0, ey - win), min(img.height, ey + win)):
                for xx in range(max(0, ex - win), min(img.width, ex + win)):
                    if _is_dark(img.getpixel((xx, yy))):
                        xs.append(xx); ys.append(yy)
            if not xs:
                return None
            return sum(xs) / len(xs), sum(ys) / len(ys)

        # 先用 1.6mm 小窗（只含中心十字，不吃卡面）；
        # 微调把标推出小窗时，退到 3.2mm 大窗（仍在 4mm 留边内，碰不到卡片）
        center = centroid(1.6) or centroid(3.2)
        if center is None:
            offsets.append((0.0, 0.0))
            continue
        ax, ay = center
        offsets.append((px_to_mm(ax - base_x, dpi), px_to_mm(ay - base_y, dpi)))
    avg = (sum(o[0] for o in offsets) / len(offsets),
           sum(o[1] for o in offsets) / len(offsets))
    return avg, offsets


def verify_page(path: str, expected_side: str, present_ids: set[int]) -> PageReport:
    """回读并校验单页。present_ids 为该面实际存在图的卡号集合。"""
    meta, img = _read_spec(path)
    spec = _spec_from_meta(meta)
    mode = FlipMode(meta["flip_mode"])
    nudge = (float(meta["nudge_x_mm"]), float(meta["nudge_y_mm"]))
    dpi = img.info.get("dpi", (0, 0))
    dpi_ok = round(dpi[0]) == spec.dpi and round(dpi[1]) == spec.dpi

    expected_size = (mm_to_px(spec.page_w, spec.dpi),
                     mm_to_px(spec.page_h, spec.dpi))
    size_ok = img.size == expected_size

    front = front_placements(spec)
    if expected_side == "front":
        placements = front
        rotated = False
    else:
        placements = back_placements(spec, front, mode, nudge[0], nudge[1])
        # 翻转轴为横轴（短边翻）时背面图被旋转 180° 摆版
        rotated = not _vertical_axis(spec, mode)

    # 每个 Placement 自带槽号（= 卡号-1）和含出血框：正面按槽位顺序排，
    # 背面的框已经是镜像后的落点。直接逐放置按其自身框裁卡、按其卡号验收
    rgb = img.convert("RGB")
    checks: list[CardCheck] = []
    for p in placements:
        card_id = p.slot + 1
        if card_id not in present_ids:
            checks.append(CardCheck(card_id=card_id, slot=p.slot,
                                    side=expected_side, present=False,
                                    note="该面缺图（占位）"))
            continue
        ab = tuple(mm_to_px(v, spec.dpi) for v in p.artwork_box)
        tb = tuple(mm_to_px(v, spec.dpi) for v in p.trim_box)
        checks.append(_check_card(rgb, ab, tb, mm_to_px(spec.bleed, spec.dpi),
                                  card_id, p.slot, expected_side,
                                  rotated and expected_side == "back",
                                  spec.dpi))

    avg, residuals = _measure_registration(
        rgb, spec, nudge if expected_side == "back" else (0.0, 0.0))
    return PageReport(
        path=str(Path(path)), side=expected_side, dpi=dpi, dpi_ok=dpi_ok,
        size_px=img.size, expected_size_px=expected_size, size_ok=size_ok,
        nudge_measured_mm=avg, reg_residuals_mm=residuals, cards=checks,
    )


def verify_export(front_path: str, back_path: str,
                  front_ids: set[int], back_ids: set[int]) -> VerificationReport:
    """整组导出页的回读校验。"""
    return VerificationReport(
        front=verify_page(front_path, "front", front_ids),
        back=verify_page(back_path, "back", back_ids),
    )


def format_report(report: VerificationReport) -> str:
    """生成人类可读的验收文本。"""
    lines: list[str] = []
    for pg in (report.front, report.back):
        lines.append(f"===== {pg.side} 页：{pg.path}")
        lines.append(f"像素密度 {pg.dpi[0]:g}x{pg.dpi[1]:g} DPI "
                     f"({'一致' if pg.dpi_ok else '不一致'}), "
                     f"像素 {pg.size_px[0]}x{pg.size_px[1]} "
                     f"({'一致' if pg.size_ok else '与规格不符'})")
        lines.append(f"校对标平均偏移 dx={pg.nudge_measured_mm[0]:+.3f}mm "
                     f"dy={pg.nudge_measured_mm[1]:+.3f}mm；逐标残差: "
                     + ", ".join(f"({x:+.2f},{y:+.2f})"
                                  for x, y in pg.reg_residuals_mm))
        for c in pg.cards:
            if not c.present:
                lines.append(f"  卡{c.card_id:02d}: 跳过（{c.note}）")
                continue
            corner = "".join("✓" if ok else "✗" for ok in c.corners_ok)
            mark = "PASS" if c.ok else "FAIL"
            extra = f" 解码={c.decoded_id}" if c.decoded_id is not None else ""
            note = f" {c.note}" if c.note else ""
            rot = " (180°摆版)" if c.rotated_back else ""
            lines.append(f"  卡{c.card_id:02d}{rot}: 四角[{corner}] "
                         f"卡号{'✓' if c.id_ok else '✗'}{extra}{note} [{mark}]")
        lines.append(f"页面结论: {'PASS' if pg.ok else 'FAIL'}")
    lines.append(f"===== 总结论: {'PASS' if report.ok else 'FAIL'}")
    return "\n".join(lines)

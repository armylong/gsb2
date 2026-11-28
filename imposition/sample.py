"""内置不对称双面例生成器，同时定义回读校验复用的标记几何常量。

例图自身带两类机读标记（都画在成品框内部，裁切后仍保留）：
1. 四角 L 形角标 —— 验四角是否齐全；
2. 右侧竖向条码 —— 起始/结束保护格 + 4 位二进制卡号，验卡号与方向。

正面冷色底、圆圈与顶部色带；背面暖色底、三角与底部色带，两面明显不对称，
翻面后若位置/方向错误一眼可辨。
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

from .fonts import load_font
from .model import PageSpec
from .units import mm_to_px

# ---- 机读标记几何（毫米，相对成品框局部坐标；verifier 复用） ----
L_INSET_MM = 2.2          # L 角标距成品边的内缩（避开页面出血框/裁切框线）
L_ARM_MM = 3.2            # L 形单臂长
L_THICK_MM = 0.9          # L 形线宽
STRIP_INSET_MM = 10.0     # 横式条码距成品左右边的内缩（让开两角的横臂）
STRIP_H_MM = 2.6          # 横式条码高度
STRIP_TOP_MM = 3.2        # 条码距成品顶边（让开顶部色带）
GUARD_CELLS = 1           # 首尾保护格数
ID_BITS = 4               # 卡号二进制位数（支持 1..15）

MARK_FG = (12, 24, 48)        # 深藏青，标记与主文字
MARK_BG = (255, 255, 255)     # 标记底
FRONT_BASE = (206, 225, 245)  # 冷蓝
BACK_BASE = (248, 222, 196)   # 暖橙
BAND_FRONT = (64, 120, 200)
BAND_BACK = (214, 122, 52)


def _mm(v: float, dpi: int) -> int:
    return mm_to_px(v, dpi)


def l_corner_points_px(trim_w_px: int, trim_h_px: int, dpi: int) -> list[tuple[int, int]]:
    """四个 L 角标的横臂取样点（成品框局部坐标，落在角标实体上）。"""
    inset, arm, thick = _mm(L_INSET_MM, dpi), _mm(L_ARM_MM, dpi), _mm(L_THICK_MM, dpi)
    off = max(1, thick // 2)
    along = min(_mm(1.5, dpi), arm - 1)
    return [
        (inset + along, inset + off),
        (trim_w_px - inset - along, inset + off),
        (inset + along, trim_h_px - inset - off),
        (trim_w_px - inset - along, trim_h_px - inset - off),
    ]


def l_outside_points_px(trim_w_px: int, trim_h_px: int, dpi: int) -> list[tuple[int, int]]:
    """四个 L 角标的竖臂取样点（与横臂点配对，两处皆深色才算角标完整）。"""
    inset = _mm(L_INSET_MM, dpi)
    off = max(1, _mm(L_THICK_MM, dpi) // 2)
    along = min(_mm(1.5, dpi), _mm(L_ARM_MM, dpi) - 1)
    return [
        (inset + off, inset + along),
        (trim_w_px - inset - off, inset + along),
        (inset + off, trim_h_px - inset - along),
        (trim_w_px - inset - off, trim_h_px - inset - along),
    ]


def strip_rect_px(trim_w_px: int, trim_h_px: int, dpi: int) -> tuple[int, int, int, int]:
    """横式条码外框（成品框局部坐标）：顶边中部，左右让开 L 角标。"""
    h = _mm(STRIP_H_MM, dpi)
    y0 = _mm(STRIP_TOP_MM, dpi)
    x0 = _mm(STRIP_INSET_MM, dpi)
    x1 = trim_w_px - x0
    return x0, y0, x1, y0 + h


def bit_cell_centers_px(trim_w_px: int, trim_h_px: int, dpi: int) -> list[tuple[int, int]]:
    """起始保护格 + 4 个卡号位 + 结束保护格的中心取样点（横向排列）。"""
    x0, y0, x1, y1 = strip_rect_px(trim_w_px, trim_h_px, dpi)
    n = GUARD_CELLS + ID_BITS + GUARD_CELLS
    cy = (y0 + y1) // 2
    step = (x1 - x0) / n
    return [(int(x0 + step * (i + 0.5)), cy) for i in range(n)]


def encode_card_id(card_id: int) -> list[int]:
    """卡号 -> [保护格1, 4 位卡号(高位在前), 保护格1]，1 为实心。"""
    bits = [(card_id >> (ID_BITS - 1 - i)) & 1 for i in range(ID_BITS)]
    return [1] + bits + [1]


def _draw_l_marks(d: ImageDraw.ImageDraw, trim_x: int, trim_y: int,
                  trim_w: int, trim_h: int, dpi: int) -> None:
    inset, arm, thick = (_mm(L_INSET_MM, dpi), _mm(L_ARM_MM, dpi),
                         _mm(L_THICK_MM, dpi))
    corners = (
        (trim_x + inset, trim_y + inset, 1, 1),                        # 左上
        (trim_x + trim_w - inset, trim_y + inset, -1, 1),              # 右上
        (trim_x + inset, trim_y + trim_h - inset, 1, -1),              # 左下
        (trim_x + trim_w - inset, trim_y + trim_h - inset, -1, -1),    # 右下
    )
    for cx, cy, sx, sy in corners:
        # 横臂只沿水平方向 sx 延伸，竖臂只沿垂直方向 sy 延伸（臂始终朝卡内）
        hx0, hx1 = sorted((cx, cx + sx * arm))
        vy0, vy1 = sorted((cy, cy + sy * arm))
        d.rectangle((hx0, cy - thick // 2, hx1, cy + thick // 2), fill=MARK_FG)
        d.rectangle((cx - thick // 2, vy0, cx + thick // 2, vy1), fill=MARK_FG)


def _draw_id_strip(d: ImageDraw.ImageDraw, trim_x: int, trim_y: int,
                   trim_w: int, trim_h: int, card_id: int, dpi: int) -> None:
    x0, y0, x1, y1 = strip_rect_px(trim_w, trim_h, dpi)
    d.rectangle((trim_x + x0, trim_y + y0, trim_x + x1, trim_y + y1),
                fill=MARK_BG, outline=MARK_FG, width=max(1, _mm(0.3, dpi)))
    centers = bit_cell_centers_px(trim_w, trim_h, dpi)
    n = len(centers)
    step = (x1 - x0) / n
    codes = encode_card_id(card_id)
    pad_x = max(1, int(step * 0.18))
    pad_y = max(1, (y1 - y0) // 5)
    for (cx, cy), on in zip(centers, codes):
        if on:
            d.rectangle((trim_x + cx - step / 2 + pad_x, trim_y + y0 + pad_y,
                         trim_x + cx + step / 2 - pad_x, trim_y + y1 - pad_y),
                        fill=MARK_FG)


def make_card_artwork(card_id: int, side: str, spec: PageSpec,
                      size_override: tuple[int, int] | None = None) -> Image.Image:
    """画一张卡的含出血图。side: 'front' / 'back'。"""
    dpi = spec.dpi
    aw, ah = _mm(spec.artwork_w, dpi), _mm(spec.artwork_h, dpi)
    if size_override is not None:
        aw, ah = size_override
    bleed_px = _mm(spec.bleed, dpi)
    trim_w, trim_h = _mm(spec.trim_w, dpi), _mm(spec.trim_h, dpi)

    is_front = side == "front"
    base = FRONT_BASE if is_front else BACK_BASE
    band = BAND_FRONT if is_front else BAND_BACK
    img = Image.new("RGB", (aw, ah), base)
    d = ImageDraw.Draw(img)

    # 出血区与成品区底色保持连续，再叠一条只在成品侧的边带强化不对称
    band_h = _mm(2.2, dpi)
    if is_front:
        d.rectangle((bleed_px, bleed_px, bleed_px + trim_w,
                     bleed_px + band_h), fill=band)
    else:
        d.rectangle((bleed_px, bleed_px + trim_h - band_h,
                     bleed_px + trim_w, bleed_px + trim_h), fill=band)

    # 斜纹，正反方向相反；只画在成品框中央，避开边缘 8mm 的机读标记带
    step = _mm(6, dpi)
    safe = _mm(8, dpi)
    cx0, cy0 = bleed_px + safe, bleed_px + safe
    cy1 = bleed_px + trim_h - safe
    for k in range(-trim_h, trim_w + trim_h, step):
        if is_front:
            d.line((cx0 + k, cy0, cx0 + k + (cy1 - cy0), cy1),
                   fill=tuple(min(255, c + 14) for c in base), width=1)
        else:
            d.line((cx0 + k + (cy1 - cy0), cy0, cx0 + k, cy1),
                   fill=tuple(max(0, c - 14) for c in base), width=1)

    # 成品框（实际裁切线位置）用细线示意
    d.rectangle((bleed_px, bleed_px, bleed_px + trim_w, bleed_px + trim_h),
                outline=(90, 90, 90), width=1)

    # 大字号面别与卡号
    title_font = load_font(max(14, _mm(7, dpi)))
    sub_font = load_font(max(10, _mm(3.2, dpi)))
    title = f"{'正' if is_front else '反'} {card_id:02d}"
    sub = "FRONT" if is_front else "BACK"
    tx = bleed_px + _mm(4, dpi)
    ty = bleed_px + _mm(8, dpi)
    d.text((tx, ty), title, fill=MARK_FG, font=title_font)
    d.text((tx, ty + _mm(9, dpi)), sub, fill=MARK_FG, font=sub_font)

    # 正面圆圈在左上、背面三角在右下 —— 两面不对称
    cx = bleed_px + _mm(8 if is_front else spec.trim_w - 8, dpi)
    cy = bleed_px + _mm(spec.trim_h - 8 if is_front else 8, dpi)
    r = _mm(2.2, dpi)
    if is_front:
        d.ellipse((cx - r, cy - r, cx + r, cy + r), outline=MARK_FG,
                  width=max(2, _mm(0.6, dpi)))
    else:
        d.polygon((cx - r, cy + r, cx + r, cy + r, cx, cy - r), fill=MARK_FG)

    # 机读标记最后画，保证不被色带/斜纹/文字覆盖
    _draw_l_marks(d, bleed_px, bleed_px, trim_w, trim_h, dpi)
    _draw_id_strip(d, bleed_px, bleed_px, trim_w, trim_h, card_id, dpi)
    return img


def default_sample_spec() -> PageSpec:
    """与 GUI 默认值一致的 A4 横版规格。"""
    return PageSpec(page_w=297, page_h=210, margin=8, gap=4,
                    trim_w=85, trim_h=54, bleed=3, columns=3, rows=3, dpi=300)


def generate_sample(folder: str | Path, spec: PageSpec | None = None
                    ) -> tuple[Path, dict[int, list[str]]]:
    """生成 8 张卡的不对称双面例，返回 (目录, {卡号: 预期问题说明})。

    内置缺陷：6 缺背面；7 背面宽 4mm（尺寸不合）；8 出血每边少 1mm（出血不够）。
    """
    spec = spec or default_sample_spec()
    out = Path(folder)
    out.mkdir(parents=True, exist_ok=True)
    expected: dict[int, list[str]] = {}
    for card_id in range(1, 9):
        stem = f"card_{card_id:02d}"
        front = make_card_artwork(card_id, "front", spec)
        front.save(out / f"{stem}_front.png", dpi=(spec.dpi, spec.dpi))

        if card_id == 6:
            expected[card_id] = ["缺背面"]
            continue
        if card_id == 7:
            w = _mm(spec.artwork_w + 4, spec.dpi)
            h = _mm(spec.artwork_h, spec.dpi)
            back = make_card_artwork(card_id, "back", spec,
                                     size_override=(w, h))
            expected[card_id] = ["尺寸不合"]
        elif card_id == 8:
            short = spec.bleed - 1
            small_spec = PageSpec(**{**spec.__dict__, "bleed": short})
            back = make_card_artwork(card_id, "back", small_spec)
            expected[card_id] = ["出血不够"]
        else:
            back = make_card_artwork(card_id, "back", spec)
        back.save(out / f"{stem}_back.png", dpi=(spec.dpi, spec.dpi))
    return out, expected

"""版面几何：槽位排布、翻版镜像、同点映射与微调量。

坐标约定：页面坐标系，原点在纸张左上角，x 向右、y 向下，单位毫米。
背面页与正面页使用同一套页面坐标系（即把纸翻回正面摊平后看到的坐标），
因此"纸上同一个点翻过来在哪"就是一次镜像变换。
"""

from __future__ import annotations

from .model import PageSpec, Placement, FlipMode


def auto_grid(spec: PageSpec) -> tuple[int, int]:
    """按页尺寸 / 留边 / 间距 / 含出血卡尺寸，估算能排下的行列数。"""
    usable_w = spec.page_w - 2 * spec.margin
    usable_h = spec.page_h - 2 * spec.margin
    cols = max(1, int((usable_w + spec.gap) // (spec.artwork_w + spec.gap)))
    rows = max(1, int((usable_h + spec.gap) // (spec.artwork_h + spec.gap)))
    return cols, rows


def front_placements(spec: PageSpec) -> list[Placement]:
    """正面页全部槽位（按行排列），槽位号即卡片编号，从 0 开始。"""
    placements: list[Placement] = []
    for row in range(spec.rows):
        for col in range(spec.columns):
            ax = spec.margin + col * spec.slot_pitch_x
            ay = spec.margin + row * spec.slot_pitch_y
            placements.append(
                Placement(
                    slot=row * spec.columns + col,
                    artwork_box=(ax, ay, ax + spec.artwork_w, ay + spec.artwork_h),
                    trim_box=(
                        ax + spec.bleed,
                        ay + spec.bleed,
                        ax + spec.bleed + spec.trim_w,
                        ay + spec.bleed + spec.trim_h,
                    ),
                    rotated_back=False,
                )
            )
    return placements


def mirror_point(
    point: tuple[float, float], spec: PageSpec, mode: FlipMode
) -> tuple[float, float]:
    """纸上同一点从一面映射到另一面的页面坐标（不含整页微调）。

    沿长边翻 = 绕竖轴镜像（x -> W-x, y 不变）；
    沿短边翻 = 绕横轴镜像（y -> H-y, x 不变）。
    """
    x, y = point
    vertical_axis = _vertical_axis(spec, mode)
    if vertical_axis:
        return spec.page_w - x, y
    return x, spec.page_h - y


def _vertical_axis(spec: PageSpec, mode: FlipMode) -> bool:
    """该翻法的转轴在页面上是否为竖轴。"""
    page_long_horizontal = spec.page_w >= spec.page_h
    if mode is FlipMode.LONG_EDGE:
        # 转轴与长边同向
        return page_long_horizontal
    # 沿短边翻：转轴与短边同向
    return not page_long_horizontal


def back_placements(
    spec: PageSpec,
    front: list[Placement],
    mode: FlipMode,
    nudge_x: float = 0.0,
    nudge_y: float = 0.0,
) -> list[Placement]:
    """由正面槽位推导背面槽位。

    每个槽位的含出血框整体做镜像，保证同一张卡的背面落到对应正面的
    反面位置；短边翻（横轴镜像）时背面图还要旋转 180°。
    nudge 是背面整页微调量（毫米），叠加在镜像结果上，用于模拟/补偿
    正反面印刷对不齐。
    """
    vertical_axis = _vertical_axis(spec, mode)
    out: list[Placement] = []
    for p in front:
        ax0, ay0, ax1, ay1 = p.artwork_box
        tx0, ty0, tx1, ty1 = p.trim_box
        if vertical_axis:
            ab = (spec.page_w - ax1 + nudge_x, ay0 + nudge_y,
                  spec.page_w - ax0 + nudge_x, ay1 + nudge_y)
            tb = (spec.page_w - tx1 + nudge_x, ty0 + nudge_y,
                  spec.page_w - tx0 + nudge_x, ty1 + nudge_y)
            rotated = False
        else:
            ab = (ax0 + nudge_x, spec.page_h - ay1 + nudge_y,
                  ax1 + nudge_x, spec.page_h - ay0 + nudge_y)
            tb = (tx0 + nudge_x, spec.page_h - ty1 + nudge_y,
                  tx1 + nudge_x, spec.page_h - ty0 + nudge_y)
            rotated = True
        out.append(Placement(slot=p.slot, artwork_box=ab, trim_box=tb,
                             rotated_back=rotated))
    return out


def placement_at(placements: list[Placement], slot: int) -> Placement:
    return next(p for p in placements if p.slot == slot)


def expected_back_origin(
    spec: PageSpec, front_origin: tuple[float, float], mode: FlipMode
) -> tuple[float, float]:
    """正面含出血框左上角对应到背面页的理论左上角（无微调）。"""
    fx, fy = front_origin
    if _vertical_axis(spec, mode):
        # 镜像后背面框左上角对应正面框右上角
        return spec.page_w - (fx + spec.artwork_w), fy
    return fx, spec.page_h - (fy + spec.artwork_h)

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
地质剖面图资产本地生成器（固定种子，结果可复现）。

产出（全部写入 web/assets/）：
  overview.png            剖面总览小图（整个缩略图，初始入口只加载它）
  zones.json              分区元数据（命中区、一句说明、配色）——首屏轻量加载
  tiles-manifest.json     分区细图图块清单（真正进入细节时才加载）
  tiles/zXX-rYcC.png      10 个分区 × 2 列 × 3 行 = 60 张固定细图图块

坐标系：世界坐标 W=2400 × H=960（与 JSON 中一致）。
母图按 MASTER_SCALE=3 倍超采样绘制（7200×2880），图块直接从母图裁剪，
总览图由母图 LANCZOS 缩小到 1920×768。
"""
from __future__ import annotations

import json
import math
import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "web" / "assets"
TILE_DIR = OUT / "tiles"

SEED = 49436
W, H = 2400, 960
S = 3                      # 母图 / 世界坐标 的超采样倍数
OV_W, OV_H = 1920, 768     # 总览小图像素
COLS, ROWS = 2, 3          # 每个分区的图块网格

# ---------------------------------------------------------------- 分区定义
# 宽度之和必须等于 W；每个宽度为偶数（保证 2 列切图为整数像素）
ZONE_WIDTHS = [220, 260, 240, 220, 260, 240, 200, 260, 240, 260]
ZONES = [
    ("z01", "Z1", "西部第四系覆盖区", "表层为厚层第四系松散沉积物，下伏缓倾砂岩，是区内主要的浅层供水层。", "#c08a4e"),
    ("z02", "Z2", "河谷冲积区", "现代河谷发育冲积砂砾层，孔隙连通好，为主要的地表水与地下水交换带。", "#4f93c4"),
    ("z03", "Z3", "缓坡砂岩区", "中粒砂岩广泛出露，交错层理发育，岩层整体缓倾，裂隙含水较稳定。", "#d9a94f"),
    ("z04", "Z4", "页岩夹煤层区", "灰绿色页岩与可采煤层互层，煤层薄而连续，夹矸较多，瓦斯含量偏高。", "#5f7d5b"),
    ("z05", "Z5", "石灰岩岩溶区", "厚层石灰岩中溶蚀裂隙与溶洞发育，富水性强，工程建设需注意岩溶塌陷。", "#9fb6c2"),
    ("z06", "Z6", "花岗岩侵入区", "燕山期花岗岩岩株侵入沉积盖层，接触带蚀变强烈，常伴生稀有金属矿化。", "#cf7f7f"),
    ("z07", "Z7", "F1 断裂破碎带", "F1 断层近直立切穿全剖面，破碎带宽约 20 米，裂隙密集，是导水与构造控制带。", "#a8443a"),
    ("z08", "Z8", "泥岩粉砂岩互层区", "泥岩与粉砂岩频繁互层，渗透性弱，构成良好的区域隔水层与盖层。", "#9a7fa6"),
    ("z09", "Z9", "片麻岩基底区", "太古界片麻岩构成结晶基底，片理发育，风化壳厚度变化大，富水不均。", "#7c7888"),
    ("z10", "Z10", "东部隆起区", "基底抬升使盖层变薄甚至缺失，地表多见基岩裸露，构造剥蚀作用强烈。", "#b08d57"),
]

# 断层：x_f(y) = fx + slope*(y - y0)；off 为断层一侧的垂直错动（世界单位）
FAULTS = [
    {"id": "F2", "fx": 505.0, "slope": 0.10, "y0": 480.0, "off": -20.0, "width": 15},
    # F1 落在 z07「F1 断裂破碎带」条带（x 1440–1640）内，倾斜后仍不越界
    {"id": "F1", "fx": 1542.0, "slope": -0.12, "y0": 480.0, "off": 36.0, "width": 22},
]

PAPER = (246, 241, 228, 255)
INK = (58, 51, 38, 255)


# ---------------------------------------------------------------- 工具
def font(size_world: float, bold: bool = False) -> ImageFont.FreeTypeFont:
    """按世界字号取中文字体并放大到母图像素。"""
    candidates = [
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
        "/System/Library/Fonts/STHeiti Light.ttc",
        "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    ]
    for path in candidates:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, max(8, int(round(size_world * S))), index=0)
            except Exception:
                continue
    return ImageFont.load_default()


def X(x: float) -> int:
    return int(round(x * S))


def Y(y: float) -> int:
    return int(round(y * S))


def smooth_profile(x: float, anchors: list[tuple[float, float]]) -> float:
    """对锚点做余弦平滑插值（锚点按 x 升序）。"""
    if x <= anchors[0][0]:
        return anchors[0][1]
    if x >= anchors[-1][0]:
        return anchors[-1][1]
    for i in range(len(anchors) - 1):
        ax, ay = anchors[i]
        bx, by = anchors[i + 1]
        if ax <= x <= bx:
            t = (x - ax) / (bx - ax)
            t = 0.5 - 0.5 * math.cos(math.pi * t)
            return ay + (by - ay) * t
    return anchors[-1][1]


def make_boundary(anchor_ys: list[float], phase: float, amp: float = 7.0) -> list[float]:
    """生成 0..W 每 8 世界单位一个采样的边界 y（已含起伏与断层错动）。"""
    ax = list(range(0, W + 1, 200))
    anchors = list(zip(ax, anchor_ys))
    out: list[float] = []
    n = 0
    x = 0.0
    while x <= W + 1e-6:
        y = smooth_profile(x, anchors)
        y += amp * math.sin(x * 0.013 + phase) + amp * 0.45 * math.sin(x * 0.041 + phase * 2.1)
        # 断层错动（用未错动的 y 定位断层面）
        for f in FAULTS:
            xf = f["fx"] + f["slope"] * (y - f["y0"])
            if x > xf:
                y += f["off"]
        out.append(y)
        x += 8.0
        n += 1
    return out


def sample_curve(curve: list[float], x: float) -> float:
    """curve 对应 x=0,8,16,... 的采样。"""
    i = min(int(x / 8.0), len(curve) - 2)
    t = (x - i * 8.0) / 8.0
    return curve[i] * (1 - t) + curve[i + 1] * t


def poly_through(draw: ImageDraw.ImageDraw, xs: list[float], ys: list[float],
                 fill, width: int | None = None):
    pts = [(X(x), Y(y)) for x, y in zip(xs, ys)]
    if width is None:
        draw.polygon(pts, fill=fill)
    else:
        draw.line(pts, fill=fill, width=width, joint="curve")


def layer_polygon(draw, top: list[float], bot: list[float], color, step: float = 8.0):
    xs = [i * step for i in range(len(top))]
    pts = [(X(x), Y(sample_curve(top, x))) for x in xs]
    pts += [(X(x), Y(sample_curve(bot, x))) for x in reversed(xs)]
    draw.polygon(pts, fill=color)


def wavy_line(draw, curve_a, curve_b, frac, color, width_world=1.6, step=16.0, phase=0.0):
    """在两层边界之间按比例画一条起伏纹层线。"""
    pts = []
    x = 0.0
    while x <= W:
        ya = sample_curve(curve_a, x)
        yb = sample_curve(curve_b, x)
        y = ya + (yb - ya) * frac + 3.0 * math.sin(x * 0.02 + phase)
        pts.append((X(x), Y(y)))
        x += step
    draw.line(pts, fill=color, width=max(1, int(width_world * S)), joint="curve")


def text_world(draw, xy, text, size, fill, anchor="mm", stroke=0, stroke_fill=None, bold=False):
    draw.text((X(xy[0]), Y(xy[1])), text, font=font(size, bold), fill=fill,
              anchor=anchor, stroke_width=max(0, int(stroke * S)),
              stroke_fill=stroke_fill)


# ---------------------------------------------------------------- 主绘制
def build_master() -> Image.Image:
    rng = random.Random(SEED)
    img = Image.new("RGBA", (W * S, H * S), PAPER)
    d = ImageDraw.Draw(img, "RGBA")

    # 分区 x 边界
    zx = [0]
    for w in ZONE_WIDTHS:
        zx.append(zx[-1] + w)
    assert zx[-1] == W

    # ---- 顶部图带（分区表头）
    d.rectangle([0, 0, W * S, 58 * S], fill=(238, 229, 208, 255))
    for i, (zid, code, name, desc, accent) in enumerate(ZONES):
        x0, x1 = zx[i], zx[i + 1]
        hexac = accent
        ac = tuple(int(hexac[j:j + 2], 16) for j in (1, 3, 5))
        d.rectangle([X(x0), 0, X(x1), Y(58)], fill=(*ac, 34))
        d.line([X(x1), 0, X(x1), Y(58)], fill=(*ac, 160), width=max(1, S))
        # 左对齐排版：保证左列图块（c0）也能容纳完整的分区代码与名称
        text_world(d, (x0 + 9, 15), f"{code} · {zid}", 11.5, (*ac, 255),
                   anchor="lm", bold=True)
        text_world(d, (x0 + 9, 41), name, 15.5, INK, anchor="lm",
                   stroke=0.5, stroke_fill=(246, 241, 228, 200))
    d.line([0, Y(58), W * S, Y(58)], fill=(120, 104, 74, 200), width=2 * S)

    # ---- 地层边界（锚点 y 为世界坐标，深度向下增大）
    surf = make_boundary(
        [150, 132, 158, 122, 146, 118, 152, 136, 164, 128, 150, 140, 156], phase=0.7, amp=9)
    soil_b = make_boundary(
        [182, 166, 190, 152, 176, 148, 182, 166, 192, 158, 180, 170, 186], phase=1.9, amp=7)
    sand_b = make_boundary(
        [268, 252, 286, 250, 300, 262, 296, 272, 312, 268, 292, 276, 300], phase=2.6, amp=10)
    shale_b = make_boundary(
        [388, 372, 410, 380, 430, 392, 420, 396, 440, 392, 420, 402, 432], phase=3.4, amp=12)
    coal_t = make_boundary(
        [462, 452, 478, 458, 492, 470, 486, 472, 500, 468, 486, 478, 492], phase=4.1, amp=6)
    coal_b = make_boundary(
        [484, 474, 500, 480, 514, 492, 508, 494, 522, 490, 508, 500, 514], phase=4.1, amp=6)
    lime_b = make_boundary(
        [612, 596, 640, 606, 668, 628, 656, 632, 684, 628, 656, 640, 672], phase=5.2, amp=14)
    mud_b = make_boundary(
        [772, 758, 800, 772, 828, 792, 812, 796, 842, 790, 814, 802, 830], phase=6.0, amp=14)
    base_b = make_boundary(
        [872, 860, 892, 872, 912, 884, 900, 888, 924, 882, 902, 892, 916], phase=7.3, amp=12)

    curves = {
        "surf": surf, "soil": soil_b, "sand": sand_b, "shale": shale_b,
        "coalT": coal_t, "coalB": coal_b, "lime": lime_b, "mud": mud_b, "base": base_b,
    }

    def c(name, x):
        return sample_curve(curves[name], x)

    # ---- 地层填色（自上而下）
    layer_polygon(d, surf, soil_b, (185, 138, 88, 255))          # 第四系表土
    layer_polygon(d, soil_b, sand_b, (224, 185, 110, 255))      # 砂岩
    layer_polygon(d, sand_b, shale_b, (147, 165, 140, 255))      # 页岩
    layer_polygon(d, shale_b, coal_t, (122, 138, 116, 255))      # 页岩（煤层上覆）
    layer_polygon(d, coal_t, coal_b, (38, 34, 31, 255))          # 煤层
    layer_polygon(d, coal_b, lime_b, (188, 200, 207, 255))       # 石灰岩
    layer_polygon(d, lime_b, mud_b, (169, 143, 163, 255))       # 泥岩
    layer_polygon(d, mud_b, base_b, (124, 120, 136, 255))        # 片麻岩基底
    layer_polygon(d, base_b, [H] * len(base_b), (104, 101, 118, 255))  # 基底深部

    # ---- 表土颗粒
    for _ in range(2600):
        x = rng.uniform(0, W)
        yt, yb = c("surf", x), c("soil", x)
        y = rng.uniform(yt + 2, yb - 2)
        r = rng.uniform(0.8, 2.2)
        shade = rng.choice([(120, 84, 50, 180), (214, 178, 130, 200), (150, 108, 66, 160)])
        d.ellipse([X(x - r), Y(y - r), X(x + r), Y(y + r)], fill=shade)

    # ---- 砂岩交错层理
    for f in (0.18, 0.42, 0.66, 0.88):
        wavy_line(d, soil_b, sand_b, f, (150, 110, 52, 150), width_world=1.4, phase=f * 9)
    for _ in range(260):  # 斜交层理短痕
        x = rng.uniform(0, W)
        yt, yb = c("soil", x), c("sand", x)
        y = rng.uniform(yt + 6, yb - 6)
        ln = rng.uniform(10, 26)
        d.line([X(x), Y(y), X(x + ln), Y(y - rng.uniform(5, 12))],
               fill=(146, 104, 46, 120), width=max(1, int(1.1 * S)))

    # ---- 页岩水平纹层
    for f in [i / 14 for i in range(1, 14)]:
        wavy_line(d, sand_b, shale_b, f, (70, 92, 72, 130), width_world=1.1,
                  step=14, phase=f * 20)
    for f in [i / 10 for i in range(1, 10)]:
        wavy_line(d, shale_b, coal_t, f, (60, 78, 60, 120), width_world=1.0, step=14)

    # ---- 煤层光泽条带
    wavy_line(d, coal_t, coal_b, 0.5, (120, 110, 100, 120), width_world=1.2, step=12)

    # ---- 石灰岩层理 + 节理
    for f in (0.2, 0.45, 0.7, 0.9):
        wavy_line(d, coal_b, lime_b, f, (110, 128, 138, 150), width_world=1.6)
    for x in range(60, W, 95):
        xx = x + rng.uniform(-18, 18)
        yt, yb = c("coalB", xx) + 4, c("lime", xx) - 4
        d.line([X(xx), Y(yt), X(xx + rng.uniform(-8, 8)), Y(yb)],
               fill=(96, 114, 124, 130), width=max(1, S))
        if rng.random() < 0.5:
            d.line([X(xx), Y((yt + yb) / 2), X(xx + 26), Y((yt + yb) / 2 + 10)],
                   fill=(96, 114, 124, 110), width=max(1, S))

    # ---- 泥岩互层纹层 + 粉砂斑点
    for f in [i / 12 for i in range(1, 12)]:
        wavy_line(d, lime_b, mud_b, f, (110, 84, 118, 140), width_world=1.2, step=14)
    for _ in range(1500):
        x = rng.uniform(0, W)
        y = rng.uniform(c("lime", x) + 3, c("mud", x) - 3)
        r = rng.uniform(0.7, 1.8)
        d.ellipse([X(x - r), Y(y - r), X(x + r), Y(y + r)],
                  fill=rng.choice([(214, 196, 214, 150), (96, 72, 104, 130)]))

    # ---- 片麻岩片麻状条带
    for k in range(7):
        f = (k + 0.5) / 7
        pts = []
        x = 0.0
        while x <= W:
            y = c("base", x) + (H - c("base", x)) * f + 10 * math.sin(x * 0.018 + k * 1.7)
            pts.append((X(x), Y(y)))
            x += 14
        col = (70, 68, 84, 170) if k % 2 else (168, 164, 180, 150)
        d.line(pts, fill=col, width=int(5 * S), joint="curve")

    # ---- 花岗岩岩株（穿切盖层，z06 为主，跨 z05/z06）
    gcx, gcy, grx, gry = 1330.0, 838.0, 235.0, 330.0
    blob = []
    for i in range(96):
        th = 2 * math.pi * i / 96
        rmod = 1 + 0.13 * math.sin(5 * th + 0.8) + 0.07 * math.sin(9 * th + 2.0) \
               + rng.uniform(-0.03, 0.03)
        bx = gcx + math.cos(th) * grx * rmod
        by = gcy + math.sin(th) * gry * rmod
        blob.append((bx, by))
    # 接触变质晕
    halo = [(gcx + (x - gcx) * 1.12, gcy + (y - gcy) * 1.08) for x, y in blob]
    d.polygon([(X(x), Y(y)) for x, y in halo], fill=(214, 128, 120, 70))
    d.polygon([(X(x), Y(y)) for x, y in blob], fill=(217, 138, 138, 255))
    d.line([(X(x), Y(y)) for x, y in blob + [blob[0]]],
           fill=(143, 79, 79, 220), width=max(2, int(5 * S)), joint="curve")
    # 晶体斑晶
    for _ in range(900):
        th = rng.uniform(0, 2 * math.pi)
        rr = math.sqrt(rng.random())
        x = gcx + math.cos(th) * grx * 0.92 * rr
        y = gcy + math.sin(th) * gry * 0.92 * rr
        if y < 545:  # 岩株顶部以上不画
            continue
        r = rng.uniform(2.0, 7.0)
        col = rng.choice([(238, 196, 190, 230), (185, 106, 106, 220),
                          (244, 222, 214, 220), (150, 84, 84, 200)])
        if rng.random() < 0.5:
            d.ellipse([X(x - r), Y(y - r * 0.7), X(x + r), Y(y + r * 0.7)], fill=col)
        else:
            d.polygon([(X(x - r), Y(y)), (X(x), Y(y - r)),
                       (X(x + r), Y(y)), (X(x), Y(y + r))], fill=col)

    # ---- 河流（z02 河谷）
    river_pts = []
    for x in range(238, 448, 6):
        y = c("surf", x) + 7 + 3 * math.sin(x * 0.05)
        river_pts.append((X(x), Y(y)))
    d.line(river_pts, fill=(74, 144, 194, 255), width=int(13 * S), joint="curve")
    d.line(river_pts, fill=(168, 214, 236, 255), width=max(1, int(4 * S)), joint="curve")

    # ---- 断层（破碎带 + 主断面 + 错动记号）
    for f in FAULTS:
        trace = []
        y = 62.0
        while y <= H - 4:
            x = f["fx"] + f["slope"] * (y - f["y0"])
            trace.append((x, y))
            y += 6
        # 破碎带半透明宽幅
        band = []
        for x, yy in trace:
            band.append((x - f["width"], yy))
        for x, yy in reversed(trace):
            band.append((x + f["width"], yy))
        d.polygon([(X(x), Y(y2)) for x, y2 in band], fill=(122, 58, 48, 52))
        # 破碎带内杂乱裂隙
        fr = random.Random(SEED + int(f["fx"]))
        for _ in range(130):
            yy = fr.uniform(70, 950)
            cx = f["fx"] + f["slope"] * (yy - f["y0"]) + fr.uniform(-f["width"], f["width"])
            ln = fr.uniform(8, 26)
            d.line([X(cx), Y(yy), X(cx + fr.uniform(-10, 10)), Y(yy + ln)],
                   fill=(94, 38, 32, 150), width=max(1, int(1.4 * S)))
        # 主断面
        d.line([(X(x), Y(yy)) for x, yy in trace],
               fill=(94, 38, 32, 255), width=max(2, int(4.5 * S)), joint="curve")
        # 断层两盘短齿
        for yy in range(110, 940, 55):
            cx = f["fx"] + f["slope"] * (yy - f["y0"])
            side = 1 if f["off"] > 0 else -1
            d.line([X(cx), Y(yy), X(cx + 16 * side), Y(yy + 12)],
                   fill=(94, 38, 32, 220), width=max(1, int(2.2 * S)))

    # ---- 分区竖向分界（细虚线感：短划线）
    for bx in zx[1:-1]:
        yy = 62.0
        while yy < H - 6:
            d.line([X(bx), Y(yy), X(bx), Y(min(yy + 14, H - 6))],
                   fill=(70, 60, 42, 90), width=max(1, int(1.2 * S)))
            yy += 26

    # ---- 地层文字标注（浅底深字用浅色描边；黑煤层上的白字改用深色描边）
    labels = [
        (118, c("surf", 118) + 20, "第四系覆盖", 15.5, (92, 60, 30, 255), None),
        (640, 292, "砂岩 · 交错层理", 17.5, (96, 66, 20, 255), None),
        (858, 408, "页岩", 19, (34, 54, 40, 255), None),
        (1085, 478, "煤层", 15, (248, 244, 236, 255), (16, 14, 12, 255)),
        (1185, 650, "石灰岩 · 岩溶", 17.5, (42, 58, 68, 255), None),
        (1560, 802, "泥岩互层", 18, (64, 44, 72, 255), None),
        (1330, 690, "花岗岩侵入体", 20, (122, 42, 42, 255), None),
        (2060, 906, "片麻岩基底", 18, (38, 36, 48, 255), None),
        (338, c("surf", 338) + 30, "河谷冲积", 14, (24, 84, 130, 255), None),
    ]
    for lx, ly, txt, size, col, stroke_col in labels:
        if stroke_col is not None:
            text_world(d, (lx, ly), txt, size, col, stroke=0.7, stroke_fill=stroke_col)
        else:
            text_world(d, (lx, ly), txt, size, col, stroke=1.4,
                       stroke_fill=(246, 241, 228, 235))

    # 图框
    d.rectangle([2, 2, W * S - 3, H * S - 3], outline=(90, 78, 56, 255), width=3 * S)
    return img


# ---------------------------------------------------------------- 输出
def main() -> None:
    TILE_DIR.mkdir(parents=True, exist_ok=True)
    master = build_master()

    overview = master.resize((OV_W, OV_H), Image.LANCZOS).convert("RGB")
    overview.save(OUT / "overview.png", optimize=True)
    print(f"[ok] overview.png {OV_W}x{OV_H}  "
          f"{(OUT / 'overview.png').stat().st_size // 1024} KB")

    zones_meta = []
    tiles_meta = []
    zx = [0]
    for w in ZONE_WIDTHS:
        zx.append(zx[-1] + w)

    for i, (zid, code, name, desc, accent) in enumerate(ZONES):
        x0, x1 = zx[i], zx[i + 1]
        zw = x1 - x0
        cw = zw / COLS
        rh = H / ROWS
        zones_meta.append({
            "id": zid, "code": code, "name": name, "desc": desc, "accent": accent,
            "x0": x0, "x1": x1, "y0": 0, "y1": H,
        })
        for r in range(ROWS):
            for c in range(COLS):
                tx = x0 + c * cw
                ty = r * rh
                tid = f"{zid}-r{r}c{c}"
                box = (X(tx), Y(ty), X(tx + cw), Y(ty + rh))
                tile = master.crop(box)
                fn = f"tiles/{tid}.png"
                tile.save(TILE_DIR / f"{tid}.png", optimize=True)
                tiles_meta.append({
                    "id": tid, "zone": zid, "file": fn,
                    "x": round(tx, 3), "y": round(ty, 3),
                    "w": round(cw, 3), "h": round(rh, 3),
                    "pw": tile.width, "ph": tile.height,
                })

    zones_json = {
        "title": "地质剖面展示图（本机固定生成）",
        "seed": SEED,
        "world": {"width": W, "height": H},
        "overview": {"file": "overview.png", "width": OV_W, "height": OV_H,
                     "nativeScale": OV_W / W},
        "detail": {"cols": COLS, "rows": ROWS, "masterScale": S,
                   "tileCount": len(tiles_meta)},
        "zones": zones_meta,
    }
    (OUT / "zones.json").write_text(
        json.dumps(zones_json, ensure_ascii=False, indent=2), encoding="utf-8")
    (OUT / "tiles-manifest.json").write_text(
        json.dumps({"tiles": tiles_meta}, ensure_ascii=False, indent=2), encoding="utf-8")

    total_kb = sum(p.stat().st_size for p in TILE_DIR.glob("*.png")) // 1024
    print(f"[ok] zones.json ({len(zones_meta)} zones)")
    print(f"[ok] tiles-manifest.json ({len(tiles_meta)} tiles, {total_kb} KB total)")
    print(f"[done] assets -> {OUT}")


if __name__ == "__main__":
    main()

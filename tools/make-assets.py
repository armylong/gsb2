#!/usr/bin/env python3
"""Generate the guide's illustration assets and the constellation catalogue.

Run from anywhere:
    python3 tools/make-assets.py

Outputs (all deterministic, fixed random seed):
  demo/assets/img/hero-poster.webp   960x600  lightweight first-screen figure
  demo/assets/img/hero-hires.webp   2400x1500 detail plate, only fetched on demand
  demo/assets/img/support-*.webp     360x220  below-the-fold thumbnails
  demo/assets/data/constellation-catalog.json  data bundle used by the gallery

The two entries (eager/priority) share these exact bytes.
"""

from __future__ import annotations

import json
import math
import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
IMG = ROOT / "demo" / "src" / "assets" / "img"
DATA = ROOT / "demo" / "src" / "assets" / "data"

FONT_PATH = "/System/Library/Fonts/Supplemental/Arial Unicode.ttf"

INK = (232, 240, 247)
MUTED = (168, 187, 204)
ACCENT = (255, 176, 92)
TEAL = (96, 210, 196)
NAVY = (10, 20, 36)


def font(size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(FONT_PATH, size)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def draw_sky(d: ImageDraw.ImageDraw, w: int, h: int, horizon: int, detail: bool):
    """Vertical gradient with a soft Milky Way band."""
    top = (7, 14, 28)
    mid = (16, 33, 54)
    low = (36, 56, 74)
    for y in range(horizon):
        t = y / max(1, horizon)
        if t < 0.58:
            color = lerp(top, mid, t / 0.58)
        else:
            color = lerp(mid, low, (t - 0.58) / 0.42)
        d.line([(0, y), (w, y)], fill=color)

    # Milky-way glow: several translucent blurred ellipses.
    glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    cx, cy = int(w * 0.62), int(horizon * 0.36)
    for i in range(5):
        rx = int(w * (0.30 - i * 0.045))
        ry = int(horizon * (0.11 - i * 0.014))
        alpha = 14 + i * 9
        gd.ellipse([cx - rx, cy - ry, cx + rx, cy + ry], fill=(150, 176, 220, alpha))
    glow = glow.filter(ImageFilter.GaussianBlur(max(6, w // 70)))
    return glow


def star_field(w: int, h: int, count: int, seed: int, detail: bool, horizon: int):
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    rng = random.Random(seed)
    for _ in range(count):
        x = rng.random() * w
        y = rng.random() * h
        # Keep stars above the ridge line.
        if y > h * 0.72:
            continue
        r = rng.choice([0.7, 1.0, 1.2, 1.8, 2.4, 3.1])
        if not detail and r > 2.4:
            r = 1.9
        alpha = rng.randint(90, 235)
        tint = rng.choice([(255, 255, 255), (214, 228, 255), (255, 238, 210)])
        d.ellipse([x - r, y - r, x + r, y + r], fill=(*tint, alpha))
        if r > 2.6:
            d.line([(x - r * 2.2, y), (x + r * 2.2, y)], fill=(*tint, 40))
            d.line([(x, y - r * 2.2), (x, y + r * 2.2)], fill=(*tint, 40))
    return layer


def mountains(d: ImageDraw.ImageDraw, w: int, h: int, base_y: int, detail: bool):
    rng = random.Random(7)
    ridges = [
        (0.00, 0.80, (22, 38, 55), 0.00),
        (0.12, 0.90, (26, 45, 62), 0.10),
        (0.30, 1.10, (18, 34, 49), 0.26),
    ]
    for offset, amp, color, phase in ridges:
        pts = [(0, base_y + int(h * 0.12))]
        x = 0
        step = max(14, int(w / 46))
        while x <= w:
            t = x / w
            y = base_y - int(h * amp * (0.42 + 0.35 * math.sin(t * math.pi * 3.1 + phase))
                                 + h * 0.06 * math.sin(t * math.pi * 11 + phase * 5)
                                 + rng.uniform(-h * 0.012, h * 0.012))
            pts.append((x, y + int(offset * h * 0.15)))
            x += step
        pts.append((w, base_y + int(h * 0.12)))
        d.polygon(pts, fill=color)
        if detail:
            # Fine ridge highlight.
            d.line(pts[1:-1], fill=(48, 70, 88, 160), width=2)


def river(d: ImageDraw.ImageDraw, w: int, h: int, detail: bool):
    pts = []
    n = 60
    for i in range(n + 1):
        t = i / n
        x = w * (0.16 + 0.58 * t + 0.05 * math.sin(t * math.pi * 2.2))
        y = h * (0.66 + 0.30 * t)
        pts.append((x, y))
    width = max(8, int(w * 0.022))
    for i in range(5):
        alpha = 30 + i * 8
        off = i * width * 0.5
        shifted = [(x + off, y + off * 0.3) for x, y in pts]
        d.line(shifted, fill=(30, 78, 96, alpha), width=max(2, width // 2))
    d.line(pts, fill=(42, 103, 122, 210), width=width)
    # Water glints.
    if detail:
        rng = random.Random(31)
        for _ in range(120):
            i = rng.randrange(3, n - 3)
            x, y = pts[i]
            d.line([(x - width * 0.3, y), (x + width * 0.3, y)], fill=(130, 205, 214, 80), width=1)


def observatory(d: ImageDraw.ImageDraw, w: int, h: int, cx: int, cy: int, r: int, detail: bool):
    dome_color = (206, 216, 224)
    shadow = (142, 158, 170)
    d.rectangle([cx - r * 2.4, cy, cx + r * 2.4, cy + r * 0.55], fill=(46, 60, 72))
    d.pieslice([cx - r, cy - r * 1.2, cx + r, cy + r * 0.8], 180, 360, fill=dome_color)
    d.pieslice([cx - r, cy - r * 1.2, cx + r, cy + r * 0.8], 180, 360, outline=shadow, width=max(1, r // 10))
    # Slit and telescope hint.
    d.line([(cx, cy - r * 1.2), (cx, cy - r * 0.2)], fill=(24, 38, 52), width=max(2, r // 8))
    if detail:
        d.line([(cx + r * 0.15, cy - r * 0.55), (cx + r * 0.55, cy - r * 0.95)], fill=(28, 42, 56), width=2)
        d.arc([cx - r, cy - r * 1.2, cx + r, cy + r * 0.8], 200, 340, fill=(120, 136, 148), width=1)
        # Foundation rings.
        for rr in (r * 0.8, r * 0.55):
            d.arc([cx - rr, cy - rr * 0.6, cx + rr, cy + rr * 0.6], 0, 180, fill=(90, 105, 120, 120), width=1)


def scale_bar(d: ImageDraw.ImageDraw, w: int, h: int, pad: int, detail: bool):
    x0 = pad + int(w * 0.03)
    y0 = h - pad - int(h * 0.035)
    length = int(w * 0.13)
    seg = length // 4
    for i in range(4):
        d.rectangle([x0 + i * seg, y0, x0 + (i + 1) * seg, y0 + max(3, h // 160)],
                    fill=(240, 244, 248, 220) if i % 2 == 0 else (90, 106, 120, 220))
    d.text((x0, y0 - 20), "0                1 km", font=font(max(11, w // 80)), fill=MUTED)


def compass(d: ImageDraw.ImageDraw, w: int, h: int, pad: int, detail: bool):
    cx = w - pad - int(w * 0.06)
    cy = h - pad - int(h * 0.08)
    r = max(18, w // 44)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=(150, 170, 188, 160), width=2)
    d.polygon([(cx, cy - r * 0.82), (cx + r * 0.28, cy + r * 0.5), (cx, cy + r * 0.22),
               (cx - r * 0.28, cy + r * 0.5)], fill=(214, 225, 234))
    d.text((cx - max(5, w // 160), cy - r * 1.5), "N", font=font(max(12, w // 70)), fill=INK)


def route_line(d: ImageDraw.ImageDraw, w: int, h: int, detail: bool):
    pts = [
        (w * 0.13, h * 0.80),
        (w * 0.24, h * 0.75),
        (w * 0.33, h * 0.79),
        (w * 0.43, h * 0.72),
        (w * 0.52, h * 0.75),
        (w * 0.61, h * 0.68),
        (w * 0.70, h * 0.72),
        (w * 0.78, h * 0.66),
    ]
    d.line(pts, fill=(236, 146, 74, 220), width=max(3, w // 260), joint="curve")
    if detail:
        for i in range(0, len(pts) - 1, 2):
            d.ellipse([pts[i][0] - 5, pts[i][1] - 5, pts[i][0] + 5, pts[i][1] + 5],
                      outline=(247, 189, 128, 200), width=2)


def callout(d: ImageDraw.ImageDraw, x: float, y: float, label: str, size: int, detail: bool):
    r = max(5, size // 5)
    d.ellipse([x - r, y - r, x + r, y + r], fill=(247, 189, 128), outline=(74, 48, 24), width=1)
    if detail:
        d.line([(x + r, y - r), (x + r + size * 1.2, y - r - size * 1.1)], fill=(247, 189, 128, 160), width=2)
        d.text((x + r + size * 1.3, y - r - size * 2.0), label, font=font(size), fill=INK)


def draw_hero(width: int, height: int, detail: bool) -> Image.Image:
    img = Image.new("RGB", (width, height), NAVY)
    d = ImageDraw.Draw(img)
    horizon = int(height * 0.68)
    glow = draw_sky(d, width, height, horizon, detail)
    img = Image.alpha_composite(img.convert("RGBA"), glow)

    stars = star_field(width, height, 90 if not detail else 340, 4, detail, horizon)
    img = Image.alpha_composite(img, stars)
    d = ImageDraw.Draw(img)

    mountains(d, width, height, int(height * 0.74), detail)
    river(d, width, height, detail)

    # Valley floor.
    d.polygon([(0, height * 0.80), (width, height * 0.70), (width, height), (0, height)],
              fill=(16, 31, 42))
    # Paths and site pads.
    d.line([(0, height * 0.86), (width * 0.22, height * 0.83), (width * 0.36, height * 0.87),
            (width * 0.55, height * 0.82), (width * 0.74, height * 0.85), (width, height * 0.81)],
           fill=(60, 78, 92), width=max(2, width // 300))
    route_line(d, width, height, detail)

    obs_r = int(width * 0.032)
    observatory(d, width, height, int(width * 0.36), int(height * 0.79), obs_r, detail)
    observatory(d, width, height, int(width * 0.70), int(height * 0.76), int(obs_r * 0.62), detail)

    # Scale bar + compass.
    pad = max(18, width // 40)
    scale_bar(d, width, height, pad, detail)
    compass(d, width, height, pad, detail)


    if detail:
        # Fine contour lines and annotation callouts.
        for i in range(10):
            y = height * (0.76 + i * 0.021)
            d.arc([-width * 0.2, y - height * 0.10, width * 1.1, y + height * 0.16],
                  190, 350, fill=(80, 100, 114, 38), width=1)
        labels = [
            (width * 0.36, height * 0.79 - int(width * 0.032) * 1.25, "主观测台 · 口径 600 mm"),
            (width * 0.70, height * 0.76 - int(obs_r * 0.62) * 1.25, "备用观测点"),
            (width * 0.19, height * 0.73, "河谷步道"),
            (width * 0.55, height * 0.88, "光害缓冲区"),
        ]
        for x, y, label in labels:
            callout(d, x, y, label, max(12, width // 110), detail)

        info_size = max(11, width // 170)
        d.text((pad, height - pad - info_size * 5.2),
               "海拔 1 842 m    视宁度 1.4″    北纬 31°14′",
               font=font(info_size), fill=MUTED)
        d.text((pad, height - pad - info_size * 3.6),
               "等温线间隔 20 m · 水源保护区边界 · 低照度照明区",
               font=font(info_size), fill=MUTED)
        # Fine star chart grid.
        grid = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        gd = ImageDraw.Draw(grid)
        for i in range(1, 8):
            x = width * i / 8
            gd.line([(x, 0), (x, height * 0.7)], fill=(120, 150, 180, 20), width=1)
        for j in range(1, 5):
            y = height * 0.7 * j / 5
            gd.line([(0, y), (width, y)], fill=(120, 150, 180, 16), width=1)
        img = Image.alpha_composite(img, grid)

    # Vignette.
    vig = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    vd = ImageDraw.Draw(vig)
    vd.rectangle([0, 0, width, height], outline=(0, 0, 0, 120), width=max(4, width // 160))
    return img.convert("RGB")


def draw_support(kind: str, width: int, height: int) -> Image.Image:
    img = Image.new("RGB", (width, height), (12, 24, 38))
    d = ImageDraw.Draw(img)
    rng = random.Random(hash(kind) & 0xffff)
    if kind == "dawn":
        for y in range(height):
            t = y / height
            d.line([(0, y), (width, y)], fill=lerp((28, 40, 66), (232, 168, 108), t ** 1.5))
        d.ellipse([width * 0.55, height * 0.42, width * 0.75, height * 0.62], fill=(255, 216, 160))
        d.polygon([(0, height * 0.82), (width * 0.35, height * 0.58), (width * 0.58, height * 0.78),
                   (width, height * 0.66), (width, height), (0, height)], fill=(28, 38, 50))
    elif kind == "trail":
        d.ellipse([width * 0.42, height * 0.10, width * 0.58, height * 0.26], fill=(180, 220, 240, 255))
        for i in range(70):
            a = i / 70 * math.pi * 2
            r = height * (0.16 + 0.03 * math.sin(i * 1.7))
            cx, cy = width * 0.5, height * 0.18
            x = cx + math.cos(a) * r * 2.4
            y = cy + math.sin(a) * r
            d.ellipse([x - 2, y - 2, x + 2, y + 2], fill=(140 + i, 180, 210, 90))
        d.polygon([(0, height * 0.78), (width * 0.4, height * 0.62), (width, height * 0.72),
                   (width, height), (0, height)], fill=(16, 28, 40))
    elif kind == "camp":
        d.line([(0, height * 0.72), (width, height * 0.64)], fill=(40, 60, 70))
        d.polygon([(width * 0.22, height * 0.70), (width * 0.36, height * 0.38), (width * 0.5, height * 0.70)],
                  fill=(210, 118, 74))
        d.polygon([(width * 0.36, height * 0.38), (width * 0.36, height * 0.70), (width * 0.5, height * 0.70)],
                  fill=(172, 90, 60))
        d.ellipse([width * 0.66, height * 0.62, width * 0.78, height * 0.74], fill=(255, 188, 96))
    else:
        # weather / wind chart
        for y in range(0, height, 22):
            d.line([(0, y), (width, y)], fill=(30, 48, 64))
        pts = [(i / 30 * width, height * 0.5 + math.sin(i * 0.5) * height * 0.18) for i in range(31)]
        d.line(pts, fill=(108, 210, 196), width=3)
        d.line([(0, height * 0.76), (width, height * 0.76)], fill=(70, 90, 110))
        d.text((12, 10), {"dawn": "05:12", "trail": "3 h 20 m", "camp": "营地", "wind": "风况 2.1 m/s"}[kind],
               font=font(max(10, height // 18)), fill=(230, 240, 246))

    d.rectangle([0, 0, width - 1, height - 1], outline=(48, 66, 82), width=1)
    return img


def constellation_catalog() -> list[dict]:
    names = [
        ("仙女座", "Andromeda", "M31 所在，秋季北天显著"),
        ("天鹰座", "Aquila", "河鼓二为夏季大三角之一"),
        ("天琴座", "Lyra", "织女一，夏季大三角"),
        ("天鹅座", "Cygnus", "北十字，银河带内"),
        ("猎户座", "Orion", "冬季最易辨认的星座"),
        ("大熊座", "Ursa Major", "北斗七星所属"),
        ("小熊座", "Ursa Minor", "北极星所在"),
        ("仙后座", "Cassiopeia", "W 形，拱极星座"),
        ("天蝎座", "Scorpius", "心宿二，夏季南天"),
        ("人马座", "Sagittarius", "银河中心方向"),
        ("金牛座", "Taurus", "毕宿五与昴星团"),
        ("双子座", "Gemini", "北河二、北河三"),
        ("狮子座", "Leo", "春季黄道星座"),
        ("室女座", "Virgo", "角宿一，春季大三角"),
        ("牧夫座", "Bootes", "大角星，春季大三角"),
        ("御夫座", "Auriga", "五车二，冬季六边形"),
        ("英仙座", "Perseus", "英仙流星雨辐射点"),
        ("武仙座", "Hercules", "夏季北天，M13 球状星团"),
        ("蛇夫座", "Ophiuchus", "黄道经过，夏季"),
        ("乌鸦座", "Corvus", "春季南天小星座"),
        ("长蛇座", "Hydra", "全天面积最大星座"),
        ("鲸鱼座", "Cetus", "秋季赤道星座"),
        ("飞马座", "Pegasus", "秋季四边形"),
        ("双鱼座", "Pisces", "春分点附近"),
        ("白羊座", "Aries", "黄道第一宫"),
        ("巨蟹座", "Cancer", "蜂巢星团"),
        ("摩羯座", "Capricornus", "秋季黄道"),
        ("水瓶座", "Aquarius", "秋季黄道"),
        ("天秤座", "Libra", "秋季黄道"),
        ("南十字座", "Crux", "南天指极星座"),
        ("半人马座", "Centaurus", "南门二所在"),
        ("船底座", "Carina", "老人星所在"),
        ("波江座", "Eridanus", "水委一，长蛇状"),
        ("猎犬座", "Canes Venatici", "M51 涡旋星系"),
        ("天猫座", "Lynx", "暗淡北天星座"),
        ("小狮座", "Leo Minor", "春季暗淡小星座"),
        ("后发座", "Coma Berenices", "后发星团"),
        ("北冕座", "Corona Borealis", "半环状北天"),
        ("南冕座", "Corona Australis", "人马座以南"),
        ("天秤座南", "Libra Australis", "示例条目，不供观测使用"),
        ("玉夫座", "Sculptor", "南天，玉夫星系"),
        ("唧筒座", "Antlia", "南天小星座"),
        ("矩尺座", "Norma", "银河带内"),
        ("圆规座", "Circinus", "南天小星座"),
        ("望远镜座", "Telescopium", "南天小星座"),
        ("显微镜座", "Microscopium", "南天小星座"),
        ("印第安座", "Indus", "南天小星座"),
        ("天坛座", "Ara", "银河带内"),
        ("孔雀座", "Pavo", "南天，孔雀十一"),
        ("天鹤座", "Grus", "南天秋季"),
        ("凤凰座", "Phoenix", "南天秋季"),
        ("杜鹃座", "Tucana", "小麦哲伦云所在"),
        ("南鱼座", "Piscis Austrinus", "北落师门"),
        ("天兔座", "Lepus", "猎户座以南"),
        ("麒麟座", "Monoceros", "冬季银河，暗淡"),
        ("小犬座", "Canis Minor", "南河三，冬季大三角"),
        ("大犬座", "Canis Major", "天狼星所在"),
        ("乌鸦座二", "Corvus II", "示例别名，不供观测使用"),
        ("天船座", "Puppis", "银河带内，南天"),
        ("船帆座", "Vela", "南天，假十字"),
        ("螞蟻座", "Antlia", "唧筒座别名示例"),
        ("狐狸座", "Vulpecula", "夏季银河小星座"),
        ("海豚座", "Delphinus", "秋季小星座"),
        ("小马座", "Equuleus", "秋季最小星座之一"),
        ("天箭座", "Sagitta", "夏季银河小星座"),
        ("盾牌座", "Scutum", "银河带内"),
        ("六分仪座", "Sextans", "春季赤道小星座"),
        ("时钟座", "Horologium", "南天小星座"),
        ("网罟座", "Reticulum", "南天小星座"),
        ("雕具座", "Caelum", "南天小星座"),
        ("绘架座", "Pictor", "南天，β 星有行星"),
        ("山案座", "Mensa", "南天，近大麦云"),
        ("南极座", "Octans", "南天极所在"),
        ("蝘蜓座", "Chamaeleon", "南天小星座"),
        ("苍蝇座", "Musca", "南天小星座"),
        ("蜜蜂座", "Apis", "苍蝇座旧称示例"),
        ("十字座", "Crux II", "南十字别名示例"),
        ("天燕座", "Apus", "南天小星座"),
        ("鹫座", "Aquila II", "天鹰座旧称示例"),
        ("天鹅座二", "Cygnus II", "示例别名，不供观测使用"),
    ]
    rng = random.Random(2024)
    out = []
    for i, (zh, en, note) in enumerate(names):
        ra_h = round((i * 1.37 + 0.42) % 24, 3)
        dec = round(max(-80, min(80, -55 + (i * 2.71) % 135)), 2)
        out.append({
            "id": f"const-{i + 1:03d}",
            "zh": zh,
            "en": en,
            "raHours": ra_h,
            "decDeg": dec,
            "magnitude": round(1.2 + rng.random() * 4.4, 1),
            "note": note,
            "season": ["春", "夏", "秋", "冬"][i % 4],
        })
    # Expand into a realistic-size catalogue payload (still one JSON document).
    stars = []
    base = out
    for i in range(240):
        src = base[i % len(base)]
        stars.append({
            "hip": 1000 + i * 37,
            "name": f"{src['zh']}-{i + 1}",
            "raHours": round((src["raHours"] + (i * 0.11)) % 24, 4),
            "decDeg": round(max(-89.9, min(89.9, src["decDeg"] + math.sin(i) * 1.2)), 3),
            "mag": round(2.0 + (i % 17) * 0.23, 2),
            "constellation": src["zh"],
        })
    return {"generatedBy": "tools/make-assets.py", "constellations": out, "stars": stars}


def write_catalog():
    DATA.mkdir(parents=True, exist_ok=True)
    payload = constellation_catalog()
    path = DATA / "constellation-catalog.json"
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"catalog  {path.relative_to(ROOT)}  {path.stat().st_size:,} bytes")


def write_image(img: Image.Image, path: Path, quality: int):
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, "WEBP", quality=quality, method=6)
    print(f"image    {path.relative_to(ROOT)}  {img.size[0]}x{img.size[1]}  {path.stat().st_size:,} bytes")


def main():
    write_image(draw_hero(960, 600, detail=False), IMG / "hero-poster.webp", 58)
    write_image(draw_hero(2400, 1500, detail=True), IMG / "hero-hires.webp", 80)
    for kind in ("dawn", "trail", "camp", "wind"):
        write_image(draw_support(kind, 360, 220), IMG / f"support-{kind}.webp", 62)
    write_catalog()


if __name__ == "__main__":
    main()

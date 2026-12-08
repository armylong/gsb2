#!/usr/bin/env python3
"""生成本地标本图: 每个标本一张低清(默认页用)和一张高清(触发放大镜才取).

纯标准库, 输出 SVG 到 assets/.
高清版通过渐变、大量细毛/翅脉/刻点等路径增加绘制成本, 与低清版视觉同源.
"""
import math
import os
import random

W, H = 960, 720
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "assets")


def low_header(title, subtitle, bg1, bg2):
    return f"""
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="{bg1}"/>
      <stop offset="1" stop-color="{bg2}"/>
    </linearGradient>
  </defs>
  <rect width="{W}" height="{H}" fill="url(#bg)"/>
  <text x="32" y="58" font-family="Georgia, serif" font-size="34" fill="#2b2118">{title}</text>
  <text x="32" y="90" font-family="Georgia, serif" font-size="20" fill="#5c4d3d">{subtitle}</text>
"""


def high_defs(title, subtitle, bg1, bg2, accent):
    return f"""
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="{bg1}"/>
      <stop offset="1" stop-color="{bg2}"/>
    </linearGradient>
    <radialGradient id="bodyG" cx="0.5" cy="0.35" r="0.85">
      <stop offset="0" stop-color="{accent}" stop-opacity="0.95"/>
      <stop offset="0.6" stop-color="#3a2a17" stop-opacity="0.95"/>
      <stop offset="1" stop-color="#120c07"/>
    </radialGradient>
    <linearGradient id="wingG" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#e9d9a8" stop-opacity="0.82"/>
      <stop offset="1" stop-color="#b98f4e" stop-opacity="0.55"/>
    </linearGradient>
    <pattern id="dots" width="14" height="14" patternUnits="userSpaceOnUse">
      <circle cx="3" cy="3" r="1.6" fill="#000" opacity="0.28"/>
      <circle cx="10" cy="9" r="1.1" fill="#000" opacity="0.2"/>
    </pattern>
    <pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(32)">
      <line x1="0" y1="0" x2="0" y2="8" stroke="#000" stroke-width="0.7" opacity="0.16"/>
    </pattern>
    <filter id="soft" x="-20%" y="-20%" width="140%" height="140%">
      <feGaussianBlur stdDeviation="1.1"/>
    </filter>
  </defs>
  <rect width="{W}" height="{H}" fill="url(#bg)"/>
  <rect width="{W}" height="{H}" fill="url(#hatch)" opacity="0.5"/>
  <text x="32" y="58" font-family="Georgia, serif" font-size="34" fill="#2b2118">{title}</text>
  <text x="32" y="90" font-family="Georgia, serif" font-size="20" fill="#5c4d3d">{subtitle}</text>
"""


def labels(regions):
    out = []
    for i, (x, y, name) in enumerate(regions, 1):
        out.append(
            f'<circle cx="{x}" cy="{y}" r="15" fill="#fff" opacity="0.92" stroke="#7a1f1f" stroke-width="2.5"/>'
            f'<text x="{x}" y="{y + 6}" text-anchor="middle" font-family="Arial" font-size="17" font-weight="700" fill="#7a1f1f">{i}</text>'
            f'<text x="{x + 22}" y="{y + 6}" font-family="Arial" font-size="17" fill="#2b2118">{name}</text>'
        )
    return "\n  ".join(out)


def beetle_low(cx, cy, s):
    parts = [
        f'<ellipse cx="{cx}" cy="{cy - 150 * s}" rx="{34 * s:.1f}" ry="{40 * s:.1f}" fill="#241608"/>',
        f'<ellipse cx="{cx}" cy="{cy + 30 * s}" rx="{120 * s:.1f}" ry="{180 * s:.1f}" fill="#2e1d0c"/>',
        f'<line x1="{cx}" y1="{cy - 120 * s}" x2="{cx}" y2="{cy + 200 * s}" stroke="#000" stroke-width="3"/>',
    ]
    # 腿(低清: 每侧三条折线)
    for side in (-1, 1):
        for k, dy in enumerate((-70, 10, 90)):
            x1 = cx + side * 100 * s
            y1 = cy + dy * s
            x2 = cx + side * 190 * s
            y2 = y1 + (-28 + 26 * k) * s
            parts.append(
                f'<polyline points="{cx + side * 90 * s},{y1} {x1},{y1 + 8 * s} {x2},{y2}" '
                f'fill="none" stroke="#1c1208" stroke-width="{7 * s:.1f}" stroke-linecap="round"/>'
            )
    # 触角
    for side in (-1, 1):
        parts.append(
            f'<path d="M {cx + side * 18 * s} {cy - 180 * s} Q {cx + side * 70 * s} {cy - 230 * s} {cx + side * 95 * s} {cy - 250 * s}" '
            f'fill="none" stroke="#1c1208" stroke-width="{5 * s:.1f}" stroke-linecap="round"/>'
        )
    return "\n  ".join(parts)


def beetle_high(cx, cy, s, seed):
    rnd = random.Random(seed)
    parts = []
    # 鞘翅底色 + 纹理
    parts.append(
        f'<ellipse cx="{cx}" cy="{cy + 30 * s}" rx="{122 * s:.1f}" ry="{182 * s:.1f}" fill="url(#bodyG)" stroke="#0c0805" stroke-width="3"/>'
    )
    parts.append(
        f'<path d="M {cx - 118 * s:.1f} {cy + 30 * s:.1f} A 118 178 0 0 1 {cx - 2 * s:.1f} {cy + 208 * s:.1f} '
        f'L {cx - 2 * s:.1f} {cy - 148 * s:.1f} A 118 178 0 0 0 {cx - 118 * s:.1f} {cy + 30 * s:.1f} Z" fill="url(#dots)" opacity="0.85"/>'
    )
    parts.append(
        f'<path d="M {cx + 118 * s:.1f} {cy + 30 * s:.1f} A 118 178 0 0 0 {cx + 2 * s:.1f} {cy + 208 * s:.1f} '
        f'L {cx + 2 * s:.1f} {cy - 148 * s:.1f} A 118 178 0 0 1 {cx + 118 * s:.1f} {cy + 30 * s:.1f} Z" fill="url(#dots)" opacity="0.6"/>'
    )
    parts.append(f'<line x1="{cx}" y1="{cy - 150 * s}" x2="{cx}" y2="{cy + 210 * s}" stroke="#000" stroke-width="4" opacity="0.8"/>')
    # 刻点(大量小圆)
    for _ in range(260):
        rx = rnd.uniform(-110, 110) * s
        ry = rnd.uniform(-140, 175) * s
        if (rx / (118 * s)) ** 2 + (ry / (178 * s)) ** 2 < 0.92:
            r = rnd.uniform(0.9, 2.4) * s
            parts.append(f'<circle cx="{cx + rx:.1f}" cy="{cy + 30 * s + ry:.1f}" r="{r:.1f}" fill="#000" opacity="{rnd.uniform(0.18, 0.42):.2f}"/>')
    # 头与高光
    parts.append(f'<ellipse cx="{cx}" cy="{cy - 150 * s}" rx="{36 * s:.1f}" ry="{42 * s:.1f}" fill="url(#bodyG)" stroke="#0c0805" stroke-width="2.5"/>')
    parts.append(f'<ellipse cx="{cx - 14 * s}" cy="{cy - 162 * s}" rx="{9 * s:.1f}" ry="{7 * s:.1f}" fill="#fff" opacity="0.22"/>')
    for side in (-1, 1):
        parts.append(f'<circle cx="{cx + side * 22 * s}" cy="{cy - 158 * s}" r="{8 * s:.1f}" fill="#0a0a0a"/>')
        parts.append(f'<circle cx="{cx + side * 24 * s}" cy="{cy - 161 * s}" r="{2.6 * s:.1f}" fill="#c9a86a"/>')
    # 腿: 分节 + 刺毛
    for side in (-1, 1):
        for k, dy in enumerate((-70, 10, 90)):
            y1 = cy + dy * s
            joints = [
                (cx + side * 92 * s, y1),
                (cx + side * 135 * s, y1 + 10 * s),
                (cx + side * 175 * s, y1 + (-34 + 30 * k) * s),
                (cx + side * 205 * s, y1 + (-46 + 34 * k) * s),
            ]
            pts = " ".join(f"{x:.1f},{y:.1f}" for x, y in joints)
            parts.append(f'<polyline points="{pts}" fill="none" stroke="#1c1208" stroke-width="{7 * s:.1f}" stroke-linecap="round" stroke-linejoin="round"/>')
            for j in range(6):
                t = j / 6
                x = joints[0][0] * (1 - t) + joints[-1][0] * t
                y = joints[0][1] * (1 - t) + joints[-1][1] * t
                parts.append(
                    f'<line x1="{x:.1f}" y1="{y:.1f}" x2="{x + side * rnd.uniform(6, 14) * s:.1f}" y2="{y + rnd.uniform(-8, 8) * s:.1f}" '
                    f'stroke="#2c1d0d" stroke-width="1.3" opacity="0.75"/>'
                )
    # 触角分节
    for side in (-1, 1):
        for k in range(9):
            t1, t2 = k / 9, (k + 1) / 9
            def ant(t):
                return (
                    cx + side * (18 + 80 * t) * s,
                    cy - (180 + 72 * t + 14 * math.sin(t * math.pi)) * s,
                )
            x1, y1 = ant(t1)
            x2, y2 = ant(t2)
            parts.append(f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" stroke="#241608" stroke-width="{(5 - t1 * 2.4) * s:.1f}" stroke-linecap="round"/>')
    # 体表细毛
    for _ in range(140):
        rx = rnd.uniform(-115, 115) * s
        ry = rnd.uniform(-150, 185) * s
        if (rx / (120 * s)) ** 2 + (ry / (180 * s)) ** 2 < 0.95:
            x, y = cx + rx, cy + 30 * s + ry
            parts.append(
                f'<line x1="{x:.1f}" y1="{y:.1f}" x2="{x + rnd.uniform(-5, 5) * s:.1f}" y2="{y - rnd.uniform(4, 10) * s:.1f}" '
                f'stroke="#6b4e2c" stroke-width="0.9" opacity="0.8"/>'
            )
    return "\n  ".join(parts)


def butterfly_low(cx, cy, s):
    parts = []
    for side in (-1, 1):
        parts.append(
            f'<path d="M {cx} {cy - 60 * s} Q {cx + side * 200 * s} {cy - 180 * s} {cx + side * 210 * s} {cy - 20 * s} '
            f'Q {cx + side * 120 * s} {cy + 30 * s} {cx} {cy + 10 * s} Z" fill="#b98a3f"/>'
        )
        parts.append(
            f'<path d="M {cx} {cy + 20 * s} Q {cx + side * 170 * s} {cy + 40 * s} {cx + side * 180 * s} {cy + 160 * s} '
            f'Q {cx + side * 80 * s} {cy + 150 * s} {cx} {cy + 90 * s} Z" fill="#9c6f2f"/>'
        )
        parts.append(f'<circle cx="{cx + side * 150 * s}" cy="{cy - 90 * s}" r="{26 * s:.1f}" fill="#f0e2bd"/>')
    parts.append(f'<ellipse cx="{cx}" cy="{cy + 20 * s}" rx="{14 * s:.1f}" ry="{110 * s:.1f}" fill="#241608"/>')
    parts.append(f'<circle cx="{cx}" cy="{cy - 95 * s}" r="{17 * s:.1f}" fill="#241608"/>')
    return "\n  ".join(parts)


def butterfly_high(cx, cy, s, seed):
    rnd = random.Random(seed)
    parts = []
    for side in (-1, 1):
        upper = (
            f'M {cx} {cy - 60 * s} Q {cx + side * 200 * s} {cy - 180 * s} {cx + side * 210 * s} {cy - 20 * s} '
            f'Q {cx + side * 120 * s} {cy + 30 * s} {cx} {cy + 10 * s} Z'
        )
        lower = (
            f'M {cx} {cy + 20 * s} Q {cx + side * 170 * s} {cy + 40 * s} {cx + side * 180 * s} {cy + 160 * s} '
            f'Q {cx + side * 80 * s} {cy + 150 * s} {cx} {cy + 90 * s} Z'
        )
        parts.append(f'<path d="{upper}" fill="url(#wingG)" stroke="#5c3f16" stroke-width="2.5"/>')
        parts.append(f'<path d="{lower}" fill="url(#wingG)" stroke="#5c3f16" stroke-width="2.5"/>')
        parts.append(f'<path d="{upper}" fill="url(#hatch)" opacity="0.9"/>')
        parts.append(f'<path d="{lower}" fill="url(#hatch)" opacity="0.7"/>')
        # 翅脉: 从基部放射
        base = (cx, cy - 20 * s)
        for k in range(14):
            ang = math.radians(-100 + k * 14)
            ex = cx + side * 205 * s * math.cos(ang)
            ey = base[1] + 200 * s * math.sin(ang) * 0.8
            parts.append(
                f'<path d="M {base[0]} {base[1]} Q {(base[0] + ex) / 2 + side * rnd.uniform(-14, 14) * s:.1f} '
                f'{(base[1] + ey) / 2:.1f} {ex:.1f} {ey:.1f}" fill="none" stroke="#4a3210" stroke-width="1.6" opacity="0.85"/>'
            )
        for k in range(11):
            ang = math.radians(20 + k * 12)
            ex = cx + side * 175 * s * math.cos(ang)
            ey = base[1] + 175 * s * math.sin(ang)
            parts.append(
                f'<path d="M {base[0]} {base[1] + 30 * s} Q {(base[0] + ex) / 2:.1f} {(base[1] + 30 * s + ey) / 2:.1f} '
                f'{ex:.1f} {ey:.1f}" fill="none" stroke="#4a3210" stroke-width="1.4" opacity="0.8"/>'
            )
        # 鳞片点
        for _ in range(220):
            lx = cx + side * rnd.uniform(15, 195) * s
            ly = cy + rnd.uniform(-160, 150) * s
            r = rnd.uniform(0.8, 2.2) * s
            parts.append(f'<circle cx="{lx:.1f}" cy="{ly:.1f}" r="{r:.1f}" fill="{rnd.choice(("#3a2a10", "#6b4e22", "#d8bf86"))}" opacity="{rnd.uniform(0.25, 0.6):.2f}"/>')
        parts.append(f'<circle cx="{cx + side * 150 * s}" cy="{cy - 90 * s}" r="{28 * s:.1f}" fill="#f4e8c6" stroke="#5c3f16" stroke-width="2"/>')
        parts.append(f'<circle cx="{cx + side * 150 * s}" cy="{cy - 90 * s}" r="{13 * s:.1f}" fill="#fdf7e6"/>')
    parts.append(f'<ellipse cx="{cx}" cy="{cy + 20 * s}" rx="{15 * s:.1f}" ry="{112 * s:.1f}" fill="url(#bodyG)" stroke="#0c0805" stroke-width="2"/>')
    for k in range(12):
        yy = cy - 70 * s + k * 17 * s
        parts.append(f'<line x1="{cx - 13 * s}" y1="{yy:.1f}" x2="{cx + 13 * s}" y2="{yy:.1f}" stroke="#000" opacity="0.45" stroke-width="1.4"/>')
    parts.append(f'<circle cx="{cx}" cy="{cy - 95 * s}" r="{18 * s:.1f}" fill="url(#bodyG)"/>')
    for side in (-1, 1):
        parts.append(
            f'<path d="M {cx + side * 10 * s} {cy - 108 * s} Q {cx + side * 45 * s} {cy - 165 * s} {cx + side * 72 * s} {cy - 158 * s}" '
            f'fill="none" stroke="#241608" stroke-width="2.4" stroke-linecap="round"/>'
        )
        parts.append(f'<circle cx="{cx + side * 72 * s}" cy="{cy - 158 * s}" r="4.5" fill="#241608"/>')
    return "\n  ".join(parts)


SPECIMENS = [
    {
        "id": "beetle",
        "title": "中华步甲",
        "latin": "Carabus sinensis",
        "bg": ("#e8e2d2", "#c9bda2"),
        "accent": "#7a5326",
        "cx": 480, "cy": 380, "s": 1.0,
        "regions": [(360, 232, "头部/复眼"), (480, 330, "鞘翅刻点"), (300, 470, "步行足")],
        "low": beetle_low, "high": beetle_high, "seed": 49018,
    },
    {
        "id": "butterfly",
        "title": "金斑喙凤蝶",
        "latin": "Teinopalpus aureus",
        "bg": ("#e4e8dc", "#bfcbb0"),
        "accent": "#8a6a2c",
        "cx": 480, "cy": 380, "s": 1.0,
        "regions": [(330, 300, "前翅翅脉"), (610, 470, "后翅鳞片"), (480, 290, "胸部")],
        "low": butterfly_low, "high": butterfly_high, "seed": 51023,
    },
]


def write_svg(path, body):
    os.makedirs(OUT, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}">\n{body}\n</svg>\n')


def main():
    for sp in SPECIMENS:
        low_body = low_header(sp["title"], sp["latin"], *sp["bg"]) + "\n  " + sp["low"](sp["cx"], sp["cy"], sp["s"]) + "\n  " + labels(sp["regions"])
        high_body = high_defs(sp["title"], sp["latin"], *sp["bg"], sp["accent"]) + "\n  " + sp["high"](sp["cx"], sp["cy"], sp["s"], sp["seed"]) + "\n  " + labels(sp["regions"])
        write_svg(os.path.join(OUT, f"{sp['id']}-low.svg"), low_body)
        write_svg(os.path.join(OUT, f"{sp['id']}-high.svg"), high_body)
        print(f"generated {sp['id']}-low.svg / {sp['id']}-high.svg")


if __name__ == "__main__":
    main()

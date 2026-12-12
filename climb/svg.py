"""把一帧合成动作渲染成 SVG（逐帧图资源）。

帧的姿态由 ``tools/build_data.py`` 依据动作关键帧插值生成，存于
``data/poses/<session>.json``；运行时只取当前这一帧的姿态，所以
``/api/frame`` 每次只产出当前帧这一张图，不存在整包逐帧资源。
"""

from __future__ import annotations

import html
from typing import Any

W, H = 480, 640


def _esc(text: Any) -> str:
    return html.escape(str(text), quote=True)


def _limb(x1: float, y1: float, x2: float, y2: float, bend: float, color: str, width: float) -> str:
    """两段式肢体：中点沿法向弯出一个关节。"""
    mx, my = (x1 + x2) / 2, (y1 + y2) / 2
    dx, dy = x2 - x1, y2 - y1
    length = max(1.0, (dx * dx + dy * dy) ** 0.5)
    nx, ny = -dy / length, dx / length
    # bend 带符号，调用方按左右给方向。
    kx, ky = mx + nx * bend, my + ny * bend
    return (
        f'<path d="M{x1:.1f},{y1:.1f} L{kx:.1f},{ky:.1f} L{x2:.1f},{y2:.1f}" '
        f'fill="none" stroke="{color}" stroke-width="{width}" '
        f'stroke-linecap="round" stroke-linejoin="round"/>'
    )


def render_frame_svg(route: dict[str, Any], session: dict[str, Any], frame: int, pose: list[float]) -> str:
    px, py, sx, sy, lhx, lhy, rhx, rhy, lfx, lfy, rfx, rfy, hx, hy = pose

    holds = route.get("holds", [])
    # 与手脚端点最近的岩点高亮（12px 内视为抓住）。
    endpoints = [(lhx, lhy), (rhx, rhy), (lfx, lfy), (rfx, rfy)]
    active: set[str] = set()
    for h in holds:
        for ex, ey in endpoints:
            if (h["x"] - ex) ** 2 + (h["y"] - ey) ** 2 <= 16 ** 2:
                active.add(h["id"])
                break

    hold_shapes: list[str] = []
    for h in holds:
        tone = h.get("tone", "main")
        if tone == "foot":
            fill, stroke, r = "#c2410c", "#7c2d12", h.get("r", 9)
        elif tone == "beta":
            fill, stroke, r = "#7048e8", "#4c2db3", h.get("r", 13)
        else:
            fill, stroke, r = "#f76707", "#9a3412", h.get("r", 15)
        is_active = h["id"] in active
        ring = f'<circle cx="{h["x"]}" cy="{h["y"]}" r="{r + 5}" fill="none" stroke="#0ca678" stroke-width="3" opacity="0.9"/>' if is_active else ""
        shape = f'<ellipse cx="{h["x"]}" cy="{h["y"]}" rx="{r * 1.15:.1f}" ry="{r:.1f}" fill="{fill}" stroke="{stroke}" stroke-width="2"/>'
        # 岩点上的小螺栓孔。
        bolt = f'<circle cx="{h["x"] - r * 0.25:.1f}" cy="{h["y"] - r * 0.2:.1f}" r="1.8" fill="{stroke}" opacity="0.55"/>'
        hold_shapes.append(ring + shape + bolt)

    # 墙面拼缝与螺栓网格。
    seams = []
    for x in (120, 240, 360):
        seams.append(f'<line x1="{x}" y1="0" x2="{x}" y2="{H}" stroke="#ded9cc" stroke-width="2"/>')
    for y in range(80, H, 80):
        seams.append(f'<line x1="0" y1="{y}" x2="{W}" y2="{y}" stroke="#e2ddd1" stroke-width="1.5"/>')
    bolts = []
    for bx in range(40, W, 80):
        for by in range(40, H, 80):
            bolts.append(f'<circle cx="{bx}" cy="{by}" r="2" fill="#cfc9b8"/>')

    # 攀爬者：先画腿（深色），再躯干/手臂（蓝衣），最后头手。
    body = []
    # 髋部左右偏移点。
    lhip = (px - 7, py + 6)
    rhip = (px + 7, py + 6)
    body.append(_limb(lhip[0], lhip[1], lfx, lfy, -14, "#343a40", 10))
    body.append(_limb(rhip[0], rhip[1], rfx, rfy, 14, "#343a40", 10))
    # 鞋。
    body.append(f'<ellipse cx="{lfx:.1f}" cy="{lfy + 2:.1f}" rx="8" ry="5" fill="#862e2e"/>')
    body.append(f'<ellipse cx="{rfx:.1f}" cy="{rfy + 2:.1f}" rx="8" ry="5" fill="#862e2e"/>')
    # 躯干。
    body.append(
        f'<line x1="{px:.1f}" y1="{py:.1f}" x2="{sx:.1f}" y2="{sy:.1f}" '
        f'stroke="#1971c2" stroke-width="15" stroke-linecap="round"/>'
    )
    # 手臂（从肩中心出发）。
    body.append(_limb(sx - 5, sy + 2, lhx, lhy, -12, "#1c7ed6", 9))
    body.append(_limb(sx + 5, sy + 2, rhx, rhy, 12, "#1c7ed6", 9))
    # 手。
    body.append(f'<circle cx="{lhx:.1f}" cy="{lhy:.1f}" r="5" fill="#f0c29b" stroke="#b07d4f" stroke-width="1"/>')
    body.append(f'<circle cx="{rhx:.1f}" cy="{rhy:.1f}" r="5" fill="#f0c29b" stroke="#b07d4f" stroke-width="1"/>')
    # 头 + 头盔（半圆盔体 + 帽檐）。
    body.append(f'<circle cx="{hx:.1f}" cy="{hy:.1f}" r="11" fill="#f0c29b" stroke="#b07d4f" stroke-width="1"/>')
    body.append(
        f'<path d="M{hx - 11:.1f},{hy + 1:.1f} A 11 11 0 0 1 {hx + 11:.1f},{hy + 1:.1f} Z" '
        f'fill="#ffd43b" stroke="#e8a90d" stroke-width="1.5"/>'
    )
    body.append(
        f'<rect x="{hx - 12:.1f}" y="{hy - 2.5:.1f}" width="24" height="4" rx="2" '
        f'fill="#e8a90d"/>'
    )

    frame_count = int(session["frameCount"])
    progress = max(0.0, min(1.0, frame / max(1, frame_count - 1)))
    date = session.get("date", "")
    sid = session["id"]
    badge = (
        f'<g font-family="ui-monospace,SFMono-Regular,Menlo,monospace">'
        f'<rect x="14" y="14" width="108" height="40" rx="9" fill="#1f2933" opacity="0.92"/>'
        f'<text x="28" y="41" font-size="22" font-weight="700" fill="#ffffff">F{frame:03d}</text>'
        f'<text x="466" y="30" text-anchor="end" font-size="15" fill="#5b6470">{_esc(date)}</text>'
        f'<text x="466" y="50" text-anchor="end" font-size="12" fill="#8a93a0">{_esc(route["name"])} · {_esc(sid)}</text>'
        f'<rect x="14" y="{H - 22}" width="{W - 28}" height="7" rx="3.5" fill="#d8d2c2"/>'
        f'<rect x="14" y="{H - 22}" width="{(W - 28) * progress:.1f}" height="7" rx="3.5" fill="#f76707"/>'
        f'<text x="24" y="{H - 30}" font-size="12" fill="#6b7280">原始帧 {frame} / {frame_count - 1}</text>'
        f'</g>'
    )

    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" '
        f'role="img" aria-label="{_esc(route["name"])} {_esc(session.get("title", sid))} 原始帧 {frame}">'
        f'<rect width="{W}" height="{H}" fill="#efece3"/>'
        f'{"".join(seams)}{"".join(bolts)}{"".join(hold_shapes)}'
        f'{"".join(body)}{badge}'
        f'</svg>'
    )

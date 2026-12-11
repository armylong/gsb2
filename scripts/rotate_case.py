#!/usr/bin/env python3
"""Rotate a complete vaporflow case as a rigid whole in experiment coordinates.

Everything that belongs to the sample is transformed together about a center
(default: the sample grid center):
  * grid orientation angle_deg and origin,
  * box regions  -> converted to rotated polygons,
  * half-plane coefficients (normal and offset),
  * circle centers,
  * polygon vertices.
Boundary conditions stay attached to grid sides (they rotate with the sample).

Usage:
  python3 rotate_case.py INPUT.case OUTPUT.case ANGLE_DEG [--cx X --cy Y]

The C++ solver is invariant under this operation for isotropic materials: the
rotated run, with its output coordinates rotated back by -ANGLE, must agree
with the unrotated run (see scripts/verify.py).
"""
import argparse
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import reference_solver as rs


def rot_point(p, center, ca, sa):
    x, y = p
    dx, dy = x - center[0], y - center[1]
    return (center[0] + ca * dx - sa * dy,
            center[1] + sa * dx + ca * dy)


def rot_halfplane(p, center, ca, sa):
    a, b, c = p
    ap = ca * a - sa * b
    bp = sa * a + ca * b
    cp = c + (a * center[0] + b * center[1]) - (ap * center[0] + bp * center[1])
    return [ap, bp, cp]


def fmt(v):
    return f"{v:.17g}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("input")
    ap.add_argument("output")
    ap.add_argument("angle", type=float)
    ap.add_argument("--cx", type=float, default=None)
    ap.add_argument("--cy", type=float, default=None)
    args = ap.parse_args()

    case = rs.parse_case(args.input)
    a0 = math.radians(case["angle_deg"])
    eu = (math.cos(a0), math.sin(a0))
    ev = (-math.sin(a0), math.cos(a0))
    if args.cx is not None and args.cy is not None:
        center = (args.cx, args.cy)
    else:
        center = (case["ox"] + 0.5 * case["Lx"] * eu[0] + 0.5 * case["Ly"] * ev[0],
                  case["oy"] + 0.5 * case["Lx"] * eu[1] + 0.5 * case["Ly"] * ev[1])
    alpha = math.radians(args.angle)
    ca, sa = math.cos(alpha), math.sin(alpha)

    new_origin = rot_point((case["ox"], case["oy"]), center, ca, sa)
    new_angle = (case["angle_deg"] + args.angle) % 360.0

    # Precompute transformed region parameter blocks in parse order.
    transformed = []
    for r in case["regions"]:
        t = {"type": r["type"]}
        if r["type"] == "box":
            corners = [(r["p"][0], r["p"][1]), (r["p"][2], r["p"][1]),
                       (r["p"][2], r["p"][3]), (r["p"][0], r["p"][3])]
            t["poly"] = [rot_point(p, center, ca, sa) for p in corners]
        elif r["type"] == "halfplane":
            t["hp"] = rot_halfplane(r["p"][:3], center, ca, sa)
        elif r["type"] == "circle":
            t["center"] = rot_point((r["p"][0], r["p"][1]), center, ca, sa)
            t["r"] = r["p"][2]
        elif r["type"] == "polygon":
            t["poly"] = [rot_point(p, center, ca, sa) for p in r["poly"]]
        transformed.append(t)

    with open(args.input, encoding="utf-8") as f:
        lines = f.read().splitlines()

    out = []
    region_idx = -1
    in_region = False
    box_skip = False
    for raw in lines:
        stripped = raw.split("#", 1)[0].strip()
        if stripped.startswith("[") and stripped.endswith("]"):
            hdr = stripped[1:-1]
            kind = hdr.partition(":")[0].strip()
            if kind == "region":
                region_idx += 1
                in_region = True
                box_skip = False
            else:
                in_region = False
            out.append(raw)
            continue
        if "=" not in stripped:
            out.append(raw)
            continue
        key, val = (x.strip() for x in stripped.split("=", 1))
        kl = key.lower()
        indent = raw[: len(raw) - len(raw.lstrip())]

        if not in_region:
            if kl == "angle_deg" or kl == "angle":
                out.append(f"{indent}angle_deg = {fmt(new_angle)}")
                continue
            if kl == "origin_x":
                out.append(f"{indent}origin_x = {fmt(new_origin[0])}")
                continue
            if kl == "origin_y":
                out.append(f"{indent}origin_y = {fmt(new_origin[1])}")
                continue
            if kl == "title":
                title = val.strip('"')
                out.append(f'{indent}title = "{title} [whole-rotated {args.angle:g} deg]"')
                continue
            out.append(raw)
            continue

        # inside a region block
        tr = transformed[region_idx]
        if kl == "type":
            if tr["type"] == "box":
                out.append(f"{indent}type = polygon")
                pts = "; ".join(f"{fmt(x)},{fmt(y)}" for x, y in tr["poly"])
                out.append(f"{indent}points = {pts}")
                box_skip = True
            else:
                out.append(raw)
            continue
        if box_skip and kl in ("x0", "y0", "x1", "y1"):
            continue  # box corners are now encoded as polygon points
        if tr["type"] == "halfplane" and kl in ("a", "b", "c"):
            idx = {"a": 0, "b": 1, "c": 2}[kl]
            out.append(f"{indent}{key} = {fmt(tr['hp'][idx])}")
            continue
        if tr["type"] == "circle":
            if kl == "cx":
                out.append(f"{indent}cx = {fmt(tr['center'][0])}")
                continue
            if kl == "cy":
                out.append(f"{indent}cy = {fmt(tr['center'][1])}")
                continue
        if tr["type"] in ("polygon", "box") and kl == "points":
            pts = "; ".join(f"{fmt(x)},{fmt(y)}" for x, y in tr["poly"])
            out.append(f"{indent}points = {pts}")
            continue
        out.append(raw)

    os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
    with open(args.output, "w", encoding="utf-8") as f:
        f.write("\n".join(out) + "\n")
    print(f"rotated case written: {args.output} "
          f"(angle {case['angle_deg']:g} -> {new_angle:.17g} deg, "
          f"center=({center[0]:.6g},{center[1]:.6g}))")
    return 0


if __name__ == "__main__":
    sys.exit(main())

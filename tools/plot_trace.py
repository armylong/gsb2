#!/usr/bin/env python3
"""Plot receiver traces written by ew_sim (pure stdlib, no third-party deps).

Usage:  python3 tools/plot_trace.py trace.dat out.svg [--title TITLE]

The .dat file has a commented header (lines starting with '#') followed by rows
of `t  r0  r1 ...`.  This writes a standalone SVG with one stacked panel per
receiver.  Handy for quickly eyeballing waveforms without matplotlib.
"""
import sys


def read_traces(path):
    times = []
    series = []
    names = []
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            s = line.strip()
            if not s:
                continue
            if s.startswith("#"):
                if s.startswith("# receiver"):
                    names.append(s[2:].strip())
                continue
            parts = s.split()
            vals = [float(p) for p in parts]
            times.append(vals[0])
            row = vals[1:]
            if not series:
                series = [[] for _ in row]
            for k, v in enumerate(row):
                series[k].append(v)
    return times, series, names


def svg_polyline(times, ys, width, height, pad, color):
    if not times:
        return ""
    tmin, tmax = min(times), max(times)
    ymin, ymax = min(ys), max(ys)
    if ymax - ymin < 1e-12:
        ymax = ymin + 1.0
    sx = (width - 2 * pad) / (tmax - tmin if tmax > tmin else 1.0)
    sy = (height - 2 * pad) / (ymax - ymin)
    pts = []
    for t, y in zip(times, ys):
        x = pad + (t - tmin) * sx
        yy = height - pad - (y - ymin) * sy
        pts.append(f"{x:.2f},{yy:.2f}")
    return f'<polyline points="{" ".join(pts)}" fill="none" stroke="{color}" stroke-width="1"/>\n'


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 1
    path, out = sys.argv[1], sys.argv[2]
    title = "Receiver traces"
    if "--title" in sys.argv:
        title = sys.argv[sys.argv.index("--title") + 1]
    times, series, names = read_traces(path)
    npanel = len(series)
    panel_h = 160
    width = 900
    tot_h = panel_h * npanel + 40
    colors = ["#1f77b4", "#d62728", "#2ca02c", "#9467bd", "#ff7f0e"]
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{tot_h}" '
        f'viewBox="0 0 {width} {tot_h}">',
        f'<rect width="{width}" height="{tot_h}" fill="white"/>',
        f'<text x="12" y="20" font-family="sans-serif" font-size="14">{title}</text>',
    ]
    for k, ys in enumerate(series):
        top = 30 + k * panel_h
        label = names[k] if k < len(names) else f"receiver {k}"
        parts.append(
            f'<text x="12" y="{top + 14}" font-family="sans-serif" font-size="11">{label}</text>'
        )
        parts.append(
            f'<rect x="12" y="{top + 20}" width="{width - 24}" height="{panel_h - 30}" '
            f'fill="none" stroke="#cccccc"/>'
        )
        parts.append(svg_polyline(times, ys, width - 20, panel_h - 30, 14,
                                  colors[k % len(colors)]))
    parts.append("</svg>")
    with open(out, "w", encoding="utf-8") as f:
        f.write("\n".join(parts))
    print(f"wrote {out} ({npanel} receiver panel(s))")
    return 0


if __name__ == "__main__":
    sys.exit(main())

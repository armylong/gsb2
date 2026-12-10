#!/usr/bin/env python3
"""End-to-end verification for the C++ 1D/2D shallow-water solver.

Steps:
  1. configure + build the CMake project (Release) if needed
  2. run the CTest unit/regression suite
  3. run every CLI scenario, parse its JSON_RESULT line and enforce gates
  4. write results/summary.json and dependency-free SVG comparison plots

Usage:
  python3 scripts/verify.py [--build-dir build] [--quick] [--no-build]
Exit code 0 iff every check passes.
"""
import argparse
import json
import math
import re
import subprocess
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent


def run(cmd, **kw):
    return subprocess.run(cmd, cwd=REPO, text=True, capture_output=True, **kw)


def build(build_dir: Path, do_build: bool):
    if not do_build:
        return
    if not (build_dir / "CMakeCache.txt").exists():
        print(f"[verify] configuring {build_dir} ...")
        r = run(["cmake", "-B", str(build_dir), "-DCMAKE_BUILD_TYPE=Release"])
        if r.returncode != 0:
            print(r.stdout); print(r.stderr, file=sys.stderr)
            raise SystemExit("cmake configure failed")
    print(f"[verify] building {build_dir} ...")
    r = run(["cmake", "--build", str(build_dir), "-j4"])
    if r.returncode != 0:
        print(r.stdout[-4000:]); print(r.stderr[-4000:], file=sys.stderr)
        raise SystemExit("build failed")


def run_ctest(build_dir: Path) -> bool:
    r = run(["ctest", "--test-dir", str(build_dir), "--output-on-failure"])
    print(r.stdout.strip().splitlines()[-1] if r.stdout else "")
    return r.returncode == 0


JSON_RE = re.compile(r"JSON_RESULT (\{.*\})")


def run_scenario(swe: Path, name: str, out_dir: Path, quick: bool,
                 extra=None) -> dict:
    cmd = [str(swe), name, "--out", str(out_dir / name)]
    if quick:
        cmd.append("--quick")
    if extra:
        cmd += extra
    t0 = time.time()
    r = subprocess.run(cmd, cwd=REPO, text=True, capture_output=True)
    dt = time.time() - t0
    metrics = {}
    for line in (r.stdout + r.stderr).splitlines():
        m = JSON_RE.search(line)
        if m:
            try:
                metrics = json.loads(m.group(1))
            except json.JSONDecodeError:
                pass
    passed = (r.returncode == 0) and bool(metrics.get("ok", False))
    # Print the human-readable scenario lines.
    for line in r.stdout.splitlines():
        if line.startswith("["):
            print("   " + line)
    flag = "PASS" if passed else "FAIL"
    print(f"[verify] {name:10s} {flag}  ({dt:5.1f}s, rc={r.returncode})")
    if not passed and r.stderr.strip():
        print("   stderr: " + r.stderr.strip()[-500:])
    metrics["_rc"] = r.returncode
    metrics["_passed"] = passed
    metrics["_seconds"] = round(dt, 1)
    return metrics


# ---------------------------------------------------------------------------
# Analytic helpers for SVG overlays (mirror include/swe/analytic.hpp)
# ---------------------------------------------------------------------------
def ritter_h_u(x, t, xd=0.0, hL=1.0, g=1.0):
    c = math.sqrt(g * hL)
    xi = x - xd
    if t <= 0:
        return (hL if xi < 0 else 0.0), 0.0
    s = xi / t
    if s <= -c:
        return hL, 0.0
    if s < 2 * c:
        v = 2 * c - s
        return v * v / (9 * g), (2 / 3) * (s + c)
    return 0.0, 2 * c


def stoker_state(x, t, xd=10.0, h1=1.0, h0=0.1, g=1.0):
    c1 = math.sqrt(g * h1)
    lo, hi = h0, h1

    def res(h2):
        c2 = math.sqrt(g * h2)
        S = math.sqrt(g * h2 * (h2 + h0) / (2 * h0))
        return S * (h2 - h0) / h2 - 2 * (c1 - c2)

    for _ in range(120):
        mid = 0.5 * (lo + hi)
        if res(lo) * res(mid) <= 0:
            hi = mid
        else:
            lo = mid
    h2 = 0.5 * (lo + hi)
    c2 = math.sqrt(g * h2)
    S = math.sqrt(g * h2 * (h2 + h0) / (2 * h0))
    u2 = S * (h2 - h0) / h2
    tail = 2 * c1 - 3 * c2
    xi = x - xd
    if t <= 0:
        return (h1 if xi < 0 else h0), 0.0
    s = xi / t
    if s <= -c1:
        return h1, 0.0
    if s < tail:
        v = 2 * c1 - s
        return v * v / (9 * g), (2 / 3) * (s + c1)
    if s < S:
        return h2, u2
    return h0, 0.0


def read_csv_profile(path: Path):
    xs, hs, us, bs = [], [], [], []
    if not path.exists():
        return xs, hs, us, bs
    for line in path.read_text().splitlines():
        if not line or line.startswith("#"):
            continue
        p = line.split(",")
        if len(p) < 4:
            continue
        xs.append(float(p[0])); bs.append(float(p[1]))
        hs.append(float(p[2])); us.append(float(p[3]))
    return xs, hs, us, bs


def svg_line_plot(path: Path, title: str, xlabel: str, ylabel: str, series):
    """series: list of (label, color, xs, ys). Minimal standalone SVG."""
    W, H = 760, 460
    ml, mr, mt, mb = 70, 170, 40, 55
    pw, ph = W - ml - mr, H - mt - mb
    allx = [x for _, _, xs, _ in series for x in xs]
    ally = [y for _, _, _, ys in series for y in ys]
    if not allx or not ally:
        return
    xmin, xmax = min(allx), max(allx)
    ymin, ymax = min(0.0, min(ally)), max(ally)
    if ymax <= ymin: ymax = ymin + 1
    dx = (xmax - xmin) or 1; dy = ymax - ymin
    def X(x): return ml + (x - xmin) / dx * pw
    def Y(y): return mt + ph - (y - ymin) / dy * ph
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" '
            f'font-family="Helvetica,Arial,sans-serif" font-size="12">',
            f'<rect width="{W}" height="{H}" fill="white"/>',
            f'<text x="{W/2}" y="24" text-anchor="middle" font-size="16" '
            f'font-weight="bold">{title}</text>']
    # grid + axes ticks
    for k in range(6):
        gx = ml + pw * k / 5; gy = mt + ph * k / 5
        xv = xmin + dx * k / 5; yv = ymax - dy * k / 5
        parts.append(f'<line x1="{gx:.1f}" y1="{mt}" x2="{gx:.1f}" y2="{mt+ph}" '
                     f'stroke="#eee"/>')
        parts.append(f'<line x1="{ml}" y1="{gy:.1f}" x2="{ml+pw}" y2="{gy:.1f}" '
                     f'stroke="#eee"/>')
        parts.append(f'<text x="{gx:.1f}" y="{mt+ph+16}" text-anchor="middle">'
                     f'{xv:.2g}</text>')
        parts.append(f'<text x="{ml-8}" y="{gy+4:.1f}" text-anchor="end">{yv:.2g}</text>')
    parts.append(f'<rect x="{ml}" y="{mt}" width="{pw}" height="{ph}" fill="none" '
                 f'stroke="#333"/>')
    parts.append(f'<text x="{ml+pw/2}" y="{H-12}" text-anchor="middle">{xlabel}</text>')
    parts.append(f'<text x="18" y="{mt+ph/2}" text-anchor="middle" '
                 f'transform="rotate(-90 18 {mt+ph/2})">{ylabel}</text>')
    for label, color, xs, ys in series:
        pts = " ".join(f"{X(x):.1f},{Y(y):.1f}" for x, y in zip(xs, ys))
        parts.append(f'<polyline points="{pts}" fill="none" stroke="{color}" '
                     f'stroke-width="1.8"/>')
    ly = mt + 10
    for i, (label, color, _, _) in enumerate(series):
        yy = ly + i * 20
        parts.append(f'<line x1="{ml+pw+14}" y1="{yy}" x2="{ml+pw+38}" y2="{yy}" '
                     f'stroke="{color}" stroke-width="2.5"/>')
        parts.append(f'<text x="{ml+pw+44}" y="{yy+4}">{label}</text>')
    parts.append("</svg>")
    path.write_text("\n".join(parts))


def make_plots(out_dir: Path):
    db = out_dir / "db1d"
    # Ritter dry overlay
    xs, hn, un, _ = read_csv_profile(db / "db1d_dry.csv")
    if xs:
        xe = [x for x in xs if -10 <= x <= 10]
        he = [ritter_h_u(x, 2.0)[0] for x in xe]
        ue = [ritter_h_u(x, 2.0)[1] for x in xe]
        svg_line_plot(out_dir / "db1d_dry_h.svg",
                      "1D dry-bed dam break (Ritter), t=2, N=500",
                      "x [m]", "h [m]",
                      [("numerical h", "#1f77b4", xs, hn),
                       ("Ritter analytic h", "#d62728", xe, he)])
        svg_line_plot(out_dir / "db1d_dry_u.svg",
                      "1D dry-bed dam break velocity (Ritter), t=2",
                      "x [m]", "u [m/s]",
                      [("numerical u", "#1f77b4", xs, un),
                       ("Ritter analytic u", "#d62728", xe, ue)])
    # Stoker wet overlay
    xs, hn, un, _ = read_csv_profile(db / "db1d_wet.csv")
    if xs:
        he = [stoker_state(x, 2.0)[0] for x in xs]
        ue = [stoker_state(x, 2.0)[1] for x in xs]
        svg_line_plot(out_dir / "db1d_wet_h.svg",
                      "1D wet-bed dam break (Stoker hL=1,hR=0.1), t=2",
                      "x [m]", "h [m]",
                      [("numerical h", "#1f77b4", xs, hn),
                       ("Stoker analytic h", "#d62728", xs, he)])
    # Convergence log-log
    for name, title, ykey in [("conv1d", "1D manufactured wave convergence", "L1hRel"),
                               ("conv2d", "2D manufactured wave convergence", "L1hRel")]:
        f = out_dir / name / f"{name}.csv"
        if f.exists():
            Ns, errs = [], []
            for line in f.read_text().splitlines()[1:]:
                p = line.split(",")
                Ns.append(float(p[0])); errs.append(float(p[2]))
            if Ns:
                ref_x = [min(Ns), max(Ns)]
                ref_y = [errs[0] * (ref_x[0] / n) ** 2 for n in ref_x]
                svg_line_plot(out_dir / f"{name}.svg", title, "N (cells per dir)",
                              "L1 error in h",
                              [("numerical", "#1f77b4", Ns, errs),
                               ("2nd-order reference", "#d62728", ref_x, ref_y)])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--build-dir", default="build")
    ap.add_argument("--out-dir", default="results")
    ap.add_argument("--quick", action="store_true")
    ap.add_argument("--no-build", action="store_true")
    args = ap.parse_args()

    build_dir = (REPO / args.build_dir).resolve()
    out_dir = (REPO / args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    build(build_dir, not args.no_build)
    swe = build_dir / ("swe.exe" if sys.platform == "win32" else "swe")
    if not swe.exists():
        raise SystemExit(f"swe binary not found at {swe}")

    print("\n[verify] CTest unit/regression suite")
    ctest_ok = run_ctest(build_dir)

    print("\n[verify] scenario suite")
    scenarios = ["wb1d", "wb2d", "db1d", "db2d", "conv1d", "conv2d",
                 "terrain2d", "bc1d"]
    results = {}
    for name in scenarios:
        results[name] = run_scenario(swe, name, out_dir, args.quick)

    make_plots(out_dir)
    (out_dir / "summary.json").write_text(json.dumps(
        {"ctest": ctest_ok,
         "scenarios": {k: {kk: vv for kk, vv in v.items() if kk != "scenario"}
                       for k, v in results.items()}}, indent=2))

    print("\n" + "=" * 70)
    print(f"{'scenario':12s} {'status':8s} key metrics")
    print("-" * 70)
    for name, m in results.items():
        key_bits = []
        for k in ("etaErr", "uMax", "massRel", "dry_l1hRel", "wet_l1hRel",
                  "rate_last", "l1_finest", "ok"):
            if k in m and isinstance(m[k], (int, float)):
                key_bits.append(f"{k}={m[k]:.3g}")
        print(f"{name:12s} {'PASS' if m['_passed'] else 'FAIL':8s} "
              + " ".join(key_bits))
    print("=" * 70)
    total_ok = ctest_ok and all(m["_passed"] for m in results.values())
    print(f"CTest: {'PASS' if ctest_ok else 'FAIL'} | "
          f"scenarios: {sum(m['_passed'] for m in results.values())}/{len(results)} passed")
    print(f"Artifacts and plots written to {out_dir}")
    print("VERIFICATION", "PASSED" if total_ok else "FAILED")
    return 0 if total_ok else 1


if __name__ == "__main__":
    sys.exit(main())

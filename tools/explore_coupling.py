#!/usr/bin/env python3
"""Exploration helper (not part of the shipped validation): generate a
two-window + connector scan config, run the C++ solver, and summarise the
spectrum / phase at edge sensors. Usage: python3 tools/explore_coupling.py
"""
import json, subprocess, csv, sys, math, tempfile, os
from pathlib import Path
from collections import defaultdict

ROOT = Path(__file__).resolve().parents[1]
BIN = ROOT / "build" / "membrane-solver"

def build(spec):
    W, H, gap = 0.50, 0.36, 0.06
    x2 = W + gap
    patches = [
        {"id": "W1", "rect": [0, 0, W, H], "tension": spec["Tw"],
         "mass": 0.8, "loss_factor": spec["eta_w"]},
        {"id": "W2", "rect": [x2, 0, x2 + W, H], "tension": spec["Tw"],
         "mass": 0.8, "loss_factor": spec["eta_w"]},
    ]
    for k, yc in enumerate(spec["tab_ys"]):
        ht = spec["tab_h"]
        ov = spec.get("ov", 0.0)  # overlap onto each pane surface
        patches.append({"id": f"T{k+1}",
                        "rect": [W - ov, yc - ht / 2, x2 + ov, yc + ht / 2],
                        "tension": spec["Tt"], "mass": 0.8,
                        "loss_factor": spec["eta_t"]})
    f0, f1, step = spec["fband"]
    freqs = [round(f0 + step * i, 4) for i in range(int(round((f1 - f0) / step)) + 1)]
    probes = [
        {"id": "c1", "x": W / 2, "y": H / 2},
        {"id": "c2", "x": x2 + W / 2, "y": H / 2},
        {"id": "e1", "x": W - 0.03, "y": H / 2},
        {"id": "e2", "x": x2 + 0.03, "y": H / 2},
        {"id": "n1a", "x": W / 2, "y": 0.03},
        {"id": "n1b", "x": W / 2, "y": H - 0.03},
    ]
    cfg = {
        "name": "explore",
        "patches": patches,
        "boundary": {"default": "outer_clamped"},
        "mesh": {"target_size": spec.get("h", 0.006)},
        "sweep": {"frequencies_hz": freqs, "load_cases": [
            {"id": "L1", "loads": [{"kind": "point", "x": W / 2, "y": H / 2,
                                    "amplitude": 1.0, "phase_deg": 0}]},
            {"id": "L2", "loads": [{"kind": "point", "x": x2 + W / 2, "y": H / 2,
                                    "amplitude": 1.0, "phase_deg": 0}]},
        ]},
        "probe_points": probes,
        "pair_readings": [{"id": "edge", "points": [[W - 0.03, H / 2],
                                                     [x2 + 0.03, H / 2]]}],
    }
    return cfg

def analyze(outdir, spec):
    rows = list(csv.DictReader(open(Path(outdir) / "results.csv")))
    d = defaultdict(dict)
    for r in rows:
        d[(r["case_id"], r["probe_id"])][float(r["freq_hz"])] = \
            complex(float(r["re"]), float(r["im"]))
    pair = defaultdict(dict)
    for r in csv.DictReader(open(Path(outdir) / "pair_motion.csv")):
        pair[(r["case_id"], r["pair_id"])][float(r["freq_hz"])] = \
            complex(float(r["d_re"]), float(r["d_im"]))
    for case in ("L1", "L2"):
        # combined spectrum: max over probes
        fs = sorted({f for (c, p), m in d.items() if c == case for f in m})
        comb = [max(abs(d[(case, p)][f]) for p in ("c1", "c2", "e1", "e2")) for f in fs]
        pk = []
        for i in range(1, len(fs) - 1):
            if comb[i] > comb[i - 1] and comb[i] >= comb[i + 1] and comb[i] > max(comb) * 0.1:
                pk.append((fs[i], comb[i]))
        pk.sort(key=lambda t: -t[1])
        print(f"  {case} combined peaks: " +
              ", ".join(f"{f:.2f}Hz@{a:.2e}" for f, a in pk[:5]))
        # edge phase around top two peaks
        for probe in ("e1", "e2"):
            m = d[(case, probe)]
            top = sorted(m, key=lambda f: -abs(m[f]))[:4]
            print(f"    {probe} top freqs: " +
                  ", ".join(f"{f:.2f}:|W|={abs(m[f]):.2e},ph={math.degrees(math.atan2(m[f].imag,m[f].real)):.0f}"
                            for f in sorted(top)))
    # valley check between two strongest combined peaks for L1
    m = d[("L1", "c1")]
    return d

def main():
    variants = [
        dict(Tw=1000, eta_w=0.025, Tt=1400, eta_t=0.05,
             tab_ys=[0.18], tab_h=0.03, ov=0.0, fband=(52, 72, 0.1)),
        dict(Tw=1000, eta_w=0.02, Tt=1500, eta_t=0.04,
             tab_ys=[0.18], tab_h=0.05, ov=0.06, fband=(50, 78, 0.1)),
        dict(Tw=1000, eta_w=0.015, Tt=2000, eta_t=0.03,
             tab_ys=[0.10, 0.26], tab_h=0.04, ov=0.05, fband=(48, 80, 0.1)),
    ]
    which = int(sys.argv[1]) if len(sys.argv) > 1 else -1
    for idx, spec in enumerate(variants):
        if which >= 0 and idx != which: continue
        print(f"=== variant {idx}: {spec}")
        with tempfile.TemporaryDirectory(prefix="explore_") as td:
            cfgp = Path(td) / "cfg.json"; out = Path(td) / "out"
            cfgp.write_text(json.dumps(build(spec)))
            r = subprocess.run([str(BIN), "solve", str(cfgp), "--out", str(out)],
                                capture_output=True, text=True)
            if r.returncode != 0:
                print("RUN FAILED", r.stderr[-2000:]); continue
            analyze(out, spec)

if __name__ == "__main__":
    main()

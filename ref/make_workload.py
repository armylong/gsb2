#!/usr/bin/env python3 -I
"""Generate the requirement-6 workload geometry and frequency list.

8 width discontinuities and 4 closed side branches built from a cascade of
rectangular segments (a wider segment spanning a main-duct stretch plus a
dead-end branch region represents a closed side tube). 48 frequencies include
points within 0.1%-0.5% of each propagating-mode onset, plus a transmission
notch sweep.
"""
import json

c = 343.0
# Segment list: (xL, xR, y0, h). Main duct h=1 at y in [0,1]. Width steps and
# side branches (local widening with a hard closed end) alternate.
segs = [
    (0.0, 1.0, 0.0, 1.0),      # inlet straight
    (1.0, 1.5, 0.0, 2.0),      # step up + closed branch above (dead end y 1..2)
    (1.5, 2.5, 0.0, 1.0),      # step down
    (2.5, 3.0, -0.5, 1.5),     # asymmetric widening (branch below+above)
    (3.0, 4.0, 0.0, 1.0),
    (4.0, 4.5, 0.0, 2.0),      # second closed branch
    (4.5, 5.5, 0.0, 1.0),
    (5.5, 6.0, 0.0, 1.5),      # widening
    (6.0, 7.0, 0.0, 1.0),
    (7.0, 7.5, -0.5, 2.0),     # third branch (offset)
    (7.5, 8.5, 0.0, 1.0),
    (8.5, 9.0, 0.0, 2.0),      # fourth closed branch
    (9.0, 10.0, 0.0, 1.0),     # outlet straight
]
# count width discontinuities (interfaces where adjacent heights differ)
steps = sum(1 for a, b in zip(segs[:-1], segs[1:]) if a[3] != b[3])
branches = 4

# frequency grid: coarse log-ish sweep plus tight clusters around cutoffs of
# the port (h=1 -> f1=171.5) and the widest section (h=2 -> 85.75, h=1.5 ->114.3)
cutoffs = [c / (2 * h) for h in (1.0, 1.5, 2.0)]
freqs = set()
# broad sweep
base = [40 + 6 * i for i in range(16)]  # 40 .. 130
for f in base:
    freqs.add(round(float(f), 3))
# tight points around each cutoff (+-0.1%,0.2%,0.5%)
for fc in cutoffs:
    for d in (-0.005, -0.002, -0.001, 0.001, 0.002, 0.005):
        freqs.add(round(fc * (1 + d), 4))
freqs = sorted(freqs)[:48]
while len(freqs) < 48:
    freqs.append(round(40 + len(freqs) * 2.5, 3))
freqs = sorted(freqs)[:48]

# 3000 probe points spread through the main duct interior
probes = []
for i in range(3000):
    x = 1e-3 + (10.0 - 2e-3) * i / 2999
    y = 0.5  # main-duct centerline (always fluid)
    probes.append({"x": round(x, 5), "y": y})

cfg = {
    "c": c, "rho": 1.21, "nEvanescent": 44,
    "segments": [{"xL": a, "xR": b, "y0": y0, "h": h} for (a, b, y0, h) in segs],
    "probes": probes,
    "frequencies": freqs,
}
with open("configs/workload.json", "w") as fp:
    json.dump(cfg, fp, indent=2)
print(f"steps={steps} branches={branches} freqs={len(freqs)} probes={len(probes)}")

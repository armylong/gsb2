#!/usr/bin/env python3
"""Generate the shipped example configurations for membrane-solver.

Run from the repository root:
    python3 tools/make_examples.py

All files are deterministic (stdlib only). The generated JSON files live in
examples/ and are what scripts/validate.sh and the README commands use.
"""
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EX = ROOT / "examples"


def write(name, obj):
    EX.mkdir(parents=True, exist_ok=True)
    p = EX / name
    p.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n")
    print(f"wrote {p.relative_to(ROOT)}  ({len(json.dumps(obj))} bytes)")


# ---------------------------------------------------------------------------
# 1) Uniform clamped window under uniform pressure: analytic Navier reference.
# ---------------------------------------------------------------------------
def navier_uniform():
    cfg = {
        "schema": "membrane-solver/v1",
        "name": "navier-uniform-window",
        "description": "Uniform clamped 0.6x0.4 m window, uniform pressure; "
                       "compare against the double-sine Navier series in "
                       "tests/validate.py.",
        "patches": [
            {"id": "W", "rect": [0.0, 0.0, 0.6, 0.4],
             "tension": 900.0, "mass": 1.1, "loss_factor": 0.02}
        ],
        "boundary": {"default": "outer_clamped"},
        "mesh": {"target_size": 0.006},
        "sweep": {
            "frequencies_hz": [20.0, 30.0, 38.0, 47.0, 52.0, 66.0],
            "load_cases": [
                {"id": "uniform_pressure", "loads": [
                    {"kind": "rect", "rect": [0.0, 0.0, 0.6, 0.4],
                     "pressure": 100.0, "phase_deg": 0.0}
                ]}
            ]
        },
        "probe_points": [
            {"id": "center", "x": 0.30, "y": 0.20},
            {"id": "q1", "x": 0.15, "y": 0.10},
            {"id": "q2", "x": 0.45, "y": 0.30},
            {"id": "q3", "x": 0.10, "y": 0.28},
            {"id": "q4", "x": 0.52, "y": 0.12}
        ]
    }
    write("navier_uniform.json", cfg)


# ---------------------------------------------------------------------------
# 2) Two windows joined by a wide connector tab: two close response peaks and
#    the valley between them, two independent loading directions. Coordinates
#    lie on a 0.001 m lattice so coarse/fine reference grids align exactly.
# ---------------------------------------------------------------------------
TWO_PEAK_FREQS = [45.0, 52.0, 57.3, 58.6, 59.6, 60.0, 60.8,
                  62.7, 64.0, 66.0, 72.0, 80.0]


def two_peak():
    # v4: short gap + wide soft connector -> two well-separated (~5 Hz)
    # coupled peaks near 57.3 / 62.7 Hz with a valley near 60 Hz.
    W, H, gap = 0.50, 0.36, 0.03
    x2 = W + gap            # 0.53
    xR = x2 + W             # 1.03
    patches = [
        {"id": "W1", "rect": [0.0, 0.0, W, H],
         "tension": 1000.0, "mass": 0.80, "loss_factor": 0.045},
        {"id": "W2", "rect": [x2, 0.0, xR, H],
         "tension": 1000.0, "mass": 0.80, "loss_factor": 0.045},
        # Wide connecting tab bridging the gap and overlapping both panes.
        # Air gaps around it mean those regions transmit no force.
        {"id": "tabC", "rect": [0.34, 0.040, x2 + 0.16, 0.320],
         "tension": 1500.0, "mass": 0.80, "loss_factor": 0.060}
    ]
    # Probes are mirror-symmetric about x = xR/2 = 0.515 and avoid the
    # distributed-load patches at the window centres.
    probes = [
        {"id": "s1", "x": 0.26, "y": 0.19}, {"id": "s2", "x": 0.77, "y": 0.19},
        {"id": "a1", "x": 0.20, "y": 0.12}, {"id": "b1", "x": 0.83, "y": 0.12},
        {"id": "a2", "x": 0.32, "y": 0.25}, {"id": "b2", "x": 0.71, "y": 0.25},
        {"id": "a3", "x": 0.13, "y": 0.27}, {"id": "b3", "x": 0.90, "y": 0.27},
        {"id": "a4", "x": 0.37, "y": 0.10}, {"id": "b4", "x": 0.66, "y": 0.10},
        {"id": "ce1", "x": 0.45, "y": 0.18}, {"id": "ce2", "x": 0.58, "y": 0.18},
        {"id": "ce1u", "x": 0.45, "y": 0.10}, {"id": "ce2u", "x": 0.58, "y": 0.10},
        {"id": "ce1d", "x": 0.45, "y": 0.26}, {"id": "ce2d", "x": 0.58, "y": 0.26},
        {"id": "cz1", "x": 0.012, "y": 0.012}, {"id": "cz2", "x": 1.018, "y": 0.348},
        {"id": "yp", "x": 0.25, "y": 0.08}, {"id": "yn", "x": 0.25, "y": 0.28},
        {"id": "o1", "x": 0.2637, "y": 0.1731}, {"id": "o2", "x": 0.7663, "y": 0.1731},
        {"id": "o3", "x": 0.4583, "y": 0.1819}, {"id": "o4", "x": 0.5717, "y": 0.1819},
    ]
    pairs = [
        {"id": "rel_connector", "points": [[0.45, 0.18], [0.58, 0.18]]},
        {"id": "rel_upper_tab", "points": [[0.45, 0.10], [0.58, 0.10]]},
        {"id": "rel_near_centers", "points": [[0.26, 0.19], [0.77, 0.19]]},
        {"id": "rel_outer_edges", "points": [[0.03, 0.18], [1.00, 0.18]]},
    ]
    cfg = {
        "schema": "membrane-solver/v1",
        "name": "two-window-coupled-doublet",
        "description": "Two symmetric clamped windows coupled by one wide "
                       "connector tab; two close response peaks (~57.3 and "
                       "~62.7 Hz) with a valley near 60 Hz; two mirrored "
                       "load directions. tests/validate.py compares against "
                       "a finer grid reference (<=0.5%) and checks phase "
                       "reversal at edge sensors.",
        "patches": patches,
        "boundary": {"default": "outer_clamped"},
        "mesh": {"target_size": 0.002},
        "sweep": {
            "frequencies_hz": TWO_PEAK_FREQS,
            "load_cases": [
                {"id": "load_left", "loads": [
                    {"kind": "rect", "rect": [0.225, 0.155, 0.275, 0.205],
                     "pressure": 1000.0, "phase_deg": 0.0}]},
                {"id": "load_right", "loads": [
                    {"kind": "rect", "rect": [0.755, 0.155, 0.805, 0.205],
                     "pressure": 1000.0, "phase_deg": 0.0}]},
            ]
        },
        "probe_points": probes,
        "pair_readings": pairs
    }
    write("two_peak.json", cfg)


# ---------------------------------------------------------------------------
# 3) Six connected windows: 60 frequencies x 2 loads x 800 probes batch.
# ---------------------------------------------------------------------------
def six_windows_batch():
    n_win = 6
    W, H, gap = 0.42, 0.34, 0.05
    step = W + gap  # 0.47
    patches = []
    tensions = [950.0, 1050.0, 1150.0, 1000.0, 1100.0, 1000.0]
    masses = [0.75, 0.85, 0.90, 0.80, 0.88, 0.82]
    losses = [0.030, 0.035, 0.040, 0.030, 0.045, 0.035]
    for k in range(n_win):
        xk = k * step
        patches.append({
            "id": f"W{k + 1}", "rect": [xk, 0.0, xk + W, H],
            "tension": tensions[k], "mass": masses[k], "loss_factor": losses[k]
        })
    # Two small connector tabs per neighbouring gap, overlapping the panes.
    for k in range(n_win - 1):
        xk = k * step
        for j, yc in enumerate((0.11, 0.23)):
            ht = 0.07
            ov = 0.04
            patches.append({
                "id": f"tab_g{k + 1}_{'a' if j == 0 else 'b'}",
                "rect": [xk + W - ov, yc - ht / 2, xk + step + ov, yc + ht / 2],
                "tension": 1300.0, "mass": 0.80, "loss_factor": 0.040
            })

    freqs = [round(45.0 + 85.0 * i / 59.0, 6) for i in range(60)]
    phase_left = [round(8.0 * math.sin(2.0 * math.pi * i / 12.0), 4) for i in range(60)]
    phase_right = [round(12.0 * math.cos(2.0 * math.pi * i / 17.0), 4) for i in range(60)]

    probes = []
    for k in range(n_win):
        xk = k * step
        xs = [round(xk + 0.03 + (W - 0.06) * i / 11.0, 6) for i in range(12)]
        ys = [round(0.03 + (H - 0.06) * j / 10.0, 6) for j in range(11)]
        for ii, x in enumerate(xs):
            for jj, y in enumerate(ys):
                probes.append({"id": f"w{k + 1}_x{ii:02d}_y{jj:02d}", "x": x, "y": y})
    assert len(probes) == 792
    # Five connector-centre probes + three dedicated sensors -> exactly 800.
    for k in range(n_win - 1):
        xk = k * step
        probes.append({"id": f"tab_g{k + 1}_mid", "x": round(xk + W + gap / 2, 6), "y": 0.11})
    probes.append({"id": "center_W1", "x": W / 2, "y": H / 2})
    probes.append({"id": "center_W6", "x": 5 * step + W / 2, "y": H / 2})
    probes.append({"id": "corner_near_W1", "x": 0.015, "y": 0.015})
    assert len(probes) == 800, len(probes)

    pairs = []
    for k in range(n_win - 1):
        xk = k * step
        pairs.append({
            "id": f"rel_g{k + 1}",
            "points": [[round(xk + W - 0.02, 6), 0.11],
                       [round(xk + step + 0.02, 6), 0.11]]
        })

    cfg = {
        "schema": "membrane-solver/v1",
        "name": "six-connected-windows-batch",
        "description": "Six connected windows, 60 frequencies, two load cases "
                       "per frequency, 800 probes and 5 inter-window pair "
                       "readings. The validation harness measures peak RSS and "
                       "requires <= 512 MiB.",
        "patches": patches,
        "boundary": {"default": "outer_clamped"},
        "mesh": {"target_size": 0.01},
        "sweep": {
            "frequencies_hz": freqs,
            "load_cases": [
                {"id": "drive_left_W1", "loads": [
                    {"kind": "point", "x": W / 2, "y": H / 2,
                     "amplitude": 1.0, "phase_deg": 0.0}]},
                {"id": "drive_right_W6", "loads": [
                    {"kind": "point", "x": 5 * step + W / 2, "y": H / 2,
                     "amplitude": 1.0, "phase_deg": 0.0}]}
            ],
            "phase_deg_by_frequency": {
                "drive_left_W1": phase_left,
                "drive_right_W6": phase_right
            }
        },
        "probe_points": probes,
        "pair_readings": pairs
    }
    write("six_windows_batch.json", cfg)


# ---------------------------------------------------------------------------
# 4) Deterministic unsolvable (zero-stiffness) case: every frequency must be
#    marked failed while the batch still processes all points and exits 0.
# ---------------------------------------------------------------------------
def resilience_demo():
    cfg = {
        "schema": "membrane-solver/v1",
        "name": "resilience-zero-material",
        "description": "Degenerate zero-tension/zero-mass patch makes the "
                       "complex matrix singular; each frequency is marked "
                       "in summary.json and later frequencies still run.",
        "patches": [
            {"id": "degenerate", "rect": [0.0, 0.0, 0.4, 0.3],
             "tension": 0.0, "mass": 0.0, "loss_factor": 0.0}
        ],
        "boundary": {"default": "outer_clamped"},
        "mesh": {"target_size": 0.05},
        "sweep": {
            "frequencies_hz": [50.0, 100.0, 150.0],
            "load_cases": [
                {"id": "A", "loads": [
                    {"kind": "point", "x": 0.2, "y": 0.15, "amplitude": 1.0}]}
            ]
        },
        "probe_points": [{"id": "c", "x": 0.2, "y": 0.15}]
    }
    write("resilience_demo.json", cfg)


if __name__ == "__main__":
    navier_uniform()
    two_peak()
    six_windows_batch()
    resilience_demo()
    print("examples generated in", EX)

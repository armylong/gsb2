#!/usr/bin/env python3
"""Fuzz the C++ tool against the exact Fraction oracle on many random inputs.

Each case: generate rows, run `energy_review --json`, run oracle.exact_report,
compare slope/slope_err/totals to tight relative tolerance, and check that the
status classes agree.
"""
import json
import math
import os
import random
import subprocess
import sys
import tempfile
from fractions import Fraction as Fr

HERE = os.path.dirname(os.path.abspath(__file__))
BIN = os.environ.get("ENERGY_REVIEW", os.path.join(HERE, "..", "build", "energy_review"))


def oracle(rows):
    A = B = C = D = E = F = G = D0 = Fr(0)
    n_usable = 0
    for t, y, w in rows:
        if y != y:
            continue
        if math.isinf(y):
            continue
        if w != w or w < 0 or math.isinf(w):
            continue
        ft, fy, fw = Fr(t), Fr(y), Fr(w)
        A += fw; B += fw * ft; C += fw * ft * ft
        D += fw * fy; E += fw * ft * fy; F += fw * fy * fy; G += fw * fw
        D0 += fy; n_usable += 1
    out = {"n_usable": n_usable, "total_weighted": float(D),
           "total_unweighted": float(D0)}
    if n_usable == 0 or A == 0:
        return out, None
    Delta = A * C - B * B
    if Delta == 0:
        return out, None
    Num = A * E - B * D
    slope = Num / Delta
    intercept = (D * C - B * E) / Delta
    SSE = F - slope * E - intercept * D
    if SSE < 0:
        SSE = Fr(0)
    neff = float(A * A / G)
    out["slope"] = float(slope)
    if neff <= 2:
        return out, None
    var = SSE / ((Fr(neff) - 2) * (Delta / A))
    out["slope_err"] = math.sqrt(float(var)) if var >= 0 else 0.0
    out["n_eff"] = neff
    return out, slope


def rel(a, b):
    if a == b:
        return 0.0
    d = abs(a - b)
    m = max(abs(a), abs(b))
    return d / m if m else d


def run_case(seed, nrows):
    rnd = random.Random(seed)
    t0 = 1_700_000_000 + rnd.randrange(10_000)
    rows = []
    for i in range(nrows):
        t = t0 + i * rnd.choice([1, 2, 3, 5])
        kind = rnd.random()
        if kind < 0.06:
            y = float("nan")
        elif kind < 0.09:
            y = rnd.choice([float("inf"), float("-inf")])
        else:
            y = rnd.uniform(-50, 50) + 0.01 * i
        w = rnd.choice([0.0, 0.1, 0.5, 1.0, 2.0, 10.0, 1e-6, 1e6])
        rows.append((t, y, w))
    # write to a temp file
    fd, path = tempfile.mkstemp(suffix=".txt")
    with os.fdopen(fd, "w") as f:
        for t, y, w in rows:
            ys = "-" if y != y else repr(y)
            f.write(f"{t} {ys} {w!r}\n")
    try:
        p = subprocess.run([BIN, "--json", path], capture_output=True, text=True)
        if p.returncode != 0:
            return f"seed {seed}: tool failed: {p.stderr[:200]}"
        got = json.loads(p.stdout)
    finally:
        os.unlink(path)

    ref, ref_slope = oracle(rows)
    problems = []
    if got["n_usable"] != ref["n_usable"]:
        problems.append(f"n_usable {got['n_usable']} != {ref['n_usable']}")
    for key in ("total_weighted", "total_unweighted"):
        if key in ref and rel(got[key], ref[key]) > 1e-10:
            problems.append(f"{key} {got[key]} != {ref[key]}")
    if ref_slope is not None:
        if rel(got["slope"], ref["slope"]) > 1e-11:
            problems.append(f"slope {got['slope']} != {ref['slope']} rel={rel(got['slope'],ref['slope']):.2e}")
        if got["status"] != "trend":
            problems.append(f"status {got['status']} but oracle has slope")
        if "slope_err" in ref and rel(got["slope_err"], ref["slope_err"]) > 1e-8:
            problems.append(f"slope_err {got['slope_err']} != {ref['slope_err']}")
    return "; ".join(problems) if problems else None


def main():
    fails = 0
    cases = int(sys.argv[1]) if len(sys.argv) > 1 else 60
    for seed in range(cases):
        nrows = random.Random(seed * 7 + 1).randrange(3, 200)
        err = run_case(seed, nrows)
        if err:
            print("FAIL", err)
            fails += 1
    print(f"{cases - fails}/{cases} fuzz cases passed")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())

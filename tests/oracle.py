#!/usr/bin/env python3
"""Independent exact-arithmetic oracle for the energy-review tool.

Uses fractions.Fraction (arbitrary precision rationals) and shares no code with
the C++ implementation.  Emits rows + a reference report as JSON; the C++ side
is checked against it in tests/oracle_test.py.

Reference model (frequency-weight semantics):
    A = sum w, B = sum w*t, C = sum w*t^2, D = sum w*y, E = sum w*t*y,
    F = sum w*y^2, G = sum w^2
    Delta = A*C - B^2
    slope = (A*E - B*D) / Delta
    SSE   = F - slope*E - intercept*D          with intercept = (D*C - B*E)/Delta
    n_eff = A^2 / G
    var   = SSE / ((n_eff - 2) * (Delta / A))
"""
import json
import sys
from fractions import Fraction as Fr


def exact_report(rows):
    """rows: list of (t:int, y:float, w:float). Returns reference report."""
    # Convert doubles to exact rationals exactly.
    A = B = C = D = E = F = G = Fr(0)
    n_usable = n_missing = n_nonfinite = 0
    D0 = Fr(0)
    for t, y, w in rows:
        if y != y:                       # NaN
            n_missing += 1
            continue
        if y in (float("inf"), float("-inf")):
            n_nonfinite += 1
            continue
        if w != w or w < 0 or w == float("inf"):
            continue
        fr_t, fr_y, fr_w = Fr(t), Fr(y), Fr(w)
        A += fr_w
        B += fr_w * fr_t
        C += fr_w * fr_t * fr_t
        D += fr_w * fr_y
        E += fr_w * fr_t * fr_y
        F += fr_w * fr_y * fr_y
        G += fr_w * fr_w
        D0 += fr_y
        n_usable += 1

    out = {"n_usable": n_usable, "n_missing": n_missing,
           "n_nonfinite": n_nonfinite}
    out["total_weighted"] = float(D)
    out["total_unweighted"] = float(D0)
    out["weight"] = float(A)

    if n_usable == 0 or A == 0:
        out["status"] = "no_usable"
        return out

    Delta = A * C - B * B
    out["delta"] = float(Delta)
    if Delta == 0:
        out["status"] = "coincident"
        return out

    Num = A * E - B * D
    slope = Num / Delta
    out["slope"] = float(slope)
    out["slope_exact"] = f"{slope.numerator}/{slope.denominator}"

    intercept = (D * C - B * E) / Delta
    SSE = F - slope * E - intercept * D
    if SSE < 0:
        SSE = Fr(0)
    out["sse"] = float(SSE)

    n_eff = float(A * A / G)
    out["n_eff"] = n_eff
    if n_eff <= 2:
        out["status"] = "too_few"
        return out

    # var = SSE / ((n_eff-2) * Sdd),  Sdd = Delta/A
    var = SSE / ((Fr(n_eff) - 2) * (Delta / A))
    out["var"] = float(var)
    import math
    out["slope_err"] = math.sqrt(float(var)) if var >= 0 else 0.0
    out["status"] = "trend"
    return out


def main():
    if len(sys.argv) < 2:
        print("usage: oracle_test.py <rows.json> [out.json]", file=sys.stderr)
        return 2
    with open(sys.argv[1]) as f:
        data = json.load(f)
    # data: {"rows": [[t, y_string_or_null, w_string], ...]}
    rows = []
    for t, ys, ws in data["rows"]:
        y = float("nan") if ys is None else float(ys)
        w = 1.0 if ws is None else float(ws)
        rows.append((int(t), y, w))
    ref = exact_report(rows)
    text = json.dumps(ref, indent=2)
    if len(sys.argv) >= 3:
        with open(sys.argv[2], "w") as f:
            f.write(text)
    else:
        print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())

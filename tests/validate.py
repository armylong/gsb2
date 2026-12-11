#!/usr/bin/env python3
"""Independent end-to-end checks for the composite plate solver.

Runs the C++ CLI on the checked-in examples and verifies the six requirements
that can be checked from input/output files.  Only the Python standard library
is used.
"""

from __future__ import annotations

import csv
import json
import math
import os
import resource
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BIN = ROOT / "build" / "plate-solver"
EXAMPLES = ROOT / "examples"


def run(args: list[str], check: bool = True, timeout: int = 600) -> subprocess.CompletedProcess:
    proc = subprocess.run(
        [str(BIN), *args],
        cwd=ROOT,
        text=True,
        capture_output=True,
        timeout=timeout,
    )
    if check and proc.returncode != 0:
        raise AssertionError(
            f"command failed ({proc.returncode}): {' '.join(args)}\n"
            f"stdout:\n{proc.stdout}\nstderr:\n{proc.stderr}"
        )
    return proc


def read_json(path: Path) -> dict:
    with path.open() as f:
        return json.load(f)


def nearly(a: float, b: float, rel: float) -> bool:
    scale = max(abs(a), abs(b), 1.0)
    return abs(a - b) <= rel * scale


def check_navrier(work: Path) -> None:
    out = work / "navier"
    proc = run(["solve", str(EXAMPLES / "navier_ss.json"), "--out", str(out)])
    summary = read_json(out / "summary.json")
    inp = read_json(EXAMPLES / "navier_ss.json")
    mat = next(iter(inp["materials"].values()))
    e = float(mat["E"])
    nu = float(mat.get("nu", mat.get("nu12", 0.3)))
    h = float(mat.get("h", mat.get("thickness", 0.01)))
    d0 = e * h**3 / (12.0 * (1.0 - nu * nu))
    length = float(inp["geometry"]["width"])
    q0 = float(inp["loads"][0]["amplitude"])
    reference = q0 * length**4 / (4.0 * math.pi**4 * d0)
    center = float(summary["deflection"]["center_deflection"])
    error = abs(center - reference) / abs(reference)
    print(f"[navier] center={center:.12g} reference={reference:.12g} error={100*error:.4f}%")
    assert error <= 0.01, f"Navier error {error:.3%} exceeds 1%"
    assert summary["resultant"]["force_relative_error"] < 1e-8
    print("[navier] PASS: <=1% against independent Navier reference")


def check_reciprocity(work: Path) -> None:
    out = work / "reciprocity"
    run(["reciprocity", str(EXAMPLES / "reciprocity.json"), "--out", str(out)])
    rep = read_json(out / "reciprocity.json")
    print(f"[reciprocity] relative difference={rep['relative_difference']:.3e}")
    assert rep["status"] == "pass"
    assert rep["relative_difference"] <= 1e-3
    # The symmetric consistent formulation is expected to be far tighter than
    # the contractual one-per-thousand threshold.
    assert rep["relative_difference"] <= 1e-8
    print("[reciprocity] PASS: swap difference is below 1e-3 (machine precision)")


def boundary_allows(inp: dict, x: float, y: float, component: int) -> bool:
    geo = inp["geometry"]
    ox, oy = geo.get("origin", [0.0, 0.0])
    lx, ly = float(geo["width"]), float(geo["height"])
    tol = 1e-7 * max(1.0, lx, ly)
    edges = []
    if abs(y - oy) <= tol:
        edges.append(("bottom", (x - ox) / lx))
    if abs(y - (oy + ly)) <= tol:
        edges.append(("top", (x - ox) / lx))
    if abs(x - ox) <= tol:
        edges.append(("left", (y - oy) / ly))
    if abs(x - (ox + lx)) <= tol:
        edges.append(("right", (y - oy) / ly))
    for edge, u in edges:
        for seg in inp.get("boundary", []):
            if seg["edge"] != edge:
                continue
            if u < float(seg["u0"]) - 1e-8 or u > float(seg["u1"]) + 1e-8:
                continue
            kind = seg["type"].lower()
            if component == 0 and kind in {"clamped", "simple"}:
                return True
            if component in {1, 2} and kind == "clamped":
                return True
    return False


def independent_mixed_balance(inp: dict, reaction_csv: Path) -> tuple[float, float, float, float]:
    f_ext = mx_ext = my_ext = abs_sum = 0.0
    for load in inp["loads"]:
        if load["type"] == "point":
            q = float(load["force"])
            x, y = float(load["x"]), float(load["y"])
            f_ext += q
            mx_ext += y * q
            my_ext += -x * q
            abs_sum += abs(q)
        elif load["type"] == "uniform":
            r = load["region"]
            x0, x1 = sorted((float(r["x0"]), float(r["x1"])))
            y0, y1 = sorted((float(r["y0"]), float(r["y1"])))
            area = (x1 - x0) * (y1 - y0)
            q = float(load["pressure"])
            qtot = q * area
            xc, yc = 0.5 * (x0 + x1), 0.5 * (y0 + y1)
            f_ext += qtot
            mx_ext += yc * qtot
            my_ext += -xc * qtot
            abs_sum += abs(q) * area
        else:
            raise AssertionError(f"unexpected load type in mixed example: {load['type']}")

    f_react = mx_react = my_react = 0.0
    with reaction_csv.open() as fh:
        for row in csv.DictReader(fh):
            x, y = float(row["x"]), float(row["y"])
            v = float(row["reaction_value"])
            comp_name = row["component"]
            comp = {"w": 0, "theta_x": 1, "theta_y": 2}[comp_name]
            assert boundary_allows(inp, x, y, comp), (
                f"reaction at unsupported/free boundary DOF: {row}"
            )
            if comp == 0:
                f_react += v
                mx_react += y * v
                my_react += -x * v
            elif comp == 1:
                mx_react += v
            else:
                my_react += v
    return (
        f_ext + f_react,
        mx_ext + mx_react,
        my_ext + my_react,
        max(abs_sum, 1.0),
    )


def check_mixed(work: Path) -> None:
    out = work / "mixed"
    proc = run(["solve", str(EXAMPLES / "mixed_seam.json"), "--out", str(out)])
    inp = read_json(EXAMPLES / "mixed_seam.json")
    summary = read_json(out / "summary.json")
    assert summary["status"] == "ok"
    resid_f, resid_mx, resid_my, scale = independent_mixed_balance(
        inp, out / "reactions.csv"
    )
    rel_f = abs(resid_f) / scale
    rel_mx = abs(resid_mx) / 815.0
    rel_my = abs(resid_my) / 1410.0
    print(
        f"[mixed] independent CSV balance: dF={resid_f:.3e} ({rel_f:.3e}), "
        f"dMx={resid_mx:.3e}, dMy={resid_my:.3e}"
    )
    assert rel_f <= 1e-7
    assert rel_mx <= 1e-7 and rel_my <= 1e-7
    assert summary["resultant"]["force_relative_error"] <= 1e-3
    iface = summary["interface"]
    assert iface["passed"] is True
    assert iface["relative_deflection_mismatch"] <= 1e-10
    assert iface["relative_slope_mismatch"] <= 1e-10
    # The supplied complete input has 1550 N and moments 815 / -1410 N m.
    res = summary["resultant"]
    assert nearly(res["external_force_w"], 1550.0, 1e-12)
    assert nearly(res["external_moment_x"], 815.0, 1e-12)
    assert nearly(res["external_moment_y"], -1410.0, 1e-12)
    print("[mixed] PASS: oblique seam continuity, segmented BC, force/moment closure")


def check_free_free(work: Path) -> None:
    out = work / "free_balanced"
    run(["solve", str(EXAMPLES / "free_free_balanced.json"), "--out", str(out)])
    summary = read_json(out / "summary.json")
    assert summary["status"] == "ok"
    assert summary["mesh"]["gauge_constrained_dofs"] == 3
    assert summary["energy"]["strain_energy"] > 0.0
    with (out / "reactions.csv").open() as fh:
        data_rows = sum(1 for _ in csv.reader(fh)) - 1
    assert data_rows == 0, "free edges must not emit support reactions"
    print(f"[free-free] balanced self-equilibrated case energy={summary['energy']['strain_energy']:.6g}")

    unbal_out = work / "free_unbalanced"
    proc = run(
        ["solve", str(EXAMPLES / "free_free_unbalanced.json"), "--out", str(unbal_out)],
        check=False,
    )
    assert proc.returncode == 3, proc.stdout + proc.stderr
    assert "NO_STATIC_SOLUTION" in proc.stderr
    err = read_json(unbal_out / "summary.json")
    assert err["status"] == "no_static_solution"
    print("[free-free] PASS: balanced load solves with gauge; unbalanced load is rejected")


def check_stress(work: Path) -> None:
    out = work / "stress"
    started = resource.getrusage(resource.RUSAGE_CHILDREN)
    run(["solve", str(EXAMPLES / "stress_contrast_500k.json"), "--out", str(out)], timeout=600)
    ended = resource.getrusage(resource.RUSAGE_CHILDREN)
    summary = read_json(out / "summary.json")
    assert summary["status"] == "ok"
    assert summary["deflection"]["rows"] == 500000
    assert summary["resultant"]["force_relative_error"] <= 1e-3
    assert summary["interface"]["passed"] is True
    rss_bytes = float(summary["peak_rss_bytes"])
    # On macOS ru_maxrss is bytes; the C++ reporter converts Linux KiB to bytes.
    assert rss_bytes < 384.0 * 1024.0 * 1024.0, f"peak RSS {rss_bytes/1e6:.1f} MB"

    csv_path = out / summary["outputs"]["deflection_csv"].split("/")[-1]
    with csv_path.open("rb") as fh:
        line_count = sum(1 for _ in fh)
    assert line_count == 500001, line_count

    child_rss_kb = ended.ru_maxrss - started.ru_maxrss
    print(
        f"[stress] rows={summary['deflection']['rows']}, "
        f"force rel err={summary['resultant']['force_relative_error']:.3e}, "
        f"reported peak RSS={rss_bytes/1e6:.1f} MB, CSV lines={line_count}"
    )
    print("[stress] PASS: 1000:1 seam contrast, 500k outputs, balance and 384 MB budget")


def main() -> int:
    if not BIN.exists():
        print(f"missing {BIN}; run scripts/validate.sh or cmake --build build", file=sys.stderr)
        return 2
    work = Path(tempfile.mkdtemp(prefix="plate-validation-"))
    print(f"validation work directory: {work}")
    check_navrier(work)
    check_reciprocity(work)
    check_mixed(work)
    check_free_free(work)
    if "--skip-stress" not in sys.argv:
        check_stress(work)
    print("\nALL VALIDATION CHECKS PASSED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

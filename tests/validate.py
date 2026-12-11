#!/usr/bin/env python3
"""End-to-end validation for probe-calib (C++ local recalibration tool).

Drives the built CLI on generated datasets and checks every numeric /
identifiability / invariance / memory requirement from the task statement:

  req2  three orthogonal planes, >=80% inliers, one-sided far outliers,
        init within 10 mm / 3 deg -> position <= 0.10 mm, rotation <= 0.02 deg
  req3  one / two perpendicular / near-parallel planes -> undetermined
        directions flagged and weak-direction ranges reflect geometry
  req4  1e9 mm origin, m/mm units, axis permutations -> restored poses
        agree within 0.005 mm / 0.002 deg; counts and flags match
  req5  batch repartition + shuffle invariance; 200-run 95% interval
        coverage in [0.90, 0.98] on every determinable direction
  req6  1.5 M readings / >=12 batches / 4 fixtures (3-, 2-, 1-plane)
        peak RSS <= 128 MiB and all results still correct

Stdlib only. Run: python3 tests/validate.py   (builds the binary if needed)
"""
import json
import math
import os
import random
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BIN = ROOT / "build" / "probe_calib"
WORK = ROOT / "tmp" / "validate"
DEG = math.pi / 180.0

FAILURES = []
CHECKS = 0


def check(cond, msg):
    global CHECKS
    CHECKS += 1
    print(("  PASS  " if cond else "  FAIL  ") + msg)
    if not cond:
        FAILURES.append(msg)


def section(title):
    print("\n" + "=" * 70 + "\n" + title + "\n" + "=" * 70)


# ---------------------------------------------------------------- geometry
def mat_mul(A, B):
    return [[sum(A[i][k] * B[k][j] for k in range(3)) for j in range(3)]
            for i in range(3)]


def mat_T(A):
    return [[A[j][i] for j in range(3)] for i in range(3)]


def mat_apply(A, v):
    return [sum(A[i][k] * v[k] for k in range(3)) for i in range(3)]


def mat_flat(A):
    return [A[i][j] for i in range(3) for j in range(3)]


def random_rotation(rng):
    q = [rng.gauss(0.0, 1.0) for _ in range(4)]
    n = math.sqrt(sum(v * v for v in q))
    x, y, z, w = [v / n for v in q]
    return [
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ]


def rotvec_of(R):
    """Rotation vector (radians) of R, left-perturbation convention."""
    tr = R[0][0] + R[1][1] + R[2][2]
    c = max(-1.0, min(1.0, (tr - 1.0) / 2.0))
    th = math.acos(c)
    if th < 1e-12:
        return [0.5 * (R[2][1] - R[1][2]),
                0.5 * (R[0][2] - R[2][0]),
                0.5 * (R[1][0] - R[0][1])]
    if th > math.pi - 1e-6:
        d = [R[0][0] + 1, R[1][1] + 1, R[2][2] + 1]
        if d[0] >= d[1] and d[0] >= d[2]:
            ax = [d[0], R[0][1] + R[1][0], R[0][2] + R[2][0]]
        elif d[1] >= d[2]:
            ax = [R[1][0] + R[0][1], d[1], R[1][2] + R[2][1]]
        else:
            ax = [R[2][0] + R[0][2], R[2][1] + R[1][2], d[2]]
        n = math.sqrt(sum(v * v for v in ax))
        return [v / n * th for v in ax]
    s = math.sin(th)
    return [(R[2][1] - R[1][2]) / (2 * s) * th,
            (R[0][2] - R[2][0]) / (2 * s) * th,
            (R[1][0] - R[0][1]) / (2 * s) * th]


def rot_angle_deg(A, B):
    d = mat_mul(A, mat_T(B))
    tr = d[0][0] + d[1][1] + d[2][2]
    return math.degrees(math.acos(max(-1.0, min(1.0, (tr - 1.0) / 2.0))))


def tangent_basis(n):
    ref = [0.0, 0.0, 1.0] if abs(n[2]) < 0.9 else [1.0, 0.0, 0.0]

    def cross(a, b):
        return [a[1] * b[2] - a[2] * b[1],
                a[2] * b[0] - a[0] * b[2],
                a[0] * b[1] - a[1] * b[0]]

    a = cross(n, ref)
    an = math.sqrt(sum(v * v for v in a))
    a = [v / an for v in a]
    b = cross(n, a)
    return a, b


# ---------------------------------------------------------------- data gen
CUBE_PLANES = [
    {"id": "PX", "name": "X基准面", "point": [-60.0, 0.0, 0.0], "normal": [1, 0, 0]},
    {"id": "PY", "name": "Y基准面", "point": [0.0, 40.0, 0.0], "normal": [0, 1, 0]},
    {"id": "PZ", "name": "Z基准面", "point": [0.0, 0.0, -20.0], "normal": [0, 0, 1]},
]


def gen_case(seed, plane_ids=("PX", "PY", "PZ"), per_plane=300,
             out_frac=0.15, noise_sigma=0.02, bounded_noise=False,
             edge_cluster=False, init_pos_bound=10.0, init_ang_bound_deg=3.0,
             init_factor=(0.6, 1.0), truth_pos_bound=150.0,
             exact_boundary=False, n_out_exact=None):
    """Generate one canonical reading-frame case.

    Returns planes subset, truth/init poses and records (canonical coordinates,
    batch B1) plus per-plane generated inlier counts.
    """
    rng = random.Random(seed)
    planes = [dict(p) for p in CUBE_PLANES if p["id"] in plane_ids]
    Rt = random_rotation(rng)
    tt = [rng.uniform(-truth_pos_bound, truth_pos_bound) for _ in range(3)]

    if exact_boundary:
        et_dir = [rng.uniform(-1, 1) for _ in range(3)]
        n = math.sqrt(sum(v * v for v in et_dir))
        et = [v / n * init_pos_bound for v in et_dir]
        ang = math.radians(init_ang_bound_deg)
    else:
        f = rng.uniform(*init_factor)
        et = [rng.uniform(-1, 1) * init_pos_bound * f for _ in range(3)]
        ang = math.radians(init_ang_bound_deg * rng.uniform(*init_factor))
    ax = [rng.uniform(-1, 1) for _ in range(3)]
    an = math.sqrt(sum(v * v for v in ax))
    ax = [v / an for v in ax]
    w = [v * ang for v in ax]
    # Rodrigues E = exp([w]x)
    th = math.sqrt(sum(v * v for v in w))
    a = [v / th for v in w] if th > 1e-15 else ax
    c, s = math.cos(th), math.sin(th)
    K = [[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]]
    E = [[(1 if i == j else 0) * c + (1 - c) * a[i] * a[j] + s * K[i][j]
          for j in range(3)] for i in range(3)]
    R0 = mat_mul(E, Rt)
    t0 = [tt[i] + et[i] for i in range(3)]

    records = []
    inlier_counts = {}
    for p in planes:
        nvec = p["normal"]
        a, b = tangent_basis(nvec)
        n_out = n_out_exact if n_out_exact is not None else int(round(per_plane * out_frac))
        n_in = per_plane - n_out if n_out_exact is not None else per_plane
        # Build a shuffled flag list when exact counts are requested.
        flags = [True] * n_in + [False] * n_out
        rng.shuffle(flags)
        nin = 0
        for k in range(per_plane):
            is_in = flags[k] if n_out_exact is not None else (rng.random() >= out_frac)
            if is_in:
                nin += 1
            u = rng.uniform(-80.0, 80.0)
            v = rng.uniform(-80.0, 80.0)
            if (not is_in) and edge_cluster:
                u = 80.0 + rng.uniform(-18.0, 4.0)
            q = [p["point"][i] + a[i] * u + b[i] * v for i in range(3)]
            if bounded_noise:
                eps = rng.uniform(-0.045, 0.045)
            else:
                eps = rng.gauss(0.0, noise_sigma)
            q = [q[i] + nvec[i] * eps for i in range(3)]
            if not is_in:
                delta = rng.uniform(2.0, 60.0)  # >= 1 mm off the true face
                q = [q[i] + nvec[i] * delta for i in range(3)]  # same side
            pt = [q[i] - tt[i] for i in range(3)]
            pr = mat_apply(mat_T(Rt), pt)  # Rt^T (q - tt)
            records.append({"fixture": "J1", "batch": "B1", "plane": p["id"],
                            "x": pr[0], "y": pr[1], "z": pr[2]})
        inlier_counts[p["id"]] = nin
    return {"planes": planes, "Rt": Rt, "tt": tt, "R0": R0, "t0": t0,
            "records": records, "inliers": inlier_counts}


# ---------------------------------------------------------------- IO / CLI
def write_job(path, planes, init_t, init_R, directions=None, coords=None,
              reading_files=None, fixtures=None):
    job = {
        "format": "probe-calib-job/1",
        "standard": {"planes": planes},
        "initial_pose": {
            "position": init_t,
            "orientation": {"kind": "matrix", "value": mat_flat(init_R)},
        },
    }
    if directions is not None:
        job["directions"] = directions
    if coords is not None:
        job["coordinates"] = coords
    if reading_files is not None:
        job["reading_files"] = reading_files
    if fixtures is not None:
        job["fixtures"] = fixtures
    path.write_text(json.dumps(job, ensure_ascii=False, indent=2))


def write_jsonl(path, records):
    with open(path, "w") as f:
        for r in records:
            f.write(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n")


def run_cli(job_path, files, out_json, use_time=False, timeout=600):
    cmd = ([ "/usr/bin/time", "-l", str(BIN), "analyze", str(job_path)]
           if use_time else [str(BIN), "analyze", str(job_path)])
    cmd += [str(f) for f in files] + ["--json-out", str(out_json)]
    t0 = time.time()
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    dt = time.time() - t0
    rss = None
    if use_time:
        m = re.search(r"(\d+)\s+maximum resident set size", p.stderr)
        if m:
            rss = int(m.group(1))  # bytes on macOS
    rep = None
    if out_json.exists():
        rep = json.loads(out_json.read_text())
    return p, rep, dt, rss


def find_dir(fx, kind, name):
    for d in fx.get("uncertainty_95", {}).get("directions", []):
        if d["kind"] == kind and d["name"] == name:
            return d
    return None


def pose_errors(rep_fx, case):
    pose = rep_fx["calibrated_pose"]
    t = pose["position_mm"]
    R = [pose["rotation_matrix_rowmajor"][i * 3:(i + 1) * 3] for i in range(3)]
    pe = math.sqrt(sum((t[i] - case["tt"][i]) ** 2 for i in range(3)))
    re_ = rot_angle_deg(R, case["Rt"])
    return pe, re_, t, R


DEFAULT_DIRS = [{"name": "X", "vector": [1, 0, 0]},
                {"name": "Y", "vector": [0, 1, 0]},
                {"name": "Z", "vector": [0, 0, 1]}]


def ensure_binary():
    if not BIN.exists():
        print("building binary ...")
        subprocess.run(["make", "-C", str(ROOT), "-j"], check=True)
    if not BIN.exists():
        raise SystemExit("binary not found; run make first")


# ---------------------------------------------------------------- scenarios
def scenario_req2(base):
    section("req2  三垂直面 + 同侧误点 + 边界初值 (精度门槛)")
    d = WORK / "req2"
    shutil.rmtree(d, ignore_errors=True)
    d.mkdir(parents=True)
    # Dedicated checkable sample: bounded +-0.045 noise, exactly 15% outliers,
    # exact 10 mm / 3 deg initial error, edge-clustered reflections.
    case = gen_case(20260101, per_plane=400, n_out_exact=60,
                    bounded_noise=True, edge_cluster=True,
                    exact_boundary=True)
    write_job(d / "job.json", case["planes"], case["t0"], case["R0"], DEFAULT_DIRS)
    write_jsonl(d / "readings.jsonl", case["records"])
    (d / "truth.json").write_text(json.dumps(
        {"tt": case["tt"], "Rt": case["Rt"], "inliers": case["inliers"]}, indent=2))
    p, rep, dt, _ = run_cli(d / "job.json", [d / "readings.jsonl"], d / "report.json")
    check(p.returncode == 0, f"CLI exit 0 (got {p.returncode}); stderr tail: {p.stderr[-400:]}")
    fx = rep["fixtures"][0]
    check(fx["status"] == "ok" and fx["geometry_rank"] == 6,
          f"status=ok rank=6 (got {fx['status']} rank={fx['geometry_rank']})")
    pe, re_, _, _ = pose_errors(fx, case)
    print(f"  dedicated sample: pos error={pe:.5f} mm (limit 0.10), "
          f"rot error={re_:.5f} deg (limit 0.02), {dt:.2f}s")
    check(pe <= 0.10, f"position error {pe:.4f} <= 0.10 mm")
    check(re_ <= 0.02, f"rotation error {re_:.4f} <= 0.02 deg")
    for pl in fx["planes"]:
        nin = case["inliers"][pl["plane_id"]]
        check(pl["valid_points"] / pl["total_points"] >= 0.80,
              f"{pl['plane_id']} valid fraction {pl['valid_points']/pl['total_points']:.3f} >= 0.80")
        check(pl["valid_points"] >= nin - 2,
              f"{pl['plane_id']} recovered {pl['valid_points']} inliers vs generated {nin}")
        check(pl["deviation_to_datum_mm"]["rms_mm"] <= 0.06,
              f"{pl['plane_id']} RMS deviation {pl['deviation_to_datum_mm']['rms_mm']:.4f} <= 0.06")
    for nm in "XYZ":
        dp = find_dir(fx, "position", nm)
        dr = find_dir(fx, "rotation", nm)
        check(dp and dp["determinable"] and dr and dr["determinable"],
              f"all {nm} directions determinable")
        check(dp and 0 < dp["half_range_mm"] < 0.05,
              f"{nm} position 95% half-width sane ({dp['half_range_mm'] if dp else None})")

    # A handful of extra randomized end-to-end runs.
    worst_pe = worst_re = 0.0
    for k in range(6):
        c2 = gen_case(300 + k, per_plane=260, out_frac=0.12 + 0.08 * (k / 5),
                      edge_cluster=(k % 2 == 0),
                      bounded_noise=(k % 3 == 0))
        dd = d / f"rand{k}"
        dd.mkdir()
        write_job(dd / "job.json", c2["planes"], c2["t0"], c2["R0"], DEFAULT_DIRS)
        write_jsonl(dd / "r.jsonl", c2["records"])
        pp, rr, _, _ = run_cli(dd / "job.json", [dd / "r.jsonl"], dd / "rep.json")
        if pp.returncode != 0 or rr is None:
            check(False, f"random req2 run {k} CLI failed: {pp.stderr[-300:]}")
            continue
        f2 = rr["fixtures"][0]
        epe, ere, _, _ = pose_errors(f2, c2)
        worst_pe = max(worst_pe, epe)
        worst_re = max(worst_re, ere)
        check(epe <= 0.10 and ere <= 0.02 and f2["geometry_rank"] == 6,
              f"random run {k}: pe={epe:.4f}mm re={ere:.4f}deg rank={f2['geometry_rank']}")
    print(f"  6 randomized runs worst: pos={worst_pe:.4f} mm rot={worst_re:.4f} deg")


def scenario_req3(base):
    section("req3  单面 / 两面正交 / 近平行面 的可确定方向与薄弱精度")
    d = WORK / "req3"
    shutil.rmtree(d, ignore_errors=True)
    d.mkdir(parents=True)

    def run_custom(name, planes, seed, per=600, out_frac=0.15):
        rng = random.Random(seed)
        # Identity truth pose so geometry directions line up with axes.
        Rt = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
        tt = [0.0, 0.0, 0.0]
        ang = math.radians(rng.uniform(0.2, 1.0))
        ax = [rng.uniform(-1, 1) for _ in range(3)]
        an = math.sqrt(sum(v * v for v in ax)); ax = [v / an for v in ax]
        w = [v * ang for v in ax]; th = ang
        a = ax
        c, s = math.cos(th), math.sin(th)
        K = [[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]]
        R0 = [[c * (1 if i == j else 0) + (1 - c) * a[i] * a[j] + s * K[i][j]
               for j in range(3)] for i in range(3)]
        t0 = [rng.uniform(-2, 2) for _ in range(3)]
        records = []
        for p in planes:
            nvec = p["normal"]; a1, b1 = tangent_basis(nvec)
            for k in range(per):
                out = rng.random() < out_frac
                u = rng.uniform(-80, 80); v = rng.uniform(-80, 80)
                q = [p["point"][i] + a1[i] * u + b1[i] * v for i in range(3)]
                q = [q[i] + nvec[i] * rng.gauss(0, 0.02) for i in range(3)]
                if out:
                    q = [q[i] + nvec[i] * rng.uniform(2, 60) for i in range(3)]
                records.append({"fixture": "J1", "batch": "B1", "plane": p["id"],
                                "x": q[0], "y": q[1], "z": q[2]})
        dd = d / name; dd.mkdir(parents=True, exist_ok=True)
        case = {"planes": planes, "Rt": Rt, "tt": tt, "R0": R0, "t0": t0,
                "records": records}
        write_job(dd / "job.json", planes, t0, R0, DEFAULT_DIRS)
        write_jsonl(dd / "r.jsonl", records)
        p, rep, _, _ = run_cli(dd / "job.json", [dd / "r.jsonl"], dd / "rep.json")
        assert p.returncode == 0 and rep, p.stderr[-500:]
        return rep["fixtures"][0]

    # one plane: PZ (normal Z)
    one = run_custom("one", [dict(CUBE_PLANES[2])], 41, per=600)
    check(one["geometry_rank"] == 3, f"one plane rank=3 (got {one['geometry_rank']})")
    px, py, pz = (find_dir(one, "position", n) for n in "XYZ")
    rx, ry, rz = (find_dir(one, "rotation", n) for n in "XYZ")
    check(px and not px["determinable"], "one plane: sliding along X undetermined")
    check(py and not py["determinable"], "one plane: sliding along Y undetermined")
    check(pz and pz["determinable"], "one plane: normal displacement Z determined")
    check(rx and rx["determinable"] and ry and ry["determinable"],
          "one plane: tilts about X/Y determined")
    check(rz and not rz["determinable"], "one plane: spin about normal Z undetermined")
    check(len(one["uncertainty_95"]["undetermined_motions"]) >= 2,
          "one plane: undetermined motions listed")

    # two perpendicular: PX (normal X) + PZ (normal Z); intersection = Y
    two = run_custom("two", [dict(CUBE_PLANES[0]), dict(CUBE_PLANES[2])], 42, per=500)
    check(two["geometry_rank"] == 5, f"two planes rank=5 (got {two['geometry_rank']})")
    py = find_dir(two, "position", "Y")
    px = find_dir(two, "position", "X")
    pz = find_dir(two, "position", "Z")
    check(py and not py["determinable"], "two planes: displacement along intersection Y undetermined")
    check(px and px["determinable"] and pz and pz["determinable"],
          "two planes: both normal displacements determined")
    for nm in "XYZ":
        rd = find_dir(two, "rotation", nm)
        check(rd and rd["determinable"], f"two planes: rotation about {nm} determined")
    tagged = any(not d["determinable"] and d["kind"] == "position" and
                 any(t.startswith("intersection:") for t in d.get("tags", []))
                 for d in two["uncertainty_95"]["directions"])
    check(tagged, "two planes: intersection direction carries geometry tag")

    # three near-parallel planes around Z with small tilts
    al = math.radians(4.0); be = math.radians(3.0)
    par_planes = [
        {"id": "Q1", "name": "近平行1", "point": [0, 0, 0], "normal": [0, 0, 1]},
        {"id": "Q2", "name": "近平行2",
         "point": [60 * math.sin(al), 0, 60 * math.cos(al)],
         "normal": [math.sin(al), 0, math.cos(al)]},
        {"id": "Q3", "name": "近平行3",
         "point": [0, 90 * math.sin(be), 90 * math.cos(be)],
         "normal": [0, math.sin(be), math.cos(be)]},
    ]
    par = run_custom("parallel", par_planes, 43, per=700)
    check(par["geometry_rank"] == 6,
          f"near-parallel set still full rank 6 (got {par['geometry_rank']})")
    px = find_dir(par, "position", "X"); py = find_dir(par, "position", "Y")
    pz = find_dir(par, "position", "Z")
    rz = find_dir(par, "rotation", "Z"); rx = find_dir(par, "rotation", "X")
    check(all(d and d["determinable"] for d in (px, py, pz)),
          "near-parallel: all position axes nominally determinable")
    print(f"  parallel half ranges mm: X={px['half_range_mm']:.5f} "
          f"Y={py['half_range_mm']:.5f} Z={pz['half_range_mm']:.6f}")
    print(f"  parallel rot half deg:  Z={rz['half_range_deg']:.6f} "
          f"X={rx['half_range_deg']:.6f}")
    check(px["half_range_mm"] > 8 * pz["half_range_mm"],
          f"weak X range {px['half_range_mm']:.4f} >> strong Z {pz['half_range_mm']:.5f}")
    check(py["half_range_mm"] > 6 * pz["half_range_mm"],
          f"weak Y range {py['half_range_mm']:.4f} >> strong Z")
    check(rz["half_range_deg"] > 3 * rx["half_range_deg"],
          f"weak common-normal rotation {rz['half_range_deg']:.5f} >> tilt X {rx['half_range_deg']:.5f}")


def encode_variant(case, spec):
    """Encode canonical records into a raw coordinate convention.

    spec: dict(unit_scale u (mm per raw unit), A (3x3 list), origin o (mm)).
    Transform used by the tool: m = A (u * r) + o.
    """
    u = spec["unit_scale"]; A = spec["A"]; o = spec["origin"]
    At = mat_T(A)
    out = []
    for r in case["records"]:
        m = [r["x"], r["y"], r["z"]]
        d = [m[i] - o[i] for i in range(3)]
        raw_mm = mat_apply(At, d)          # A^T (m - o)
        rr = [raw_mm[i] / u for i in range(3)]
        out.append({"fixture": "J1", "batch": spec["batch"], "plane": r["plane"],
                    "x": rr[0], "y": rr[1], "z": rr[2]})
    return out


def encode_pose_raw(case, spec):
    """Encode canonical init pose into the raw convention of spec."""
    u = spec["unit_scale"]; A = spec["A"]; o = spec["origin"]
    At = mat_T(A)
    t_raw = [(case["t0"][i] - o[i]) for i in range(3)]
    t_raw = mat_apply(At, t_raw)
    t_raw = [v / u for v in t_raw]
    R_raw = mat_mul(case["R0"], A)       # R_c = R_raw A^T  ->  R_raw = R_c A
    return t_raw, R_raw


def scenario_req4():
    section("req4  十亿毫米原点 / 米与毫米 / 坐标轴置换 的还原一致性")
    d = WORK / "req4"
    shutil.rmtree(d, ignore_errors=True)
    d.mkdir(parents=True)
    case = gen_case(4242, per_plane=300, out_frac=0.15, init_factor=(0.6, 1.0))

    # V0 canonical mm / xyz
    v0 = d / "v0"; v0.mkdir()
    write_job(v0 / "job.json", case["planes"], case["t0"], case["R0"], DEFAULT_DIRS)
    write_jsonl(v0 / "r.jsonl", case["records"])
    p0, rep0, _, _ = run_cli(v0 / "job.json", [v0 / "r.jsonl"], v0 / "rep.json")
    check(p0.returncode == 0 and rep0, "canonical variant runs")
    fx0 = rep0["fixtures"][0]

    variants = [
        ("A_bigorigin_mm", {
            "batch": "BA", "unit_scale": 1.0,
            "A": [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
            "origin": [1.0e9, -2.0e9, 5.0e8], "pose_coord": False}),
        ("B_meters_cyclic", {
            "batch": "BB", "unit_scale": 1000.0,
            "A": [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
            "origin": [1.234e9, -7.89e8, 4.56e8], "pose_coord": True}),
        ("C_signed_perm", {
            "batch": "BC", "unit_scale": 1.0,
            "A": [[-1, 0, 0], [0, 1, 0], [0, 0, -1]],
            "origin": [-3.0e8, 2.0e8, 7.0e8], "pose_coord": False}),
    ]
    for name, spec in variants:
        vd = d / name; vd.mkdir()
        recs = encode_variant(case, spec)
        write_jsonl(vd / "r.jsonl", recs)
        coord_block = {"unit": ("m" if spec["unit_scale"] == 1000.0 else "mm"),
                       "axes": spec["A"], "origin": spec["origin"]}
        coords = {spec["batch"]: coord_block}
        if spec["pose_coord"]:
            t_raw, R_raw = encode_pose_raw(case, spec)
            job = {
                "format": "probe-calib-job/1",
                "standard": {"planes": case["planes"]},
                "initial_pose": {"position": t_raw,
                                 "orientation": {"kind": "matrix",
                                                 "value": mat_flat(R_raw)},
                                 "coordinate": coord_block},
                "directions": DEFAULT_DIRS, "coordinates": coords,
            }
            (vd / "job.json").write_text(json.dumps(job, ensure_ascii=False, indent=2))
        else:
            write_job(vd / "job.json", case["planes"], case["t0"], case["R0"],
                      DEFAULT_DIRS, coords=coords)
        p, rep, _, _ = run_cli(vd / "job.json", [vd / "r.jsonl"], vd / "rep.json")
        check(p.returncode == 0 and rep, f"{name}: CLI runs (rc={p.returncode}) {p.stderr[-200:]}")
        if not rep:
            continue
        fx = rep["fixtures"][0]
        tA = fx["calibrated_pose"]["position_mm"]
        RA = [fx["calibrated_pose"]["rotation_matrix_rowmajor"][i * 3:(i + 1) * 3]
              for i in range(3)]
        tB = fx0["calibrated_pose"]["position_mm"]
        RB = [fx0["calibrated_pose"]["rotation_matrix_rowmajor"][i * 3:(i + 1) * 3]
              for i in range(3)]
        dp = math.sqrt(sum((tA[i] - tB[i]) ** 2 for i in range(3)))
        dr = rot_angle_deg(RA, RB)
        cA = {pl["plane_id"]: pl["valid_points"] for pl in fx["planes"]}
        cB = {pl["plane_id"]: pl["valid_points"] for pl in fx0["planes"]}
        flagsA = sorted((d["kind"], d["name"], d["determinable"])
                        for d in fx["uncertainty_95"]["directions"])
        flagsB = sorted((d["kind"], d["name"], d["determinable"])
                        for d in fx0["uncertainty_95"]["directions"])
        print(f"  {name}: dpos={dp:.3e} mm drot={dr:.3e} deg counts={cA}")
        check(dp <= 0.005, f"{name}: restored position diff {dp:.2e} <= 0.005 mm")
        check(dr <= 0.002, f"{name}: restored rotation diff {dr:.2e} <= 0.002 deg")
        check(cA == cB, f"{name}: valid point counts match canonical ({cA} vs {cB})")
        check(flagsA == flagsB, f"{name}: determinable directions match canonical")


def scenario_req5_order_mc():
    section("req5a  批次拆分 / 到达顺序打乱 的一致性")
    d = WORK / "req5order"
    shutil.rmtree(d, ignore_errors=True)
    d.mkdir(parents=True)
    case = gen_case(555, per_plane=200, out_frac=0.15)
    recs = case["records"]
    # Assign six logical batches round-robin.
    for i, r in enumerate(recs):
        r["batch"] = f"B{i % 6}"
    # Run A: six shard files, one per batch, original order.
    a_dir = d / "A"; a_dir.mkdir()
    filesA = []
    for b in range(6):
        br = [r for r in recs if r["batch"] == f"B{b}"]
        fp = a_dir / f"batch{b}.jsonl"
        write_jsonl(fp, br)
        filesA.append(fp)
    write_job(a_dir / "job.json", case["planes"], case["t0"], case["R0"], DEFAULT_DIRS)
    pA, repA, _, _ = run_cli(a_dir / "job.json", filesA, a_dir / "rep.json")
    check(pA.returncode == 0 and repA, "run A (6 batches) ok")
    fA = repA["fixtures"][0]

    # Run B: pool + shuffle + repartition into 3 new batches.
    rng = random.Random(99)
    pooled = [dict(r) for r in recs]
    rng.shuffle(pooled)
    b_dir = d / "B"; b_dir.mkdir()
    filesB = []
    for k in range(3):
        chunk = pooled[k::3]
        for r in chunk:
            r["batch"] = f"C{k}"
        fp = b_dir / f"newbatch{k}.jsonl"
        write_jsonl(fp, chunk)
        filesB.append(fp)
    write_job(b_dir / "job.json", case["planes"], case["t0"], case["R0"], DEFAULT_DIRS)
    pB, repB, _, _ = run_cli(b_dir / "job.json", filesB, b_dir / "rep.json")
    check(pB.returncode == 0 and repB, "run B (3 repartitioned shuffled batches) ok")
    fB = repB["fixtures"][0]

    # Run C: single fully-shuffled file.
    c_dir = d / "C"; c_dir.mkdir()
    single = [dict(r) for r in recs]
    rng.shuffle(single)
    for r in single:
        r["batch"] = "D0"
    fc = c_dir / "all.jsonl"
    write_jsonl(fc, single)
    write_job(c_dir / "job.json", case["planes"], case["t0"], case["R0"], DEFAULT_DIRS)
    pC, repC, _, _ = run_cli(c_dir / "job.json", [fc], c_dir / "rep.json")
    check(pC.returncode == 0 and repC, "run C (single shuffled file) ok")
    fC = repC["fixtures"][0]

    tA = fA["calibrated_pose"]["position_mm"]
    tB = fB["calibrated_pose"]["position_mm"]
    tC = fC["calibrated_pose"]["position_mm"]
    RA = [fA["calibrated_pose"]["rotation_matrix_rowmajor"][i * 3:(i + 1) * 3] for i in range(3)]
    RB = [fB["calibrated_pose"]["rotation_matrix_rowmajor"][i * 3:(i + 1) * 3] for i in range(3)]
    RC = [fC["calibrated_pose"]["rotation_matrix_rowmajor"][i * 3:(i + 1) * 3] for i in range(3)]
    dpAB = max(math.sqrt(sum((tA[i] - tB[i]) ** 2 for i in range(3))),
               math.sqrt(sum((tA[i] - tC[i]) ** 2 for i in range(3))))
    drAB = max(rot_angle_deg(RA, RB), rot_angle_deg(RA, RC))
    print(f"  max pose drift across A/B/C: dpos={dpAB:.3e} mm drot={drAB:.3e} deg")
    check(dpAB <= 1e-3, f"batch/shuffle position drift {dpAB:.2e} <= 1e-3 mm")
    check(drAB <= 1e-5, f"batch/shuffle rotation drift {drAB:.2e} <= 1e-5 deg")
    cA = {pl["plane_id"]: pl["valid_points"] for pl in fA["planes"]}
    cB = {pl["plane_id"]: pl["valid_points"] for pl in fB["planes"]}
    cC = {pl["plane_id"]: pl["valid_points"] for pl in fC["planes"]}
    check(cA == cB == cC, f"effective point counts identical across partitions: {cA}")
    gA = [(d["kind"], d["name"], d["determinable"]) for d in fA["uncertainty_95"]["directions"]]
    gB = [(d["kind"], d["name"], d["determinable"]) for d in fB["uncertainty_95"]["directions"]]
    gC = [(d["kind"], d["name"], d["determinable"]) for d in fC["uncertainty_95"]["directions"]]
    check(gA == gB == gC, "determinable directions identical across partitions")


def scenario_req5_mc(n_runs=200):
    section(f"req5b  {n_runs} 次已知真值重复标定的 95% 区间覆盖率")
    d = WORK / "mc"
    shutil.rmtree(d, ignore_errors=True)
    d.mkdir(parents=True)
    hitsP = [0, 0, 0]; hitsR = [0, 0, 0]; counted = 0
    t_start = time.time()
    for k in range(n_runs):
        cd = d / f"case_{k:03d}"; cd.mkdir()
        case = gen_case(9000 + k, per_plane=180, out_frac=0.12,
                        init_pos_bound=8.0, init_ang_bound_deg=2.5,
                        init_factor=(0.4, 1.0))
        write_job(cd / "job.json", case["planes"], case["t0"], case["R0"], DEFAULT_DIRS)
        write_jsonl(cd / "r.jsonl", case["records"])
        p, rep, _, _ = run_cli(cd / "job.json", [cd / "r.jsonl"], cd / "rep.json",
                               timeout=120)
        if p.returncode != 0 or rep is None:
            check(False, f"MC run {k} CLI failed: {p.stderr[-200:]}")
            continue
        fx = rep["fixtures"][0]
        if fx["geometry_rank"] != 6:
            check(False, f"MC run {k} rank {fx['geometry_rank']}")
            continue
        counted += 1
        pose = fx["calibrated_pose"]
        t = pose["position_mm"]
        Rhat = [pose["rotation_matrix_rowmajor"][i * 3:(i + 1) * 3] for i in range(3)]
        rverr = rotvec_of(mat_mul(case["Rt"], mat_T(Rhat)))
        for i, nm in enumerate("XYZ"):
            dp = find_dir(fx, "position", nm)
            dr = find_dir(fx, "rotation", nm)
            if abs(case["tt"][i] - t[i]) <= dp["half_range_mm"]:
                hitsP[i] += 1
            if abs(rverr[i] * 180.0 / math.pi) <= dr["half_range_deg"]:
                hitsR[i] += 1
    print(f"  {counted}/{n_runs} runs completed in {time.time()-t_start:.1f}s")
    ok = True
    for i, nm in enumerate("XYZ"):
        cp = hitsP[i] / counted
        cr = hitsR[i] / counted
        print(f"  {nm}: position coverage {cp*100:.1f}% ({hitsP[i]}/{counted})  "
              f"rotation coverage {cr*100:.1f}% ({hitsR[i]}/{counted})")
        if not (0.90 <= cp <= 0.98):
            ok = False; check(False, f"{nm} position coverage {cp:.3f} outside [0.90,0.98]")
        if not (0.90 <= cr <= 0.98):
            ok = False; check(False, f"{nm} rotation coverage {cr:.3f} outside [0.90,0.98]")
    if ok:
        check(True, "all six determinable directions have coverage within [0.90, 0.98]")


def gen_large_fixture(shard_dir, fx, plane_ids, per_plane, n_batches,
                       seed, out_frac=0.15):
    """Stream-write one fixture's records into n_batches JSONL shards."""
    rng = random.Random(seed)
    planes = [dict(p) for p in CUBE_PLANES if p["id"] in plane_ids]
    Rt = random_rotation(rng)
    tt = [rng.uniform(-120, 120) for _ in range(3)]
    ang = math.radians(rng.uniform(0.5, 2.5))
    ax = [rng.uniform(-1, 1) for _ in range(3)]
    an = math.sqrt(sum(v * v for v in ax)); ax = [v / an for v in ax]
    a = ax; th = ang; c, s = math.cos(th), math.sin(th)
    K = [[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]]
    E = [[c * (1 if i == j else 0) + (1 - c) * a[i] * a[j] + s * K[i][j]
          for j in range(3)] for i in range(3)]
    R0 = mat_mul(E, Rt)  # initial guess = true pose + small in-basin perturbation
    t0 = [tt[i] + rng.uniform(-8, 8) for i in range(3)]
    handles = [open(shard_dir / f"{fx}_batch{k}.jsonl", "w") for k in range(n_batches)]
    counters = [0] * n_batches
    total = 0
    for p in planes:
        nvec = p["normal"]; a1, b1 = tangent_basis(nvec)
        for k in range(per_plane):
            out = rng.random() < out_frac
            u = rng.uniform(-80, 80); v = rng.uniform(-80, 80)
            q = [p["point"][i] + a1[i] * u + b1[i] * v for i in range(3)]
            q = [q[i] + nvec[i] * rng.gauss(0, 0.02) for i in range(3)]
            if out:
                q = [q[i] + nvec[i] * rng.uniform(1.5, 40) for i in range(3)]
            pt = [q[i] - tt[i] for i in range(3)]
            pr = mat_apply(mat_T(Rt), pt)
            b = total % n_batches
            bid = f"{fx}-B{b}"
            line = (f'{{"fixture":"{fx}","batch":"{bid}","plane":"{p["id"]}",'
                    f'"x":{pr[0]:.12g},"y":{pr[1]:.12g},"z":{pr[2]:.12g}}}\n')
            handles[b].write(line)
            counters[b] += 1
            total += 1
    for h in handles:
        h.close()
    return {"fx": fx, "planes": planes, "Rt": Rt, "tt": tt, "R0": R0, "t0": t0,
            "n": total, "batches": n_batches}


def scenario_req6_large():
    section("req6  150 万读数 / 12 批 / 4 装夹 的内存与规模")
    d = WORK / "large"
    shutil.rmtree(d, ignore_errors=True)
    d.mkdir(parents=True)
    specs = [
        ("J3a", ("PX", "PY", "PZ"), 180_000, 4, 701),   # 540k, 4 batches
        ("J3b", ("PX", "PY", "PZ"), 120_000, 3, 702),   # 360k, 3 batches
        ("J1", ("PZ",),            300_000, 3, 703),    # 300k one plane
        ("J2", ("PX", "PZ"),       150_000, 2, 704),    # 300k two planes
    ]
    truths = {}
    all_files = []
    total_records = 0
    n_batches_total = 0
    tgen = time.time()
    for fx, pids, per, nb, seed in specs:
        info = gen_large_fixture(d, fx, pids, per, nb, seed)
        truths[fx] = info
        total_records += info["n"]
        n_batches_total += nb
        all_files += sorted(d.glob(f"{fx}_batch*.jsonl"))
    print(f"  generated {total_records:,} records in {n_batches_total} batches "
          f"across {len(specs)} fixtures in {time.time()-tgen:.1f}s")
    check(total_records == 1_500_000, f"exactly 1,500,000 records (got {total_records:,})")
    check(n_batches_total >= 12, f"at least 12 batches (got {n_batches_total})")
    check(len(all_files) == 12, f"12 shard files (got {len(all_files)})")

    fixtures_cfg = {}
    for fx, info in truths.items():
        fixtures_cfg[fx] = {"initial_pose": {
            "position": info["t0"],
            "orientation": {"kind": "matrix", "value": mat_flat(info["R0"])}}}
    write_job(d / "job.json", CUBE_PLANES, [0, 0, 0],
              [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
              directions=DEFAULT_DIRS, fixtures=fixtures_cfg)
    # The global initial pose is a placeholder; every fixture overrides it.
    t0 = time.time()
    p, rep, dt, rss = run_cli(d / "job.json", all_files, d / "report.json",
                             use_time=True, timeout=900)
    wall = time.time() - t0
    print(f"  analyze wall={wall:.1f}s (cli timer {dt:.1f}s); RSS={rss/1024/1024:.1f} MiB"
          if rss else f"  analyze wall={wall:.1f}s; RSS unavailable")
    check(p.returncode == 0 and rep is not None,
          f"large run CLI succeeds (rc={p.returncode}) {p.stderr[-400:]}")
    if not rep:
        return
    check(rss is not None and rss <= 128 * 1024 * 1024,
          f"peak RSS {rss/1024/1024:.1f} MiB <= 128 MiB")
    check(wall < 180, f"large run completes in {wall:.0f}s (< 180s)")
    by_fx = {f["fixture_id"]: f for f in rep["fixtures"]}
    check(set(by_fx) == {"J3a", "J3b", "J1", "J2"},
          f"four fixture results (got {sorted(by_fx)})")
    for fx in ("J3a", "J3b"):
        f = by_fx.get(fx)
        info = truths[fx]
        check(f and f["status"] == "ok" and f["geometry_rank"] == 6,
              f"{fx}: full 6-DOF calibration (status={f['status'] if f else None})")
        if f:
            pe, re_, _, _ = pose_errors(f, info)
            print(f"  {fx}: accepted={f['accepted_readings']:,} "
                  f"pe={pe:.5f}mm re={re_:.5f}deg sigma={f['residual_sigma_mm']:.5f}")
            check(pe <= 0.10 and re_ <= 0.02,
                  f"{fx} accuracy under scale: pe={pe:.4f}<=0.10 re={re_:.4f}<=0.02")
            for pl in f["planes"]:
                check(pl["valid_points"] / pl["total_points"] >= 0.79,
                      f"{fx}/{pl['plane_id']} valid fraction "
                      f"{pl['valid_points']/pl['total_points']:.3f} >= 0.79")
    f1 = by_fx.get("J1")
    check(f1 and f1["geometry_rank"] == 3 and f1["status"] == "partial",
          f"J1 one-plane rank=3 partial (got {f1['geometry_rank'] if f1 else None})")
    if f1:
        px = find_dir(f1, "position", "X"); pz = find_dir(f1, "position", "Z")
        rz = find_dir(f1, "rotation", "Z")
        check(px and not px["determinable"] and pz and pz["determinable"]
              and rz and not rz["determinable"],
              "J1: one-plane undetermined directions still flagged at scale")
        print(f"  J1: total={f1['total_readings']:,} accepted={f1['accepted_readings']:,}")
    f2 = by_fx.get("J2")
    check(f2 and f2["geometry_rank"] == 5 and f2["status"] == "partial",
          f"J2 two-plane rank=5 partial (got {f2['geometry_rank'] if f2 else None})")
    if f2:
        py = find_dir(f2, "position", "Y")
        check(py and not py["determinable"],
              "J2: intersection displacement Y undetermined at scale")
        print(f"  J2: total={f2['total_readings']:,} accepted={f2['accepted_readings']:,}")
    check(not rep.get("parse_warnings"), f"no parse warnings ({len(rep.get('parse_warnings', []))})")


def scenario_example():
    """Regenerate the committed examples/simple sample deterministically and
    check the CLI on it (the quick-start path from README)."""
    section("example  仓库自带 examples/simple 快速样例")
    ex = ROOT / "examples" / "simple"
    ex.mkdir(parents=True, exist_ok=True)
    case = gen_case(7, plane_ids=("PX", "PY", "PZ"), per_plane=80,
                    n_out_exact=12, bounded_noise=False,
                    init_pos_bound=8.0, init_ang_bound_deg=2.5,
                    exact_boundary=False)
    # The shipped example uses its own seed-7 RNG stream; gen_case(7) matches
    # the generator used to create it (controlled 12 outliers/plane).
    # The shipped example job references readings.jsonl relatively so the
    # documented one-command quick start works with no extra arguments.
    write_job(ex / "job.json", case["planes"], case["t0"], case["R0"], DEFAULT_DIRS,
              reading_files=["readings.jsonl"])
    write_jsonl(ex / "readings.jsonl", case["records"])
    (ex / "truth.json").write_text(json.dumps(
        {"tt": case["tt"], "Rt": case["Rt"]}, indent=2))
    p, rep, _, _ = run_cli(ex / "job.json", [], WORK / "example_report.json")
    check(p.returncode == 0 and rep, "example CLI runs")
    fx = rep["fixtures"][0]
    pe, re_, _, _ = pose_errors(fx, case)
    print(f"  example: pe={pe:.5f} mm re={re_:.5f} deg valid={fx['accepted_readings']}/240")
    check(pe <= 0.10 and re_ <= 0.02, f"example accuracy pe={pe:.4f} re={re_:.4f}")
    check(fx["geometry_rank"] == 6, "example full rank")


def main():
    WORK.mkdir(parents=True, exist_ok=True)
    ensure_binary()
    t0 = time.time()
    scenario_example()
    scenario_req2(None)
    scenario_req3(None)
    scenario_req4()
    scenario_req5_order_mc()
    scenario_req5_mc(200)
    scenario_req6_large()
    print("\n" + "#" * 70)
    print(f"validation finished in {time.time()-t0:.1f}s; checks={CHECKS} "
          f"failures={len(FAILURES)}")
    if FAILURES:
        print("FAILED CHECKS:")
        for m in FAILURES:
            print("  - " + m)
        sys.exit(1)
    print("ALL END-TO-END CHECKS PASSED")
    sys.exit(0)


if __name__ == "__main__":
    main()

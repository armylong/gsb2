#!/usr/bin/env python3
"""Independent reference for vaporflow verification.

This is a deliberately separate implementation from the C++ tool:
  * its own case-file parser,
  * its own cell-centered finite-volume assembly in pure Python,
  * a Jacobi-preconditioned conjugate-gradient solver (no sparse library),
  * closed-form analytical references for the two small verification cases.

It has no third-party dependencies (Python 3 standard library only).

CLI:
  python3 reference_solver.py analytic A| B
  python3 reference_solver.py solve <case.case> [--nx N] [--ny M]
                                 [--out pressure_ref.csv] [--tol 1e-13]
"""
import csv
import json
import math
import os
import sys


# ----------------------------------------------------------------- parsing

def _trim(s):
    return s.strip(" \t\r\n")


def _points(s):
    pts = []
    for item in s.split(";"):
        item = _trim(item)
        if not item:
            continue
        x, y = item.split(",")
        pts.append((float(x), float(y)))
    if len(pts) < 3:
        raise ValueError("polygon needs >= 3 points")
    return pts


def parse_case(path):
    c = {
        "path": path, "title": os.path.basename(path),
        "ox": 0.0, "oy": 0.0, "angle_deg": 0.0,
        "Lx": 1.0, "Ly": 1.0, "nx": 40, "ny": 20,
        "thickness": 1.0, "mu": 1.0, "rho": 1.0,
        "bc": {0: ("pressure", 1.0), 1: ("pressure", 0.0),
               2: ("wall", 0.0), 3: ("wall", 0.0)},
        "mats": [{"name": "mat0", "k": 1.0}],
        "default_name": None,
        "regions": [],
    }
    section = "top"
    cur_mat = -1
    cur_reg = None
    with open(path, encoding="utf-8") as f:
        for ln, raw in enumerate(f, 1):
            line = raw.split("#", 1)[0]
            t = _trim(line)
            if not t:
                continue
            if t.startswith("[") and t.endswith("]"):
                hdr = _trim(t[1:-1])
                kind, _, name = hdr.partition(":")
                kind, name = kind.strip(), name.strip()
                section = kind
                cur_mat = -1
                cur_reg = None
                if kind == "material":
                    c["mats"].append({"name": name, "k": 1.0})
                    cur_mat = len(c["mats"]) - 1
                elif kind == "region":
                    cur_reg = {"mat_name": name, "mat": -1, "type": "box",
                               "p": [0.0] * 6, "poly": []}
                    c["regions"].append(cur_reg)
                continue
            if "=" not in t:
                raise ValueError(f"{path}:{ln}: expected key = value: {t}")
            key, val = (x.strip() for x in t.split("=", 1))
            kl = key.lower()

            def set_bc(side_key, val):
                sides = {"xmin": 0, "x0": 0, "left": 0, "west": 0,
                         "xmax": 1, "x1": 1, "right": 1, "east": 1,
                         "ymin": 2, "y0": 2, "bottom": 2, "south": 2,
                         "ymax": 3, "y1": 3, "top": 3, "north": 3}
                s = sides[side_key]
                tok = val.split()
                kind = tok[0].lower()
                if kind in ("wall", "none", "no_flow", "noflow"):
                    c["bc"][s] = ("wall", 0.0)
                elif kind in ("pressure", "p", "dirichlet", "fixed"):
                    c["bc"][s] = ("pressure", float(tok[1]))
                elif kind in ("flux", "neumann", "q"):
                    c["bc"][s] = ("flux", float(tok[1]))
                else:
                    raise ValueError(f"{path}:{ln}: bad BC kind {kind}")

            if section == "material" and cur_mat >= 0:
                if kl in ("permeability", "k"):
                    c["mats"][cur_mat]["k"] = float(val)
                elif kl == "default_material":
                    c["default_name"] = val
                else:
                    raise ValueError(f"{path}:{ln}: unknown material key {key}")
                continue
            if section == "region" and cur_reg is not None:
                if kl == "material":
                    cur_reg["mat_name"] = val
                elif kl == "type":
                    cur_reg["type"] = val.lower()
                elif kl == "x0": cur_reg["p"][0] = float(val)
                elif kl == "y0": cur_reg["p"][1] = float(val)
                elif kl == "x1": cur_reg["p"][2] = float(val)
                elif kl == "y1": cur_reg["p"][3] = float(val)
                elif kl == "a": cur_reg["p"][0] = float(val)
                elif kl == "b": cur_reg["p"][1] = float(val)
                elif kl == "c": cur_reg["p"][2] = float(val)
                elif kl == "cx": cur_reg["p"][0] = float(val)
                elif kl == "cy": cur_reg["p"][1] = float(val)
                elif kl in ("r", "radius"): cur_reg["p"][2] = float(val)
                elif kl == "points": cur_reg["poly"] = _points(val)
                else:
                    raise ValueError(f"{path}:{ln}: unknown region key {key}")
                continue

            if kl == "title":
                c["title"] = val.strip('"')
            elif kl in ("output_dir", "out"):
                c["out_dir"] = val
            elif kl == "origin_x": c["ox"] = float(val)
            elif kl == "origin_y": c["oy"] = float(val)
            elif kl in ("angle_deg", "angle"): c["angle_deg"] = float(val)
            elif kl in ("length_x", "lx"): c["Lx"] = float(val)
            elif kl in ("length_y", "ly"): c["Ly"] = float(val)
            elif kl == "nx": c["nx"] = int(float(val))
            elif kl == "ny": c["ny"] = int(float(val))
            elif kl == "thickness": c["thickness"] = float(val)
            elif kl in ("viscosity", "mu"): c["mu"] = float(val)
            elif kl in ("density", "rho"): c["rho"] = float(val)
            elif kl == "default_material": c["default_name"] = val
            elif kl.startswith("bc_"):
                set_bc(kl[3:], val)
            else:
                print(f"warning: reference parser ignores key {key}", file=sys.stderr)

    names = [m["name"] for m in c["mats"]]
    if c["default_name"]:
        c["default_mat"] = names.index(c["default_name"])
    else:
        c["default_mat"] = 1 if len(c["mats"]) > 1 else 0
    for r in c["regions"]:
        r["mat"] = names.index(r["mat_name"])
    return c


def region_contains(r, x, y):
    t = r["type"]
    p = r["p"]
    if t == "box":
        return min(p[0], p[2]) <= x <= max(p[0], p[2]) and \
               min(p[1], p[3]) <= y <= max(p[1], p[3])
    if t == "halfplane":
        return p[0] * x + p[1] * y + p[2] >= 0.0
    if t == "circle":
        return (x - p[0]) ** 2 + (y - p[1]) ** 2 <= p[2] ** 2
    if t == "polygon":
        inside = False
        poly = r["poly"]
        j = len(poly) - 1
        for i in range(len(poly)):
            ax, ay = poly[j]
            bx, by = poly[i]
            if (ay > y) != (by > y):
                xint = ax + (bx - ax) * (y - ay) / (by - ay)
                if x < xint:
                    inside = not inside
            j = i
        return inside
    raise ValueError(f"unknown region type {t}")


def assign_materials(c, xs, ys):
    out = []
    for x, y in zip(xs, ys):
        m = c["default_mat"]
        for r in c["regions"]:
            if region_contains(r, x, y):
                m = r["mat"]
                break
        out.append(m)
    return out


# ------------------------------------------------------- independent FV solve

def solve_fv(c, nx=None, ny=None, tol=1e-13, maxiter=200000):
    nx = nx or c["nx"]
    ny = ny or c["ny"]
    n = nx * ny
    dx = c["Lx"] / nx
    dy = c["Ly"] / ny
    th = c["thickness"]
    a = math.radians(c["angle_deg"])
    eu = (math.cos(a), math.sin(a))
    ev = (-math.sin(a), math.cos(a))
    ox, oy = c["ox"], c["oy"]

    def center(i, j):
        lx = (i + 0.5) * dx
        ly = (j + 0.5) * dy
        return (ox + eu[0] * lx + ev[0] * ly,
                oy + eu[1] * lx + ev[1] * ly)

    xs = [center(i, j)[0] for j in range(ny) for i in range(nx)]
    ys = [center(i, j)[1] for j in range(ny) for i in range(nx)]
    mats = assign_materials(c, xs, ys)
    lam = [c["mats"][m]["k"] / c["mu"] for m in mats]

    diag = [0.0] * n
    off = [[] for _ in range(n)]   # (col, -T)
    rhs = [0.0] * n
    faces = []

    def cid(i, j):
        return j * nx + i

    def add_interior(c1, c2, area, d1, d2):
        T = area / (d1 / lam[c1] + d2 / lam[c2])
        diag[c1] += T
        diag[c2] += T
        off[c1].append((c2, -T))
        off[c2].append((c1, -T))
        faces.append(("int", c1, c2, T))

    def add_boundary(cell, side, area, d1):
        kind, val = c["bc"][side]
        if kind == "pressure":
            T = area / (d1 / lam[cell])
            diag[cell] += T
            rhs[cell] += T * val
            faces.append(("bnd_p", cell, side, T, val))
        elif kind == "flux":
            rhs[cell] -= val * area
            faces.append(("bnd_f", cell, side, val * area))
        else:
            faces.append(("bnd_w", cell, side, 0.0))

    # interior x faces
    for j in range(ny):
        for i in range(nx - 1):
            add_interior(cid(i, j), cid(i + 1, j), dy * th, dx / 2, dx / 2)
    # interior y faces
    for j in range(ny - 1):
        for i in range(nx):
            add_interior(cid(i, j), cid(i, j + 1), dx * th, dy / 2, dy / 2)
    # boundaries
    for j in range(ny):
        add_boundary(cid(0, j), 0, dy * th, dx / 2)
        add_boundary(cid(nx - 1, j), 1, dy * th, dx / 2)
    for i in range(nx):
        add_boundary(cid(i, 0), 2, dx * th, dy / 2)
        add_boundary(cid(i, ny - 1), 3, dx * th, dy / 2)

    # Jacobi-preconditioned CG
    def matvec(v):
        return [diag[i] * v[i] + sum(t * v[j] for j, t in off[i]) for i in range(n)]

    x = [0.0] * n
    r = rhs[:]
    bnorm = math.sqrt(sum(v * v for v in rhs)) or 1.0
    z = [r[i] / diag[i] for i in range(n)]
    p = z[:]
    rz = sum(r[i] * z[i] for i in range(n))
    it = 0
    converged = False
    res_norm = 0.0
    for it in range(1, maxiter + 1):
        Ap = matvec(p)
        pAp = sum(p[i] * Ap[i] for i in range(n))
        if abs(pAp) < 1e-300:
            break
        alpha = rz / pAp
        for i in range(n):
            x[i] += alpha * p[i]
            r[i] -= alpha * Ap[i]
        res_norm = math.sqrt(sum(v * v for v in r))
        if res_norm <= tol * bnorm:
            converged = True
            break
        z = [r[i] / diag[i] for i in range(n)]
        rz_new = sum(r[i] * z[i] for i in range(n))
        beta = rz_new / rz
        p = [z[i] + beta * p[i] for i in range(n)]
        rz = rz_new

    # face flows + totals
    q_in = q_out = boundary_sum = 0.0
    side_q = [0.0] * 4
    for f in faces:
        if f[0] == "int":
            _, c1, c2, T = f
            q = T * (x[c1] - x[c2])
            # orientation bookkeeping not needed for totals
        elif f[0] == "bnd_p":
            _, cell, side, T, pD = f
            q = T * (x[cell] - pD)  # outward
            side_q[side] += q
            boundary_sum += q
            if q < 0: q_in += -q
            else: q_out += q
        elif f[0] == "bnd_f":
            _, cell, side, qb = f
            q = qb
            side_q[side] += q
            boundary_sum += q
            if q < 0: q_in += -q
            else: q_out += q
    pmin, pmax = min(x), max(x)
    return {
        "p": x, "xs": xs, "ys": ys, "mats": mats, "nx": nx, "ny": ny,
        "Q_in": q_in, "Q_out": q_out, "boundary_sum": boundary_sum,
        "imb_rel": abs(q_in - q_out) / q_in if q_in else 0.0,
        "pmin": pmin, "pmax": pmax, "cg_iter": it, "cg_converged": converged,
        "cg_res_rel": res_norm / bnorm, "side_q": side_q,
    }


def write_pressure_csv(res, path):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["cell_id", "i", "j", "x_lab_m", "y_lab_m",
                    "material_id", "pressure_Pa"])
        for idx, p in enumerate(res["p"]):
            i = idx % res["nx"]
            j = idx // res["nx"]
            w.writerow([idx, i, j, repr(res["xs"][idx]), repr(res["ys"][idx]),
                        res["mats"][idx], repr(p)])


# ------------------------------------------------------- analytical references

def analytic_reference(which):
    if which == "A":
        # cases/ref_constant.case : Lx=2, Ly=1, k=1, mu=1, pin=1, pout=0
        return {"case": "ref_constant", "Q_out": 0.5,
                "p_at_x": lambda x: 1.0 - x / 2.0}
    if which == "B":
        # cases/ref_layers_series.case : interface x=1, k_left=100, k_right=1
        q = 1.0 / (1.0 / 100.0 + 1.0 / 1.0)   # 100/101
        p_if = 1.0 - q * (1.0 / 100.0)
        def p_at_x(x):
            if x <= 1.0:
                return 1.0 - q * x / 100.0
            return p_if - q * (x - 1.0) / 1.0
        return {"case": "ref_layers_series", "Q_out": q,
                "p_interface": p_if, "p_at_x": p_at_x}
    raise ValueError(f"unknown analytic reference {which!r} (A or B)")


def main(argv):
    if len(argv) >= 2 and argv[1] == "analytic":
        ref = analytic_reference(argv[2])
        out = {k: v for k, v in ref.items() if k != "p_at_x"}
        print(json.dumps(out, indent=2))
        return 0
    if len(argv) >= 2 and argv[1] == "solve":
        path = argv[2]
        nx = ny = None
        out_csv = None
        tol = 1e-13
        rest = argv[3:]
        k = 0
        while k < len(rest):
            if rest[k] == "--nx": nx = int(rest[k + 1]); k += 2
            elif rest[k] == "--ny": ny = int(rest[k + 1]); k += 2
            elif rest[k] == "--out": out_csv = rest[k + 1]; k += 2
            elif rest[k] == "--tol": tol = float(rest[k + 1]); k += 2
            else:
                print(f"unknown arg {rest[k]}", file=sys.stderr); return 2
        c = parse_case(path)
        res = solve_fv(c, nx=nx, ny=ny, tol=tol)
        if out_csv:
            os.makedirs(os.path.dirname(out_csv) or ".", exist_ok=True)
            write_pressure_csv(res, out_csv)
        summary = {k: v for k, v in res.items()
                   if k not in ("p", "xs", "ys", "mats")}
        print(json.dumps(summary, indent=2))
        return 0 if res["cg_converged"] else 1
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))

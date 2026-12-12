#!/usr/bin/env python3
"""Generate a synthetic specimen record for the C++ identification tool.

Independent reference implementation (numpy only): plane-stress Q4 FEM on a
conforming tensor grid.  It writes a single JSON document consumed by
`specimen_fit`:

  * geometry, thickness, per-zone Poisson ratios,
  * the load cases (clamp edge, loaded edge, force, direction),
  * displacement readings with stated uncertainties, flagged either
    "estimate" (the estimator may use them) or "accept" (held out; the
    checker scores against them),
  * the ground-truth moduli used to generate the record.

Run it with `python3 -I` so nothing in the working directory is imported.
"""
import argparse
import json
import math

import numpy as np


# --------------------------------------------------------------------------- #
# mesh and element
# --------------------------------------------------------------------------- #
def refine(vals, target):
    vals = sorted(set(round(float(v), 12) for v in vals))
    out = [vals[0]]
    for a, b in zip(vals, vals[1:]):
        if b - a <= 1e-12:
            continue
        n = max(1, int(math.ceil((b - a) / target - 1e-9)))
        out += list(np.linspace(a, b, n + 1))[1:]
    return np.array(out)


def build_mesh(outline, hole, patches, target):
    xmin, xmax, ymin, ymax = outline
    xs = [xmin, xmax, hole[0], hole[1]]
    ys = [ymin, ymax, hole[2], hole[3]]
    for p in patches:
        xs += [p[0], p[1]]
        ys += [p[2], p[3]]
    xg = refine([v for v in xs if xmin - 1e-9 <= v <= xmax + 1e-9], target)
    yg = refine([v for v in ys if ymin - 1e-9 <= v <= ymax + 1e-9], target)
    nx, ny = len(xg) - 1, len(yg) - 1
    ok = np.ones((nx, ny), bool)
    zone = np.zeros((nx, ny), int)
    for i in range(nx):
        xc = 0.5 * (xg[i] + xg[i + 1])
        for j in range(ny):
            yc = 0.5 * (yg[j] + yg[j + 1])
            if hole[0] < xc < hole[1] and hole[2] < yc < hole[3]:
                ok[i, j] = False
                continue
            for k, p in enumerate(patches):
                if p[0] < xc < p[1] and p[2] < yc < p[3]:
                    zone[i, j] = k + 1
    # Node numbering must follow the element enumeration so that every element
    # is non-degenerate: pull in nodes only as live cells are visited.
    nmap = -np.ones((nx + 1, ny + 1), int)
    coords = []
    elems, zones = [], []
    for i in range(nx):
        for j in range(ny):
            if not ok[i, j]:
                continue
            corners = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)]
            for c in corners:
                if nmap[c] < 0:
                    nmap[c] = len(coords)
                    coords.append((xg[c[0]], yg[c[1]]))
            elems.append([nmap[c] for c in corners])
            zones.append(zone[i, j])
    return dict(coords=np.array(coords, float), elems=np.array(elems, int),
                zones=np.array(zones, int), xg=xg, yg=yg)


def ke_unit(xy, nu):
    Ke = np.zeros((8, 8))
    g = 0.5 / math.sqrt(3.0)
    for a in (-g, g):
        for b in (-g, g):
            dN = np.array([[-(1 - b), (1 - b), (1 + b), -(1 + b)],
                           [-(1 - a), -(1 + a), (1 + a), (1 - a)]]) / 4.0
            J = dN @ xy
            dNxy = np.linalg.solve(J, dN)
            B = np.zeros((3, 8))
            B[0, 0::2] = dNxy[0]
            B[1, 1::2] = dNxy[1]
            B[2, 0::2] = dNxy[1]
            B[2, 1::2] = dNxy[0]
            D = 1.0 / (1 - nu * nu) * np.array(
                [[1, nu, 0], [nu, 1, 0], [0, 0, (1 - nu) / 2]])
            Ke += B.T @ D @ B * np.linalg.det(J)
    return Ke


def assemble_zones(mesh, nus, thickness):
    """Assemble the three unit-modulus stiffnesses as coordinate lists.

    Returns a dict with, for every zone, the row indices, column indices and
    values of its (symmetric) entries.  This keeps memory linear in the number
    of elements: the fine reference meshes are far too large for dense
    (2N)^2 storage.
    """
    nn = len(mesh["coords"])
    out = [dict(r=[], c=[], v=[]) for _ in range(3)]
    for q, z in zip(mesh["elems"], mesh["zones"]):
        Ke = ke_unit(mesh["coords"][q], nus[z]) * thickness
        dofs = np.empty(8, int)
        dofs[0::2] = 2 * q
        dofs[1::2] = 2 * q + 1
        rr = np.repeat(dofs, 8)
        cc = np.tile(dofs, 8)
        out[z]["r"].append(rr)
        out[z]["c"].append(cc)
        out[z]["v"].append(Ke.ravel())
    for z in range(3):
        out[z]["r"] = np.concatenate(out[z]["r"]) if out[z]["r"] else np.array([], int)
        out[z]["c"] = np.concatenate(out[z]["c"]) if out[z]["c"] else np.array([], int)
        out[z]["v"] = np.concatenate(out[z]["v"]) if out[z]["v"] else np.array([], float)
    return out


def zones_to_dense(zones):
    """Dense matrices from the coordinate-list zone assembly (small meshes)."""
    nn = int(max([z["r"].max() for z in zones if z["r"].size] + [-1])) + 1
    mats = []
    for z in zones:
        A = np.zeros((nn, nn))
        if z["r"].size:
            np.add.at(A, (z["r"], z["c"]), z["v"])
        mats.append(A)
    return mats


def stiffness_entries(zones, E):
    """Combine the three zone assemblies into one COO stiffness at moduli E."""
    r = np.concatenate([zones[i]["r"] for i in range(3)])
    c = np.concatenate([zones[i]["c"] for i in range(3)])
    v = np.concatenate([zones[i]["v"] * E[i] for i in range(3)])
    return r, c, v


def matvec_entries(r, c, v, x):
    y = np.zeros_like(x)
    np.add.at(y, r, v * x[c])
    return y


# --------------------------------------------------------------------------- #
# boundary conditions and post-processing
# --------------------------------------------------------------------------- #
def edge_nodes(mesh, edge):
    c = mesh["coords"]
    xmin, ymin = c.min(0)
    xmax, ymax = c.max(0)
    tol = 1e-7
    if edge == "left":
        ids = np.where(np.abs(c[:, 0] - xmin) < tol)[0]
        key = c[ids, 1]
    elif edge == "right":
        ids = np.where(np.abs(c[:, 0] - xmax) < tol)[0]
        key = c[ids, 1]
    elif edge == "bottom":
        ids = np.where(np.abs(c[:, 1] - ymin) < tol)[0]
        key = c[ids, 0]
    elif edge == "top":
        ids = np.where(np.abs(c[:, 1] - ymax) < tol)[0]
        key = c[ids, 0]
    else:
        raise ValueError("unknown edge %r" % edge)
    order = np.argsort(key)
    return ids[order], key[order]


def build_load(mesh, edge, direction, total):
    ids, key = edge_nodes(mesh, edge)
    w = np.zeros(len(ids))
    for i in range(len(ids) - 1):
        L = key[i + 1] - key[i]
        w[i] += L / 2
        w[i + 1] += L / 2
    w /= w.sum()
    d = np.asarray(direction, float)
    d /= np.hypot(d[0], d[1])
    F = np.zeros((len(mesh["coords"]), 2))
    F[ids, 0] = total * w * d[0]
    F[ids, 1] = total * w * d[1]
    return F


def build_clamp(mesh, edge):
    ids, _ = edge_nodes(mesh, edge)
    return np.r_[2 * ids, 2 * ids + 1]


def solve(entries, F, fixed, n):
    """Solve K u = F (K given as COO entries) with clamped dofs.

    Uses a banded Cholesky in the row-major ordering of the tensor mesh, so
    memory stays linear in the node count.
    """
    r, c, v = entries
    is_fixed = np.zeros(n, bool)
    is_fixed[fixed] = True
    free = np.where(~is_fixed)[0]
    nf = free.size
    pos = -np.ones(n, np.int64)
    pos[free] = np.arange(nf)
    bw = int((r - c).max()) if r.size else 0
    width = 0
    rows_keep, cols_keep, vals = [], [], []
    keep = ~is_fixed[r] & ~is_fixed[c] & (r >= c)
    rr = pos[r[keep]]
    cc = pos[c[keep]]
    vv = v[keep]
    width = int((rr - cc).max()) if rr.size else 0
    B = np.zeros((nf, width + 1))
    np.add.at(B, (rr, rr - cc), vv)
    # Cholesky.
    b = width
    L = np.zeros_like(B)
    for i in range(nf):
        j0 = max(0, i - b)
        for j in range(j0, i):
            lo = max(j0, j - b)
            s = B[i, i - j]
            if j > lo:
                mm = np.arange(lo, j)
                s -= np.dot(L[i, i - mm], L[j, j - mm])
            L[i, i - j] = s / L[j, 0]
        kk = i - j0
        d = B[i, 0] - (np.dot(L[i, 1:kk + 1], L[i, 1:kk + 1]) if kk else 0.0)
        if d <= 0:
            raise np.linalg.LinAlgError("stiffness is not positive definite")
        L[i, 0] = np.sqrt(d)
    rhs = F.ravel()[free]
    x = rhs.copy()
    for i in range(nf):
        kk = min(b, i)
        if kk:
            x[i] -= np.dot(L[i, 1:kk + 1], x[i - kk:i][::-1])
        x[i] /= L[i, 0]
    for i in range(nf - 1, -1, -1):
        j1 = min(nf, i + b + 1)
        if j1 > i + 1:
            jj = np.arange(i + 1, j1)
            x[i] -= np.dot(L[jj, jj - i], x[jj])
        x[i] /= L[i, 0]
    u = np.zeros(n)
    u[free] = x
    # Reaction at the clamped dofs (K u - F there, u = 0 on those dofs).
    Ku = matvec_entries(r, c, v, u)
    R = (Ku - F.ravel()).reshape(-1, 2)
    return u.reshape(-1, 2), R


def make_interpolator(mesh):
    xg, yg = mesh["xg"], mesh["yg"]
    corner = {}
    for e, q in enumerate(mesh["elems"]):
        xy = mesh["coords"][q]
        corner[(round(xy[0, 0], 9), round(xy[0, 1], 9))] = e

    def interp(u, px, py):
        i = min(len(xg) - 2, max(0, int(np.searchsorted(xg, float(px), "right") - 1)))
        j = min(len(yg) - 2, max(0, int(np.searchsorted(yg, float(py), "right") - 1)))
        e = corner.get((round(xg[i], 9), round(yg[j], 9)))
        if e is None:
            raise ValueError("point (%g,%g) is not inside a meshed cell" % (px, py))
        xi = (px - xg[i]) / (xg[i + 1] - xg[i]) * 2 - 1
        eta = (py - yg[j]) / (yg[j + 1] - yg[j]) * 2 - 1
        N = np.array([0.25 * (1 - xi) * (1 - eta), 0.25 * (1 + xi) * (1 - eta),
                      0.25 * (1 + xi) * (1 + eta), 0.25 * (1 - xi) * (1 + eta)])
        return N @ u[mesh["elems"][e]]

    return interp


# --------------------------------------------------------------------------- #
# synthetic specimen definition
# --------------------------------------------------------------------------- #
OUTLINE = (0.0, 160.0, 0.0, 100.0)
HOLE = (70.0, 90.0, 40.0, 60.0)
# Two vertical strips either side of the hole, spanning only the mid height.
# Pulling in x runs them one after the other along the load path: the outer
# ring senses essentially their combined compliance, so an x pull on its own
# cannot separate the two stiffnesses (their difference is a near-null
# direction).  Pulling in y runs the same strips in parallel, and the ring
# separates them cleanly.  Both directions together pin every modulus to well
# under 2%.
PATCHES = [(44.0, 64.0, 4.0, 96.0), (96.0, 116.0, 4.0, 96.0)]
NU = (0.33, 0.30, 0.36)
THICKNESS = 2.0
TRUE_E = dict(base=1200.0, patch_a=50.0, patch_b=2000.0)

GAUGES = []
for gy in (8.0, 16.0, 24.0, 32.0, 40.0, 48.0, 56.0, 64.0, 72.0, 80.0, 88.0, 94.0):
    GAUGES.append((2.5, gy))
    GAUGES.append((157.5, gy))
for gx in (12.0, 30.0, 50.0, 70.0, 90.0, 110.0, 130.0, 150.0):
    GAUGES.append((gx, 2.5))
    GAUGES.append((gx, 97.5))


def _dedupe_inside(points):
    seen, out = set(), []
    for p in points:
        key = (round(p[0], 9), round(p[1], 9))
        if key in seen:
            continue
        seen.add(key)
        if HOLE[0] < p[0] < HOLE[1] and HOLE[2] < p[1] < HOLE[3]:
            continue
        out.append((float(p[0]), float(p[1])))
    return out


GAUGES = _dedupe_inside(GAUGES)

# Held-out points: a ring around the hole edge plus bands just outside the
# patch boundaries.  These never enter the estimate.
ACCEPT = []
# Around the hole edge.
for ax in (66.0, 67.5, 68.5):
    for ay in (34.0, 40.0, 46.0, 52.0, 58.0, 64.0):
        ACCEPT.append((ax, ay))
for ax in (91.5, 92.5, 94.0):
    for ay in (34.0, 40.0, 46.0, 52.0, 58.0, 64.0):
        ACCEPT.append((ax, ay))
for ay in (36.0, 37.5, 38.5, 61.5, 62.5, 64.0):
    for ax in (74.0, 78.0, 82.0, 86.0):
        ACCEPT.append((ax, ay))
# Just outside each patch boundary (strips at x=44..64 and x=96..116,
# spanning y=4..96).
for ax in (42.5, 43.0, 43.5, 64.5, 65.0, 65.5, 94.5, 95.0, 95.5,
           116.5, 117.0, 117.5):
    for ay in (16.0, 26.0, 36.0, 44.0, 50.0, 56.0, 64.0, 74.0, 84.0):
        ACCEPT.append((ax, ay))
for ay in (2.5, 3.0, 3.5, 96.5, 97.0, 97.5):
    for ax in (46.0, 54.0, 62.0, 98.0, 106.0, 114.0):
        ACCEPT.append((ax, ay))
ACCEPT = _dedupe_inside(ACCEPT)

CASES = [
    dict(id="x_hi", clamp="left", load="right", force=1000.0,
         direction=[1, 0], component="ux"),
    dict(id="y_hi", clamp="bottom", load="top", force=1000.0,
         direction=[0, 1], component="uy"),
    dict(id="x_mid", clamp="left", load="right", force=650.0,
         direction=[1, 0], component="ux"),
    dict(id="y_lo", clamp="bottom", load="top", force=420.0,
         direction=[0, 1], component="uy"),
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--target", type=float, default=1.25,
                    help="mesh refinement length used to generate the data")
    ap.add_argument("--estimator-target", type=float, default=2.5,
                    help="mesh refinement length the solver should use")
    ap.add_argument("--noise", type=float, default=0.0,
                    help="relative displacement noise (0 = noiseless)")
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--model-sigma", type=float, default=1e-3,
                    help="relative uncertainty stated for noiseless readings "
                         "(covers the mesh discretisation mismatch)")
    ap.add_argument("--out", default="data/sample.json")
    ap.add_argument("--accept-grid", type=int, default=0, metavar="N",
                    help="if N>0, replace the hand-picked hold-out points with "
                         "an N-by-N grid of verify coordinates over the plate "
                         "(use 317 for ~100k points)")
    args = ap.parse_args()

    global ACCEPT
    if args.accept_grid > 0:
        # Uniform verification grid: every cell that does not fall inside the
        # hole is a valid point, including cells inside the patches.
        n = args.accept_grid
        gx = np.linspace(0.5, 159.5, n)
        gy = np.linspace(0.5, 99.5, n)
        grid = [(float(x), float(y)) for y in gy for x in gx]
        ACCEPT = _dedupe_inside(grid)
        print("verification grid: %d x %d = %d points (%d after removing the hole)" %
              (n, n, n * n, len(ACCEPT)))


    mesh = build_mesh(OUTLINE, HOLE, PATCHES, args.target)
    zones = assemble_zones(mesh, NU, THICKNESS)
    Etrue = np.array([TRUE_E["base"], TRUE_E["patch_a"], TRUE_E["patch_b"]])
    entries = stiffness_entries(zones, Etrue)
    ndof = 2 * len(mesh["coords"])
    rng = np.random.default_rng(args.seed)
    interp = make_interpolator(mesh)

    cases_out, readings = [], []
    for c in CASES:
        fixed = build_clamp(mesh, c["clamp"])
        F = build_load(mesh, c["load"], c["direction"], c["force"])
        u, R = solve(entries, F, fixed, ndof)
        comp = 0 if c["component"] == "ux" else 1
        peak_pts = [(157.5, 50.0), (2.5, 50.0), (80.0, 97.5), (80.0, 2.5)]
        peak = max(abs(interp(u, p[0], p[1])[comp]) for p in peak_pts)
        sig = args.noise * peak if args.noise > 0 else 0.0

        for g in GAUGES:
            v = interp(u, g[0], g[1])[comp]
            val = v + (rng.normal(0.0, sig) if sig > 0 else 0.0)
            # Noiseless records still carry a stated uncertainty: the
            # discretisation mismatch between the generation mesh and the
            # solver's mesh is about 0.1% of the local displacement.
            # Discretisation mismatch scales with the case peak, not with the
            # local value, so state one uncertainty per case.
            sig_used = sig if sig > 0 else (args.model_sigma * max(peak, 1e-9))
            readings.append(dict(
                case=c["id"], point=[g[0], g[1]], component=c["component"],
                value=float(val), sigma=float(sig_used),
                use="estimate"))
        for g in ACCEPT:
            v = interp(u, g[0], g[1])[comp]
            readings.append(dict(
                case=c["id"], point=[g[0], g[1]], component=c["component"],
                value=float(v), sigma=float(max(sig, 1e-9)), use="accept",
                reference=float(v)))

        rx = R.ravel()[fixed].reshape(-1, 2)
        cases_out.append(dict(
            id=c["id"],
            clamp=dict(edge=c["clamp"]),
            load=dict(edge=c["load"], force=c["force"], direction=c["direction"]),
            component=c["component"],
            reference_reaction=[float(rx[:, 0].sum()), float(rx[:, 1].sum())],
            reference_peak=float(peak)))

    doc = dict(
        schema="specimen-fit-input/1",
        description="Synthetic perforated, patch-repaired coupon for stiffness identification.",
        units=dict(length="mm", force="N", modulus="MPa"),
        outline=list(OUTLINE),
        hole=dict(rect=list(HOLE)),
        patches=[dict(rect=list(p)) for p in PATCHES],
        thickness=THICKNESS,
        poisson=[float(v) for v in NU],
        true_modulus=dict(**TRUE_E),
        initial_modulus=dict(base=1000.0, patch_a=1000.0, patch_b=1000.0),
        mesh_target=args.estimator_target,
        generator=dict(mesh_target=args.target, noise=args.noise, seed=args.seed,
                       mesh_nodes=int(len(mesh["coords"])),
                       mesh_elements=int(len(mesh["elems"]))),
        gauges=[[float(a), float(b)] for a, b in GAUGES],
        accept_points=[[float(a), float(b)] for a, b in ACCEPT],
        cases=cases_out,
        readings=readings,
    )
    with open(args.out, "w") as f:
        json.dump(doc, f, indent=1)
    n_est = sum(1 for r in readings if r["use"] == "estimate")
    print("wrote %s: %d cases, %d estimate readings, %d accept readings, "
          "%d generation nodes" %
          (args.out, len(cases_out), n_est, len(readings) - n_est,
           len(mesh["coords"])))


if __name__ == "__main__":
    main()

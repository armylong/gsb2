#!/usr/bin/env python3
"""Independent reference for the unilateral-contact Euler-Bernoulli beam.

This is a *separate* implementation from the C++ solver: it uses exact analytic
Green's functions on a simply supported primary beam and a Schur-complement /
active-set contact solve in plain Python (no shared code with src/). It is used
to cross-check the C++ results for the reference regimes.

Sign conventions match include/beam/solver.hpp:
  v upward positive, M = EI v'' sagging positive, R upward positive.
  q upward positive.

Integrals of piecewise-polynomial integrands are evaluated with 6-point Gauss
quadrature split at every kink (EI jumps, load ends, support stations, query
points), which is exact for the polynomials involved.
"""
import json
import sys

GAUSS = [
    (-0.9324695142031521, 0.1713244923791704),
    (-0.6612093864662645, 0.3607615730481386),
    (-0.2386191860831969, 0.4679139345726910),
    (0.2386191860831969, 0.4679139345726910),
    (0.6612093864662645, 0.3607615730481386),
    (0.9324695142031521, 0.1713244923791704),
]


def solve_dense(A, b):
    n = len(b)
    M = [list(row) + [b[i]] for i, row in enumerate(A)]
    for c in range(n):
        p = max(range(c, n), key=lambda r: abs(M[r][c]))
        if abs(M[p][c]) < 1e-300:
            raise ValueError("singular matrix")
        M[c], M[p] = M[p], M[c]
        for r in range(c + 1, n):
            f = M[r][c] / M[c][c]
            if f:
                for j in range(c, n + 1):
                    M[r][j] -= f * M[c][j]
    x = [0.0] * n
    for i in range(n - 1, -1, -1):
        s = M[i][n] - sum(M[i][j] * x[j] for j in range(i + 1, n))
        x[i] = s / M[i][i]
    return x


class Beam:
    def __init__(self, problem):
        self.pb = problem
        self.L = float(problem["length"])
        self.sections = sorted(
            (float(s["a"]), float(s["b"]), float(s["EI"])) for s in problem["sections"]
        )
        self.point = [(float(p["x"]), float(p["P"])) for p in problem.get("point_loads", [])]
        self.dist = [
            (float(d["a"]), float(d["b"]), float(d["q0"]), float(d.get("q1", d["q0"])))
            for d in problem.get("dist_loads", [])
        ]
        self.kinks = {0.0, self.L}
        for a, b, _ in self.sections:
            self.kinks |= {a, b}
        for x, _ in self.point:
            self.kinks.add(x)
        for a, b, _, _ in self.dist:
            self.kinks |= {a, b}

    def EI(self, x):
        for a, b, e in self.sections:
            if a - 1e-12 <= x <= b + 1e-12:
                return e
        return self.sections[-1][2]

    def mf(self, t, s):
        # moment at t due to unit upward force at s (simply supported primary)
        if t > s:
            return s * (t / self.L - 1.0)
        return t * (s / self.L - 1.0)

    def external_moment(self, t):
        m = 0.0
        for x, P in self.point:
            m += P * self.mf(t, x)
        for a, b, q0, q1 in self.dist:
            if not (b > a):
                continue
            slope = (q1 - q0) / (b - a)
            segs = [(a, min(b, t)), (max(a, t), b)]
            for p0, p1 in segs:
                if p1 <= p0:
                    continue
                c, hh = 0.5 * (p0 + p1), 0.5 * (p1 - p0)
                for xg, wg in GAUSS:
                    s = c + hh * xg
                    q = q0 + slope * (s - a)
                    m += q * self.mf(t, s) * hh * wg
        return m

    def integ(self, f, extra=()):
        xs = sorted(set(self.kinks) | {e for e in extra if 0.0 <= e <= self.L})
        tot = 0.0
        for a, b in zip(xs[:-1], xs[1:]):
            if b - a <= 1e-15:
                continue
            c, hh = 0.5 * (a + b), 0.5 * (b - a)
            for xg, wg in GAUSS:
                t = c + hh * xg
                tot += wg * hh * f(t) / self.EI(t)
        return tot

    def v0(self, x):
        return self.integ(lambda t: self.external_moment(t) * self.mf(t, x), [x])

    def G(self, x, s):
        return self.integ(lambda t: self.mf(t, x) * self.mf(t, s), [x, s])


def build_samples(pb, mesh):
    """Mirror the C++ strip sampling: uniform over each strip at the mesh size."""
    samples = []
    for si, sp in enumerate(pb.get("supports", [])):
        if sp.get("type", "point") in ("strip", "segment"):
            a, b = float(sp["a"]), float(sp["b"])
            n = max(2, int(-(-((b - a) / mesh) // 1)))
            n = min(n, 500)
            step = (b - a) / n
            for k in range(n + 1):
                w = 0.5 * step if k in (0, n) else step
                samples.append(dict(support=si, x=a + (b - a) * k / n, h=float(sp["h"]),
                                    kind="elastic", K=float(sp["k"]) * w, strip=True))
        else:
            samples.append(dict(support=si, x=float(sp["x"]), h=float(sp["h"]),
                                kind=sp.get("kind", "rigid"),
                                K=float(sp.get("k", 0.0)) if sp.get("kind") == "elastic" else 0.0,
                                strip=False))
    return samples


def solve(pb, mesh=None):
    mesh = mesh or float(pb.get("mesh_size", 0.01))
    model = Beam(pb)
    samples = build_samples(pb, mesh)
    m = len(samples)
    v0 = [model.v0(s["x"]) for s in samples]
    # compliance matrix H (with elastic 1/k on the diagonal)
    H = [[model.G(samples[i]["x"], samples[j]["x"]) for j in range(m)] for i in range(m)]
    for i, s in enumerate(samples):
        if s["kind"] == "elastic":
            H[i][i] += 1.0 / s["K"]
    r = [s["h"] - v0[i] for i, s in enumerate(samples)]

    # primal active set (same algorithm class, independent code)
    free = [False] * m
    x = [0.0] * m
    load_scale = max(sum(abs(P) for _, P in model.point) +
                     sum(abs(0.5 * (q0 + q1) * (b - a)) for a, b, q0, q1 in model.dist), 1.0)
    tol = 1e-12 * load_scale
    for _ in range(100000):
        idx = [i for i in range(m) if free[i]]
        if idx:
            A = [[H[i][j] for j in idx] for i in idx]
            bb = [r[i] for i in idx]
            z = solve_dense(A, bb)
        else:
            z = []
        # blocked variables -> interpolate
        block = None
        for k, i in enumerate(idx):
            if z[k] < -tol and (block is None):
                block = (k, i)
        if block is not None:
            alpha, leave = 1.0, block[1]
            for k, i in enumerate(idx):
                if z[k] < 0 and x[i] - z[k] > 0:
                    a = x[i] / (x[i] - z[k])
                    if a < alpha:
                        alpha, leave = a, i
            for k, i in enumerate(idx):
                x[i] += alpha * (z[k] - x[i])
            for i in range(m):
                if free[i] and x[i] <= tol:
                    x[i] = 0.0
                    free[i] = False
            x[leave] = 0.0
            free[leave] = False
            continue
        for k, i in enumerate(idx):
            x[i] = z[k]
        g = [-r[a] + sum(H[a][b] * x[b] for b in range(m)) for a in range(m)]
        enter = None
        for i in range(m):
            if not free[i] and g[i] < -tol:
                enter = i
                break
        if enter is None:
            break
        free[enter] = True
    else:
        raise RuntimeError("reference active set did not converge")

    R = [max(0.0, v) for v in x]

    def deflection(xx):
        v = model.v0(xx)
        for i in range(m):
            if R[i]:
                v += R[i] * model.G(xx, samples[i]["x"])
        return v

    def moment(xx):
        M = model.external_moment(xx)
        for i in range(m):
            if R[i]:
                M += R[i] * model.mf(xx, samples[i]["x"])
        return M

    out = {"probes": [], "supports": [], "nodes": [], "deflection": [], "moment": []}
    for pr in pb.get("probes", []):
        out["probes"].append(dict(name=pr.get("name", ""), x=float(pr["x"]),
                                  v=deflection(float(pr["x"])), M=moment(float(pr["x"]))))
    for si, sp in enumerate(pb.get("supports", [])):
        tot = sum(R[i] for i in range(m) if samples[i]["support"] == si)
        cnt = sum(1 for i in range(m) if samples[i]["support"] == si)
        act = sum(1 for i in range(m) if samples[i]["support"] == si and R[i] > 0)
        out["supports"].append(dict(index=si, reaction=tot, samples=cnt, active=act))
    total_load = sum(P for _, P in model.point) + sum(
        0.5 * (q0 + q1) * (b - a) for a, b, q0, q1 in model.dist)
    out["total_applied_load"] = total_load
    # global vertical equilibrium: end reactions
    sumF = total_load + sum(R)
    sumFx = sum(P * x for x, P in model.point) + sum(
        (0.5 * (q0 + q1) * (b - a)) *
        ((a * (2 * q1 + q0) + b * (2 * q0 + q1)) / (3 * (q0 + q1))
         if abs(q0 + q1) > 1e-300 else 0.5 * (a + b))
        for a, b, q0, q1 in model.dist)
    sumFx += sum(R[i] * samples[i]["x"] for i in range(m))
    RB = -sumFx / model.L
    RA = -sumF - RB
    out["left_end_reaction"] = RA
    out["right_end_reaction"] = RB
    out["total_reaction"] = RA + RB + sum(R)
    return out


def main():
    if len(sys.argv) < 2:
        print("usage: reference.py <problem.json> [mesh]")
        return 2
    pb = json.load(open(sys.argv[1]))
    mesh = float(sys.argv[2]) if len(sys.argv) > 2 else None
    res = solve(pb, mesh)
    print(json.dumps(res, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())

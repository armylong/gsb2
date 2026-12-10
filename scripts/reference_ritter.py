#!/usr/bin/env python3
# Independent minimal first-order HLL reference for the Ritter dry-bed dam break.
import math, sys

def run(N=400, T=2.0, cfl=0.4, verbose=True):
    x0, L = -10.0, 20.0
    dx = L / N
    xc = [x0 + (i + 0.5) * dx for i in range(N)]
    g = 1.0
    h = [1.0 if x < 0.0 else 0.0 for x in xc]
    q = [0.0] * N
    t = 0.0
    steps = 0
    while t < T - 1e-12:
        smax = 0.0
        for i in range(N):
            u = q[i] / h[i] if h[i] > 1e-14 else 0.0
            smax = max(smax, abs(u) + math.sqrt(g * max(h[i], 0.0)))
        dt = cfl * dx / max(smax, 1e-14)
        if t + dt > T: dt = T - t
        # ghost cells: zero-gradient open
        hg = [h[0]] + h + [h[-1]]
        qg = [q[0]] + q + [q[-1]]
        Fh = [0.0] * (N + 1)
        Fq = [0.0] * (N + 1)
        for j in range(N + 1):
            hL, hR = hg[j], hg[j + 1]
            qL, qR = qg[j], qg[j + 1]
            uL = qL / hL if hL > 1e-14 else 0.0
            uR = qR / hR if hR > 1e-14 else 0.0
            cL = math.sqrt(g * max(hL, 0.0)); cR = math.sqrt(g * max(hR, 0.0))
            sL = min(uL - cL, uR - cR)
            sR = max(uL + cL, uR + cR)
            fLh, fLq = qL, qL * uL + 0.5 * g * hL * hL
            fRh, fRq = qR, qR * uR + 0.5 * g * hR * hR
            if sL >= 0:
                Fh[j], Fq[j] = fLh, fLq
            elif sR <= 0:
                Fh[j], Fq[j] = fRh, fRq
            else:
                inv = 1.0 / (sR - sL)
                Fh[j] = (sR * fLh - sL * fRh + sL * sR * (hR - hL)) * inv
                Fq[j] = (sR * fLq - sL * fRq + sL * sR * (qR - qL)) * inv
        nh = [0.0] * N; nq = [0.0] * N
        for i in range(N):
            nh[i] = h[i] - dt / dx * (Fh[i + 1] - Fh[i])
            nq[i] = q[i] - dt / dx * (Fq[i + 1] - Fq[i])
            if nh[i] < 0:
                nh[i] = 0.0; nq[i] = 0.0
        h, q = nh, nq
        t += dt; steps += 1
    def hat(xt):
        best, bd = 0.0, 1e9
        for i, x in enumerate(xc):
            if abs(x - xt) < bd: bd = abs(x - xt); best = h[i]
        return best
    def crossing(tol):
        last = -1
        for i in range(N):
            if h[i] > tol: last = i
        if last < 0 or last + 1 >= N: return -1.0
        f = (tol - h[last]) / (h[last + 1] - h[last])
        return xc[last] + f * (xc[last + 1] - xc[last])
    if verbose:
        print(f"PYFO N={N} steps={steps}")
        for xt, ex in [(3.0, 0.02778), (3.6, 0.004444), (3.8, 0.001111)]:
            print(f"  h@{xt}: num={hat(xt):.4e} exact={ex:.4e}")
        print(f"  x(h=1e-4)={crossing(1e-4):.3f} exact3.940; x(h=.01)={crossing(1e-2):.3f} exact3.400")
        print(f"  rightmost h>1e-8 at x={[xc[i] for i in range(N) if h[i]>1e-8][-1]:.3f} (exact front 4.0)")
    return h, xc

if __name__ == "__main__":
    N = int(sys.argv[1]) if len(sys.argv) > 1 else 400
    run(N)
    if N <= 400: run(1600, verbose=True)

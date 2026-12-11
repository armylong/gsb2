#!/usr/bin/env python3 -I
"""Canonical mode-matching reference (clean two-block formulation).

u = right-going amplitude at segment LEFT face.
v = left-going  amplitude at segment RIGHT face.
e_s = exp(-j kx L_s).
  right face: p = e u + v,        vx = Y (e u - v)
  left  face: p = u + e v,        vx = Y (u - e v)
At interface (L right face | R left face):
  pressure tested with L modes  -> rows L.offU, M_L equations
  velocity tested with R modes  -> rows R.offV, M_R equations
No branching; valid for any width change and any mode counts.
"""
import numpy as np

PI = np.pi

def analytic_coupling(kyA, y0A, kyB, y0B, a, b):
    M = len(kyA); K = len(kyB)
    C = np.zeros((M, K), complex)
    for p, ap in enumerate(kyA):
        for q, aq in enumerate(kyB):
            if p == 0 and q == 0:
                v = b - a
            elif p == 0:
                v = (np.sin(aq * (b - y0B)) - np.sin(aq * (a - y0B))) / aq
            elif q == 0:
                v = (np.sin(ap * (b - y0A)) - np.sin(ap * (a - y0A))) / ap
            else:
                def integ(y):
                    t1 = np.sin((ap + aq) * y - ap * y0A - aq * y0B) / (2 * (ap + aq))
                    t2 = (0.5 * y if abs(ap - aq) < 1e-14 else
                          np.sin((ap - aq) * y - ap * y0A + aq * y0B) / (2 * (ap - aq)))
                    return t1 + t2
                v = integ(b) - integ(a)
            C[p, q] = v
    return C

def solve(segs, f, Ms, c=343.0, rho=1.21, dirn=-1, inc=0):
    omega = 2 * PI * f
    k = omega / c
    J = len(segs)
    data = []
    off = 0
    for ((xL, xR, y0, h), M) in zip(segs, Ms):
        ky = PI * np.arange(M) / h
        kx2 = k**2 - ky**2
        kx = np.where(kx2 >= 0, np.sqrt(np.maximum(kx2, 0)),
                      -1j * np.sqrt(np.maximum(-kx2, 0)))
        data.append(dict(h=h, y0=y0, L=xR - xL, ky=ky, kx=kx,
                         prop=kx2 >= 0, oU=off, oV=off + M, M=M))
        off += 2 * M
    N = off
    A = np.zeros((N, N), complex)

    def n2(h, n):
        return h if n == 0 else h / 2.0

    for j in range(1, J):
        Ld, Rd = data[j - 1], data[j]
        a = max(Ld['y0'], Rd['y0'])
        b = min(Ld['y0'] + Ld['h'], Rd['y0'] + Rd['h'])
        C = analytic_coupling(Ld['ky'], Ld['y0'], Rd['ky'], Rd['y0'], a, b)
        eL = np.exp(-1j * Ld['kx'] * Ld['L'])
        eR = np.exp(-1j * Rd['kx'] * Rd['L'])
        # pressure rows L.oU
        for p in range(Ld['M']):
            row = Ld['oU'] + p
            A[row, Ld['oU'] + p] += eL[p] * n2(Ld['h'], p)
            A[row, Ld['oV'] + p] += n2(Ld['h'], p)
            for q in range(Rd['M']):
                A[row, Rd['oU'] + q] -= C[p, q]
                A[row, Rd['oV'] + q] -= eR[q] * C[p, q]
        # velocity rows R.oV
        for p in range(Rd['M']):
            row = Rd['oV'] + p
            for q in range(Ld['M']):
                yL = Ld['kx'][q] / (rho * omega)
                A[row, Ld['oU'] + q] += C[q, p] * yL * eL[q]
                A[row, Ld['oV'] + q] -= C[q, p] * yL
            yR = Rd['kx'][p] / (rho * omega)
            A[row, Rd['oU'] + p] -= yR * n2(Rd['h'], p)
            A[row, Rd['oV'] + p] += yR * eR[p] * n2(Rd['h'], p)

    # boundaries: u_0 prescribed (rows d0.oV); v_last = 0 (rows dN.oU)
    d0, dN = data[0], data[-1]
    for n in range(d0['M']):
        A[d0['oV'] + n, d0['oU'] + n] = 1.0
    for n in range(dN['M']):
        A[dN['oU'] + n, dN['oV'] + n] = 1.0

    sv = np.linalg.svd(A, compute_uv=False)
    rankdef = int(np.sum(sv < 1e-9 * sv[0]))

    b = np.zeros(N, complex)
    def amp(d, m):
        return np.sqrt(2 * rho * omega / (d['kx'][m].real * n2(d['h'], m)))
    if dirn < 0:
        b[d0['oV'] + inc] = amp(d0, inc)
    else:
        b[dN['oU'] + inc] = amp(dN, inc)
    x = np.linalg.solve(A, b)

    def port_power(d, which):
        tot = 0.0
        for n in range(d['M']):
            if not d['prop'][n]:
                continue
            z = x[(d['oU'] if which == 'u' else d['oV']) + n] / amp(d, n)
            tot += abs(z)**2
        return tot
    return port_power(d0, 'v'), port_power(dN, 'u'), rankdef

if __name__ == "__main__":
    segs = [(0, 1, 0, 1), (1, 3, -0.5, 2), (3, 4, 0, 1)]
    for M in (2, 4, 8, 14, 22, 30):
        r, t, rd = solve(segs, 100.0, [M, M, M])
        print(f"M={M:3d} rankdef={rd:2d} R={r:.5f} T={t:.5f} bal={abs(r+t-1):.2e}")

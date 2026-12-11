#!/usr/bin/env python3 -I
"""Independent dense mode-matching reference returning per-mode port powers.

Independent reimplementation (dense numpy, block formulation) used to validate
the C++ solver's per-mode reflected/transmitted power fractions to within the
required 1 percentage point. Time convention e^{jwt}; unit-power incidence.
"""
import numpy as np
from ref_clean import analytic_coupling

PI = np.pi


def solve_permode(segs, f, Ms, c=343.0, rho=1.21, dirn=-1, inc=0):
    omega = 2 * PI * f
    k = omega / c
    J = len(segs)
    data, off = [], 0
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
        for p in range(Ld['M']):
            row = Ld['oU'] + p
            A[row, Ld['oU'] + p] += eL[p] * n2(Ld['h'], p)
            A[row, Ld['oV'] + p] += n2(Ld['h'], p)
            for q in range(Rd['M']):
                A[row, Rd['oU'] + q] -= C[p, q]
                A[row, Rd['oV'] + q] -= eR[q] * C[p, q]
        for p in range(Rd['M']):
            row = Rd['oV'] + p
            for q in range(Ld['M']):
                yL = Ld['kx'][q] / (rho * omega)
                A[row, Ld['oU'] + q] += C[q, p] * yL * eL[q]
                A[row, Ld['oV'] + q] -= C[q, p] * yL
            yR = Rd['kx'][p] / (rho * omega)
            A[row, Rd['oU'] + p] -= yR * n2(Rd['h'], p)
            A[row, Rd['oV'] + p] += yR * eR[p] * n2(Rd['h'], p)

    d0, dN = data[0], data[-1]
    for n in range(d0['M']):
        A[d0['oV'] + n, d0['oU'] + n] = 1.0
    for n in range(dN['M']):
        A[dN['oU'] + n, dN['oV'] + n] = 1.0

    def amp(d, m):
        return np.sqrt(2 * rho * omega / (d['kx'][m].real * n2(d['h'], m)))

    b = np.zeros(N, complex)
    if dirn < 0:
        b[d0['oV'] + inc] = amp(d0, inc)
    else:
        b[dN['oU'] + inc] = amp(dN, inc)
    x = np.linalg.solve(A, b)

    def port(d, which):
        res = []
        for n in range(d['M']):
            if not d['prop'][n]:
                continue
            z = x[(d['oU'] if which == 'u' else d['oV']) + n] / amp(d, n)
            res.append((n, abs(z)**2))
        return res
    return port(d0, 'v'), port(dN, 'u')

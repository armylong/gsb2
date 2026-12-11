#!/usr/bin/env python3 -I
"""Independent 2D FDFD Helmholtz reference with modal DtN port boundaries.

Uniform grid, 5-point stencil, rigid-wall Neumann. Ports are terminated with
Dirichlet-to-Neumann operators from the transverse cosine modes using
trapezoidal quadrature. Methodologically independent of the C++ mode matcher.

Conventions match the C++ solver: time dependence e^{jwt}; right-going wave
exp(-j kx x); left-going exp(+j kx x).
"""
import argparse
import json
import numpy as np
import scipy.sparse as sp
import scipy.sparse.linalg as spla

PI = np.pi


def modal_basis(ynodes, height, nmodes):
    """Cosine basis, trapezoidal quadrature weights, norms and wavenumbers."""
    m = len(ynodes)
    yn = np.asarray(ynodes, float)
    # trapezoidal cell widths (works for nonuniform grids)
    w = np.zeros(m)
    if m > 1:
        d = np.diff(yn)
        w[0] = d[0] / 2
        w[-1] = d[-1] / 2
        w[1:-1] = (d[:-1] + d[1:]) / 2
    y0 = yn[0]
    n = np.arange(nmodes)
    ky = PI * n / height
    Phi = np.cos(np.outer(yn - y0, ky))
    N2 = np.where(n == 0, height, height / 2.0)
    return Phi, (Phi.T * w) / N2[:, None], N2, ky


def solve_fd(segs, f, c, rho, nmodes=32, res=0.008):
    k = 2 * PI * f / c
    omega = 2 * PI * f
    xs = sorted({s["xL"] for s in segs} | {s["xR"] for s in segs})
    ymin = min(s["y0"] for s in segs)
    ymax = max(s["y0"] + s["h"] for s in segs)
    # Build an x grid whose node lines pass exactly through every segment edge:
    # each axial interval gets an integer number of cells of size ~res. This
    # keeps step faces on grid columns, which the solid/fluid stencil requires.
    xedges = [xs[0]]
    for a, b in zip(xs[:-1], xs[1:]):
        ncell = max(2, int(round((b - a) / res)))
        for q in range(1, ncell + 1):
            xedges.append(a + (b - a) * q / ncell)
    x = np.array(xedges)
    nx = len(x) - 1
    hx = np.diff(x)
    # y grid: snap every vertical discontinuity to a node line as well.
    ycuts = sorted({ymin, ymax} |
                   {s["y0"] for s in segs} |
                   {s["y0"] + s["h"] for s in segs})
    yedges = [ycuts[0]]
    for a, b in zip(ycuts[:-1], ycuts[1:]):
        ncell = max(2, int(round((b - a) / res)))
        for q in range(1, ncell + 1):
            yedges.append(a + (b - a) * q / ncell)
    y = np.array(yedges)
    ny = len(y) - 1
    hy = np.diff(y)

    fluid = np.zeros((nx + 1, ny + 1), bool)
    for i, xi in enumerate(x):
        for j, yj in enumerate(y):
            for s in segs:
                if s["xL"] - 1e-9 <= xi <= s["xR"] + 1e-9 and \
                   s["y0"] - 1e-9 <= yj <= s["y0"] + s["h"] + 1e-9:
                    fluid[i, j] = True
                    break
    idx = -np.ones((nx + 1, ny + 1), int)
    nf = int(fluid.sum())
    idx[fluid] = np.arange(nf)

    rows, cols, vals = [], [], []
    def add(r, cc, v):
        rows.append(r); cols.append(cc); vals.append(v)

    for i in range(nx + 1):
        for j in range(ny + 1):
            if not fluid[i, j]:
                continue
            r = idx[i, j]
            d = k * k

            def second_deriv(pos, neg, spacing, axis_i, axis_j_node):
                """Add one axis' second derivative to diagonal d / off-diags.

                pos, neg are the two signed neighbor spacings (None at a domain
                edge); fluid flags decide whether each neighbor exists or is a
                rigid wall (Neumann ghost equal to the node value).
                """
                pass  # logic inlined below for clarity

            # ---- x axis ----
            hl = hx[i - 1] if i > 0 else None
            hr = hx[i] if i < nx else None
            lFluid = hl is not None and fluid[i - 1, j]
            rFluid = hr is not None and fluid[i + 1, j]
            if hl is not None and hr is not None:
                if lFluid:
                    add(r, idx[i - 1, j], 2 / (hl * (hl + hr)))
                if rFluid:
                    add(r, idx[i + 1, j], 2 / (hr * (hl + hr)))
                # Diagonal: -2/(hl hr) minus, plus +1/(hl(hl+hr)) for each
                # Neumann ghost (ghost p = node cancels one self contribution).
                diagx = -2 / (hl * hr)
                if not lFluid:
                    diagx += 2 / (hl * (hl + hr))
                if not rFluid:
                    diagx += 2 / (hr * (hl + hr))
                d += diagx
            elif hr is not None:   # left domain edge (port, completed below)
                if rFluid:
                    add(r, idx[i + 1, j], 1 / hr**2)
                d += -1 / hr**2
            elif hl is not None:
                if lFluid:
                    add(r, idx[i - 1, j], 1 / hl**2)
                d += -1 / hl**2

            # ---- y axis ----
            hd = hy[j - 1] if j > 0 else None
            hu = hy[j] if j < ny else None
            dFluid = hd is not None and fluid[i, j - 1]
            uFluid = hu is not None and fluid[i, j + 1]
            if hd is not None and hu is not None:
                if dFluid:
                    add(r, idx[i, j - 1], 2 / (hd * (hd + hu)))
                if uFluid:
                    add(r, idx[i, j + 1], 2 / (hu * (hd + hu)))
                diagy = -2 / (hd * hu)
                if not dFluid:
                    diagy += 2 / (hd * (hd + hu))
                if not uFluid:
                    diagy += 2 / (hu * (hd + hu))
                d += diagy
            elif hu is not None:
                if uFluid:
                    add(r, idx[i, j + 1], 1 / hu**2)
                d += -1 / hu**2
            elif hd is not None:
                if dFluid:
                    add(r, idx[i, j - 1], 1 / hd**2)
                d += -1 / hd**2
            add(r, r, d)

    Lj = np.where(fluid[0, :])[0]
    Rj = np.where(fluid[nx, :])[0]
    hL, hR = segs[0]["h"], segs[-1]["h"]
    nmodes = min(nmodes, len(Lj), len(Rj))
    PhiL, projL, N2L, kyL = modal_basis(y[Lj], hL, nmodes)
    PhiR, projR, N2R, kyR = modal_basis(y[Rj], hR, nmodes)
    kxL = np.sqrt(k**2 - kyL**2 + 0j)
    kxL = np.where(np.imag(kxL) == 0, np.real(kxL),
                   -1j * np.sqrt(kyL**2 - k**2 + 0j))
    kxR = np.sqrt(k**2 - kyR**2 + 0j)
    kxR = np.where(np.imag(kxR) == 0, np.real(kxR),
                   -1j * np.sqrt(kyR**2 - k**2 + 0j))

    # DtN operators (full pressure -> normal derivative at the boundary).
    # Outlet: dp/dx = Phi_R (-j kx) proj_R p.
    MR = PhiR @ np.diag(-1j * kxR) @ projR
    # Inlet scattered field (left-going): ds/dx = Phi_L (+j kx) proj_L s.
    ML = PhiL @ np.diag(+1j * kxL) @ projL

    # Ghost substitution at a port node using the local axial spacing h (the
    # first cell on the inlet side, last cell on the outlet side). The interior
    # stencil already placed a self term -1/(h*hr) and the interior coupling
    # 2/(hr(h+hr)); going to the ghost limit restores the centered form and
    # adds the modal DtN block with factor 2/h.
    hLx = hx[0]
    hRx = hx[nx - 1]
    for gi in Lj:
        add(idx[0, gi], idx[0, gi], -1 / hLx**2)
        if fluid[1, gi]:
            add(idx[0, gi], idx[1, gi], +1 / hLx**2)
    for gi in Rj:
        add(idx[nx, gi], idx[nx, gi], -1 / hRx**2)
        if fluid[nx - 1, gi]:
            add(idx[nx, gi], idx[nx - 1, gi], +1 / hRx**2)
    for a, gi in enumerate(Lj):
        r = idx[0, gi]
        for b, gj in enumerate(Lj):
            add(r, idx[0, gj], -(2 / hLx) * ML[a, b])
    for a, gi in enumerate(Rj):
        r = idx[nx, gi]
        for b, gj in enumerate(Rj):
            add(r, idx[nx, gj], +(2 / hRx) * MR[a, b])

    A = sp.csr_matrix((vals, (rows, cols)), shape=(nf, nf))

    # Unit-power plane wave from left; phi_0 = 1. Ghost derivation of the
    # total-field split gives the continuum source -4 j kx A0 / hx per node.
    A0 = np.sqrt(2 * rho * omega / (np.real(kxL[0]) * hL))
    rhs = np.zeros(nf, complex)
    for gi in Lj:
        rhs[idx[0, gi]] = -4j * np.real(kxL[0]) * A0 / hLx

    p = spla.spsolve(A.tocsc(), rhs)

    def modal(i, jnodes, Phi, proj, kx_arr, N2):
        pv = np.array([p[idx[i, gi]] for gi in jnodes], complex)
        return proj @ pv, kx_arr, N2

    # Left port holds the TOTAL field; subtract the known incident plane wave
    # (mode 0, amplitude A0 at x=0) before projecting, so only the reflected
    # (left-going) scattered amplitudes remain.
    pLnodes = np.array([p[idx[0, gi]] for gi in Lj], complex)
    pScatter = pLnodes - A0  # phi_0 = 1
    cL = projL @ pScatter
    cR, _, _ = modal(nx, Rj, PhiR, projR, kxR, N2R)

    def powers(c, kx_arr, N2):
        out = []
        for n, kn in enumerate(kx_arr):
            if abs(np.imag(kn)) < 1e-9 and np.real(kn) > 0:
                P = 0.5 * (np.real(kn) / (rho * omega)) * N2[n] * abs(c[n])**2
                out.append((n, float(P)))
        return out

    return powers(cL, kxL, N2L), powers(cR, kxR, N2R)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("config"); ap.add_argument("freqfile"); ap.add_argument("out")
    ap.add_argument("--res", type=float, default=0.008)
    ap.add_argument("--nmodes", type=int, default=24)
    args = ap.parse_args()
    cfg = json.load(open(args.config))
    freqs = json.load(open(args.freqfile))["frequencies"]
    out = []
    for f in freqs:
        pL, pR = solve_fd(cfg["segments"], f, cfg["c"], cfg["rho"], nmodes=args.nmodes, res=args.res)
        tL, tR = sum(v for _, v in pL), sum(v for _, v in pR)
        out.append({"f": f,
                    "left": [{"n": n, "power": v} for n, v in pL],
                    "right": [{"n": n, "power": v} for n, v in pR],
                    "totL": tL, "totR": tR, "balance": abs(tL + tR - 1)})
    json.dump({"results": out}, open(args.out, "w"), indent=2)
    print("FDFD worst balance =", max(r["balance"] for r in out))


if __name__ == "__main__":
    main()

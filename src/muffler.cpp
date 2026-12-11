#include "muffler.hpp"
#include "block.hpp"
#include <cmath>
#include <cstdlib>
#include <stdexcept>
#include <algorithm>

static constexpr double PI = 3.14159265358979323846;

MufflerSolver::MufflerSolver(const SolverConfig& cfg) : cfg_(cfg) {
    nSeg_ = (int)cfg_.segs.size();
    if (nSeg_ < 2) throw std::runtime_error("need at least 2 segments");
    for (int j = 0; j < nSeg_; ++j) {
        const auto& s = cfg_.segs[j];
        if (s.h <= 0 || s.xR <= s.xL)
            throw std::runtime_error("bad segment geometry");
        if (j > 0 && std::abs(s.xL - cfg_.segs[j - 1].xR) > 1e-10)
            throw std::runtime_error("segments must form a contiguous cascade");
    }
}

int MufflerSolver::nProp(double f, double h) const {
    double k = 2 * PI * f / cfg_.c;
    int m = 0;
    while (PI * m / h < k) ++m; // propagating modes n=0..m-1 (strictly above cutoff)
    return m;
}

void MufflerSolver::buildSegData(double f) {
    sd_.resize(nSeg_);
    double k = 2 * PI * f / cfg_.c;
    nUnknowns_ = 0;
    for (int j = 0; j < nSeg_; ++j) {
        const auto& g = cfg_.segs[j];
        SegData& s = sd_[j];
        s.y0 = g.y0; s.h = g.h; s.L = g.xR - g.xL;
        int np = nProp(f, g.h);
        // MUFFLER_MAXMODES caps the basis size for convergence studies.
        if (const char* cap = std::getenv("MUFFLER_MAXMODES"))
            s.M = std::max(1, std::atoi(cap));
        else
            s.M = std::max(np + cfg_.nEvanescent, 12);
        s.ky.resize(s.M);
        s.kx.resize(s.M);
        s.prop.assign(s.M, 0);
        for (int n = 0; n < s.M; ++n) {
            s.ky[n] = PI * n / g.h;
            double kx2 = k * k - s.ky[n] * s.ky[n];
            if (kx2 >= 0) {
                s.kx[n] = Cplx(std::sqrt(kx2), 0);
                s.prop[n] = 1;
            } else {
                // kx = -j*alpha so that e^{-j kx x} = e^{-alpha x} (decays right)
                s.kx[n] = Cplx(0, -std::sqrt(-kx2));
            }
        }
        s.offU = nUnknowns_;
        s.offV = nUnknowns_ + s.M;
        nUnknowns_ += 2 * s.M;
    }
}

std::vector<Cplx> MufflerSolver::coupling(const SegData& A, const SegData& B,
                                          double a, double b) const {
    // C[p][q] = int_a^b phi^A_p(y) phi^B_q(y) dy, phi = cos(n pi (y-y0)/h)
    std::vector<Cplx> C((size_t)A.M * B.M, Cplx(0, 0));
    for (int p = 0; p < A.M; ++p) {
        double ap = PI * p / A.h;
        for (int q = 0; q < B.M; ++q) {
            double aq = PI * q / B.h;
            double val;
            if (p == 0 && q == 0) {
                val = b - a;
            } else if (p == 0) {
                val = (std::sin(aq * (b - B.y0)) - std::sin(aq * (a - B.y0))) / aq;
            } else if (q == 0) {
                val = (std::sin(ap * (b - A.y0)) - std::sin(ap * (a - A.y0))) / ap;
            } else {
                auto integ = [&](double y) {
                    double t1 = std::sin((ap + aq) * y - ap * A.y0 - aq * B.y0)
                                / (2 * (ap + aq));
                    double t2 = (std::abs(ap - aq) < 1e-14)
                        ? 0.5 * y
                        : std::sin((ap - aq) * y - ap * A.y0 + aq * B.y0)
                          / (2 * (ap - aq));
                    return t1 + t2;
                };
                val = integ(b) - integ(a);
            }
            C[(size_t)p * B.M + q] = val;
        }
    }
    return C;
}

MufflerSolver::System MufflerSolver::assemble(double f) const {
    const_cast<MufflerSolver*>(this)->buildSegData(f);
    System sys;
    sys.n = nUnknowns_;
    std::vector<int> blockSizes(nSeg_);
    for (int j = 0; j < nSeg_; ++j) blockSizes[j] = 2 * sd_[j].M;
    sys.bt = std::make_unique<BlockTridiag>(blockSizes);
    auto addE = [&](int row, int col, Cplx val) {
        sys.bt->add(row, col, val);
    };

    // ---- internal interfaces: segment j-1 (L) | segment j (R) ----
    for (int j = 1; j < nSeg_; ++j) {
        const SegData& L = sd_[j - 1];
        const SegData& R = sd_[j];
        double a = std::max(L.y0, R.y0);
        double b = std::min(L.y0 + L.h, R.y0 + R.h);
        if (b <= a) throw std::runtime_error("segments do not overlap at interface");
        auto C = coupling(L, R, a, b);
        std::vector<Cplx> eL(L.M);
        for (int n = 0; n < L.M; ++n)
            eL[n] = std::exp(Cplx(0, -1) * L.kx[n] * L.L);
        double omega = 2 * PI * f;

        // Full mode matching. Every interface contributes M_L + M_R equations:
        //   pressure equations -> LEFT segment's offU rows (tested with L modes)
        //   velocity equations -> RIGHT segment's offV rows (tested with R modes)
        // Testing on each section's own modes makes same-section blocks diagonal
        // (norm N2); the solid step is handled by the surplus modes of the wide
        // side, where the field is forced to zero on the rigid step region.
        //
        // Face fields (e_s = exp(-j kx L_s); u defined at left face, v at right):
        //   L right face: p = eL u + v,      vx = Y_L (eL u - v)
        //   R left  face: p = u + eR v,      vx = Y_R (u - eR v)
        bool rWider = (R.M >= L.M);
        auto n2 = [](double h, int n) { return n == 0 ? h : h / 2.0; };
        std::vector<Cplx> eRv(R.M);
        for (int n = 0; n < R.M; ++n)
            eRv[n] = std::exp(Cplx(0, -1) * R.kx[n] * R.L);

        if (rWider) {
            // ---- pressure equations (L.offU, tested with L modes) ----
            for (int p = 0; p < L.M; ++p) {
                int row = L.offU + p;
                addE(row, L.offU + p, eL[p] * n2(L.h, p));
                addE(row, L.offV + p, n2(L.h, p));
                for (int q = 0; q < R.M; ++q) {
                    Cplx c = C[(size_t)p * R.M + q];
                    addE(row, R.offU + q, -c);
                    addE(row, R.offV + q, -eRv[q] * c);
                }
            }
            // ---- velocity equations (R.offV, tested with R modes) ----
            // aperture: vx continuity for the L.M coupled R modes; the
            // remaining R modes enforce vx=0 on the solid step.
            for (int p = 0; p < R.M; ++p) {
                int row = R.offV + p;
                for (int q = 0; q < L.M; ++q) {
                    Cplx yL = L.kx[q] / (cfg_.rho * omega);
                    Cplx c = C[(size_t)q * R.M + p];
                    addE(row, L.offU + q, c * yL * eL[q]);
                    addE(row, L.offV + q, -c * yL);
                }
                Cplx yR = R.kx[p] / (cfg_.rho * omega);
                addE(row, R.offU + p, -yR * n2(R.h, p));
                addE(row, R.offV + p, yR * eRv[p] * n2(R.h, p));
            }
        } else {
            // ---- pressure equations (L.offU, tested with L modes) ----
            // aperture for R.M modes, surplus L modes enforce p=0 on the step.
            for (int p = 0; p < L.M; ++p) {
                int row = L.offU + p;
                addE(row, L.offU + p, eL[p] * n2(L.h, p));
                addE(row, L.offV + p, n2(L.h, p));
                for (int q = 0; q < R.M; ++q) {
                    Cplx c = C[(size_t)p * R.M + q];
                    addE(row, R.offU + q, -c);
                    addE(row, R.offV + q, -eRv[q] * c);
                }
            }
            // ---- velocity equations (R.offV, tested with R modes) ----
            for (int p = 0; p < R.M; ++p) {
                int row = R.offV + p;
                for (int q = 0; q < L.M; ++q) {
                    Cplx yL = L.kx[q] / (cfg_.rho * omega);
                    Cplx c = C[(size_t)q * R.M + p];
                    addE(row, L.offU + q, c * yL * eL[q]);
                    addE(row, L.offV + q, -c * yL);
                }
                Cplx yR = R.kx[p] / (cfg_.rho * omega);
                addE(row, R.offU + p, -yR * n2(R.h, p));
                addE(row, R.offV + p, yR * eRv[p] * n2(R.h, p));
            }
        }
    }

    // ---- radiation boundaries in the remaining free slot groups ----
    // Every interface uses L.offU (pressure) and R.offV (velocity), so the
    // first segment's offV and the last segment's offU are always free.
    // Left port: u_0 = prescribed incident right-going amplitude.
    for (int n = 0; n < sd_[0].M; ++n)
        addE(sd_[0].offV + n, sd_[0].offU + n, Cplx(1, 0));
    // Right port: v_last = 0 (no reflected wave from the semi-infinite outlet).
    const SegData& last = sd_.back();
    for (int n = 0; n < last.M; ++n)
        addE(last.offU + n, last.offV + n, Cplx(1, 0));

    sys.bt->factor();
    return sys;
}

static double unitPowerAmp(const MufflerSolver::SegData& s, const SolverConfig& cfg,
                           double f, int mode) {
    // P = 1/2 * Re(kx/(rho omega)) |A|^2 N2 = 1 W
    double omega = 2 * PI * f;
    double kx = s.kx[mode].real();
    double n2 = (mode == 0) ? s.h : s.h / 2.0;
    return std::sqrt(2 * cfg.rho * omega / (kx * n2));
}

// u_s is the right-going amplitude at the segment's LEFT face; referencing it
// at the port's physical section (the OUTER face) adds propagation e^{-jkx L}.
static Cplx toOuterRight(const MufflerSolver::SegData& s, int mode, Cplx uFace) {
    return uFace * std::exp(Cplx(0, -1) * s.kx[mode] * s.L);
}
// v_s is the left-going amplitude at the segment's RIGHT face; referencing at
// the first segment's outer (left) face adds e^{-jkx L} over the segment.
static Cplx toOuterLeft(const MufflerSolver::SegData& s, int mode, Cplx vFace) {
    return vFace * std::exp(Cplx(0, -1) * s.kx[mode] * s.L);
}

std::vector<Cplx> MufflerSolver::solveExcitation(const System& sys, int dir,
                                                 int incMode, double f) const {
    std::vector<Cplx> b(sys.n, Cplx(0, 0));
    if (dir < 0) {
        const SegData& s = sd_[0];
        b[s.offV + incMode] = unitPowerAmp(s, cfg_, f, incMode);
    } else {
        const SegData& s = sd_.back();
        b[s.offU + incMode] = unitPowerAmp(s, cfg_, f, incMode);
    }
    sys.bt->solveInPlace(b);
    return b;
}

Cplx MufflerSolver::pressureAt(const SegData& s, const std::vector<Cplx>& x,
                               double xp, double yp) const {
    // u at left face -> propagates as u e^{-jkx xp}; v at right face ->
    // v e^{+jkx (xp-L)}.
    Cplx p(0, 0);
    for (int n = 0; n < s.M; ++n) {
        Cplx u = x[s.offU + n];
        Cplx v = x[s.offV + n];
        Cplx right = std::exp(Cplx(0, -1) * s.kx[n] * xp);
        Cplx left = std::exp(Cplx(0, 1) * s.kx[n] * (xp - s.L));
        double phi = std::cos(s.ky[n] * (yp - s.y0));
        p += (u * right + v * left) * phi;
    }
    return p;
}

MufflerSolver::Sblocks MufflerSolver::scattering(double f) const {
    System sys = assemble(f);
    const SegData& sl = sd_[0];
    const SegData& sr = sd_.back();
    int mL = 0, mR = 0;
    for (int n = 0; n < sl.M; ++n) if (sl.prop[n]) ++mL;
    for (int n = 0; n < sr.M; ++n) if (sr.prop[n]) ++mR;
    Sblocks S;
    S.mL = mL; S.mR = mR;
    S.SLL.assign((size_t)mL * mL, 0);
    S.SLR.assign((size_t)mR * mL, 0);
    S.SRL.assign((size_t)mL * mR, 0);
    S.SRR.assign((size_t)mR * mR, 0);

    for (int m = 0; m < mL; ++m) {
        auto x = solveExcitation(sys, -1, m, f);
        for (int i = 0; i < mL; ++i) {
            double aLi = unitPowerAmp(sl, cfg_, f, i);
            S.SLL[(size_t)i * mL + m] =
                toOuterLeft(sl, i, x[sl.offV + i]) / aLi;
        }
        for (int i = 0; i < mR; ++i) {
            double aR = unitPowerAmp(sr, cfg_, f, i);
            S.SRL[(size_t)i * mL + m] =
                toOuterRight(sr, i, x[sr.offU + i]) / aR;
        }
    }
    for (int m = 0; m < mR; ++m) {
        auto x = solveExcitation(sys, +1, m, f);
        for (int i = 0; i < mR; ++i) {
            double aRi = unitPowerAmp(sr, cfg_, f, i);
            S.SRR[(size_t)i * mR + m] =
                toOuterRight(sr, i, x[sr.offU + i]) / aRi;
        }
        for (int i = 0; i < mL; ++i) {
            double aL = unitPowerAmp(sl, cfg_, f, i);
            S.SLR[(size_t)i * mR + m] =
                toOuterLeft(sl, i, x[sl.offV + i]) / aL;
        }
    }
    return S;
}

FreqResult MufflerSolver::solve(double f) const {
    System sys = assemble(f);
    const SegData& sl = sd_[0];
    const SegData& sr = sd_.back();
    int mL = 0, mR = 0;
    for (int n = 0; n < sl.M; ++n) if (sl.prop[n]) ++mL;
    for (int n = 0; n < sr.M; ++n) if (sr.prop[n]) ++mR;

    FreqResult out;
    out.f = f;
    out.nPropLeft = mL;
    out.nPropRight = mR;
    out.left.modes.resize(mL);
    out.right.modes.resize(mR);
    for (int i = 0; i < mL; ++i) out.left.modes[i].n = i;
    for (int i = 0; i < mR; ++i) out.right.modes[i].n = i;

    auto probeSeg = [&](double xp) -> int {
        for (int j = 0; j < nSeg_; ++j)
            if (xp >= cfg_.segs[j].xL - 1e-12 && xp <= cfg_.segs[j].xR + 1e-12)
                return j;
        return -1;
    };
    out.probes.resize(cfg_.probes.size());
    for (size_t k = 0; k < cfg_.probes.size(); ++k) {
        out.probes[k].x = cfg_.probes[k].x;
        out.probes[k].y = cfg_.probes[k].y;
    }

    // ---- left-port excitation: unit-power plane wave (mode 0) ----
    {
        auto x = solveExcitation(sys, -1, 0, f);
        double sum = 0;
        for (int i = 0; i < mL; ++i) {
            double aL = unitPowerAmp(sl, cfg_, f, i);
            Cplx z = toOuterLeft(sl, i, x[sl.offV + i]) / aL;
            auto& mi = out.left.modes[i];
            mi.amp = z; mi.phase = std::arg(z);
            mi.kx = sl.kx[i].real(); mi.ky = sl.ky[i]; mi.propagating = true;
            mi.power = std::norm(z);
            sum += mi.power;
        }
        out.left.totalPower = sum;
        sum = 0;
        for (int i = 0; i < mR; ++i) {
            double aR = unitPowerAmp(sr, cfg_, f, i);
            Cplx z = toOuterRight(sr, i, x[sr.offU + i]) / aR;
            auto& mi = out.right.modes[i];
            mi.amp = z; mi.phase = std::arg(z);
            mi.kx = sr.kx[i].real(); mi.ky = sr.ky[i]; mi.propagating = true;
            mi.power = std::norm(z);
            sum += mi.power;
        }
        out.right.totalPower = sum;
        out.powerBalance = std::abs(out.left.totalPower + out.right.totalPower - 1.0);
        for (size_t k = 0; k < cfg_.probes.size(); ++k) {
            int j = probeSeg(cfg_.probes[k].x);
            if (j < 0) throw std::runtime_error("probe x outside domain");
            out.probes[k].pL = pressureAt(sd_[j], x,
                                          cfg_.probes[k].x - cfg_.segs[j].xL,
                                          cfg_.probes[k].y);
        }
    }
    // ---- right-port excitation: unit-power plane wave, probes only ----
    {
        auto x = solveExcitation(sys, +1, 0, f);
        for (size_t k = 0; k < cfg_.probes.size(); ++k) {
            int j = probeSeg(cfg_.probes[k].x);
            out.probes[k].pR = pressureAt(sd_[j], x,
                                          cfg_.probes[k].x - cfg_.segs[j].xL,
                                          cfg_.probes[k].y);
        }
    }
    return out;
}

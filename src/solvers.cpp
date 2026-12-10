// solvers.cpp — implementations of the RK4, Strang/ADI stiff splitting,
// fully-coupled BDF+Newton and Cahn-Hilliard engines.
#include "solvers.hpp"

namespace rd {

// ===========================================================================
// Stability estimates
// ===========================================================================
double reactionJacRowNormMax(const Grid& g, const Model& m, const Vec& u) {
    const int ns = m.ns;
    Vec J(static_cast<size_t>(ns) * ns, 0.0);
    double worst = 0.0;
    for (int i = 0; i < g.nx; ++i) {
        for (int j = 0; j < g.ny; ++j) {
            int id = g.id(i, j);
            const double* up = u.empty() ? nullptr : &u[static_cast<size_t>(id) * ns];
            Vec zero(static_cast<size_t>(ns));
            const double* zp = up ? up : zero.data();
            m.reactionJac(zp, 0.0, g.x(i), g.y(j), J.data());
            for (int r = 0; r < ns; ++r) {
                double row = 0.0;
                for (int c = 0; c < ns; ++c)
                    row += std::fabs(J[static_cast<size_t>(r) * ns + c]);
                worst = std::max(worst, row);
            }
        }
    }
    return worst;
}

double explicitStableDt(const Grid& g, const Model& m, double safety) {
    Vec D = m.diffusivity();
    double lamDiff = 0.0;
    for (double d : D)
        lamDiff = std::max(lamDiff, d * (4.0 / (g.hx * g.hx) + 4.0 / (g.hy * g.hy)));
    double jr = reactionJacRowNormMax(g, m, Vec{});
    // RK4 real negative-axis stability limit is ~2.78; use 2.5 as the working
    // boundary and multiply by the caller safety factor.
    const double rk4Boundary = 2.5;
    double dtDiff = lamDiff > 1e-300 ? rk4Boundary / lamDiff : 1e100;
    double dtReac = jr > 1e-300 ? rk4Boundary / jr : 1e100;
    return safety * std::min(dtDiff, dtReac);
}

// ===========================================================================
// Explicit RK4
// ===========================================================================
RK4Stepper::RK4Stepper(const Grid& g, const Model& m)
    : g_(g), m_(m), ns_(m.ns), n_(g.nNodes() * m.ns),
      k1_(n_, 0.0), k2_(n_, 0.0), k3_(n_, 0.0), k4_(n_, 0.0),
      tmp_(n_, 0.0), scalar_(g.nNodes(), 0.0), lap_(g.nNodes(), 0.0) {}

void RK4Stepper::rhs(const Vec& u, double t, Vec& f) {
    std::fill(f.begin(), f.end(), 0.0);
    Vec D = m_.diffusivity();
    // Diffusion: one scalar Laplacian per species.
    for (int s = 0; s < ns_; ++s) {
        for (int id = 0; id < g_.nNodes(); ++id)
            scalar_[id] = u[static_cast<size_t>(id) * ns_ + s];
        g_.laplacian2(scalar_, lap_);
        for (int id = 0; id < g_.nNodes(); ++id)
            f[static_cast<size_t>(id) * ns_ + s] += D[s] * lap_[id];
    }
    // Reaction (added on top of diffusion).
    for (int i = 0; i < g_.nx; ++i) {
        for (int j = 0; j < g_.ny; ++j) {
            int id = g_.id(i, j);
            const double* up = &u[static_cast<size_t>(id) * ns_];
            double rf[4] = {0, 0, 0, 0};
            m_.reaction(up, t, g_.x(i), g_.y(j), rf);
            for (int s = 0; s < ns_; ++s)
                f[static_cast<size_t>(id) * ns_ + s] += rf[s];
        }
    }
    // Dirichlet boundary components are pinned: their RHS is zero so RK
    // stages do not move them; the driver re-applies the pin anyway.
    if (g_.bcx == BC::Dirichlet || g_.bcy == BC::Dirichlet) {
        for (int i = 0; i < g_.nx; ++i) {
            for (int j = 0; j < g_.ny; ++j) {
                bool onB = (i == 0 || i == g_.nx - 1 || j == 0 || j == g_.ny - 1);
                if (!onB) continue;
                for (int s = 0; s < ns_; ++s)
                    f[static_cast<size_t>(g_.id(i, j)) * ns_ + s] = 0.0;
            }
        }
    }
    ++rhsCount_;
}

bool RK4Stepper::step(Vec& u, double t, double dt) {
    rhs(u, t, k1_);
    for (int i = 0; i < n_; ++i) tmp_[i] = u[i] + 0.5 * dt * k1_[i];
    rhs(tmp_, t + 0.5 * dt, k2_);
    for (int i = 0; i < n_; ++i) tmp_[i] = u[i] + 0.5 * dt * k2_[i];
    rhs(tmp_, t + 0.5 * dt, k3_);
    for (int i = 0; i < n_; ++i) tmp_[i] = u[i] + dt * k3_[i];
    rhs(tmp_, t + dt, k4_);
    for (int i = 0; i < n_; ++i)
        u[i] += (dt / 6.0) * (k1_[i] + 2.0 * k2_[i] + 2.0 * k3_[i] + k4_[i]);
    return isFiniteAll(u);
}

// ===========================================================================
// Stiff Strang + ADI splitting
// ===========================================================================
SplitStepper::SplitStepper(const Grid& g, const Model& m)
    : g_(g), m_(m), ns_(m.ns), N_(g.nNodes()),
      field_(N_, 0.0), lapDir_(N_, 0.0), rhsLine_(std::max(g.nx, g.ny), 0.0),
      solLine_(std::max(g.nx, g.ny), 0.0), workA_(std::max(g.nx, g.ny), 0.0),
      workB_(std::max(g.nx, g.ny), 0.0), workC_(std::max(g.nx, g.ny), 0.0),
      star_(N_, 0.0), lxStar_(N_, 0.0) {
    require(ns_ <= 4, "SplitStepper supports at most 4 species");
}

// One cell reaction advance over h with a self-starting 2nd-order L-stable
// pair: CN (trapezoidal) over q=h/2 followed by BDF2 over q using the
// (old, mid) history. Both stages are solved by damped Newton on the tiny
// ns x ns dense system with the analytic Jacobian. The per-cell routine
// `newtonReactionStage` is file-local below.
namespace {

bool newtonReactionStage(const Model& m, int ns, const double* uGuess,
                         double tStage, double x, double y,
                         const double* histA, const double* histB,
                         double q, int kind, double* result, long& iters) {
    // kind 0: CN stage. Residual r = x - histA - q/2 (R(histA) + R(x)).
    //         Jacobian dr/dx = I - q/2 J(x).
    // kind 1: BDF2 stage with uniform step q, history histA=u(t),
    //         histB=u(t+q), unknown x=u(t+2q). Scaled residual
    //         r = 3x - 4 histB + histA - 2q R(x).
    //         Jacobian = 3I - 2q J(x).
    double fHist[4] = {0, 0, 0, 0};
    if (kind == 0) m.reaction(histA, tStage - q, x, y, fHist);

    double xcur[4];
    for (int k = 0; k < ns; ++k) xcur[k] = uGuess[k];

    for (int it = 0; it < 16; ++it) {
        double fx[4] = {0, 0, 0, 0};
        double J[16] = {0};
        m.reaction(xcur, tStage, x, y, fx);
        m.reactionJac(xcur, tStage, x, y, J);

        double r[4];
        double A[16];
        for (int k = 0; k < ns; ++k) {
            if (kind == 0) {
                r[k] = xcur[k] - histA[k] - 0.5 * q * (fHist[k] + fx[k]);
                for (int j = 0; j < ns; ++j)
                    A[k * ns + j] = (k == j ? 1.0 : 0.0) - 0.5 * q * J[k * ns + j];
            } else {
                r[k] = 3.0 * xcur[k] - 4.0 * histB[k] + histA[k] - 2.0 * q * fx[k];
                for (int j = 0; j < ns; ++j)
                    A[k * ns + j] = (k == j ? 3.0 : 0.0) - 2.0 * q * J[k * ns + j];
            }
        }
        double rn = 0.0, xn = 0.0;
        for (int k = 0; k < ns; ++k) {
            rn = std::max(rn, std::fabs(r[k]));
            xn = std::max(xn, std::fabs(xcur[k]));
        }

        double rhs[4];
        for (int k = 0; k < ns; ++k) rhs[k] = -r[k];
        double Asave[16];
        std::copy(A, A + ns * ns, Asave);
        if (!denseSolveSmall(ns, A, rhs)) return false;
        double dn = 0.0;
        for (int k = 0; k < ns; ++k) dn = std::max(dn, std::fabs(rhs[k]));
        ++iters;

        if (dn <= 1e-12 * (1.0 + xn) && it > 0) {
            // Correction tiny: accept current iterate.
            for (int k = 0; k < ns; ++k) result[k] = xcur[k];
            return true;
        }

        // Damped Newton with residual-norm line search.
        double lam = 1.0;
        bool accepted = false;
        for (int bt = 0; bt < 10; ++bt) {
            double xTry[4];
            bool finite = true;
            for (int k = 0; k < ns; ++k) {
                xTry[k] = xcur[k] + lam * rhs[k];
                if (!std::isfinite(xTry[k])) finite = false;
            }
            if (finite) {
                double fT[4] = {0, 0, 0, 0};
                m.reaction(xTry, tStage, x, y, fT);
                double rTn = 0.0;
                for (int k = 0; k < ns; ++k) {
                    double rT;
                    if (kind == 0)
                        rT = xTry[k] - histA[k] - 0.5 * q * (fHist[k] + fT[k]);
                    else
                        rT = 3.0 * xTry[k] - 4.0 * histB[k] + histA[k] - 2.0 * q * fT[k];
                    rTn = std::max(rTn, std::fabs(rT));
                }
                double target = rn * (1.0 - 1e-4 * lam) + 1e-13 * (1.0 + rn);
                if (rTn <= target) {
                    for (int k = 0; k < ns; ++k) xcur[k] = xTry[k];
                    accepted = true;
                    break;
                }
            }
            lam *= 0.5;
        }
        if (!accepted) {
            // Last resort: take the undamped step if finite (linear/stiff
            // models normally converge in one Newton correction).
            for (int k = 0; k < ns; ++k) xcur[k] += rhs[k];
            if (!std::isfinite(xcur[0])) return false;
        }
        (void)Asave;
    }
    // Reached max iterations: accept best-effort current state only if finite.
    for (int k = 0; k < ns; ++k)
        if (!std::isfinite(xcur[k])) return false;
    for (int k = 0; k < ns; ++k) result[k] = xcur[k];
    return true;
}

} // namespace

void SplitStepper::reactionAdvanceCell(Vec& u, double t0, double h) {
    for (int i = 0; i < g_.nx; ++i) {
        for (int j = 0; j < g_.ny; ++j) {
            bool onB = (g_.bcx == BC::Dirichlet || g_.bcy == BC::Dirichlet) &&
                       (i == 0 || i == g_.nx - 1 || j == 0 || j == g_.ny - 1);
            if (onB) continue; // pinned boundary stays at the BC value
            int id = g_.id(i, j);
            int base = id * ns_;
            double u0[4], mid[4], end[4];
            for (int s = 0; s < ns_; ++s) u0[s] = u[base + s];
            double q = 0.5 * h;
            long it0 = 0, it1 = 0;
            bool ok1 = newtonReactionStage(m_, ns_, u0, t0 + q, g_.x(i), g_.y(j),
                                           u0, nullptr, q, 0, mid, it0);
            reactionCellSolves += 1;
            newtonIterations += it0;
            if (!ok1) {
                // Signal failure via NaN so the driver stops cleanly.
                for (int s = 0; s < ns_; ++s) u[base + s] = std::numeric_limits<double>::quiet_NaN();
                return;
            }
            bool ok2 = newtonReactionStage(m_, ns_, mid, t0 + h, g_.x(i), g_.y(j),
                                           u0, mid, q, 1, end, it1);
            reactionCellSolves += 1;
            newtonIterations += it1;
            if (!ok2) {
                for (int s = 0; s < ns_; ++s) u[base + s] = std::numeric_limits<double>::quiet_NaN();
                return;
            }
            for (int s = 0; s < ns_; ++s) u[base + s] = end[s];
        }
    }
}

bool SplitStepper::step(Vec& u, double t, double dt) {
    reactionAdvanceCell(u, t, 0.5 * dt);
    if (!isFiniteAll(u)) return false;
    diffusionADI(u, dt);
    if (!isFiniteAll(u)) return false;
    reactionAdvanceCell(u, t + 0.5 * dt, 0.5 * dt);
    return isFiniteAll(u);
}

void SplitStepper::lapX(const Vec& field, Vec& out) const {
    for (int i = 0; i < g_.nx; ++i) {
        for (int j = 0; j < g_.ny; ++j) {
            int c = g_.id(i, j);
            double uc = field[c];
            double lx = 0.0;
            if (g_.bcx == BC::Periodic) {
                int im = (i - 1 + g_.nx) % g_.nx;
                int ip = (i + 1) % g_.nx;
                lx = (field[g_.id(ip, j)] - 2.0 * uc + field[g_.id(im, j)]) / (g_.hx * g_.hx);
            } else if (g_.bcx == BC::Neumann) {
                if (i == 0) lx = 2.0 * (field[g_.id(1, j)] - uc) / (g_.hx * g_.hx);
                else if (i == g_.nx - 1)
                    lx = 2.0 * (field[g_.id(g_.nx - 2, j)] - uc) / (g_.hx * g_.hx);
                else
                    lx = (field[g_.id(i + 1, j)] - 2.0 * uc + field[g_.id(i - 1, j)]) /
                         (g_.hx * g_.hx);
            } else {
                lx = (i == 0 || i == g_.nx - 1) ? 0.0
                     : (field[g_.id(i + 1, j)] - 2.0 * uc + field[g_.id(i - 1, j)]) /
                           (g_.hx * g_.hx);
            }
            out[c] = lx;
        }
    }
}

void SplitStepper::lapY(const Vec& field, Vec& out) const {
    for (int i = 0; i < g_.nx; ++i) {
        for (int j = 0; j < g_.ny; ++j) {
            int c = g_.id(i, j);
            double uc = field[c];
            double ly = 0.0;
            if (g_.bcy == BC::Periodic) {
                int jm = (j - 1 + g_.ny) % g_.ny;
                int jp = (j + 1) % g_.ny;
                ly = (field[g_.id(i, jp)] - 2.0 * uc + field[g_.id(i, jm)]) / (g_.hy * g_.hy);
            } else if (g_.bcy == BC::Neumann) {
                if (j == 0) ly = 2.0 * (field[g_.id(i, 1)] - uc) / (g_.hy * g_.hy);
                else if (j == g_.ny - 1)
                    ly = 2.0 * (field[g_.id(i, g_.ny - 2)] - uc) / (g_.hy * g_.hy);
                else
                    ly = (field[g_.id(i, j + 1)] - 2.0 * uc + field[g_.id(i, j - 1)]) /
                         (g_.hy * g_.hy);
            } else {
                ly = (j == 0 || j == g_.ny - 1) ? 0.0
                     : (field[g_.id(i, j + 1)] - 2.0 * uc + field[g_.id(i, j - 1)]) /
                           (g_.hy * g_.hy);
            }
            out[c] = ly;
        }
    }
}

// X sweep: solve (I - a D Lx) u* = base + a D Ly(base), one line per j.
void SplitStepper::adiXLine(const Vec& base, const Vec& ly, double D, double a,
                            Vec& outStar) {
    const int n = g_.nx;
    double q = a * D / (g_.hx * g_.hx);
    for (int j = 0; j < g_.ny; ++j) {
        for (int i = 0; i < n; ++i) {
            int c = g_.id(i, j);
            rhsLine_[i] = base[c] + a * D * ly[c];
            solLine_[i] = 0.0;
            workA_[i] = 0.0; // lower
            workB_[i] = 1.0; // diag
            workC_[i] = 0.0; // upper
        }
        bool ok = true;
        if (g_.bcx == BC::Periodic) {
            for (int i = 0; i < n; ++i) workB_[i] = 1.0 + 2.0 * q;
            for (int i = 1; i < n; ++i) workA_[i] = -q;
            for (int i = 0; i < n - 1; ++i) workC_[i] = -q;
            ok = cyclicTriSolve(workA_, workB_, workC_, -q, -q, rhsLine_);
        } else if (g_.bcx == BC::Neumann) {
            for (int i = 0; i < n; ++i) workB_[i] = 1.0 + 2.0 * q;
            workC_[0] = -2.0 * q;
            workA_[n - 1] = -2.0 * q;
            for (int i = 1; i < n - 1; ++i) {
                workA_[i] = -q;
                workC_[i] = -q;
            }
            ok = thomasSolve(workA_, workB_, workC_, rhsLine_);
        } else {
            // Dirichlet: solve interior nodes i=1..n-2 with boundary values
            // taken from `base` (the pinned state).
            int m = n - 2;
            Vec lo(m, 0.0), di(m, 0.0), up(m, 0.0), rr(m, 0.0);
            for (int k = 0; k < m; ++k) {
                int i = k + 1;
                di[k] = 1.0 + 2.0 * q;
                if (k > 0) lo[k] = -q;
                if (k < m - 1) up[k] = -q;
                rr[k] = rhsLine_[i];
                if (i == 1) rr[k] += q * base[g_.id(0, j)];
                if (i == n - 2) rr[k] += q * base[g_.id(n - 1, j)];
            }
            ok = thomasSolve(lo, di, up, rr);
            for (int k = 0; k < m; ++k) outStar[g_.id(k + 1, j)] = rr[k];
            outStar[g_.id(0, j)] = base[g_.id(0, j)];
            outStar[g_.id(n - 1, j)] = base[g_.id(n - 1, j)];
            adiLineSolves += 1;
            continue;
        }
        if (!ok) {
            for (int i = 0; i < n; ++i) outStar[g_.id(i, j)] = std::numeric_limits<double>::quiet_NaN();
            return;
        }
        for (int i = 0; i < n; ++i) outStar[g_.id(i, j)] = rhsLine_[i];
        adiLineSolves += 1;
    }
}

// Y sweep: solve (I - a D Ly) u^{n+1} = star + a D Lx(star), one line per i.
void SplitStepper::adiYLine(const Vec& star, const Vec& lxStar, double D, double a,
                            Vec& out) {
    const int n = g_.ny;
    double q = a * D / (g_.hy * g_.hy);
    for (int i = 0; i < g_.nx; ++i) {
        for (int j = 0; j < n; ++j) {
            int c = g_.id(i, j);
            rhsLine_[j] = star[c] + a * D * lxStar[c];
            solLine_[j] = 0.0;
            workA_[j] = 0.0;
            workB_[j] = 1.0;
            workC_[j] = 0.0;
        }
        bool ok = true;
        if (g_.bcy == BC::Periodic) {
            for (int j = 0; j < n; ++j) workB_[j] = 1.0 + 2.0 * q;
            for (int j = 1; j < n; ++j) workA_[j] = -q;
            for (int j = 0; j < n - 1; ++j) workC_[j] = -q;
            ok = cyclicTriSolve(workA_, workB_, workC_, -q, -q, rhsLine_);
        } else if (g_.bcy == BC::Neumann) {
            for (int j = 0; j < n; ++j) workB_[j] = 1.0 + 2.0 * q;
            workC_[0] = -2.0 * q;
            workA_[n - 1] = -2.0 * q;
            for (int j = 1; j < n - 1; ++j) {
                workA_[j] = -q;
                workC_[j] = -q;
            }
            ok = thomasSolve(workA_, workB_, workC_, rhsLine_);
        } else {
            int m = n - 2;
            Vec lo(m, 0.0), di(m, 0.0), up(m, 0.0), rr(m, 0.0);
            for (int k = 0; k < m; ++k) {
                int j = k + 1;
                di[k] = 1.0 + 2.0 * q;
                if (k > 0) lo[k] = -q;
                if (k < m - 1) up[k] = -q;
                rr[k] = rhsLine_[j];
                if (j == 1) rr[k] += q * star[g_.id(i, 0)];
                if (j == n - 2) rr[k] += q * star[g_.id(i, n - 1)];
            }
            ok = thomasSolve(lo, di, up, rr);
            for (int k = 0; k < m; ++k) out[g_.id(i, k + 1)] = rr[k];
            out[g_.id(i, 0)] = star[g_.id(i, 0)];
            out[g_.id(i, n - 1)] = star[g_.id(i, n - 1)];
            adiLineSolves += 1;
            continue;
        }
        if (!ok) {
            for (int j = 0; j < n; ++j) out[g_.id(i, j)] = std::numeric_limits<double>::quiet_NaN();
            return;
        }
        for (int j = 0; j < n; ++j) out[g_.id(i, j)] = rhsLine_[j];
        adiLineSolves += 1;
    }
}

void SplitStepper::diffusionADI(Vec& u, double dt) {
    Vec Ds = m_.diffusivity();
    double a = 0.5 * dt;
    for (int s = 0; s < ns_; ++s) {
        for (int id = 0; id < N_; ++id) field_[id] = u[static_cast<size_t>(id) * ns_ + s];
        lapY(field_, lapDir_);
        adiXLine(field_, lapDir_, Ds[s], a, star_);
        lapX(star_, lxStar_);
        adiYLine(star_, lxStar_, Ds[s], a, field_);
        for (int id = 0; id < N_; ++id) u[static_cast<size_t>(id) * ns_ + s] = field_[id];
    }
}

// ===========================================================================
// Fully-coupled BDF + Newton + banded LU
// ===========================================================================
namespace {
const std::vector<double>& bdfCoeffs(int order) {
    static const std::vector<std::vector<double>> c = {
        {1.0, -1.0},                                  // BDF1 (backward Euler)
        {1.5, -2.0, 0.5},                             // BDF2
        {11.0 / 6.0, -3.0, 1.5, -1.0 / 3.0},          // BDF3
        {25.0 / 12.0, -4.0, 3.0, -4.0 / 3.0, 0.25}    // BDF4
    };
    return c[std::min(4, std::max(1, order)) - 1];
}
} // namespace

BDFRunner::BDFRunner(CoupledSystem& sys, int order)
    : sys_(sys), order_(std::min(4, std::max(1, order))) {}

void BDFRunner::initialize(const Vec& u0, double t0, double dt,
                          const std::vector<Vec>* preloadPast) {
    dt_ = dt;
    tCur_ = t0;
    stepIdx_ = 0;
    preloaded_ = (preloadPast != nullptr);
    hist_.clear();
    cached_ = false;
    Acache_.reset();
    pivCache_.clear();
    if (preloadPast) {
        hist_.push_back(u0);
        for (const Vec& p : *preloadPast) hist_.push_back(p);
    } else {
        hist_.push_back(u0);
    }
}

bool BDFRunner::newtonSolve(Vec& x, double tNew, int p, const Vec& histTerm) {
    const int n = sys_.n;
    const auto& c = bdfCoeffs(p);
    const double alpha = c[0] / dt_;
    const VecInt& pins = sys_.pinnedIndices();

    Vec R(n), f(n), rhs(n), delta(n);
    BandMatrix A(n, sys_.kl, sys_.ku);

    for (int it = 0; it < 18; ++it) {
        sys_.rhs(tNew, x, f);
        for (int i = 0; i < n; ++i)
            R[i] = alpha * x[i] - f[i] + histTerm[i];
        for (int r : pins) R[r] = 0.0;

        double rn = maxAbs(R);
        double xn = maxAbs(x);

        bool useCache = sys_.frozenJacobian() && cached_;
        if (!useCache) {
            A.zero();
            sys_.jacobian(A, tNew, x);
            for (double& v : A.a) v = -v;
            for (int i = 0; i < n; ++i) A.add(i, i, alpha);
            for (int r : pins) {
                int j0 = std::max(0, r - A.HB);
                int j1 = std::min(n - 1, r + A.HB);
                for (int j = j0; j <= j1; ++j) A.set(r, j, 0.0);
                A.set(r, r, 1.0);
            }
            if (!A.factorize(pivCache_)) return false;
            if (sys_.frozenJacobian()) {
                Acache_ = std::make_unique<BandMatrix>(std::move(A));
                cached_ = true;
            }
        }

        for (int i = 0; i < n; ++i) rhs[i] = -R[i];
        if (cached_) Acache_->solve(pivCache_, rhs, delta);
        else A.solve(pivCache_, rhs, delta);
        ++newtonIters_;

        double dn = maxAbs(delta);
        if (dn <= 1e-12 * (1.0 + xn) && it >= 1) {
            sys_.applyPins(x, tNew);
            return true;
        }

        // Damped Newton update with residual line search.
        double lam = 1.0;
        bool accepted = false;
        for (int bt = 0; bt < 10; ++bt) {
            Vec xTry = x;
            for (int i = 0; i < n; ++i) xTry[i] += lam * delta[i];
            sys_.applyPins(xTry, tNew);
            if (isFiniteAll(xTry)) {
                Vec fT(n), RT(n);
                sys_.rhs(tNew, xTry, fT);
                for (int i = 0; i < n; ++i)
                    RT[i] = alpha * xTry[i] - fT[i] + histTerm[i];
                for (int r : pins) RT[r] = 0.0;
                double rTn = maxAbs(RT);
                if (rTn <= rn * (1.0 - 1e-4 * lam) + 1e-13 * (1.0 + rn)) {
                    x.swap(xTry);
                    accepted = true;
                    break;
                }
            }
            lam *= 0.5;
        }
        if (!accepted) {
            for (int i = 0; i < n; ++i) x[i] += delta[i];
            sys_.applyPins(x, tNew);
            if (!isFiniteAll(x)) return false;
        }
        sys_.applyPins(x, tNew);
    }
    // Newton did not reach the correction tolerance: report failure rather
    // than advancing with an unconverged state.
    return false;
}

bool BDFRunner::step(Vec& u) {
    ++stepIdx_;
    // Preloaded exact history allows full order from the first step; otherwise
    // ramp BDF1 -> BDF2 -> ... -> order with the available history.
    int p = preloaded_ ? order_ : std::min(order_, stepIdx_);
    const auto& c = bdfCoeffs(p);
    int n = sys_.n;
    Vec histTerm(n, 0.0);
    for (int j = 1; j <= p; ++j) {
        const Vec& h = hist_[j - 1];
        double cj = c[j];
        for (int i = 0; i < n; ++i) histTerm[i] += cj * h[i];
    }
    for (int i = 0; i < n; ++i) histTerm[i] /= dt_;

    Vec x = u;
    double tNew = tCur_ + dt_;
    if (!newtonSolve(x, tNew, p, histTerm)) return false;

    hist_.insert(hist_.begin(), x);
    if (static_cast<int>(hist_.size()) > order_)
        hist_.resize(static_cast<size_t>(order_));
    tCur_ = tNew;
    u.swap(x);
    return true;
}

// ===========================================================================
// Model <-> CoupledSystem adapter
// ===========================================================================
ModelCoupledSystem::ModelCoupledSystem(const Grid& g, const Model& m)
    : g_(g), m_(m), ns_(m.ns),
      scalar_(g.nNodes(), 0.0), lap_(g.nNodes(), 0.0),
      jr_(static_cast<size_t>(m.ns) * m.ns, 0.0) {
    n = g.nNodes() * m.ns;
    kl = g.ny * m.ns;
    ku = g.ny * m.ns;
    if (g.bcx == BC::Dirichlet || g.bcy == BC::Dirichlet) {
        for (int i = 0; i < g.nx; ++i)
            for (int j = 0; j < g.ny; ++j) {
                bool onB = (i == 0 || i == g.nx - 1 || j == 0 || j == g.ny - 1);
                if (!onB) continue;
                int base = g.id(i, j) * m.ns;
                for (int s = 0; s < m.ns; ++s) pins_.push_back(base + s);
            }
    }
}

void ModelCoupledSystem::rhs(double t, const Vec& u, Vec& f) {
    std::fill(f.begin(), f.end(), 0.0);
    Vec D = m_.diffusivity();
    for (int s = 0; s < ns_; ++s) {
        for (int id = 0; id < g_.nNodes(); ++id)
            scalar_[id] = u[static_cast<size_t>(id) * ns_ + s];
        g_.laplacian2(scalar_, lap_);
        for (int id = 0; id < g_.nNodes(); ++id)
            f[static_cast<size_t>(id) * ns_ + s] += D[s] * lap_[id];
    }
    for (int i = 0; i < g_.nx; ++i)
        for (int j = 0; j < g_.ny; ++j) {
            int id = g_.id(i, j);
            const double* up = &u[static_cast<size_t>(id) * ns_];
            double rf[4] = {0, 0, 0, 0};
            m_.reaction(up, t, g_.x(i), g_.y(j), rf);
            for (int s = 0; s < ns_; ++s)
                f[static_cast<size_t>(id) * ns_ + s] += rf[s];
        }
}

void ModelCoupledSystem::jacobian(BandMatrix& J, double t, const Vec& u) {
    Vec D = m_.diffusivity();
    // Diffusion Jacobian: per-species 5-point stencil.
    for (int s = 0; s < ns_; ++s) {
        double d = D[s];
        for (int i = 0; i < g_.nx; ++i) {
            for (int j = 0; j < g_.ny; ++j) {
                int r = g_.id(i, j) * ns_ + s;
                double hx2 = g_.hx * g_.hx, hy2 = g_.hy * g_.hy;
                auto addX = [&](int ii, double coef) {
                    int c = g_.id(ii, j) * ns_ + s;
                    J.add(r, c, d * coef);
                };
                if (g_.bcx == BC::Periodic) {
                    addX((i + 1) % g_.nx, 1.0 / hx2);
                    addX((i - 1 + g_.nx) % g_.nx, 1.0 / hx2);
                    J.add(r, r, -2.0 * d / hx2);
                } else if (g_.bcx == BC::Neumann) {
                    if (i == 0) {
                        addX(1, 2.0 / hx2);
                        J.add(r, r, -2.0 * d / hx2);
                    } else if (i == g_.nx - 1) {
                        addX(g_.nx - 2, 2.0 / hx2);
                        J.add(r, r, -2.0 * d / hx2);
                    } else {
                        addX(i + 1, 1.0 / hx2);
                        addX(i - 1, 1.0 / hx2);
                        J.add(r, r, -2.0 * d / hx2);
                    }
                } else {
                    if (i > 0 && i < g_.nx - 1) {
                        addX(i + 1, 1.0 / hx2);
                        addX(i - 1, 1.0 / hx2);
                        J.add(r, r, -2.0 * d / hx2);
                    }
                }
                auto addY = [&](int jj, double coef) {
                    int c = g_.id(i, jj) * ns_ + s;
                    J.add(r, c, d * coef);
                };
                if (g_.bcy == BC::Periodic) {
                    addY((j + 1) % g_.ny, 1.0 / hy2);
                    addY((j - 1 + g_.ny) % g_.ny, 1.0 / hy2);
                    J.add(r, r, -2.0 * d / hy2);
                } else if (g_.bcy == BC::Neumann) {
                    if (j == 0) {
                        addY(1, 2.0 / hy2);
                        J.add(r, r, -2.0 * d / hy2);
                    } else if (j == g_.ny - 1) {
                        addY(g_.ny - 2, 2.0 / hy2);
                        J.add(r, r, -2.0 * d / hy2);
                    } else {
                        addY(j + 1, 1.0 / hy2);
                        addY(j - 1, 1.0 / hy2);
                        J.add(r, r, -2.0 * d / hy2);
                    }
                } else {
                    if (j > 0 && j < g_.ny - 1) {
                        addY(j + 1, 1.0 / hy2);
                        addY(j - 1, 1.0 / hy2);
                        J.add(r, r, -2.0 * d / hy2);
                    }
                }
            }
        }
    }
    // Reaction Jacobian: local ns x ns blocks.
    for (int i = 0; i < g_.nx; ++i)
        for (int j = 0; j < g_.ny; ++j) {
            int id = g_.id(i, j);
            int base = id * ns_;
            const double* up = &u[static_cast<size_t>(id) * ns_];
            m_.reactionJac(up, t, g_.x(i), g_.y(j), jr_.data());
            for (int s = 0; s < ns_; ++s)
                for (int sp = 0; sp < ns_; ++sp)
                    J.add(base + s, base + sp, jr_[static_cast<size_t>(s) * ns_ + sp]);
        }
}

void ModelCoupledSystem::applyPins(Vec& u, double) const {
    // Default pin value is 0; experiments that need nonzero Dirichlet values
    // can derive a subclass. Built-in production runs use periodic/Neumann.
    for (int r : pins_) u[r] = 0.0;
}

// ===========================================================================
// Cahn-Hilliard solver
// ===========================================================================
CHSolver::CHSolver(const Grid& g, double eps, double S)
    : g_(g), eps_(eps), S_(S),
      gprime_(g.nNodes(), 0.0), lq_(g.nNodes(), 0.0),
      rhs_(g.nNodes(), 0.0), x_(g.nNodes(), 0.0) {}

void CHSolver::assembleLBand(BandMatrix& L) const {
    const int n = g_.nNodes();
    L = BandMatrix(n, g_.ny, g_.ny);
    for (int i = 0; i < g_.nx; ++i) {
        for (int j = 0; j < g_.ny; ++j) {
            int r = g_.id(i, j);
            double hx2 = g_.hx * g_.hx, hy2 = g_.hy * g_.hy;
            if (g_.bcx == BC::Periodic) {
                L.add(r, g_.id((i + 1) % g_.nx, j), 1.0 / hx2);
                L.add(r, g_.id((i - 1 + g_.nx) % g_.nx, j), 1.0 / hx2);
                L.add(r, r, -2.0 / hx2);
            } else if (g_.bcx == BC::Neumann) {
                if (i == 0) {
                    L.add(r, g_.id(1, j), 2.0 / hx2);
                    L.add(r, r, -2.0 / hx2);
                } else if (i == g_.nx - 1) {
                    L.add(r, g_.id(g_.nx - 2, j), 2.0 / hx2);
                    L.add(r, r, -2.0 / hx2);
                } else {
                    L.add(r, g_.id(i + 1, j), 1.0 / hx2);
                    L.add(r, g_.id(i - 1, j), 1.0 / hx2);
                    L.add(r, r, -2.0 / hx2);
                }
            } else {
                if (i > 0 && i < g_.nx - 1) {
                    L.add(r, g_.id(i + 1, j), 1.0 / hx2);
                    L.add(r, g_.id(i - 1, j), 1.0 / hx2);
                    L.add(r, r, -2.0 / hx2);
                }
            }
            if (g_.bcy == BC::Periodic) {
                L.add(r, g_.id(i, (j + 1) % g_.ny), 1.0 / hy2);
                L.add(r, g_.id(i, (j - 1 + g_.ny) % g_.ny), 1.0 / hy2);
                L.add(r, r, -2.0 / hy2);
            } else if (g_.bcy == BC::Neumann) {
                if (j == 0) {
                    L.add(r, g_.id(i, 1), 2.0 / hy2);
                    L.add(r, r, -2.0 / hy2);
                } else if (j == g_.ny - 1) {
                    L.add(r, g_.id(i, g_.ny - 2), 2.0 / hy2);
                    L.add(r, r, -2.0 / hy2);
                } else {
                    L.add(r, g_.id(i, j + 1), 1.0 / hy2);
                    L.add(r, g_.id(i, j - 1), 1.0 / hy2);
                    L.add(r, r, -2.0 / hy2);
                }
            } else {
                if (j > 0 && j < g_.ny - 1) {
                    L.add(r, g_.id(i, j + 1), 1.0 / hy2);
                    L.add(r, g_.id(i, j - 1), 1.0 / hy2);
                    L.add(r, r, -2.0 / hy2);
                }
            }
        }
    }
}

bool CHSolver::prepare(double dt) {
    dt_ = dt;
    const int n = g_.nNodes();
    BandMatrix L(n, g_.ny, g_.ny);
    assembleLBand(L);

    A_ = BandMatrix(n, 2 * g_.ny, 2 * g_.ny);
    for (int i = 0; i < n; ++i) A_.add(i, i, 1.0);
    // -dt S L
    for (int r = 0; r < n; ++r) {
        int c0 = std::max(0, r - g_.ny);
        int c1 = std::min(n - 1, r + g_.ny);
        for (int c = c0; c <= c1; ++c) {
            double v = L.get(r, c);
            if (v != 0.0) A_.add(r, c, -dt_ * S_ * v);
        }
    }
    // dt eps^2 L^2 (explicit band multiplication of the boundary-aware L).
    double eps2 = eps_ * eps_;
    for (int r = 0; r < n; ++r) {
        int c0 = std::max(0, r - 2 * g_.ny);
        int c1 = std::min(n - 1, r + 2 * g_.ny);
        for (int c = c0; c <= c1; ++c) {
            double s = 0.0;
            int k0 = std::max({0, r - g_.ny, c - g_.ny});
            int k1 = std::min({n - 1, r + g_.ny, c + g_.ny});
            for (int k = k0; k <= k1; ++k)
                s += L.get(r, k) * L.get(k, c);
            if (s != 0.0) A_.add(r, c, dt_ * eps2 * s);
        }
    }
    factorOk = A_.factorize(piv_);
    return factorOk;
}

bool CHSolver::step(Vec& phi) {
    if (!factorOk) return false;
    const int n = g_.nNodes();
    // g'(phi^n) - S phi^n, then apply L.
    for (int id = 0; id < n; ++id) {
        double p = phi[id];
        gprime_[id] = p * p * p - p - S_ * p;
    }
    g_.laplacian2(gprime_, lq_);
    for (int id = 0; id < n; ++id) rhs_[id] = phi[id] + dt_ * lq_[id];
    A_.solve(piv_, rhs_, x_);
    if (!isFiniteAll(x_)) return false;
    phi.swap(x_);
    ++solveCount;
    return true;
}

double CHSolver::mass(const Vec& phi) const { return g_.mass(phi); }

double CHSolver::energy(const Vec& phi) const {
    double e = eps_ * eps_ * 0.5 * g_.gradientEnergy(phi);
    for (int i = 0; i < g_.nx; ++i)
        for (int j = 0; j < g_.ny; ++j) {
            double p = phi[g_.id(i, j)];
            double F = 0.25 * (p * p - 1.0) * (p * p - 1.0);
            e += g_.weight2D(i, j) * F;
        }
    return e;
}

} // namespace rd

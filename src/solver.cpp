#include "solver.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <cstdio>
#include <stdexcept>

namespace {
constexpr double kFloor = 0.0;
}

Simulation::Simulation(const Config &cfg) : cfg_(cfg) {
    grid_.build(cfg_);
    initialize();
    symmetric_ = grid_.symmetricX && cfg_.symmetryProjection;
}

void Simulation::initialize() {
    const std::size_t n = grid_.cells();
    u_.assign(n, 0.0);
    v_.assign(n, 0.0);

    std::vector<double> seedU(grid_.nz, 0.0);
    if (cfg_.seed.valid) {
        // Amount per cell, normalised so the depth integral of the added
        // mobile species is amp regardless of the grid resolution.
        double norm = 0.0;
        for (int j = 0; j < grid_.nz; ++j) {
            double d = (grid_.zc[j] - cfg_.seed.zc) / cfg_.seed.sigma;
            seedU[j] = std::exp(-0.5 * d * d);
            norm += seedU[j] * grid_.dz;
        }
        for (int j = 0; j < grid_.nz; ++j)
            seedU[j] = (norm > 0.0) ? cfg_.seed.amp * seedU[j] / norm : 0.0;
    }

    for (int j = 0; j < grid_.nz; ++j) {
        double frac = 1.0;
        bool restricted = grid_.x0[j] > 0.0 || grid_.x1[j] < grid_.Lx;
        double cAmp = grid_.cmodeAmp[j];
        int cN = grid_.cmodeN[j];
        for (int i = 0; i < grid_.nx; ++i) {
            double f = restricted
                       ? aperture_fraction(i * grid_.dx, (i + 1) * grid_.dx, grid_.x0[j], grid_.x1[j])
                       : 1.0;
            (void)frac;
            std::size_t k = grid_.index(i, j);
            double u = grid_.u0[j] * f + seedU[j];
            if (cN > 0 && cAmp != 0.0)
                u += cAmp * std::cos(cN * M_PI * grid_.xc[i] / grid_.Lx);
            u_[k] = u;
            v_[k] = grid_.v0[j] * f;
        }
    }

    double mu = 0.0, mv = 0.0;
    for (std::size_t k = 0; k < n; ++k) { mu += u_[k]; mv += v_[k]; }
    initialMass_ = (mu + mv) * grid_.dx * grid_.dz;

    std::size_t m = (std::size_t)std::max(grid_.nx, grid_.nz);
    old_.assign(m, 0.0);
    rhs_.assign(m, 0.0);
    cprime_.assign(m, 0.0);
    flux_.assign(m, 0.0);
}

double Simulation::cellPhi(int i, int j) const {
    std::size_t k = grid_.index(i, j);
    double total = u_[k] + v_[k];
    if (!(total > 0.0)) return 0.0;
    double p = v_[k] / total;
    return std::min(1.0, std::max(0.0, p));
}

double Simulation::cellPhiAt(double x, double z) const {
    // Cell-centred bilinear interpolation with clamping at the edges.
    double fx = x / grid_.dx - 0.5;
    double fz = z / grid_.dz - 0.5;
    int i0 = (int)std::floor(fx);
    int j0 = (int)std::floor(fz);
    double tx = fx - i0, tz = fz - j0;
    auto phiClamp = [&](int i, int j) {
        i = std::min(grid_.nx - 1, std::max(0, i));
        j = std::min(grid_.nz - 1, std::max(0, j));
        return cellPhi(i, j);
    };
    double p00 = phiClamp(i0, j0), p10 = phiClamp(i0 + 1, j0);
    double p01 = phiClamp(i0, j0 + 1), p11 = phiClamp(i0 + 1, j0 + 1);
    return (p00 * (1 - tx) + p10 * tx) * (1 - tz) + (p01 * (1 - tx) + p11 * tx) * tz;
}

void Simulation::react(double dt, double itop, double ibot) {
    for (int j = 0; j < grid_.nz; ++j) {
        // Vertical attenuation is per row; the horizontal aperture is per
        // column, so the two must be combined cell by cell.
        double baseTop = itop * grid_.attTop[j];
        double baseBot = ibot * grid_.attBot[j];
        double kdark = grid_.kdark[j];
        if (baseTop == 0.0 && baseBot == 0.0 && kdark == 0.0) continue;
        for (int i = 0; i < grid_.nx; ++i) {
            std::size_t k = grid_.index(i, j);
            double U = u_[k];
            if (!(U > 0.0)) continue;
            double light = baseTop * grid_.axTop[i] + baseBot * grid_.axBot[i];
            double e = (grid_.kappa[j] * light + kdark) * dt;
            if (!(e > 0.0)) continue;
            double V = v_[k];
            double total = U + V;
            // Exact solution of dV = e (total - V): V' = total-(total-V)e^{-e}.
            double Vn = total - (total - V) * std::exp(-e);
            if (Vn < 0.0) { Vn = 0.0; ++repairs_; }
            if (Vn > total) { Vn = total; ++repairs_; }
            u_[k] = total - Vn;
            v_[k] = Vn;
        }
    }
}

// Solve one line of the implicit diffusion system.  src holds the old values
// (length n), flux[k] is the transport coefficient across the face between
// cell k and k+1 (length n-1).  theta in [0.5,1]: 0.5 Crank-Nicolson, 1
// backward Euler.  Returns false if the solution has a negative value.
bool Simulation::solveLine(const double *src, double *dst, int n, const double *flux,
                           double theta, double *cprime) const {
    if (n == 1) { dst[0] = src[0]; return true; }
    // System: (I + theta*L) x = (I - (1-theta)*L) src with the no-flux
    // operator L acting along the line.  Build the two ends explicitly.
    // Forward sweep; cprime already provided.
    double denom;
    // Row 0: main = 1 + theta*flux[0], super = -theta*flux[0].
    denom = 1.0 + theta * flux[0];
    cprime[0] = -theta * flux[0] / denom;
    dst[0] = (src[0] + (1.0 - theta) * flux[0] * (src[1] - src[0])) / denom;
    for (int k = 1; k < n; ++k) {
        double am = flux[k - 1];
        double ap = (k + 1 < n) ? flux[k] : 0.0;
        double main = 1.0 + theta * (am + ap);
        double sub = -theta * am;
        // Right-hand side: src + (1-theta) * (flux[k-1]*(src[k-1]-src[k])
        //                                    + flux[k]*(src[k+1]-src[k]))
        double r = src[k];
        if (1.0 - theta > 0.0) {
            r += (1.0 - theta) * (am * (src[k - 1] - src[k]) + ap * ((k + 1 < n) ? (src[k + 1] - src[k]) : 0.0));
        }
        denom = main - sub * cprime[k - 1];
        if (k + 1 < n) cprime[k] = -theta * ap / denom;
        dst[k] = (r - sub * dst[k - 1]) / denom;
    }
    for (int k = n - 2; k >= 0; --k) dst[k] -= cprime[k] * dst[k + 1];
    for (int k = 0; k < n; ++k)
        if (dst[k] < kFloor) return false;
    return true;
}

void Simulation::diffuseAxis(bool alongX, double dt, double theta) {
    const int nx = grid_.nx, nz = grid_.nz;
    if (alongX) {
        for (int j = 0; j < nz; ++j) {
            double D = grid_.Dx[j];
            if (!(D > 0.0)) continue;
            int n = nx;
            double s = D * dt / (grid_.dx * grid_.dx);
            for (int k = 0; k + 1 < n; ++k) flux_[k] = s;
            for (int i = 0; i < n; ++i) old_[i] = u_[grid_.index(i, j)];
            bool ok = solveLine(old_.data(), rhs_.data(), n, flux_.data(), theta, cprime_.data());
            if (!ok && theta < 1.0) {
                usedFallback_ = true;
                ok = solveLine(old_.data(), rhs_.data(), n, flux_.data(), 1.0, cprime_.data());
            }
            for (int i = 0; i < n; ++i) u_[grid_.index(i, j)] = std::max(kFloor, rhs_[i]);
        }
    } else {
        for (int i = 0; i < nx; ++i) {
            int n = nz;
            bool any = false;
            for (int j = 0; j + 1 < n; ++j) {
                double s = grid_.Dface[j] * dt / (grid_.dz * grid_.dz);
                flux_[j] = s;
                if (s > 0.0) any = true;
            }
            if (!any) continue;
            for (int j = 0; j < n; ++j) old_[j] = u_[grid_.index(i, j)];
            bool ok = solveLine(old_.data(), rhs_.data(), n, flux_.data(), theta, cprime_.data());
            if (!ok && theta < 1.0) {
                usedFallback_ = true;
                ok = solveLine(old_.data(), rhs_.data(), n, flux_.data(), 1.0, cprime_.data());
            }
            for (int j = 0; j < n; ++j) u_[grid_.index(i, j)] = std::max(kFloor, rhs_[j]);
        }
    }
}

void Simulation::enforceSymmetry() {
    if (!symmetric_) return;
    const int nx = grid_.nx;
    for (int j = 0; j < grid_.nz; ++j)
        for (int i = 0; i < nx / 2; ++i) {
            int m = nx - 1 - i;
            std::size_t a = grid_.index(i, j), b = grid_.index(m, j);
            double ua = 0.5 * (u_[a] + u_[b]);
            double va = 0.5 * (v_[a] + v_[b]);
            u_[a] = u_[b] = ua;
            v_[a] = v_[b] = va;
        }
}

void Simulation::step(double dt, double itop, double ibot) {
    // Strang splitting: half reaction, full diffusion (each axis), half
    // reaction.  The exact exponential reaction update is positivity
    // preserving; diffusion is implicit and conserves the total to round-off.
    react(0.5 * dt, itop, ibot);
    diffuseAxis(true, dt, 0.5);
    diffuseAxis(false, dt, 0.5);
    react(0.5 * dt, itop, ibot);
    enforceSymmetry();
    t_ += dt;
    ++steps_;
}

void Simulation::runAll(const SnapshotFn &onSnapshot) {
    std::vector<double> snaps = cfg_.snapshotTimes;
    std::sort(snaps.begin(), snaps.end());
    snaps.erase(std::unique(snaps.begin(), snaps.end(),
                            [](double a, double b) { return std::fabs(a - b) < 1e-12; }),
                snaps.end());
    double nextPeriodic = (cfg_.snapshotInterval > 0.0) ? cfg_.snapshotInterval : 0.0;
    std::size_t si = 0;
    // A stage boundary and an explicit snapshot can fall on the same instant.
    // Report each instant once so the observation table has no duplicate rows.
    double lastReportTime = -std::numeric_limits<double>::infinity();
    auto report = [&]() {
        if (!onSnapshot) return;
        if (std::fabs(t_ - lastReportTime) < 1e-9) return;
        lastReportTime = t_;
        onSnapshot(*this);
    };

    for (const auto &s : cfg_.stages) {
        if (!(s.duration > 0.0)) { report(); continue; }
        lastStageDt_ = cfg_.dt_max;
        int n = (int)std::ceil(s.duration / cfg_.dt_max);
        n = std::max(n, std::max(1, cfg_.min_steps));
        if (cfg_.max_steps_per_stage > 0 && n > cfg_.max_steps_per_stage) {
            n = cfg_.max_steps_per_stage;
            if (!warnedStepCap_) {
                std::fprintf(stderr,
                             "warning: stage requires more than max_steps=%d steps; "
                             "the step is capped and time accuracy may degrade\n",
                             cfg_.max_steps_per_stage);
                warnedStepCap_ = true;
            }
        }
        lastStageSteps_ = n;
        lastStageDt_ = s.duration / n;
        double dt = s.duration / n;
        for (int k = 0; k < n; ++k) {
            double f0 = (double)k / n, f1 = (double)(k + 1) / n;
            double itop = s.itop0 + (s.itop1 - s.itop0) * 0.5 * (f0 + f1);
            double ibot = s.ibot0 + (s.ibot1 - s.ibot0) * 0.5 * (f0 + f1);
            step(dt, itop, ibot);
            while (si < snaps.size() && snaps[si] <= t_ + 1e-12) {
                report();
                ++si;
            }
            while (cfg_.snapshotInterval > 0.0 && nextPeriodic <= t_ + 1e-12) {
                report();
                nextPeriodic += cfg_.snapshotInterval;
            }
        }
        report();
    }
}

MassAccount Simulation::massAccount() const {
    MassAccount m;
    const int nx = grid_.nx, nz = grid_.nz;
    double mu = 0.0, mv = 0.0;
    double minu = std::numeric_limits<double>::infinity();
    double minv = std::numeric_limits<double>::infinity();
    for (std::size_t k = 0; k < u_.size(); ++k) {
        mu += u_[k];
        mv += v_[k];
        minu = std::min(minu, u_[k]);
        minv = std::min(minv, v_[k]);
    }
    double cellArea = grid_.dx * grid_.dz;
    m.massU = mu * cellArea;
    m.massV = mv * cellArea;
    m.mass = m.massU + m.massV;
    m.minU = minu;
    m.minV = minv;
    m.symmetryMeasured = grid_.symmetricX;
    // Always measure, even when the illumination is not symmetric, so that
    // "not symmetric by design" is distinguishable from "symmetric to round
    // off".  The caller can compare with symmetricMeasured.
    {
        double asym = 0.0;
        for (int j = 0; j < nz; ++j)
            for (int i = 0; i < nx / 2; ++i) {
                int mi = nx - 1 - i;
                double a = u_[grid_.index(i, j)] + v_[grid_.index(i, j)];
                double b = u_[grid_.index(mi, j)] + v_[grid_.index(mi, j)];
                asym = std::max(asym, std::fabs(a - b));
            }
        m.maxAsymX = asym;
    }
    return m;
}

CureSegment Simulation::cureRow(int j) const {
    CureSegment seg;
    const int nx = grid_.nx, nz = grid_.nz;
    if (j < 0 || j >= nz || nx < 2) return seg;
    bool haveRise = false;
    for (int i = 0; i + 1 < nx; ++i) {
        double p0 = cellPhi(i, j), p1 = cellPhi(i + 1, j);
        double x0 = (i + 0.5) * grid_.dx, x1 = (i + 1.5) * grid_.dx;
        if (!haveRise && p0 < cfg_.cure_threshold && p1 >= cfg_.cure_threshold) {
            double t = (cfg_.cure_threshold - p0) / (p1 - p0);
            seg.left = x0 + t * (x1 - x0);
            seg.hasLeft = true;
            haveRise = true;
        }
        if (haveRise && p0 >= cfg_.cure_threshold && p1 < cfg_.cure_threshold) {
            double t = (cfg_.cure_threshold - p0) / (p1 - p0);
            seg.right = x0 + t * (x1 - x0);
            seg.hasRight = true;
        }
    }
    // If the whole row is cured, report the sample edges as the band limits.
    if (!seg.hasLeft && cellPhi(0, j) >= cfg_.cure_threshold) {
        seg.left = 0.0; seg.hasLeft = true;
    }
    if (!seg.hasRight && cellPhi(nx - 1, j) >= cfg_.cure_threshold) {
        seg.right = grid_.Lx; seg.hasRight = true;
    }
    return seg;
}

CureSegment Simulation::cureColumn(int i) const {
    CureSegment seg;
    const int nx = grid_.nx, nz = grid_.nz;
    if (i < 0 || i >= nx || nz < 2) return seg;
    bool haveRise = false;
    for (int j = 0; j + 1 < nz; ++j) {
        double p0 = cellPhi(i, j), p1 = cellPhi(i, j + 1);
        double z0 = (j + 0.5) * grid_.dz, z1 = (j + 1.5) * grid_.dz;
        if (!haveRise && p0 < cfg_.cure_threshold && p1 >= cfg_.cure_threshold) {
            double t = (cfg_.cure_threshold - p0) / (p1 - p0);
            seg.left = z0 + t * (z1 - z0);
            seg.hasLeft = true;
            haveRise = true;
        }
        if (haveRise && p0 >= cfg_.cure_threshold && p1 < cfg_.cure_threshold) {
            double t = (cfg_.cure_threshold - p0) / (p1 - p0);
            seg.right = z0 + t * (z1 - z0);
            seg.hasRight = true;
        }
    }
    if (!seg.hasLeft && cellPhi(i, 0) >= cfg_.cure_threshold) { seg.left = 0.0; seg.hasLeft = true; }
    if (!seg.hasRight && cellPhi(i, nz - 1) >= cfg_.cure_threshold) { seg.right = grid_.H; seg.hasRight = true; }
    return seg;
}

CureInfo Simulation::cureInfo() const {
    CureInfo info;
    const int nx = grid_.nx, nz = grid_.nz;
    if (nx < 2 || nz < 2) {
        // Degenerate grids fall back to counting whole cells.
        for (int j = 0; j < nz; ++j)
            for (int i = 0; i < nx; ++i)
                if (cellPhi(i, j) >= cfg_.cure_threshold) {
                    info.area += grid_.dx * grid_.dz;
                    ++info.cells;
                    info.any = true;
                }
        info.fraction = info.area / (grid_.Lx * grid_.H);
        return info;
    }
    // Sub-cell area: the cured fraction is treated as bilinearly varying
    // between cell centres and the threshold contour is integrated exactly on
    // that interpolation.  A whole-cell count would overstate the area by
    // roughly half a cell along the boundary, so refining the grid would
    // visibly change the answer - precisely the artefact that must not be
    // hidden by a coarser output.  See the gridconv check.
    double xmin = 1e300, xmax = -1e300, zmin = 1e300, zmax = -1e300;
    // Integrate over each cell by subdividing the bilinear patch into a
    // triangle fan and clipping each triangle against phi >= threshold.  The
    // area of the clipped polygon is computed with the shoelace formula.  This
    // is exact for a linear interpolant on each triangle.
    auto clipArea = [&](double p0, double p1, double p2) {
        // Triangle with corners (in cell-local coordinates) and given values.
        const double tri[3][2] = {{0.0, 0.0}, {1.0, 0.0}, {0.0, 1.0}};
        const double val[3] = {p0, p1, p2};
        const double t = cfg_.cure_threshold;
        int n = 0;
        double poly[8][2];
        for (int e = 0; e < 3; ++e) {
            int a = e, b = (e + 1) % 3;
            double va = val[a], vb = val[b];
            bool ina = va >= t, inb = vb >= t;
            if (ina) { poly[n][0] = tri[a][0]; poly[n][1] = tri[a][1]; ++n; }
            if (ina != inb) {
                double s = (t - va) / (vb - va);
                poly[n][0] = tri[a][0] + s * (tri[b][0] - tri[a][0]);
                poly[n][1] = tri[a][1] + s * (tri[b][1] - tri[a][1]);
                ++n;
            }
        }
        if (n < 3) return 0.0;
        double area = 0.0;
        for (int k = 0; k < n; ++k) {
            int k2 = (k + 1) % n;
            area += poly[k][0] * poly[k2][1] - poly[k2][0] * poly[k][1];
        }
        return std::fabs(area) * 0.5;
    };
    for (int j = 0; j + 1 < nz; ++j)
        for (int i = 0; i + 1 < nx; ++i) {
            double p00 = cellPhi(i, j), p10 = cellPhi(i + 1, j);
            double p01 = cellPhi(i, j + 1), p11 = cellPhi(i + 1, j + 1);
            // Split the bilinear patch into two triangles; each has a linear
            // interpolant.
            double f = clipArea(p00, p10, p01) + clipArea(p11, p10, p01);
            info.area += f * grid_.dx * grid_.dz;
            if (p00 >= cfg_.cure_threshold || p10 >= cfg_.cure_threshold ||
                p01 >= cfg_.cure_threshold || p11 >= cfg_.cure_threshold) {
                info.any = true;
                xmin = std::min(xmin, (i + 0.5) * grid_.dx);
                xmax = std::max(xmax, (i + 1.5) * grid_.dx);
                zmin = std::min(zmin, (j + 0.5) * grid_.dz);
                zmax = std::max(zmax, (j + 1.5) * grid_.dz);
            }
        }
    // Count whole cells for a separate, resolution-dependent diagnostic.
    for (int j = 0; j < nz; ++j)
        for (int i = 0; i < nx; ++i)
            if (cellPhi(i, j) >= cfg_.cure_threshold) ++info.cells;
    info.fraction = info.area / (grid_.Lx * grid_.H);
    if (info.any) { info.xmin = xmin; info.xmax = xmax; info.zmin = zmin; info.zmax = zmax; }
    return info;
}

double Simulation::workingBytes() const {
    double bytes = 0.0;
    bytes += u_.size() * sizeof(double);
    bytes += v_.size() * sizeof(double);
    bytes += (old_.size() + rhs_.size() + cprime_.size() + flux_.size()) * sizeof(double);
    bytes += (grid_.D.size() + grid_.Dx.size() + grid_.kappa.size() + grid_.kdark.size() +
              grid_.u0.size() + grid_.v0.size() + grid_.x0.size() + grid_.x1.size() +
              grid_.cmodeAmp.size() + grid_.attTop.size() + grid_.attBot.size() + grid_.Dface.size() +
              grid_.Dxface.size()) * sizeof(double);
    bytes += (grid_.axTop.size() + grid_.axBot.size() + grid_.xc.size() + grid_.zc.size()) * sizeof(double);
    bytes += grid_.cmodeN.size() * sizeof(int);
    return bytes;
}

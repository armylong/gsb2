#include "grid.h"

#include <algorithm>
#include <stdexcept>

double aperture_fraction(double x0, double x1, double a, double b) {
    double w = x1 - x0;
    if (!(w > 0.0)) return 0.0;
    double lo = std::max(x0, a);
    double hi = std::min(x1, b);
    double f = (hi - lo) / w;
    if (f < 0.0) f = 0.0;
    if (f > 1.0) f = 1.0;
    return f;
}

namespace {

// Exact average of exp(-alpha*(z - zcell_top)) over one cell of thickness dz,
// where alpha may vary per cell.  Computing the integral analytically for a
// constant alpha within the cell removes the O(alpha*dz) bias that a
// midpoint rule introduces when the coating absorbs strongly in a thin layer.
double cellAverageAttenuation(double alpha, double dz) {
    double a = alpha * dz;
    if (std::fabs(a) < 1e-8) return 1.0 - 0.5 * a + a * a / 6.0;
    return (1.0 - std::exp(-a)) / a;
}

} // namespace

void Grid::build(const Config &cfg) {
    nx = cfg.nx;
    nz = cfg.nz;
    Lx = cfg.Lx;
    H = cfg.H;
    dx = Lx / nx;
    dz = H / nz;

    xc.resize(nx);
    zc.resize(nz);
    for (int i = 0; i < nx; ++i) xc[i] = (i + 0.5) * dx;
    for (int j = 0; j < nz; ++j) zc[j] = (j + 0.5) * dz;

    D.assign(nz, 0.0);
    Dx.assign(nz, 0.0);
    kappa.assign(nz, 0.0);
    kdark.assign(nz, 0.0);
    u0.assign(nz, 0.0);
    v0.assign(nz, 0.0);
    x0.assign(nz, 0.0);
    x1.assign(nz, Lx);
    cmodeAmp.assign(nz, 0.0);
    cmodeN.assign(nz, 0);
    attTop.assign(nz, 1.0);
    attBot.assign(nz, 1.0);

    // The cell average of the top illumination is prod_{k<j} exp(-alpha_k dz)
    // times the self-cell average.  Accumulate the running optical depth.
    double depth = 0.0;
    for (int j = 0; j < nz; ++j) {
        const Layer *l = cfg.layer_at(zc[j]);
        if (!l) throw std::runtime_error("grid: no layer at z");
        D[j] = l->D;
        Dx[j] = l->Dx;
        kappa[j] = l->kappa;
        kdark[j] = l->kdark;
        u0[j] = l->U0;
        v0[j] = l->V0;
        if (l->has_xrange) { x0[j] = l->x0; x1[j] = l->x1; }
        cmodeAmp[j] = l->cx;
        cmodeN[j] = l->cn;
        attTop[j] = std::exp(-depth) * cellAverageAttenuation(l->alpha, dz);
        depth += l->alpha * dz;
    }
    opticalDepth = depth;

    // Accumulate from the bottom upward for the bottom-surface beam.
    depth = 0.0;
    for (int j = nz - 1; j >= 0; --j) {
        const Layer *l = cfg.layer_at(zc[j]);
        attBot[j] = std::exp(-depth) * cellAverageAttenuation(l->alpha, dz);
        depth += l->alpha * dz;
    }

    auto fill = [&](const Aperture &a, std::vector<double> &ax) {
        ax.assign(nx, 0.0);
        if (!a.valid) {
            // An unset aperture means the whole surface is illuminated.
            std::fill(ax.begin(), ax.end(), 1.0);
            return;
        }
        if (a.sigma > 0.0) {
            // Gaussian beam: the cell average is the difference of the
            // cumulative normal over the cell edges, normalised so the peak
            // is one.
            auto Phi = [](double t) { return 0.5 * std::erfc(-t / std::sqrt(2.0)); };
            double norm = std::sqrt(2.0) * a.sigma * std::sqrt(M_PI);
            for (int i = 0; i < nx; ++i) {
                double lo = (i * dx - a.xc) / a.sigma;
                double hi = ((i + 1) * dx - a.xc) / a.sigma;
                double avg = (Phi(hi) - Phi(lo)) * a.sigma * std::sqrt(2.0 * M_PI) / dx;
                (void)norm;
                ax[i] = std::min(1.0, std::max(0.0, avg));
            }
        } else {
            double b = std::min(Lx, a.xc + 0.5 * a.w);
            double l0 = std::max(0.0, a.xc - 0.5 * a.w);
            for (int i = 0; i < nx; ++i)
                ax[i] = aperture_fraction((i) * dx, (i + 1) * dx, l0, b);
        }
    };
    fill(cfg.top, axTop);
    fill(cfg.bottom, axBot);

    // Mirror symmetry about Lx/2 requires every symmetric pair of columns to
    // see the same total illumination window and the same initial charge.
    symmetricX = true;
    const double eps = 1e-12;
    for (int i = 0; i < nx; ++i) {
        int m = nx - 1 - i;
        if (std::fabs(axTop[i] - axTop[m]) > eps) { symmetricX = false; break; }
        if (std::fabs(axBot[i] - axBot[m]) > eps) { symmetricX = false; break; }
    }
    if (symmetricX) {
        for (int j = 0; j < nz; ++j) {
            // The initial charge window must mirror onto itself.
            if (std::fabs((x0[j] + x1[j]) - Lx) > 1e-9) { symmetricX = false; break; }
            // cos(n pi x/Lx) mirrors to (-1)^n times itself, so an odd mode
            // is antisymmetric and must not be projected away.
            if (cmodeAmp[j] != 0.0 && (cmodeN[j] % 2) != 0) { symmetricX = false; break; }
        }
    }

    Dface.assign(nz > 1 ? nz - 1 : 0, 0.0);
    for (int j = 0; j + 1 < nz; ++j) {
        double a = D[j], b = D[j + 1];
        Dface[j] = (a + b > 0.0) ? 2.0 * a * b / (a + b) : 0.0;
    }
    Dxface.assign(nz, 0.0);
    for (int j = 0; j < nz; ++j) Dxface[j] = Dx[j];
}

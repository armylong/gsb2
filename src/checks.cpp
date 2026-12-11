#include "checks.h"

#include "config.h"
#include "solver.h"

#include <cmath>
#include <cstdio>
#include <vector>

namespace {

Config baseConfig(double Lx, double H, int nx, int nz) {
    Config c;
    c.Lx = Lx;
    c.H = H;
    c.nx = nx;
    c.nz = nz;
    c.dt_max = 1e-2;
    c.min_steps = 1;
    c.cure_threshold = 0.5;
    return c;
}

// Locate the depth where phi crosses the threshold, scanning from the top.
// A falling crossing (cured at the surface, uncured deeper) is the usual
// shape for a single top beam; a rising crossing is used if the surface is
// not yet cured.
double crossoverDepth(const Simulation &sim, int column, double threshold, bool fromTop) {
    const Grid &g = sim.grid();
    if (!fromTop) return -1.0;
    for (int j = 0; j + 1 < g.nz; ++j) {
        double p0 = sim.cellPhi(column, j);
        double p1 = sim.cellPhi(column, j + 1);
        if (p0 >= threshold && p1 < threshold) {
            double t = (threshold - p0) / (p1 - p0);
            return (j + 0.5 + t) * g.dz;
        }
    }
    if (sim.cellPhi(column, g.nz - 1) >= threshold) return g.H;
    return -1.0;
}

} // namespace

// ---------------------------------------------------------------------------
// Short-time diffusion.  A Gaussian depth profile of the mobile species
// spreads into an otherwise idle layer.  With no reaction and boundaries far
// from the charge, the point concentration has the exact form
//
//   u(z,t) = C0 * s0/s(t) * exp(-(z-zc)^2 / (2 s(t)^2)),
//   s(t)^2 = s0^2 + 2 D t.
//
// We probe a handful of depths and compare cell values with the analytic
// value; the tolerance is 1% relative.
int runDiffusionCheck() {
    const double H = 200.0;
    const int nz = 2048;          // dz = 0.0977 um
    const double sigma0 = 2.0;
    const double D = 0.05;
    const double C0 = 1.0;
    const double tEnd = 2.0;
    const double zc = 0.5 * H;
    Config c = baseConfig(1.0, H, 1, nz);
    Layer l;
    l.z0 = 0.0; l.z1 = H;
    l.D = D; l.Dx = 0.0;
    l.kappa = 0.0; l.alpha = 0.0;
    l.U0 = 0.0; l.V0 = 0.0; l.has_initial = true;
    c.layers.push_back(l);
    // The Gaussian seed is normalised so its depth integral is amp.  To get a
    // peak concentration C0 we need amp = C0 * sigma0 * sqrt(2 pi).
    c.seed.valid = true;
    c.seed.zc = zc;
    c.seed.sigma = sigma0;
    c.seed.amp = C0 * sigma0 * std::sqrt(2.0 * M_PI);
    Stage s;
    s.duration = tEnd;
    s.itop0 = s.itop1 = 0.0;
    s.ibot0 = s.ibot1 = 0.0;
    c.stages.push_back(s);
    c.dt_max = 0.001;

    Simulation sim(c);
    double m0 = sim.initialMass();
    sim.runAll({});

    const Grid &g = sim.grid();
    double sigmaT2 = sigma0 * sigma0 + 2.0 * D * tEnd;
    double sigmaT = std::sqrt(sigmaT2);
    double peak = C0 * sigma0 / sigmaT;
    double maxErr = 0.0;
    // Probe depths where the value is a meaningful fraction of the peak.
    const double offsets[] = {-1.5, -0.75, 0.0, 0.75, 1.5};
    for (double off : offsets) {
        double z = zc + off * sigmaT;
        int j = std::min(g.nz - 1, std::max(0, (int)(z / g.dz)));
        // Compare against the analytic solution evaluated at the cell centre,
        // not at the nominal offset: that removes the O(dz/sigma) sampling
        // bias and leaves only the discretisation error of the scheme.
        double zcell = g.zc[j];
        double ref = C0 * sigma0 / sigmaT * std::exp(-(zcell - zc) * (zcell - zc) / (2.0 * sigmaT2));
        double got = sim.cellU(0, j);
        double err = std::fabs(got - ref) / ref;
        if (std::getenv("PX_VERBOSE")) std::fprintf(stderr, "  off %+0.3f ref %.9f got %.9f err %.3e\n", off, ref, got, err);
        maxErr = std::max(maxErr, err);
    }
    double massErr = std::fabs(sim.massAccount().mass - m0) / m0;
    std::printf("diffusion  max_point_rel_error %.6e  mass_rel_error %.3e  peak %.6f\n",
                maxErr, massErr, peak);
    return (maxErr <= 0.01 && massErr <= 1e-6) ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Uniform illumination with optical absorption.  With a single top beam and
// no diffusion the reacted fraction is, in closed form,
//
//   phi(z,t) = 1 - exp(-kappa * I0 * exp(-alpha z) * t),
//
// so the depth at which phi reaches one half is
//
//   z50 = ln(kappa I0 t / ln 2) / alpha.
//
// Both the point values and the 50% boundary are checked to 1% relative.
// A second sub-case flips the reaction rate by six decades in a lower layer
// and checks the same closed form there.
int runUniformCheck() {
    const double H = 10.0;
    const int nz = 2000;
    const double alpha = 0.7;     // e-folding depth ~1.43 um
    const double kappa = 2.0;
    const double I0 = 1.0;
    const double tEnd = 0.8;

    Config c = baseConfig(2.0, H, 2, nz);
    Layer l;
    l.z0 = 0.0; l.z1 = H;
    l.D = 0.0; l.Dx = 0.0;
    l.kappa = kappa; l.alpha = alpha;
    l.U0 = 1.0; l.V0 = 0.0; l.has_initial = true;
    c.layers.push_back(l);
    Stage s;
    s.duration = tEnd;
    s.itop0 = s.itop1 = I0;
    s.ibot0 = s.ibot1 = 0.0;
    c.stages.push_back(s);
    c.dt_max = 0.001;             // exposure per step is tiny, exact update
    c.min_steps = 20;

    Simulation sim(c);
    sim.runAll({});
    const Grid &g = sim.grid();

    double maxErr = 0.0;
    const double depths[] = {0.2, 0.8, 1.5, 2.5, 4.0};
    for (double z : depths) {
        int j = std::min(g.nz - 1, std::max(0, (int)(z / g.dz)));
        double zcell = g.zc[j];
        double ref = 1.0 - std::exp(-kappa * I0 * std::exp(-alpha * zcell) * tEnd);
        double got = sim.cellPhi(1, j);
        if (ref > 1e-3)
            maxErr = std::max(maxErr, std::fabs(got - ref) / ref);
    }

    double z50Ref = std::log(kappa * I0 * tEnd / std::log(2.0)) / alpha;
    double z50 = crossoverDepth(sim, 1, 0.5, true);
    double z50Err = (z50 >= 0.0) ? std::fabs(z50 - z50Ref) / z50Ref : 1.0;

    // Six-decade contrast: a slow lower layer should react at 1e-6 the rate.
    Config c2 = baseConfig(2.0, H, 2, nz);
    Layer fast;
    fast.z0 = 0.0; fast.z1 = 5.0; fast.D = 0.0; fast.Dx = 0.0;
    fast.kappa = 1.0; fast.alpha = 0.0; fast.U0 = 1.0; fast.V0 = 0.0; fast.has_initial = true;
    Layer slow;
    slow.z0 = 5.0; slow.z1 = 10.0; slow.D = 0.0; slow.Dx = 0.0;
    slow.kappa = 1e-6; slow.alpha = 0.0; slow.U0 = 1.0; slow.V0 = 0.0; slow.has_initial = true;
    c2.layers.push_back(fast);
    c2.layers.push_back(slow);
    Stage s2;
    s2.duration = 0.5;
    s2.itop0 = s2.itop1 = 1.0;
    s2.ibot0 = s2.ibot1 = 0.0;
    c2.stages.push_back(s2);
    c2.dt_max = 0.01;
    Simulation sim2(c2);
    sim2.runAll({});
    double phiFastRef = 1.0 - std::exp(-1.0 * 0.5);
    double phiSlowRef = 1.0 - std::exp(-1e-6 * 0.5);
    double ef = std::fabs(sim2.cellPhi(0, nz / 4) - phiFastRef) / phiFastRef;
    double es = (phiSlowRef > 1e-14)
                ? std::fabs(sim2.cellPhi(0, 3 * nz / 4) - phiSlowRef) / phiSlowRef
                : std::fabs(sim2.cellPhi(0, 3 * nz / 4));
    double contrast = std::fabs(sim2.cellPhi(0, nz / 4) - sim2.cellPhi(0, 3 * nz / 4));

    std::printf("uniform    max_point_rel_error %.6e  z50_ref %.6f z50 %.6f rel_error %.6e\n",
                maxErr, z50Ref, z50, z50Err);
    std::printf("uniform    fast_rel_error %.6e  slow_rel_error %.6e  phi_contrast %.3e\n",
                ef, es, contrast);
    bool ok = maxErr <= 0.01 && z50Err <= 0.01 && ef <= 0.01 && es <= 0.01;
    return ok ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Invariance under a realistic mixed workload.
int runInvarianceCheck(const std::string &which) {
    const bool offCentre = (which == "antisymmetry");
    const double Lx = 120.0, H = 20.0;
    const int nx = 1024, nz = 256;
    Config c = baseConfig(Lx, H, nx, nz);
    c.dt_max = 0.02;
    c.min_steps = 4;
    Layer top;
    top.z0 = 0.0; top.z1 = 4.0; top.D = 1e-2; top.Dx = 1e-2;
    top.kappa = (offCentre ? 6.0 : 1.0); top.alpha = 0.05;
    top.U0 = 1.0; top.V0 = 0.0; top.has_initial = true;
    Layer bottom;
    bottom.z0 = 4.0; bottom.z1 = 20.0; bottom.D = 1e-4; bottom.Dx = 1e-4;
    bottom.kappa = 1e-6; bottom.alpha = 0.05; bottom.U0 = 1.0; bottom.V0 = 0.0;
    bottom.has_initial = true;
    c.layers.push_back(top);
    c.layers.push_back(bottom);
    c.top.valid = true;
    c.top.xc = offCentre ? 0.25 * Lx : 0.5 * Lx;
    c.top.w = 1.0;
    c.bottom.valid = true; c.bottom.xc = 0.5 * Lx; c.bottom.w = Lx;

    Stage a; a.duration = 0.4; a.itop0 = a.itop1 = 1.0; a.ibot0 = a.ibot1 = 0.3;
    Stage b; b.duration = 0.3; b.itop0 = b.itop1 = 0.0; b.ibot0 = b.ibot1 = 0.0;
    Stage d; d.duration = 0.5; d.itop0 = d.itop1 = 0.8; d.ibot0 = d.ibot1 = 0.1;
    Stage e; e.duration = 0.2; e.itop0 = e.itop1 = 0.0; e.ibot0 = e.ibot1 = 0.0;
    c.stages = {a, b, d, e};
    // Disable the post-step projection here: the symmetry check must prove
    // the discretisation itself is mirror-symmetric, and the off-centre case
    // must not be silently symmetrised.
    c.symmetryProjection = false;

    Simulation sim(c);
    sim.runAll({});
    MassAccount m = sim.massAccount();
    double drift = std::fabs(m.mass - sim.initialMass()) / sim.initialMass();
    double asym = m.maxAsymX;
    bool ok;
    if (which == "symmetry") {
        // The mirror-symmetric stripe must produce a mirror-symmetric result.
        // The projection is switched off so the check proves the discretisation
        // itself is symmetric rather than relying on the post-step projection.
        ok = asym <= 1e-12;
    } else if (which == "antisymmetry") {
        // An off-centre stripe must stay off-centre: the result may not be
        // silently symmetrised.  A positive asymmetry is required.
        ok = asym > 1e-3;
    } else {
        ok = drift <= 1e-6 && m.minU >= 0.0 && m.minV >= 0.0;
    }
    std::printf("invariance %-10s mass_rel_drift %.3e  max_asym %.3e  minU %.3e minV %.3e\n",
                which.c_str(), drift, asym, m.minU, m.minV);
    return ok ? 0 : 1;
}

// ---------------------------------------------------------------------------
// A very thin bright spot.  A Gaussian beam much narrower than the sample is
// sampled on a grid fine enough to resolve it; the 50% cured contour then has
// a closed form.  With no diffusion and no depth attenuation,
//   phi(x) = 1 - exp(-kappa g(x) t),  g(x) = exp(-(x-xc)^2/(2 s^2)),
// so the 50% crossings are at
//   x = xc +/- s sqrt(2 ln(kappa t / ln2)).
// Both the per-cell values and the two boundary positions are compared; a
// coarse grid would smear the spot and move the boundary, which is exactly the
// error this check is meant to expose rather than hide.
int runThinStripeCheck() {
    const double Lx = 40.0, H = 6.0;
    const int nx = 4000, nz = 48;        // dx = 0.01, beam sigma = 0.5
    const double sigma = 0.5;
    const double kappa = 4.0;
    const double tEnd = 0.5;
    const double xc = 0.5 * Lx;
    const double ln2 = std::log(2.0);

    Config c = baseConfig(Lx, H, nx, nz);
    Layer l;
    l.z0 = 0.0; l.z1 = H;
    l.D = 0.0; l.Dx = 0.0; l.kappa = kappa; l.alpha = 0.0;
    l.U0 = 1.0; l.V0 = 0.0; l.has_initial = true;
    c.layers.push_back(l);
    c.top.valid = true; c.top.xc = xc; c.top.sigma = sigma;
    c.bottom.valid = true; c.bottom.xc = xc; c.bottom.w = Lx;
    Stage s;
    s.duration = tEnd;
    s.itop0 = s.itop1 = 1.0;
    s.ibot0 = s.ibot1 = 0.0;
    c.stages.push_back(s);
    c.dt_max = 0.01;
    c.min_steps = 1;

    Simulation sim(c);
    sim.runAll({});
    const Grid &g = sim.grid();
    int j = g.nz / 2;
    int iCentre = (int)(xc / g.dx);
    double phiPeak = 1.0 - std::exp(-kappa * tEnd);
    double eMid = std::fabs(sim.cellPhi(iCentre, j) - phiPeak) / phiPeak;
    // One standard deviation off-centre the analytic value is still a
    // meaningful fraction of the peak.
    int iOff = (int)((xc + sigma) / g.dx);
    double refOff = 1.0 - std::exp(-kappa * std::exp(-0.5) * tEnd);
    double eOff = std::fabs(sim.cellPhi(iOff, j) - refOff) / refOff;

    double halfWidth = sigma * std::sqrt(2.0 * std::log(kappa * tEnd / ln2));
    double xLeftRef = xc - halfWidth, xRightRef = xc + halfWidth;
    CureSegment seg = sim.cureRow(j);
    double eL = (seg.hasLeft && xLeftRef > 0.0) ? std::fabs(seg.left - xLeftRef) / xLeftRef : 1.0;
    double eR = seg.hasRight ? std::fabs(seg.right - xRightRef) / xRightRef : 1.0;

    double massErr = std::fabs(sim.massAccount().mass - sim.initialMass()) / sim.initialMass();
    std::printf("stripe     phi_rel_error %.3e (mid) %.3e (1sigma)  left %.6f ref %.6f rel %.3e  "
                "right %.6f ref %.6f rel %.3e  width %.4f  mass_rel %.3e\n",
                eMid, eOff, seg.left, xLeftRef, eL, seg.right, xRightRef, eR,
                2.0 * halfWidth, massErr);
    return (eMid <= 0.01 && eOff <= 0.01 && eL <= 0.01 && eR <= 0.01 && massErr <= 1e-6) ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Post-exposure dark stage.  A narrow cured seed under a stripe is allowed to
// grow only by diffusion once the lamp is off.  In a homogeneous medium the
// front must be non-decreasing in time, the total mass constant, and the
// cure fraction must not jump abruptly when the light stops.
int runDarkStageCheck() {
    const double Lx = 80.0, H = 8.0;
    const int nx = 1600, nz = 200;
    Config c = baseConfig(Lx, H, nx, nz);
    c.dt_max = 0.005;
    c.min_steps = 4;
    Layer l;
    l.z0 = 0.0; l.z1 = H;
    l.D = 0.5; l.Dx = 0.5; l.kappa = 1.0; l.kdark = 0.03; l.alpha = 0.0;
    l.U0 = 1.0; l.V0 = 0.0; l.has_initial = true;
    c.layers.push_back(l);
    c.top.valid = true; c.top.xc = 0.5 * Lx; c.top.w = 8.0;
    c.bottom.valid = true; c.bottom.xc = 0.5 * Lx; c.bottom.w = Lx;
    Stage on;  on.duration = 0.75; on.itop0 = on.itop1 = 1.0;
                on.ibot0 = on.ibot1 = 0.0;
    Stage off; off.duration = 4.0; off.itop0 = off.itop1 = 0.0;
                off.ibot0 = off.ibot1 = 0.0;
    c.stages = {on, off};

    Simulation sim(c);
    int jMid = nz / 2;
    double areaAfterOn = 0.0, areaAfterOff = 0.0, frontAfterOn = -1.0, frontAfterOff = -1.0;
    double massErr = 0.0;
    int phase = 0;
    sim.runAll([&](Simulation &s) {
        CureInfo info = s.cureInfo();
        CureSegment seg = s.cureRow(jMid);
        MassAccount m = s.massAccount();
        massErr = std::max(massErr, std::fabs(m.mass - s.initialMass()) / s.initialMass());
        if (phase == 0) {
            areaAfterOn = info.area;
            frontAfterOn = seg.hasRight ? seg.right : 0.0;
        } else {
            areaAfterOff = info.area;
            frontAfterOff = seg.hasRight ? seg.right : 0.0;
        }
        ++phase;
    });
    // Dark-stage cure must be a strict advance (no material is replenished
    // from outside), the front must not retreat, and the total must hold.
    bool grew = areaAfterOff > areaAfterOn * (1.0 + 1e-6);
    bool noRetreat = frontAfterOff + 1e-9 >= frontAfterOn;
    double growth = (areaAfterOn > 0.0) ? (areaAfterOff - areaAfterOn) / areaAfterOn : 0.0;
    std::printf("darkstage  area_on %.6f area_off %.6f growth %.4f front_on %.4f front_off %.4f "
                "no_retreat %d mass_rel %.3e\n",
                areaAfterOn, areaAfterOff, growth, frontAfterOn, frontAfterOff,
                (int)noRetreat, massErr);
    return (grew && noRetreat && massErr <= 1e-6) ? 0 : 1;
}

// ---------------------------------------------------------------------------
// In-plane diffusion: a cosine mode with no-flux side walls decays exactly as
//   u(x,t) = u0 + cx cos(n pi x/Lx) exp(-Dx (n pi/Lx)^2 t).
// The amplitude decay is measured from a mid-depth row and compared with the
// closed form; this isolates the x sweep, whose accuracy the 1-D depth checks
// cannot see.
int runInPlaneCheck() {
    const double Lx = 40.0, H = 2.0;
    const int nx = 1024, nz = 8;
    const double Dx = 0.04;
    const double u0 = 1.0, cx = 0.25;
    const int n = 3;
    const double tEnd = 0.7;
    Config c = baseConfig(Lx, H, nx, nz);
    c.dt_max = 0.002;
    c.min_steps = 4;
    Layer l;
    l.z0 = 0.0; l.z1 = H;
    l.D = 0.0; l.Dx = Dx; l.kappa = 0.0; l.alpha = 0.0;
    l.U0 = u0; l.V0 = 0.0; l.has_initial = true;
    l.cx = cx; l.cn = n;
    c.layers.push_back(l);
    Stage s;
    s.duration = tEnd;
    s.itop0 = s.itop1 = 0.0;
    s.ibot0 = s.ibot1 = 0.0;
    c.stages.push_back(s);

    Simulation sim(c);
    sim.runAll({});
    const Grid &g = sim.grid();
    int j = nz / 2;
    double modeAmp = cx * std::exp(-Dx * (n * M_PI / Lx) * (n * M_PI / Lx) * tEnd);
    double maxErr = 0.0;
    for (int i = 0; i < nx; i += std::max(1, nx / 16)) {
        double ref = u0 + modeAmp * std::cos(n * M_PI * g.xc[i] / Lx);
        double got = sim.cellU(i, j);
        maxErr = std::max(maxErr, std::fabs(got - ref) / ref);
    }
    double massErr = std::fabs(sim.massAccount().mass - sim.initialMass()) / sim.initialMass();
    std::printf("inplane    max_point_rel_error %.6e  mass_rel_error %.3e  mode_amp %.6f\n",
                maxErr, massErr, modeAmp);
    return (maxErr <= 0.01 && massErr <= 1e-6) ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Grid convergence of the cured area under a smooth Gaussian beam.  The
// reference is an independent 1-D quadrature: the cured region is
// { z <= ln(kappa t g(x)/ln2)/alpha } wherever that bound is positive, so the
// area is the integral of that height over x.  Both a coarse and a refined
// simulation must stay close to the reference, and refining the mesh may not
// inflate the reported bright-spot area by more than a fixed fraction.
int runGridConvergenceCheck() {
    const double Lx = 60.0, H = 6.0;
    const double sigma = 0.8;
    const double kappa = 3.0;
    const double alpha = 0.4;
    const double tEnd = 0.5;
    const double xc = 0.5 * Lx;
    const double ln2 = std::log(2.0);

    // Reference by 1-D quadrature over the exact height of the cured column.
    double refArea = 0.0;
    const int M = 2000000;
    double hxr = Lx / M;
    for (int i = 0; i < M; ++i) {
        double x = (i + 0.5) * hxr;
        double g = std::exp(-(x - xc) * (x - xc) / (2.0 * sigma * sigma));
        double arg = kappa * tEnd * g / ln2;
        if (arg > 1.0) {
            double zb = std::log(arg) / alpha;
            refArea += std::min(H, zb) * hxr;
        }
    }

    auto runOnce = [&](int nx, int nz, double &area, double &wholeCell, double &massDrift) {
        Config c = baseConfig(Lx, H, nx, nz);
        c.dt_max = 0.004;
        c.min_steps = 4;
        Layer l;
        l.z0 = 0.0; l.z1 = H;
        l.D = 0.0; l.Dx = 0.0; l.kappa = kappa; l.alpha = alpha;
        l.U0 = 1.0; l.V0 = 0.0; l.has_initial = true;
        c.layers.push_back(l);
        c.top.valid = true; c.top.xc = xc; c.top.sigma = sigma;
        c.bottom.valid = true; c.bottom.xc = xc; c.bottom.w = Lx;
        Stage s;
        s.duration = tEnd;
        s.itop0 = s.itop1 = 1.0;
        s.ibot0 = s.ibot1 = 0.0;
        c.stages.push_back(s);
        Simulation sim(c);
        sim.runAll({});
        CureInfo ci = sim.cureInfo();
        area = ci.area;
        // The naive readout: count cells whose centre exceeds the threshold.
        // It is what a coarse output would report and it drifts with the grid,
        // so it is printed alongside the contour area to make the difference
        // explicit.
        wholeCell = (double)ci.cells * sim.grid().dx * sim.grid().dz;
        MassAccount m = sim.massAccount();
        massDrift = std::fabs(m.mass - sim.initialMass()) / sim.initialMass();
    };

    double a1, w1, d1, a2, w2, d2;
    runOnce(3000, 600, a1, w1, d1);
    runOnce(6000, 1200, a2, w2, d2);
    double err1 = std::fabs(a1 - refArea) / refArea;
    double err2 = std::fabs(a2 - refArea) / refArea;
    double errW1 = std::fabs(w1 - refArea) / refArea;
    double errW2 = std::fabs(w2 - refArea) / refArea;
    // Refining must reduce (never inflate) the contour error, and the two
    // resolutions must agree closely.
    double change = std::fabs(a2 - a1) / a1;
    std::printf("gridconv   ref_area %.6f  contour %0.6f->%.6f (err %.2f%%->%.2f%%)  "
                "wholecell %0.6f->%.6f (err %.2f%%->%.2f%%)  refine_change %.2f%%  mass %.1e/%.1e\n",
                refArea, a1, a2, 100.0 * err1, 100.0 * err2, w1, w2,
                100.0 * errW1, 100.0 * errW2, 100.0 * change, d1, d2);
    return (change <= 0.01 && err2 <= err1 && err2 <= 0.01 && d1 <= 1e-6 && d2 <= 1e-6) ? 0 : 1;
}

int runAllChecks() {
    int rc = 0;
    rc |= runDiffusionCheck();
    rc |= runUniformCheck();
    rc |= runThinStripeCheck();
    rc |= runDarkStageCheck();
    rc |= runInPlaneCheck();
    rc |= runGridConvergenceCheck();
    rc |= runInvarianceCheck("mass");
    rc |= runInvarianceCheck("symmetry");
    rc |= runInvarianceCheck("antisymmetry");
    return rc;
}
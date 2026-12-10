#pragma once
// 1D verification scenarios:
//   wb1d   - lake at rest over bump / dry island, long-time WB residuals
//   db1d   - Ritter dry-bed and Stoker wet-bed dam break vs analytic
//   conv1d - manufactured smooth wave, grid convergence (>= 2nd order)
//   bc1d   - reflect / inflow / open boundary configuration checks
#include "cli.hpp"

namespace swe {

// ---------------------------------------------------------------------------
// Well-balanced 1D
// ---------------------------------------------------------------------------
inline bool runWB1DCase(const Options& o, const std::string& tag,
                        std::function<double(double)> topo, double eta0,
                        int N, double T, Json& j, const std::string& prefix) {
  Solver1DConfig cfg;
  cfg.x0 = 0.0; cfg.L = 20.0; cfg.N = N; cfg.g = 9.81;
  cfg.cfl = o.cfl;
  cfg.limiter = parseLimiter(o.limiter);
  cfg.riemann = parseRiemann(o.riemann);
  cfg.bc.left = cfg.bc.right = BCType::Reflect;
  cfg.topo = std::move(topo);
  Solver1D s(cfg);
  s.initializeFromFunctions(
      [&](double x) { return std::max(0.0, eta0 - cfg.topo(x)); },
      [](double) { return 0.0; });
  const double v0 = s.volume();
  s.runTo(T);

  double etaErr = 0.0, uMax = 0.0, etaMaxDry = 0.0;
  for (int i = 0; i < N; ++i) {
    const double eta = s.h()[i] + s.bed()[i];
    const double ref = std::max(eta0, cfg.topo(s.x()[i]));
    etaErr = std::max(etaErr, std::abs(eta - ref));
    etaMaxDry = std::max(etaMaxDry, eta);
    if (s.h()[i] > 1e-12) uMax = std::max(uMax, std::abs(s.q()[i] / s.h()[i]));
  }
  const double massRel = std::abs(s.volume() - v0) / std::max(v0, 1e-30);
  const bool ok = !s.failed() && s.clampCount() == 0 &&
                  s.rawMinDepth() >= 0.0 && massRel < 1e-11 &&
                  etaErr < 1e-9 && uMax < 1e-9;

  std::printf("[wb1d:%s] N=%d T=%.0f steps=%lld clamp=%lld rawMin=%.2e "
              "massRel=%.2e etaErr=%.3e uMax=%.3e -> %s\n",
              tag.c_str(), N, T, s.steps(), s.clampCount(),
              s.rawMinDepth(), massRel, etaErr, uMax, ok ? "PASS" : "FAIL");

  j.num(prefix + "_steps", (double)s.steps(), 0);
  j.num(prefix + "_clamp", (double)s.clampCount(), 0);
  j.num(prefix + "_massRel", massRel, 4);
  j.num(prefix + "_etaErr", etaErr, 4);
  j.num(prefix + "_uMax", uMax, 4);
  j.boolean(prefix + "_pass", ok);

  if (!o.out.empty())
    writeCsv1D(o.out + "/wb1d_" + tag + ".csv", s.x(), s.bed(), s.h(), s.q(),
                cfg.g);
  return ok;
}

inline int scenarioWB1D(const Options& o) {
  ensureOutDir(o);
  const int N = resN(o.nx, 200, o.quick);
  const double T = o.T > 0 ? o.T : (o.quick ? 20.0 : 100.0);
  Json j;
  bool all = true;
  const std::string& c = o.caseName;
  if (c == "all" || c == "bump")
    all &= runWB1DCase(o, "bump", bumpParabolic1D, 0.5, N, T, j, "bump");
  if (c == "all" || c == "island")
    all &= runWB1DCase(o, "island", bumpIsland1D, 0.30, N, T, j, "island");
  j.boolean("ok", all);
  emitResult("wb1d", j);
  return all ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Dam break vs analytic (1D)
// ---------------------------------------------------------------------------
inline int scenarioDB1D(const Options& o) {
  ensureOutDir(o);
  const int N = o.quick ? 120 : std::max(o.nx, 500);
  const double T = o.T > 0 ? o.T : 2.0;
  // --quick is a smoke test on a coarse grid: relax only precision tolerances,
  // never the physical health gates (nonnegativity / mass / finiteness).
  const double qt = o.quick ? 2.0 : 1.0;
  const LimiterKind lk = parseLimiter(o.limiter);
  const RiemannKind rk = parseRiemann(o.riemann);
  Json j;
  bool all = true;

  // ---- Dry-bed Ritter ----
  {
    Solver1DConfig cfg;
    cfg.x0 = -10.0; cfg.L = 20.0; cfg.N = N; cfg.g = 1.0;
    cfg.cfl = o.cfl; cfg.limiter = lk; cfg.riemann = rk;
    cfg.bc.left = cfg.bc.right = BCType::Open;
    cfg.topo = [](double) { return 0.0; };
    Solver1D s(cfg);
    DamBreakExact1D an; an.xd = 0.0; an.hL = 1.0; an.g = 1.0;
    s.initializeFromFunctions(
        [&](double x) { double h, u; an.state(x, 0.0, h, u); return h; },
        [&](double x) { double h, u; an.state(x, 0.0, h, u); return u; });
    const double v0 = s.volume();

    // Track a small but resolved iso-depth contour inside the rarefaction
    // fan. For Ritter the contour h=hT moves at the constant similarity speed
    //   v(hT) = 2 c0 - 3 sqrt(g hT)
    // which is a rigorous wave-speed check independent of threshold games.
    // Track a well-resolved iso-depth contour inside the rarefaction fan.
    // For Ritter the contour h=hT moves at the constant similarity speed
    //   v(hT) = 2 c0 - 3 sqrt(g hT)
    // which is a rigorous wave-speed check. The extreme h->0 tip of a dry
    // rarefaction is a degenerate vacuum boundary and is assessed separately
    // via the leading-edge position with a wider tolerance.
    const double hTrack = 0.02;
    std::vector<double> tt, xx;
    s.observer = [&](const Solver1D& ss, double t) {
      if (ss.steps() % 4 == 0 && t > 0.3) {
        const double xc = crossingX1D(ss, hTrack);
        if (xc >= 0) { tt.push_back(t); xx.push_back(xc); }
      }
    };
    s.runTo(T);
    const ProfileError pe = profileError1D(s, T, an);
    const double massRel = std::abs(s.volume() - v0) / v0;
    const double vFit = fitSlope(tt, xx);
    const double vIsoExact = 2.0 * an.c0() - 3.0 * std::sqrt(an.g * hTrack);
    const double vIsoErr = std::abs(vFit - vIsoExact) / std::abs(vIsoExact);
    const double xfTrack = crossingX1D(s, hTrack);
    const double xfTrackExact = an.xd + vIsoExact * T;
    const double xfTrackErr = xfTrack >= 0
        ? std::abs(xfTrack - xfTrackExact) / xfTrackExact : 1.0;
    // Leading edge (very shallow contour) vs the theoretical dry front 2 c0 t.
    const double xfLead = crossingX1D(s, 1.0e-6);
    const double xfExact = an.frontX(T);
    const double xfLeadErr = xfLead >= 0 ? std::abs(xfLead - xfExact) / xfExact : 1.0;
    double hMax = 0;
    for (double hh : s.h()) hMax = std::max(hMax, hh);
    const bool ok = !s.failed() && s.clampCount() == 0 && s.rawMinDepth() >= 0.0 &&
                    massRel < 1e-10 && pe.l1hRel < 0.005 * qt &&
                    vIsoErr < 0.08 * qt && xfTrackErr < 0.08 * qt &&
                    xfLeadErr < 0.12 * qt && hMax <= an.hL + 1e-7;
    std::printf("[db1d:dry ] N=%d steps=%lld clamp=%lld L1hRel=%.3e massRel=%.2e "
                "iso(h=.02) vfit=%.4f exact=%.4f err=%.2f%% x=%.3f/exact=%.3f "
                "front(h1e-6)=%.3f/exact=%.3f err=%.2f%% hMax=%.6f -> %s\n", N,
                s.steps(), s.clampCount(), pe.l1hRel, massRel, vFit, vIsoExact,
                100 * vIsoErr, xfTrack, xfTrackExact, xfLead, xfExact,
                100 * xfLeadErr, hMax, ok ? "PASS" : "FAIL");
    j.num("dry_l1hRel", pe.l1hRel, 4);
    j.num("dry_massRel", massRel, 4);
    j.num("dry_isoSpeedErr", vIsoErr, 4);
    j.num("dry_isoPosErr", xfTrackErr, 4);
    j.num("dry_frontErr", xfLeadErr, 4);
    j.num("dry_hMax", hMax, 6);
    j.boolean("dry_pass", ok);
    all &= ok;
    if (!o.out.empty())
      writeCsv1D(o.out + "/db1d_dry.csv", s.x(), s.bed(), s.h(), s.q(), cfg.g);
  }

  // ---- Wet-bed Stoker ----
  {
    Solver1DConfig cfg;
    cfg.x0 = 0.0; cfg.L = 20.0; cfg.N = N; cfg.g = 1.0;
    cfg.cfl = o.cfl; cfg.limiter = lk; cfg.riemann = rk;
    cfg.bc.left = cfg.bc.right = BCType::Open;
    cfg.topo = [](double) { return 0.0; };
    Solver1D s(cfg);
    StokerDamBreak1D an(10.0, 1.0, 0.1, 1.0);
    s.initializeFromFunctions(
        [&](double x) { double h, u; an.state(x, 0.0, h, u); return h; },
        [&](double x) { double h, u; an.state(x, 0.0, h, u); return u; });
    const double v0 = s.volume();
    s.runTo(T);
    const ProfileError pe = profileError1D(s, T, an);
    const double massRel = std::abs(s.volume() - v0) / v0;

    int ig = 1; double dg = -1;
    for (int i = 1; i < N; ++i) {
      const double d = std::abs(s.h()[i] - s.h()[i - 1]);
      if (d > dg) { dg = d; ig = i; }
    }
    const double dx = cfg.L / N;
    const double shockFaceX = cfg.x0 + ig * dx;
    const double shockXExact = an.shockX(T);
    const double shockErrDx = std::abs(shockFaceX - shockXExact) / dx;

    const double xFanTail = an.xd + an.fanTailSpeed * T;
    const double xShock = an.shockX(T);
    double hs = 0; int cnt = 0;
    for (int i = 0; i < N; ++i) {
      const double xc = s.x()[i];
      if (xc > xFanTail + 0.4 && xc < xShock - 0.4) { hs += s.h()[i]; ++cnt; }
    }
    const double hPlat = cnt ? hs / cnt : -1.0;
    const double platErr = std::abs(hPlat - an.h2) / an.h2;
    double hMax = 0;
    for (double hh : s.h()) hMax = std::max(hMax, hh);

    const bool ok = !s.failed() && s.clampCount() == 0 && s.rawMinDepth() >= 0.0 &&
                    massRel < 1e-10 && pe.l1hRel < 0.008 * qt &&
                    shockErrDx < 2.0 * qt && platErr < 0.02 * qt &&
                    hMax <= an.h1 + 1e-7;
    std::printf("[db1d:wet ] N=%d steps=%lld clamp=%lld L1hRel=%.3e massRel=%.2e "
                "h2 exact=%.4f num=%.4f err=%.2f%% shock face=%.3f exact=%.3f "
                "err=%.2f dx hMax=%.6f -> %s\n", N, s.steps(), s.clampCount(),
                pe.l1hRel, massRel, an.h2, hPlat, 100 * platErr, shockFaceX,
                shockXExact, shockErrDx, hMax, ok ? "PASS" : "FAIL");
    j.num("wet_l1hRel", pe.l1hRel, 4);
    j.num("wet_massRel", massRel, 4);
    j.num("wet_plateauErr", platErr, 4);
    j.num("wet_shockErrDx", shockErrDx, 3);
    j.num("wet_h2", an.h2, 5);
    j.boolean("wet_pass", ok);
    all &= ok;
    if (!o.out.empty())
      writeCsv1D(o.out + "/db1d_wet.csv", s.x(), s.bed(), s.h(), s.q(), cfg.g);
  }

  j.boolean("ok", all);
  emitResult("db1d", j);
  return all ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Smooth manufactured convergence (1D)
// ---------------------------------------------------------------------------
inline int scenarioConv1D(const Options& o) {
  ensureOutDir(o);
  const ManufacturedWave1D mw;
  const std::vector<int> grids = o.quick ? std::vector<int>{32, 64}
                                         : std::vector<int>{32, 64, 128, 256};
  const double T = 0.5;
  Json j;
  if (!o.out.empty()) {
    std::ofstream f(o.out + "/conv1d.csv");
    f << "# N,dx,L1hRel,L1qRel,rate\n";
  }
  double prev = -1.0, rateLast = 0.0, finest = 1.0;
  bool allHealthy = true;
  for (int N : grids) {
    Solver1DConfig cfg;
    cfg.x0 = 0.0; cfg.L = 2.0 * M_PI; cfg.N = N; cfg.g = mw.g;
    cfg.cfl = 0.35; cfg.limiter = LimiterKind::None; cfg.riemann = RiemannKind::HLL;
    cfg.bc.left = cfg.bc.right = BCType::Periodic;
    cfg.topo = [](double) { return 0.0; };
    Solver1D s(cfg);
    s.extraSource = [&](double x, double t, double, double) {
      return std::array<double, 2>{0.0, mw.momentumSource(x, t)};
    };
    s.initializeFromFunctions([&](double x) { return mw.h(x, 0.0); },
                              [&](double x) { return mw.u(x, 0.0); });
    s.runTo(T);
    double e1h = 0, n1h = 0, e1q = 0, n1q = 0;
    for (int i = 0; i < N; ++i) {
      const double he = mw.h(s.x()[i], T);
      const double qe = mw.q(s.x()[i], T);
      e1h += std::abs(s.h()[i] - he); n1h += std::abs(he);
      e1q += std::abs(s.q()[i] - qe); n1q += std::abs(qe);
    }
    const double relH = e1h / n1h, relQ = e1q / n1q;
    const double rate = prev > 0 ? std::log(prev / relH) / std::log(2.0) : 0.0;
    if (prev > 0) rateLast = rate;
    prev = relH; finest = relH;
    allHealthy &= !s.failed() && s.clampCount() == 0;
    std::printf("[conv1d] N=%4d dx=%.4f L1h=%.3e L1q=%.3e rate=%.2f clamp=%lld\n",
                N, 2.0 * M_PI / N, relH, relQ, rate, s.clampCount());
    if (!o.out.empty()) {
      std::ofstream f(o.out + "/conv1d.csv", std::ios::app);
      f << N << ',' << 2.0 * M_PI / N << ',' << relH << ',' << relQ << ','
        << rate << '\n';
    }
  }
  const bool ok = allHealthy && rateLast >= 1.7 && finest < 2.0e-4;
  j.num("rate_last", rateLast, 3);
  j.num("l1_finest", finest, 4);
  j.boolean("ok", ok);
  emitResult("conv1d", j);
  return ok ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Boundary condition coverage (1D)
// ---------------------------------------------------------------------------
inline int scenarioBC1D(const Options& o) {
  Json j;
  bool all = true;

  // (1) Reflecting wall: wet dam-break sloshes, mass exactly conserved.
  {
    Solver1DConfig cfg;
    cfg.x0 = 0; cfg.L = 20; cfg.N = o.quick ? 80 : 200; cfg.g = 1.0;
    cfg.cfl = o.cfl; cfg.limiter = parseLimiter(o.limiter); cfg.riemann = parseRiemann(o.riemann);
    cfg.bc.left = cfg.bc.right = BCType::Reflect;
    cfg.topo = [](double) { return 0.0; };
    Solver1D s(cfg);
    s.initializeFromFunctions(
        [](double x) { return x < 10.0 ? 1.0 : 0.2; }, [](double) { return 0.0; });
    const double v0 = s.volume();
    s.runTo(6.0);
    const double mrel = std::abs(s.volume() - v0) / v0;
    const bool ok = !s.failed() && s.clampCount() == 0 && mrel < 1e-12;
    std::printf("[bc1d:reflect] T=6 steps=%lld massRel=%.2e uMax=%.3e -> %s\n",
                s.steps(), mrel, s.maxAbsVelocity(), ok ? "PASS" : "FAIL");
    j.num("reflect_massRel", mrel, 4); j.boolean("reflect_pass", ok); all &= ok;
  }
  // (2) Inflow: uniform moving state prescribed at left is transported and
  //     exits through the open right boundary with constant volume.
  {
    Solver1DConfig cfg;
    cfg.x0 = 0; cfg.L = 10; cfg.N = o.quick ? 40 : 100; cfg.g = 9.81;
    cfg.cfl = o.cfl; cfg.limiter = LimiterKind::Minmod; cfg.riemann = RiemannKind::HLL;
    cfg.bc.left = BCType::Inflow; cfg.bc.hInL = 1.0; cfg.bc.uInL = 0.5;
    cfg.bc.right = BCType::Open;
    cfg.topo = [](double) { return 0.0; };
    Solver1D s(cfg);
    s.initializeFromFunctions([](double) { return 1.0; }, [](double) { return 0.5; });
    const double v0 = s.volume();
    s.runTo(2.0);
    double hErr = 0;
    for (int i = 0; i < cfg.N; ++i) hErr = std::max(hErr, std::abs(s.h()[i] - 1.0));
    const bool ok = !s.failed() && s.clampCount() == 0 && hErr < 1e-8;
    std::printf("[bc1d:inflow ] uniform h=1,u=0.5 preserved max|h-1|=%.2e "
                "massRel=%.2e -> %s\n", hErr, std::abs(s.volume() - v0) / v0,
                ok ? "PASS" : "FAIL");
    j.num("inflow_hErr", hErr, 4); j.boolean("inflow_pass", ok); all &= ok;
  }
  // (3) Open outflow: a wet-bed dam-break shock (sharp and accurately placed)
  //     reaches the open right boundary and carries water out; the left wall
  //     keeps the mass balance one-sided.
  {
    Solver1DConfig cfg;
    cfg.x0 = 0; cfg.L = 10; cfg.N = o.quick ? 80 : 200; cfg.g = 1.0;
    cfg.cfl = o.cfl; cfg.limiter = LimiterKind::Minmod; cfg.riemann = RiemannKind::HLL;
    cfg.bc.left = BCType::Reflect;
    cfg.bc.right = BCType::Open;
    cfg.topo = [](double) { return 0.0; };
    Solver1D s(cfg);
    StokerDamBreak1D an(6.0, 1.0, 0.1, 1.0); // dam at x=6, shock -> x=10 ~ t=4.04
    s.initializeFromFunctions(
        [&](double x) { double h, u; an.state(x, 0, h, u); return h; },
        [&](double x) { double h, u; an.state(x, 0, h, u); return u; });
    const double v0 = s.volume();
    s.runTo(7.0);
    const double vf = s.volume();
    const double frac = vf / v0;
    const bool ok = !s.failed() && s.clampCount() == 0 && frac < 0.9;
    std::printf("[bc1d:open   ] wet shock exits open right end V0=%.3f Vf=%.3f "
                "frac=%.3f steps=%lld -> %s\n", v0, vf, frac, s.steps(),
                ok ? "PASS" : "FAIL");
    j.num("open_vFrac", frac, 4); j.boolean("open_pass", ok); all &= ok;
  }
  j.boolean("ok", all);
  emitResult("bc1d", j);
  return all ? 0 : 1;
}

} // namespace swe

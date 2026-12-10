#pragma once
// 2D verification / showcase scenarios.
#include "cli.hpp"
#include "scenarios1d.hpp"

namespace swe {

// ---------------------------------------------------------------------------
// 2D lake-at-rest over complex terrain with exposed dry islands
// ---------------------------------------------------------------------------
inline int scenarioWB2D(const Options& o) {
  ensureOutDir(o);
  const int Nx = resN(o.nx, 100, o.quick);
  const int Ny = resN(o.ny, 100, o.quick);
  const double T = o.T > 0 ? o.T : (o.quick ? 5.0 : 50.0);
  const double eta0 = 0.5;

  Solver2DConfig cfg;
  cfg.x0 = 0; cfg.y0 = 0; cfg.Lx = 20; cfg.Ly = 20;
  cfg.Nx = Nx; cfg.Ny = Ny; cfg.g = 9.81;
  cfg.cfl = o.cfl;
  cfg.limiter = parseLimiter(o.limiter);
  cfg.riemann = parseRiemann(o.riemann);
  cfg.bc.left = cfg.bc.right = cfg.bc.bottom = cfg.bc.top = BCType::Reflect;
  cfg.topo = terrainComplex2D;
  Solver2D s(cfg);
  s.initializeFromFunctions(
      [&](double x, double y) { return std::max(0.0, eta0 - terrainComplex2D(x, y)); },
      [](double, double) { return 0.0; }, [](double, double) { return 0.0; });
  const double v0 = s.volume();
  s.runTo(T);

  double etaErr = 0, uMax = 0;
  for (int j = 0; j < Ny; ++j)
    for (int i = 0; i < Nx; ++i) {
      const int c = s.id(i, j);
      const double eta = s.h()[c] + s.bed()[c];
      const double ref = std::max(eta0, terrainComplex2D(s.x()[i], s.y()[j]));
      etaErr = std::max(etaErr, std::abs(eta - ref));
      if (s.h()[c] > 1e-12)
        uMax = std::max(uMax, std::max(std::abs(s.qx()[c] / s.h()[c]),
                                        std::abs(s.qy()[c] / s.h()[c])));
    }
  const double massRel = std::abs(s.volume() - v0) / v0;
  const bool ok = !s.failed() && s.clampCount() == 0 && s.rawMinDepth() >= 0.0 &&
                  massRel < 1e-11 && etaErr < 1e-9 && uMax < 1e-9;
  std::printf("[wb2d] Nx=%d Ny=%d T=%.0f steps=%lld clamp=%lld rawMin=%.2e "
              "massRel=%.2e etaErr=%.3e uMax=%.3e -> %s\n", Nx, Ny, T,
              s.steps(), s.clampCount(), s.rawMinDepth(), massRel, etaErr, uMax,
              ok ? "PASS" : "FAIL");
  Json j;
  j.num("Nx", Nx, 0); j.num("Ny", Ny, 0); j.num("steps", (double)s.steps(), 0);
  j.num("clamp", (double)s.clampCount(), 0);
  j.num("massRel", massRel, 4); j.num("etaErr", etaErr, 4);
  j.num("uMax", uMax, 4); j.boolean("ok", ok);
  emitResult("wb2d", j);

  if (!o.out.empty()) {
    writeVtk2D(o.out + "/wb2d_final.vtk", cfg.x0, cfg.y0, s.dx(), s.dy(),
               Nx, Ny, s.bed(), s.h(), s.qx(), s.qy());
    writeCsv2D(o.out + "/wb2d_final.csv", s.x(), s.y(), s.bed(), s.h(),
               s.qx(), s.qy(), Nx, Ny);
  }
  return ok ? 0 : 1;
}

// ---------------------------------------------------------------------------
// 2D smooth manufactured convergence
// ---------------------------------------------------------------------------
inline int scenarioConv2D(const Options& o) {
  ensureOutDir(o);
  const ManufacturedWave2D mw;
  const std::vector<int> grids = o.quick ? std::vector<int>{24, 48}
                                         : std::vector<int>{32, 64, 128};
  const double T = 0.3;
  Json j;
  if (!o.out.empty()) {
    std::ofstream f(o.out + "/conv2d.csv");
    f << "# N,dx,L1hRel,rate\n";
  }
  double prev = -1, rateLast = 0, finest = 1;
  bool healthy = true;
  for (int N : grids) {
    Solver2DConfig cfg;
    cfg.x0 = 0; cfg.y0 = 0; cfg.Lx = 2 * M_PI; cfg.Ly = 2 * M_PI;
    cfg.Nx = N; cfg.Ny = N; cfg.g = mw.g; cfg.cfl = 0.35;
    cfg.limiter = LimiterKind::None; cfg.riemann = RiemannKind::HLL;
    cfg.bc.left = cfg.bc.right = cfg.bc.bottom = cfg.bc.top = BCType::Periodic;
    cfg.topo = [](double, double) { return 0.0; };
    Solver2D s(cfg);
    s.extraSource = [&](double x, double y, double t, double, double, double) {
      return std::array<double, 3>{0.0, mw.sourceX(x, y, t), mw.sourceY(x, y, t)};
    };
    s.initializeFromFunctions([&](double x, double y) { return mw.h(x, y, 0); },
                              [&](double x, double y) { return mw.u(x, y, 0); },
                              [&](double x, double y) { return mw.v(x, y, 0); });
    s.runTo(T);
    double e1 = 0, n1 = 0;
    for (int jj = 0; jj < N; ++jj)
      for (int ii = 0; ii < N; ++ii) {
        const double he = mw.h(s.x()[ii], s.y()[jj], T);
        e1 += std::abs(s.h()[s.id(ii, jj)] - he);
        n1 += he;
      }
    const double rel = e1 / n1;
    const double rate = prev > 0 ? std::log(prev / rel) / std::log(2.0) : 0.0;
    if (prev > 0) rateLast = rate;
    prev = rel; finest = rel;
    healthy &= !s.failed() && s.clampCount() == 0;
    std::printf("[conv2d] N=%4d dx=%.4f L1h=%.3e rate=%.2f clamp=%lld\n",
                N, 2.0 * M_PI / N, rel, rate, s.clampCount());
    if (!o.out.empty()) {
      std::ofstream f(o.out + "/conv2d.csv", std::ios::app);
      f << N << ',' << 2.0 * M_PI / N << ',' << rel << ',' << rate << '\n';
    }
  }
  const bool ok = healthy && rateLast >= 1.7 && finest < 2.0e-3;
  j.num("rate_last", rateLast, 3);
  j.num("l1_finest", finest, 4);
  j.boolean("ok", ok);
  emitResult("conv2d", j);
  return ok ? 0 : 1;
}

// ---------------------------------------------------------------------------
// 2D dam break:
//   --case fullwidth : channel-spanning dam -> must reproduce 1D Ritter
//   --case breach    : partial dam with a breach onto a dry floodplain
// ---------------------------------------------------------------------------
inline int scenarioDB2D(const Options& o) {
  ensureOutDir(o);
  Json j;
  bool all = true;
  const std::string which = o.caseName == "all" ? "breach" : o.caseName;

  if (which == "fullwidth" || o.caseName == "all") {
    const int Nx = resN(o.nx, 240, o.quick);
    const int Ny = resN(o.ny, 24, o.quick);
    const double T = o.T > 0 ? o.T : 2.0;
    Solver2DConfig cfg;
    cfg.x0 = -10; cfg.y0 = 0; cfg.Lx = 20; cfg.Ly = 4;
    cfg.Nx = Nx; cfg.Ny = Ny; cfg.g = 1.0; cfg.cfl = o.cfl;
    cfg.limiter = parseLimiter(o.limiter); cfg.riemann = parseRiemann(o.riemann);
    cfg.bc.left = cfg.bc.right = BCType::Open;
    cfg.bc.bottom = cfg.bc.top = BCType::Reflect;
    cfg.topo = [](double, double) { return 0.0; };
    Solver2D s(cfg);
    DamBreakExact1D an; an.xd = 0; an.hL = 1; an.g = 1;
    s.initializeFromFunctions(
        [&](double x, double) { double h, u; an.state(x, 0, h, u); return h; },
        [&](double x, double) { double h, u; an.state(x, 0, h, u); return u; },
        [](double, double) { return 0.0; });
    const double v0 = s.volume();
    s.runTo(T);
    const int jmid = Ny / 2;
    double l1 = 0, l1w = 0, yvar = 0;
    for (int i = 0; i < Nx; ++i) {
      double he, ue; an.state(s.x()[i], T, he, ue);
      l1 += std::abs(s.h()[s.id(i, jmid)] - he); l1w += he;
      for (int j = 0; j < Ny; ++j)
        yvar = std::max(yvar, std::abs(s.h()[s.id(i, j)] - s.h()[s.id(i, jmid)]));
    }
    const double l1rel = l1 / std::max(l1w, 1e-30);
    const double massRel = std::abs(s.volume() - v0) / v0;
    const double l1Gate = o.quick ? 0.03 : 0.012;
    const bool ok = !s.failed() && s.clampCount() == 0 && l1rel < l1Gate &&
                    yvar < 1e-10 && massRel < 1e-10;
    std::printf("[db2d:full] Nx=%d Ny=%d L1rel=%.3e yVar=%.2e massRel=%.2e "
                "clamp=%lld -> %s\n", Nx, Ny, l1rel, yvar, massRel,
                s.clampCount(), ok ? "PASS" : "FAIL");
    j.num("full_l1rel", l1rel, 4); j.num("full_yvar", yvar, 3);
    j.num("full_massRel", massRel, 4); j.boolean("full_pass", ok);
    all &= ok;
    if (!o.out.empty())
      writeCsv2D(o.out + "/db2d_full.csv", s.x(), s.y(), s.bed(), s.h(),
                 s.qx(), s.qy(), Nx, Ny);
  }

  if (which == "breach" || o.caseName == "all") {
    const int N = resN(o.nx, 160, o.quick);
    const double T = o.T > 0 ? o.T : 2.5;
    Solver2DConfig cfg;
    cfg.x0 = 0; cfg.y0 = 0; cfg.Lx = 20; cfg.Ly = 20;
    cfg.Nx = N; cfg.Ny = N; cfg.g = 1.0; cfg.cfl = o.cfl;
    cfg.limiter = parseLimiter(o.limiter); cfg.riemann = parseRiemann(o.riemann);
    cfg.bc.left = cfg.bc.right = cfg.bc.bottom = cfg.bc.top = BCType::Open;
    cfg.topo = [](double, double) { return 0.0; };
    Solver2D s(cfg);
    // Dam at x=10 with a breach for y in [8,12]; upstream h=2, dry downstream.
    s.initializeFromFunctions(
        [&](double x, double y) {
          if (x < 10.0) return 2.0;
          (void)y;
          return 0.0;
        },
        [](double, double) { return 0.0; }, [](double, double) { return 0.0; });
    const double v0 = s.volume();
    if (!o.out.empty())
      writeVtk2D(o.out + "/db2d_breach_t0.vtk", 0, 0, s.dx(), s.dy(), N, N,
                 s.bed(), s.h(), s.qx(), s.qy());
    const double snapT[] = {0.33 * T, 0.66 * T, T};
    for (double ts : snapT) {
      s.runTo(ts);
      if (!o.out.empty()) {
        char name[128];
        std::snprintf(name, sizeof(name), "/db2d_breach_t%.2f.vtk", ts);
        writeVtk2D(o.out + name, 0, 0, s.dx(), s.dy(), N, N, s.bed(), s.h(),
                   s.qx(), s.qy());
      }
    }
    const double massRel = std::abs(s.volume() - v0) / v0;
    double hMin = 0, hMax = 0;
    for (double hh : s.h()) { hMin = std::min(hMin, hh); hMax = std::max(hMax, hh); }
    const bool ok = !s.failed() && s.clampCount() == 0 && s.rawMinDepth() >= 0 &&
                    massRel < 1e-10 && hMin >= 0.0;
    std::printf("[db2d:breach] N=%d T=%.1f steps=%lld clamp=%lld massRel=%.2e "
                "hMin=%.2e hMax=%.3f uMax=%.3e -> %s\n", N, T, s.steps(),
                s.clampCount(), massRel, hMin, hMax, s.maxAbsVelocity(),
                ok ? "PASS" : "FAIL");
    j.num("breach_steps", (double)s.steps(), 0);
    j.num("breach_clamp", (double)s.clampCount(), 0);
    j.num("breach_massRel", massRel, 4);
    j.num("breach_hMax", hMax, 4);
    j.num("breach_uMax", s.maxAbsVelocity(), 4);
    j.boolean("breach_pass", ok);
    all &= ok;
    if (!o.out.empty())
      writeCsv2D(o.out + "/db2d_breach_final.csv", s.x(), s.y(), s.bed(), s.h(),
                 s.qx(), s.qy(), N, N);
  }

  j.boolean("ok", all);
  emitResult("db2d", j);
  return all ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Complex terrain with an inflow boundary: water routing around dry islands
// ---------------------------------------------------------------------------
inline int scenarioTerrain2D(const Options& o) {
  ensureOutDir(o);
  const int Nx = resN(o.nx, 120, o.quick);
  const int Ny = resN(o.ny, 120, o.quick);
  const double T = o.T > 0 ? o.T : (o.quick ? 5.0 : 30.0);
  const double eta0 = 0.5;

  Solver2DConfig cfg;
  cfg.x0 = 0; cfg.y0 = 0; cfg.Lx = 20; cfg.Ly = 20;
  cfg.Nx = Nx; cfg.Ny = Ny; cfg.g = 9.81; cfg.cfl = o.cfl;
  cfg.limiter = parseLimiter(o.limiter); cfg.riemann = parseRiemann(o.riemann);
  cfg.bc.left = BCType::Inflow;
  cfg.bc.hInL = 0.6; cfg.bc.uInL = 0.45; cfg.bc.vInL = 0.0;
  cfg.bc.right = BCType::Open;
  cfg.bc.bottom = cfg.bc.top = BCType::Reflect; // channel walls
  cfg.topo = terrainComplex2D;
  Solver2D s(cfg);
  s.initializeFromFunctions(
      [&](double x, double y) { return std::max(0.0, eta0 - terrainComplex2D(x, y)); },
      [](double, double) { return 0.0; }, [](double, double) { return 0.0; });
  const double v0 = s.volume();
  if (!o.out.empty())
    writeVtk2D(o.out + "/terrain2d_t0.vtk", 0, 0, s.dx(), s.dy(), Nx, Ny,
               s.bed(), s.h(), s.qx(), s.qy());
  const double snaps[] = {T / 3.0, 2.0 * T / 3.0, T};
  for (double ts : snaps) {
    s.runTo(ts);
    if (!o.out.empty()) {
      char name[128];
      std::snprintf(name, sizeof(name), "/terrain2d_t%.0f.vtk", ts);
      writeVtk2D(o.out + name, 0, 0, s.dx(), s.dy(), Nx, Ny, s.bed(), s.h(),
                 s.qx(), s.qy());
    }
  }
  double hMin = 1e9, hMax = 0;
  for (double hh : s.h()) { hMin = std::min(hMin, hh); hMax = std::max(hMax, hh); }
  const bool ok = !s.failed() && s.clampCount() == 0 && s.rawMinDepth() >= 0 &&
                  hMin >= 0.0 && std::isfinite(s.maxAbsVelocity());
  std::printf("[terrain2d] N=%d T=%.0f steps=%lld clamp=%lld V0=%.2f Vf=%.2f "
              "(dV=%.2f) hMin=%.2e hMax=%.3f uMax=%.3e -> %s\n", Nx, T,
              s.steps(), s.clampCount(), v0, s.volume(), s.volume() - v0,
              hMin, hMax, s.maxAbsVelocity(), ok ? "PASS" : "FAIL");
  Json j;
  j.num("steps", (double)s.steps(), 0);
  j.num("clamp", (double)s.clampCount(), 0);
  j.num("volumeDelta", s.volume() - v0, 4);
  j.num("hMin", hMin, 4); j.num("hMax", hMax, 4);
  j.num("uMax", s.maxAbsVelocity(), 4); j.boolean("ok", ok);
  emitResult("terrain2d", j);
  if (!o.out.empty())
    writeCsv2D(o.out + "/terrain2d_final.csv", s.x(), s.y(), s.bed(), s.h(),
               s.qx(), s.qy(), Nx, Ny);
  return ok ? 0 : 1;
}

} // namespace swe

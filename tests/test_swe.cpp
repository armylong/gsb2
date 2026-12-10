// Fast regression / unit tests for the SWE solver. Invoked by ctest and also
// directly (returns non-zero if any check fails). These are the same physical
// guarantees the CLI scenarios exercise, at reduced resolution/runtime.
#include "swe/cli.hpp"

#include <cstdio>
#include <cmath>
#include <string>

using namespace swe;

static int g_failures = 0;
static int g_checks = 0;

#define CHECK(cond, msg)                                                          \
  do {                                                                             \
    ++g_checks;                                                                    \
    if (!(cond)) {                                                                 \
      ++g_failures;                                                                \
      std::printf("  [FAIL] %s (line %d): %s\n", __func__, __LINE__, msg);        \
    }                                                                              \
  } while (0)

static bool finiteState(const Solver1D& s) {
  for (double v : s.h()) if (!std::isfinite(v)) return false;
  for (double v : s.q()) if (!std::isfinite(v)) return false;
  return !s.failed();
}
static bool finiteState2(const Solver2D& s) {
  for (double v : s.h()) if (!std::isfinite(v)) return false;
  for (double v : s.qx()) if (!std::isfinite(v)) return false;
  for (double v : s.qy()) if (!std::isfinite(v)) return false;
  return !s.failed();
}

static void test_wb1d_bump() {
  std::printf("test_wb1d_bump ...\n");
  Solver1DConfig cfg;
  cfg.x0 = 0; cfg.L = 20; cfg.N = 120; cfg.g = 9.81; cfg.cfl = 0.45;
  cfg.limiter = LimiterKind::Minmod; cfg.riemann = RiemannKind::HLL;
  cfg.bc.left = cfg.bc.right = BCType::Reflect;
  cfg.topo = bumpParabolic1D;
  Solver1D s(cfg);
  const double eta0 = 0.5;
  s.initializeFromFunctions(
      [&](double x) { return std::max(0.0, eta0 - bumpParabolic1D(x)); },
      [](double) { return 0.0; });
  const double v0 = s.volume();
  s.runTo(10.0);
  double etaErr = 0, uMax = 0;
  for (int i = 0; i < cfg.N; ++i) {
    etaErr = std::max(etaErr, std::abs(s.h()[i] + s.bed()[i] - eta0));
    if (s.h()[i] > 1e-12) uMax = std::max(uMax, std::abs(s.q()[i] / s.h()[i]));
  }
  CHECK(finiteState(s), "non-finite state");
  CHECK(s.clampCount() == 0, "negative depths clamped");
  CHECK(s.rawMinDepth() >= 0.0, "raw negative depth");
  CHECK(std::abs(s.volume() - v0) / v0 < 1e-12, "mass not conserved");
  CHECK(etaErr < 1e-9, "free-surface drift");
  CHECK(uMax < 1e-9, "spurious velocity");
  std::printf("  etaErr=%.2e uMax=%.2e massRel=%.2e\n", etaErr, uMax,
              std::abs(s.volume() - v0) / v0);
}

static void test_wb1d_dry_island() {
  std::printf("test_wb1d_dry_island ...\n");
  Solver1DConfig cfg;
  cfg.x0 = 0; cfg.L = 20; cfg.N = 160; cfg.g = 9.81; cfg.cfl = 0.45;
  cfg.limiter = LimiterKind::Minmod; cfg.riemann = RiemannKind::HLL;
  cfg.bc.left = cfg.bc.right = BCType::Reflect;
  cfg.topo = bumpIsland1D;
  Solver1D s(cfg);
  const double eta0 = 0.30;
  s.initializeFromFunctions(
      [&](double x) { return std::max(0.0, eta0 - bumpIsland1D(x)); },
      [](double) { return 0.0; });
  const double v0 = s.volume();
  s.runTo(10.0);
  double etaErr = 0, uMax = 0;
  for (int i = 0; i < cfg.N; ++i) {
    const double ref = std::max(eta0, bumpIsland1D(s.x()[i]));
    etaErr = std::max(etaErr, std::abs(s.h()[i] + s.bed()[i] - ref));
    if (s.h()[i] > 1e-12) uMax = std::max(uMax, std::abs(s.q()[i] / s.h()[i]));
  }
  CHECK(finiteState(s), "non-finite state");
  CHECK(s.clampCount() == 0, "negative depths clamped");
  CHECK(std::abs(s.volume() - v0) / v0 < 1e-12, "mass not conserved");
  CHECK(etaErr < 1e-9, "dry-island equilibrium drift");
  CHECK(uMax < 1e-9, "spurious velocity near island");
  std::printf("  etaErr=%.2e uMax=%.2e\n", etaErr, uMax);
}

static void test_wb2d_terrain() {
  std::printf("test_wb2d_terrain ...\n");
  Solver2DConfig cfg;
  cfg.x0 = 0; cfg.y0 = 0; cfg.Lx = 20; cfg.Ly = 20; cfg.Nx = 48; cfg.Ny = 48;
  cfg.g = 9.81; cfg.cfl = 0.45; cfg.limiter = LimiterKind::Minmod;
  cfg.riemann = RiemannKind::HLL;
  cfg.bc.left = cfg.bc.right = cfg.bc.bottom = cfg.bc.top = BCType::Reflect;
  cfg.topo = terrainComplex2D;
  Solver2D s(cfg);
  const double eta0 = 0.5;
  s.initializeFromFunctions(
      [&](double x, double y) { return std::max(0.0, eta0 - terrainComplex2D(x, y)); },
      [](double, double) { return 0.0; }, [](double, double) { return 0.0; });
  const double v0 = s.volume();
  s.runTo(3.0);
  double etaErr = 0, uMax = 0;
  for (int j = 0; j < cfg.Ny; ++j)
    for (int i = 0; i < cfg.Nx; ++i) {
      const int c = s.id(i, j);
      const double ref = std::max(eta0, terrainComplex2D(s.x()[i], s.y()[j]));
      etaErr = std::max(etaErr, std::abs(s.h()[c] + s.bed()[c] - ref));
      if (s.h()[c] > 1e-12)
        uMax = std::max(uMax, std::max(std::abs(s.qx()[c] / s.h()[c]),
                                        std::abs(s.qy()[c] / s.h()[c])));
    }
  CHECK(finiteState2(s), "non-finite state");
  CHECK(s.clampCount() == 0, "negative depths clamped");
  CHECK(std::abs(s.volume() - v0) / v0 < 1e-12, "mass not conserved");
  CHECK(etaErr < 1e-9, "2D terrain equilibrium drift");
  CHECK(uMax < 1e-9, "2D spurious velocity");
  std::printf("  etaErr=%.2e uMax=%.2e massRel=%.2e\n", etaErr, uMax,
              std::abs(s.volume() - v0) / v0);
}

static void test_ritter() {
  std::printf("test_ritter_dry ...\n");
  Solver1DConfig cfg;
  cfg.x0 = -10; cfg.L = 20; cfg.N = 200; cfg.g = 1.0; cfg.cfl = 0.4;
  cfg.limiter = LimiterKind::Minmod; cfg.riemann = RiemannKind::HLL;
  cfg.bc.left = cfg.bc.right = BCType::Open;
  cfg.topo = [](double) { return 0.0; };
  Solver1D s(cfg);
  DamBreakExact1D an; an.xd = 0; an.hL = 1; an.g = 1;
  s.initializeFromFunctions(
      [&](double x) { double h, u; an.state(x, 0, h, u); return h; },
      [&](double x) { double h, u; an.state(x, 0, h, u); return u; });
  const double v0 = s.volume();
  const double T = 1.5;
  s.runTo(T);
  const ProfileError pe = profileError1D(s, T, an);
  // Well-resolved fan iso-depth contour (rigorous wave-position check).
  const double hTrack = 0.02;
  const double xfTrack = crossingX1D(s, hTrack);
  const double xfTrackExact =
      an.xd + (2.0 * an.c0() - 3.0 * std::sqrt(an.g * hTrack)) * T;
  // Degenerate h->0 dry tip: leading edge vs theoretical front 2 c0 T.
  const double xfNum = crossingX1D(s, 1.0e-6);
  const double xfExact = an.frontX(T);
  double hMax = 0;
  for (double hh : s.h()) hMax = std::max(hMax, hh);
  CHECK(finiteState(s), "non-finite");
  CHECK(s.clampCount() == 0, "negativity clamp");
  CHECK(s.rawMinDepth() >= 0.0, "raw negative");
  CHECK(std::abs(s.volume() - v0) / v0 < 1e-10, "mass error");
  CHECK(pe.l1hRel < 0.012, "Ritter L1 error too large");
  CHECK(xfTrack > 0 && std::abs(xfTrack - xfTrackExact) / xfTrackExact < 0.15,
        "rarefaction iso-contour position");
  CHECK(xfNum > 0 && std::abs(xfNum - xfExact) / xfExact < 0.20, "front position");
  CHECK(hMax <= 1.0 + 1e-7, "overshoot above reservoir");
  std::printf("  L1rel=%.3e track=%.3f/exact=%.3f front=%.3f/exact=%.3f hMax=%.6f\n",
              pe.l1hRel, xfTrack, xfTrackExact, xfNum, xfExact, hMax);
}

static void test_stoker() {
  std::printf("test_stoker_wet ...\n");
  Solver1DConfig cfg;
  cfg.x0 = 0; cfg.L = 20; cfg.N = 240; cfg.g = 1.0; cfg.cfl = 0.4;
  cfg.limiter = LimiterKind::Minmod; cfg.riemann = RiemannKind::HLL;
  cfg.bc.left = cfg.bc.right = BCType::Open;
  cfg.topo = [](double) { return 0.0; };
  Solver1D s(cfg);
  StokerDamBreak1D an(10.0, 1.0, 0.1, 1.0);
  s.initializeFromFunctions(
      [&](double x) { double h, u; an.state(x, 0, h, u); return h; },
      [&](double x) { double h, u; an.state(x, 0, h, u); return u; });
  const double T = 1.5;
  s.runTo(T);
  const ProfileError pe = profileError1D(s, T, an);
  int ig = 1; double dg = -1;
  for (int i = 1; i < cfg.N; ++i) {
    double d = std::abs(s.h()[i] - s.h()[i - 1]);
    if (d > dg) { dg = d; ig = i; }
  }
  const double dx = cfg.L / cfg.N;
  const double shockFaceX = cfg.x0 + ig * dx;
  const double errDx = std::abs(shockFaceX - an.shockX(T)) / dx;
  CHECK(finiteState(s), "non-finite");
  CHECK(s.clampCount() == 0, "negativity clamp");
  CHECK(pe.l1hRel < 0.01, "Stoker L1 error");
  CHECK(errDx < 3.0, "shock location");
  std::printf("  L1rel=%.3e shockErr=%.2f dx (num=%.3f exact=%.3f h2=%.4f)\n",
              pe.l1hRel, errDx, shockFaceX, an.shockX(T), an.h2);
}

static void test_conv1d_order() {
  std::printf("test_conv1d_order ...\n");
  const ManufacturedWave1D mw;
  const double T = 0.3;
  double prev = -1, rate = 0, finest = 1;
  for (int N : {32, 64, 128}) {
    Solver1DConfig cfg;
    cfg.x0 = 0; cfg.L = 2 * M_PI; cfg.N = N; cfg.g = mw.g; cfg.cfl = 0.35;
    cfg.limiter = LimiterKind::None; cfg.riemann = RiemannKind::HLL;
    cfg.bc.left = cfg.bc.right = BCType::Periodic;
    cfg.topo = [](double) { return 0.0; };
    Solver1D s(cfg);
    s.extraSource = [&](double x, double t, double, double) {
      return std::array<double, 2>{0.0, mw.momentumSource(x, t)};
    };
    s.initializeFromFunctions([&](double x) { return mw.h(x, 0); },
                              [&](double x) { return mw.u(x, 0); });
    s.runTo(T);
    double e = 0, n = 0;
    for (int i = 0; i < N; ++i) {
      const double he = mw.h(s.x()[i], T);
      e += std::abs(s.h()[i] - he); n += he;
    }
    const double rel = e / n;
    if (prev > 0) rate = std::log(prev / rel) / std::log(2.0);
    prev = rel; finest = rel;
    CHECK(s.clampCount() == 0, "clamp in convergence run");
  }
  CHECK(rate >= 1.6, "1D convergence rate below 2nd order");
  CHECK(finest < 5e-4, "1D finest error too large");
  std::printf("  finest L1rel=%.3e rate=%.2f\n", finest, rate);
}

static void test_conv2d_order() {
  std::printf("test_conv2d_order ...\n");
  const ManufacturedWave2D mw;
  const double T = 0.2;
  double prev = -1, rate = 0;
  for (int N : {24, 48, 96}) {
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
    double e = 0, n = 0;
    for (int j = 0; j < N; ++j)
      for (int i = 0; i < N; ++i) {
        const double he = mw.h(s.x()[i], s.y()[j], T);
        e += std::abs(s.h()[s.id(i, j)] - he); n += he;
      }
    const double rel = e / n;
    if (prev > 0) rate = std::log(prev / rel) / std::log(2.0);
    prev = rel;
    CHECK(s.clampCount() == 0, "clamp in 2D convergence run");
  }
  CHECK(rate >= 1.5, "2D convergence rate below 2nd order");
  std::printf("  rate=%.2f\n", rate);
}

static void test_inflow_uniform() {
  std::printf("test_inflow_uniform ...\n");
  Solver1DConfig cfg;
  cfg.x0 = 0; cfg.L = 10; cfg.N = 80; cfg.g = 9.81; cfg.cfl = 0.4;
  cfg.limiter = LimiterKind::Minmod; cfg.riemann = RiemannKind::HLL;
  cfg.bc.left = BCType::Inflow; cfg.bc.hInL = 1.0; cfg.bc.uInL = 0.5;
  cfg.bc.right = BCType::Open;
  cfg.topo = [](double) { return 0.0; };
  Solver1D s(cfg);
  s.initializeFromFunctions([](double) { return 1.0; }, [](double) { return 0.5; });
  const double v0 = s.volume();
  s.runTo(1.0);
  double hErr = 0;
  for (double hh : s.h()) hErr = std::max(hErr, std::abs(hh - 1.0));
  CHECK(finiteState(s), "non-finite");
  CHECK(s.clampCount() == 0, "clamp");
  CHECK(hErr < 1e-8, "uniform inflow state not preserved");
  CHECK(std::abs(s.volume() - v0) / v0 < 1e-12, "through-flow mass balance");
  std::printf("  max|h-1|=%.2e massRel=%.2e\n", hErr,
              std::abs(s.volume() - v0) / v0);
}

int main() {
  std::printf("=== swe unit/regression tests ===\n");
  test_wb1d_bump();
  test_wb1d_dry_island();
  test_wb2d_terrain();
  test_ritter();
  test_stoker();
  test_conv1d_order();
  test_conv2d_order();
  test_inflow_uniform();
  std::printf("\n%d checks, %d failures\n", g_checks, g_failures);
  if (g_failures == 0) std::printf("ALL TESTS PASSED\n");
  return g_failures == 0 ? 0 : 1;
}

// Self-checks for the thin-sheet dye diffusion solver.
//
// Every test is an assertion on physically required behaviour.  Failures print
// the measured quantity so a regression can be diagnosed from the log alone.

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "dye/sheet.hpp"

namespace {

using dye::AffineDeformation;
using dye::AnalyticDeformation;
using dye::Edge;
using dye::EdgeCondition;
using dye::Mat2;
using dye::Options;
using dye::Simulation;
using dye::Vec2;

constexpr double kPi = 3.14159265358979323846;

int gFailures = 0;
int gChecks = 0;

void check(bool condition, const std::string& what, double measured) {
  ++gChecks;
  if (!condition) {
    ++gFailures;
    std::printf("FAIL: %s (measured %.6e)\n", what.c_str(), measured);
  } else {
    std::printf("ok:   %s (%.3e)\n", what.c_str(), measured);
  }
}

std::shared_ptr<dye::Deformation> deformingSheet() {
  return std::make_shared<AffineDeformation>(Vec2(0.5, 0.5), [](double t) {
    const double stretch = 1.0 + 0.3 * std::sin(2.0 * kPi * t);
    const double shear = 0.25 * std::sin(3.0 * t);
    return dye::rotation(0.8 * t) * Mat2(stretch, shear, 0.0, 1.0 / stretch);
  });
}

Options baseOptions(int n) {
  Options opt;
  opt.nx = n;
  opt.ny = n;
  opt.dt = 0.02;
  opt.diffusivity = 0.05;
  return opt;
}

// --- 1. Initial state reproduces the requested concentration. -----------------
void testInitialState() {
  Options opt = baseOptions(16);
  Simulation sim(opt, std::make_shared<dye::IdentityDeformation>());
  // Zero-mean perturbation so the integral is known exactly.
  auto f = [](Vec2 X) { return 1.5 + 0.5 * std::sin(2.0 * kPi * X.x); };
  sim.setInitialConcentration(f);
  auto r = sim.run(0.0, 0.0);
  check(std::abs(r.samples[0].totalDye - 1.5) < 1e-12, "initial total is the field integral",
        std::abs(r.samples[0].totalDye - 1.5));
  // Reported cell concentrations must be the local concentration, not the
  // amount per reference area.
  const int n = opt.nx;
  const double mid = 1.5 + 0.5 * std::sin(2.0 * kPi * 0.26);
  const double got = r.samples[0].cellConcentration[n / 4 + n * (opt.ny / 2)];
  check(std::abs(got - mid) < 0.12, "reported concentration matches the initial field",
        std::abs(got - mid));
}

// --- 2. Uniform concentration under isochoric rotation/shear stays uniform. ---
void testUniformNoStripes() {
  Options opt = baseOptions(24);
  Simulation sim(opt, deformingSheet());
  sim.setInitialConcentration([](Vec2) { return 2.0; });
  std::vector<double> times;
  for (int i = 1; i <= 10; ++i) times.push_back(0.1 * i);
  auto r = sim.run(1.0, times);
  double worst = 0.0;
  for (const auto& s : r.samples) {
    worst = std::max(worst, std::abs(s.maxConcentration - s.minConcentration));
  }
  check(worst < 1e-10, "uniform field has no rotation/shear stripes", worst);
}

// --- 3. Sealed sheet: total dye is invariant over twenty periods. ------------
void testSealedConservation() {
  Options opt = baseOptions(24);
  opt.dt = 0.01;
  Simulation sim(opt, deformingSheet());
  sim.setInitialConcentration(
      [](Vec2 X) { return 1.0 + 0.5 * std::cos(2.0 * kPi * X.x) * std::cos(2.0 * kPi * X.y); });
  std::vector<double> times;
  for (int i = 1; i <= 200; ++i) times.push_back(0.1 * i);
  auto r = sim.run(20.0, times);
  double worst = 0.0;
  for (const auto& s : r.samples) {
    worst = std::max(worst, std::abs(s.totalDye - r.initialDye) / r.initialDye);
  }
  check(worst <= 1e-5, "sealed total over 20 periods within 1e-5 relative", worst);
  check(r.samples.back().minConcentration >= 0.0, "concentration stays non-negative",
        r.samples.back().minConcentration);
}

// --- 4. Edge exchange: storage change equals cumulative net input. -----------
void testEdgeBalance() {
  Options opt = baseOptions(20);
  opt.dt = 0.01;
  Simulation sim(opt, deformingSheet());
  sim.setInitialConcentration([](Vec2) { return 0.0; });
  sim.setEdgeCondition(Edge::Left, EdgeCondition::influx(0.5));
  sim.setEdgeCondition(Edge::Right, EdgeCondition::bathExchange(0.0, 0.25));
  sim.setEdgeCondition(Edge::Top, EdgeCondition::bathExchange(1.0, 0.2));
  std::vector<double> times;
  for (int i = 1; i <= 12; ++i) times.push_back(0.15 * i);
  auto r = sim.run(1.8, times);
  double worst = 0.0;
  bool sawInput = false, sawOutput = false;
  for (const auto& s : r.samples) {
    worst = std::max(worst, std::abs(s.massBalanceError()));
    sawInput = sawInput || s.cumulativeInput > 0.0;
    sawOutput = sawOutput || s.cumulativeOutput > 0.0;
  }
  check(worst < 1e-9, "edge storage change matches net boundary input", worst);
  check(sawInput && sawOutput, "both inflow and extraction actually occurred",
        worst);
  check(r.samples.back().minConcentration >= 0.0, "edge exchange never goes negative",
        r.samples.back().minConcentration);
}

// --- 5. Repeatability: extra intermediate samples do not change readings. ----
void testRepeatability() {
  Options opt = baseOptions(20);
  auto field = [](Vec2 X) { return 1.0 + 0.5 * std::sin(3.0 * X.x) * std::cos(2.0 * X.y); };
  Simulation a(opt, deformingSheet());
  Simulation b(opt, deformingSheet());
  a.setInitialConcentration(field);
  b.setInitialConcentration(field);
  auto endOnly = a.run(1.0, 1.0);
  std::vector<double> dense;
  for (int i = 1; i <= 50; ++i) dense.push_back(0.02 * i);
  auto many = b.run(1.0, dense);
  double worst = std::abs(endOnly.samples[0].totalDye - many.samples.back().totalDye);
  for (std::size_t k = 0; k < endOnly.samples[0].cellConcentration.size(); ++k) {
    worst = std::max(worst, std::abs(endOnly.samples[0].cellConcentration[k] -
                                     many.samples.back().cellConcentration[k]));
  }
  check(worst == 0.0, "shared-time readings are bitwise identical", worst);
}

// --- 6. Rotation of the reference frame leaves concentrations unchanged. -----
void testRotationalCovariance() {
  const double alpha = 0.7;
  Options opt = baseOptions(20);
  auto base = deformingSheet();
  auto rotated = std::make_shared<AnalyticDeformation>(
      [base, alpha](Vec2 X, double t) { return dye::rotation(alpha) * base->map(X, t); });
  auto field = [](Vec2 X) { return 1.0 + 0.5 * std::sin(3.0 * X.x) * std::cos(2.0 * X.y); };
  Simulation a(opt, base);
  Simulation b(opt, rotated);
  a.setInitialConcentration(field);
  b.setInitialConcentration(field);
  const int n = 5;
  for (int j = 0; j <= n; ++j) {
    for (int i = 0; i <= n; ++i) {
      const Vec2 X(static_cast<double>(i) / n, static_cast<double>(j) / n);
      a.addMaterialProbe(X);
      b.addMaterialProbe(X);
    }
  }
  auto ra = a.run(1.0, 1.0);
  auto rb = b.run(1.0, 1.0);
  double worst = 0.0;
  for (std::size_t k = 0; k < ra.samples[0].materialProbeConcentration.size(); ++k) {
    worst = std::max(worst, std::abs(ra.samples[0].materialProbeConcentration[k] -
                                     rb.samples[0].materialProbeConcentration[k]));
  }
  check(worst < 1e-8, "rotated reference frame gives the same field", worst);
}

// --- 7. Material probe and table probe agree at the same point. --------------
void testProbeKinds() {
  Options opt = baseOptions(20);
  auto def = deformingSheet();
  Simulation sim(opt, def);
  sim.setInitialConcentration([](Vec2 X) { return 2.0 + X.x; });
  const Vec2 X(0.3, 0.7);
  const Vec2 x = def->map(X, 0.5);
  sim.addMaterialProbe(X);
  sim.addTableProbe(x);
  auto r = sim.run(1.0, 0.5);
  const double material = r.samples[0].materialProbeConcentration[0];
  const double table = r.samples[0].tableProbeConcentration[0];
  check(std::abs(material - table) < 1e-10, "material and table probes agree",
        std::abs(material - table));
  // A table point outside the moving sheet reads NaN.
  Simulation off(opt, def);
  off.setInitialConcentration([](Vec2) { return 1.0; });
  off.addTableProbe(Vec2(5.0, 5.0));
  auto roff = off.run(0.1, 0.1);
  check(std::isnan(roff.samples[0].tableProbeConcentration[0]),
        "table probe off the sheet is not-a-number", 0.0);
}

// --- 8. Non-uniform stretch: stretched regions get paler, total conserved. ---
void testStretchDilution() {
  Options opt = baseOptions(24);
  opt.diffusivity = 0.0;
  auto def = std::make_shared<AnalyticDeformation>([](Vec2 X, double t) {
    const double sx = 1.0 + 0.6 * t * X.x;
    const double sy = 1.0 / (1.0 + 0.3 * t);
    return Vec2(sx * X.x, sy * X.y);
  });
  Simulation sim(opt, def);
  sim.setInitialConcentration([](Vec2) { return 1.0; });
  auto r = sim.run(1.0, 1.0);
  const auto& s = r.samples[0];
  const int n = opt.nx;
  const double left = s.cellConcentration[2 + n * (opt.ny / 2)];
  const double right = s.cellConcentration[(n - 3) + n * (opt.ny / 2)];
  check(right < left, "stretched side is paler than compressed side", left - right);
  check(std::abs(s.totalDye - r.initialDye) < 1e-10, "stretch preserves total dye",
        std::abs(s.totalDye - r.initialDye));
}

// --- 9. Non-negative readings for non-negative initial dye, sealed edges. ----
void testNonNegative() {
  Options opt = baseOptions(16);
  opt.diffusivity = 0.2;
  auto def = std::make_shared<AnalyticDeformation>([](Vec2 X, double t) {
    const double a = 1.0 + 0.4 * std::sin(4.0 * t);
    return Vec2(a * X.x + 0.3 * std::sin(2.0 * X.y) * t, X.y / a + 0.2 * X.x * std::sin(t));
  });
  Simulation sim(opt, def);
  sim.setInitialConcentration([](Vec2 X) {
    return X.x < 0.5 ? 1.0 : 0.0;  // sharp, non-smooth initial front
  });
  auto r = sim.run(2.0, std::vector<double>{0.5, 1.0, 1.5, 2.0});
  double worst = 0.0;
  for (const auto& s : r.samples) worst = std::min(worst, s.minConcentration);
  check(worst >= -1e-12, "no negative concentration", worst);
}

// --- 10. Space/time convergence against an independent analytic solution. -----
// Uniform isotropic stretch phi(X,t) = a(t) X with a(t) = 1 + r t.  The
// concentration obeys dc/dt = -(2 a'/a) c + (D/a^2) lap c, whose solution for
// c0 = 1 + k cos(pi x) cos(pi y) is
//   c = (1 + k T cos(pi x) cos(pi y)) / a^2,
//   T = exp(-2 pi^2 D * int_0^t a(s)^-2 ds).
// This reference comes from a different (spectral, Lagrangian) derivation than
// the finite-element scheme under test.
void testConvergence() {
  const double T = 1.0, D = 0.1, rate = 0.2, k = 0.5;
  auto def = std::make_shared<AffineDeformation>(
      Vec2(0.5, 0.5), [rate](double t) {
        const double a = 1.0 + rate * t;
        return Mat2(a, 0.0, 0.0, a);
      });
  const double aEnd = 1.0 + rate * T;
  const double integral = (1.0 / rate) * (1.0 - 1.0 / aEnd);  // int_0^T a^-2 dt
  const double decay = std::exp(-2.0 * kPi * kPi * D * integral);
  auto runCase = [&](int n, double dt) {
    Options opt;
    opt.nx = n;
    opt.ny = n;
    opt.dt = dt;
    opt.diffusivity = D;
    opt.cfl = 0.8;
    Simulation sim(opt, def);
    sim.setInitialConcentration(
        [k](Vec2 X) { return 1.0 + k * std::cos(kPi * X.x) * std::cos(kPi * X.y); });
    std::vector<Vec2> probes;
    for (int j = 0; j <= n; ++j) {
      for (int i = 0; i <= n; ++i) {
        const Vec2 X(static_cast<double>(i) / n, static_cast<double>(j) / n);
        probes.push_back(X);
        sim.addMaterialProbe(X);
      }
    }
    auto r = sim.run(T, T);
    double err = 0.0;
    for (std::size_t p = 0; p < probes.size(); ++p) {
      const Vec2& X = probes[p];
      const double exact =
          (1.0 + k * decay * std::cos(kPi * X.x) * std::cos(kPi * X.y)) / (aEnd * aEnd);
      err = std::max(err, std::abs(r.samples[0].materialProbeConcentration[p] - exact));
    }
    return err;
  };
  const double e1 = runCase(16, 1.0 / 16.0);
  const double e2 = runCase(32, 1.0 / 32.0);
  const double e3 = runCase(64, 1.0 / 64.0);
  check(e1 / e2 >= 3.0, "first refinement at least triples accuracy", e1 / e2);
  check(e2 / e3 >= 3.0, "second refinement at least triples accuracy", e2 / e3);
}

}  // namespace

int main() {
  testInitialState();
  testUniformNoStripes();
  testSealedConservation();
  testEdgeBalance();
  testRepeatability();
  testRotationalCovariance();
  testProbeKinds();
  testStretchDilution();
  testNonNegative();
  testConvergence();
  std::printf("\n%d checks, %d failures\n", gChecks, gFailures);
  return gFailures == 0 ? 0 : 1;
}

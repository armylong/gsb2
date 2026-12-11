// Command-line driver for the thin-sheet dye diffusion solver.
//
// Usage:
//   dye_demo                      run the built-in scenarios
//   dye_demo <scenario>           run one scenario
//   dye_demo list                 list scenarios
//
// Scenarios are the worked examples described in README.md.

#include <cmath>
#include <cstdio>
#include <cstring>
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

void printHeader(const char* title) {
  std::printf("\n=== %s ===\n", title);
}

// Stable, narrow, rotating and shearing deformation used throughout.
std::shared_ptr<dye::Deformation> demoDeformation() {
  return std::make_shared<AffineDeformation>(
      Vec2(0.5, 0.5), [](double t) {
        const double stretch = 1.0 + 0.3 * std::sin(2.0 * kPi * t);
        const double shear = 0.25 * std::sin(3.0 * t);
        const Mat2 S(stretch, shear, 0.0, 1.0 / stretch);
        return dye::rotation(0.8 * t) * S;
      });
}

void reportSample(const dye::Sample& s) {
  std::printf("t=%.3f  total=%.10f  byArea=%.10f  area=%.6f\n", s.t, s.totalDye,
              s.totalByCurrentArea, s.sheetArea);
  std::printf("        c in [%.6f, %.6f]  in=%.10f  out=%.10f  balance=%.2e\n",
              s.minConcentration, s.maxConcentration, s.cumulativeInput,
              s.cumulativeOutput, s.massBalanceError());
}

// 1. Uniform concentration stays uniform under rotation, stretch and shear.
int scenarioUniform() {
  printHeader("uniform concentration under rotation + stretch + shear");
  Options opt;
  opt.nx = 32;
  opt.ny = 32;
  opt.dt = 0.02;
  opt.diffusivity = 0.05;
  Simulation sim(opt, demoDeformation());
  sim.setInitialConcentration([](Vec2) { return 2.0; });
  std::vector<double> times;
  for (int i = 1; i <= 8; ++i) times.push_back(0.125 * i);
  const auto result = sim.run(1.0, times);
  double worstSpread = 0.0;
  for (const auto& s : result.samples) {
    reportSample(s);
    worstSpread = std::max(worstSpread, s.maxConcentration - s.minConcentration);
  }
  std::printf("worst concentration spread: %.3e\n", worstSpread);
  return worstSpread < 1e-9 ? 0 : 1;
}

// 2. Sealed sheet, twenty periods of reversing deformation: total is constant.
int scenarioSealed() {
  printHeader("sealed sheet, 20 periods of reversing deformation");
  Options opt;
  opt.nx = 32;
  opt.ny = 32;
  opt.dt = 0.01;
  opt.diffusivity = 0.04;
  Simulation sim(opt, demoDeformation());
  sim.setInitialConcentration(
      [](Vec2 X) { return 1.0 + 0.5 * std::cos(2.0 * kPi * X.x) * std::cos(2.0 * kPi * X.y); });
  std::vector<double> times;
  for (int i = 1; i <= 200; ++i) times.push_back(0.1 * i);
  const auto result = sim.run(20.0, times);
  double worst = 0.0;
  for (const auto& s : result.samples) {
    worst = std::max(worst, std::abs(s.totalDye - result.initialDye) / result.initialDye);
  }
  std::printf("initial dye: %.12f\n", result.initialDye);
  std::printf("worst relative total error over 200 samples: %.3e\n", worst);
  std::printf("negative concentrations observed: %s\n",
              result.samples.back().minConcentration < 0.0 ? "yes" : "no");
  return worst < 1e-5 ? 0 : 1;
}

// 3. Edge exchange: inflow on the left, extraction on the right, bath on top.
int scenarioEdges() {
  printHeader("edge exchange on a moving sheet");
  Options opt;
  opt.nx = 24;
  opt.ny = 24;
  opt.dt = 0.01;
  opt.diffusivity = 0.02;
  Simulation sim(opt, demoDeformation());
  sim.setInitialConcentration([](Vec2) { return 0.0; });
  sim.setEdgeCondition(Edge::Left, EdgeCondition::influx(0.5));
  sim.setEdgeCondition(Edge::Right, EdgeCondition::bathExchange(0.0, 0.3));
  sim.setEdgeCondition(Edge::Top, EdgeCondition::bathExchange(1.0, 0.2));
  std::vector<double> times;
  for (int i = 1; i <= 10; ++i) times.push_back(0.2 * i);
  const auto result = sim.run(2.0, times);
  double worst = 0.0;
  for (const auto& s : result.samples) {
    reportSample(s);
    worst = std::max(worst, std::abs(s.massBalanceError()));
  }
  std::printf("worst |storage change - net boundary input|: %.3e\n", worst);
  return worst < 1e-9 ? 0 : 1;
}

// 4. Non-uniform stretching: where the sheet stretches it gets paler, where it
//    compresses it gets darker, while the total amount is untouched.
int scenarioStretch() {
  printHeader("non-uniform stretch: diluted where stretched");
  Options opt;
  opt.nx = 32;
  opt.ny = 32;
  opt.dt = 0.02;
  opt.diffusivity = 0.0;
  auto def = std::make_shared<AnalyticDeformation>([](Vec2 X, double t) {
    const double sx = 1.0 + 0.6 * t * X.x;  // stretches more to the right
    const double sy = 1.0 / (1.0 + 0.3 * t);
    return Vec2(sx * X.x, sy * X.y);
  });
  Simulation sim(opt, def);
  sim.setInitialConcentration([](Vec2) { return 1.0; });
  const auto result = sim.run(1.0, 1.0);
  const auto& s = result.samples[0];
  std::printf("total dye: %.10f (initial %.10f)\n", s.totalDye, result.initialDye);
  std::printf("concentration range: [%.6f, %.6f]\n", s.minConcentration,
              s.maxConcentration);
  // Right side stretched more than the left, so it must be paler.
  if (!s.cellConcentration.empty()) {
    const int n = opt.nx;
    const double left = s.cellConcentration[2 + n * (opt.ny / 2)];
    const double right = s.cellConcentration[(n - 3) + n * (opt.ny / 2)];
    std::printf("mid-row left c=%.6f  right c=%.6f  (right thinner: %s)\n", left, right,
                right < left ? "yes" : "no");
    if (!(right < left)) return 1;
  }
  const bool conserved = std::abs(s.totalDye - result.initialDye) < 1e-10;
  return conserved ? 0 : 1;
}

// 5. Repeatability: extra intermediate readings never change a shared reading.
int scenarioRepeatability() {
  printHeader("repeatability with extra intermediate samples");
  Options opt;
  opt.nx = 24;
  opt.ny = 24;
  opt.dt = 0.02;
  opt.diffusivity = 0.05;
  auto make = [&] {
    auto sim = std::make_unique<Simulation>(opt, demoDeformation());
    sim->setInitialConcentration(
        [](Vec2 X) { return 1.0 + 0.5 * std::sin(3.0 * X.x) * std::cos(2.0 * X.y); });
    return sim;
  };
  auto a = make();
  auto b = make();
  const auto endOnly = a->run(1.0, 1.0);
  std::vector<double> many;
  for (int i = 1; i <= 40; ++i) many.push_back(0.025 * i);
  const auto dense = b->run(1.0, many);
  double worst = std::abs(endOnly.samples[0].totalDye - dense.samples.back().totalDye);
  for (std::size_t k = 0; k < endOnly.samples[0].cellConcentration.size(); ++k) {
    worst = std::max(worst,
                     std::abs(endOnly.samples[0].cellConcentration[k] -
                              dense.samples.back().cellConcentration[k]));
  }
  std::printf("max difference at the shared final time: %.3e\n", worst);
  return worst == 0.0 ? 0 : 1;
}

// 6. Rotational covariance of the reference frame.
int scenarioRotation() {
  printHeader("rotating the reference frame leaves results unchanged");
  const double alpha = 0.7;
  Options opt;
  opt.nx = 24;
  opt.ny = 24;
  opt.dt = 0.02;
  opt.diffusivity = 0.05;
  auto base = demoDeformation();
  auto rotated = std::make_shared<AnalyticDeformation>(
      [base, alpha](Vec2 X, double t) { return dye::rotation(alpha) * base->map(X, t); });
  auto field = [](Vec2 X) { return 1.0 + 0.5 * std::sin(3.0 * X.x) * std::cos(2.0 * X.y); };

  Simulation a(opt, base);
  Simulation b(opt, rotated);
  a.setInitialConcentration(field);
  b.setInitialConcentration(field);
  const int n = 6;
  for (int j = 0; j <= n; ++j) {
    for (int i = 0; i <= n; ++i) {
      const Vec2 X(static_cast<double>(i) / n, static_cast<double>(j) / n);
      a.addMaterialProbe(X);
      b.addMaterialProbe(X);
    }
  }
  const auto ra = a.run(1.0, 1.0);
  const auto rb = b.run(1.0, 1.0);
  double worst = 0.0;
  for (std::size_t k = 0; k < ra.samples[0].materialProbeConcentration.size(); ++k) {
    worst = std::max(worst, std::abs(ra.samples[0].materialProbeConcentration[k] -
                                     rb.samples[0].materialProbeConcentration[k]));
  }
  std::printf("max probe difference between frames: %.3e\n", worst);
  return worst < 1e-8 ? 0 : 1;
}

// 7. Table probe vs material probe: same point in space and material.
int scenarioProbes() {
  printHeader("material probe and table probe agree at the same point");
  Options opt;
  opt.nx = 24;
  opt.ny = 24;
  opt.dt = 0.02;
  opt.diffusivity = 0.05;
  auto def = demoDeformation();
  Simulation sim(opt, def);
  sim.setInitialConcentration([](Vec2 X) { return 2.0 + X.x; });
  const Vec2 X(0.3, 0.7);
  const Vec2 x = def->map(X, 0.5);
  sim.addMaterialProbe(X);
  sim.addTableProbe(x);
  const auto r = sim.run(1.0, 0.5);
  const double material = r.samples[0].materialProbeConcentration[0];
  const double table = r.samples[0].tableProbeConcentration[0];
  std::printf("material probe: %.10f\n", material);
  std::printf("table probe:    %.10f\n", table);
  std::printf("difference:     %.3e\n", std::abs(material - table));
  return std::abs(material - table) < 1e-10 ? 0 : 1;
}

struct Scenario {
  const char* name;
  int (*run)();
};

const Scenario kScenarios[] = {
    {"uniform", scenarioUniform},       {"sealed", scenarioSealed},
    {"edges", scenarioEdges},           {"stretch", scenarioStretch},
    {"repeatability", scenarioRepeatability},
    {"rotation", scenarioRotation},     {"probes", scenarioProbes},
};

void listScenarios() {
  std::printf("available scenarios:\n");
  for (const auto& s : kScenarios) std::printf("  %s\n", s.name);
}

}  // namespace

int main(int argc, char** argv) {
  if (argc >= 2 && (std::strcmp(argv[1], "list") == 0 || std::strcmp(argv[1], "-h") == 0 ||
                    std::strcmp(argv[1], "--help") == 0)) {
    listScenarios();
    return 0;
  }
  int failures = 0;
  if (argc >= 2) {
    bool found = false;
    for (const auto& s : kScenarios) {
      if (std::strcmp(argv[1], s.name) == 0) {
        found = true;
        if (s.run() != 0) ++failures;
      }
    }
    if (!found) {
      std::printf("unknown scenario '%s'\n", argv[1]);
      listScenarios();
      return 2;
    }
  } else {
    for (const auto& s : kScenarios) {
      if (s.run() != 0) ++failures;
    }
  }
  std::printf("\n%d scenario(s) failed\n", failures);
  return failures == 0 ? 0 : 1;
}

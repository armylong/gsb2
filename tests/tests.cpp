// Self-contained test suite: analytic checks, oracle comparisons and the
// acceptance cases. No external test framework is required.
#include <cmath>
#include <cstdio>
#include <cstring>
#include <functional>
#include <string>
#include <vector>

#include "beam/solver.hpp"
#include "io.hpp"

namespace {

int g_failures = 0;
int g_checks = 0;

void check(bool cond, const std::string& what) {
  ++g_checks;
  if (!cond) {
    ++g_failures;
    std::fprintf(stderr, "FAIL: %s\n", what.c_str());
  }
}

void checkClose(double got, double want, double tol, const std::string& what) {
  ++g_checks;
  const double diff = std::abs(got - want);
  if (diff > tol) {
    ++g_failures;
    std::fprintf(stderr, "FAIL: %s (got %.17g want %.17g diff %.3g tol %.3g)\n", what.c_str(), got,
                 want, diff, tol);
  }
}

beam::Problem uniform(double L, double EI) {
  beam::Problem pb;
  pb.L = L;
  pb.sections.push_back({0.0, L, EI});
  pb.meshSize = 0.002;
  return pb;
}

// Simply supported, central point load: v(center) = -P L^3 / (48 EI).
void testSimplySupportedCenterLoad() {
  auto pb = uniform(2.0, 5.0e5);
  pb.pointLoads.push_back({1.0, -1000.0});
  pb.probes.push_back({"center", 1.0});
  auto sol = beam::solve(pb);
  check(sol.ok, "simply supported center load solves");
  const double v = -1000.0 * std::pow(2.0, 3) / (48 * 5.0e5);
  const double M = 1000.0 * 2.0 / 4.0;
  checkClose(sol.probes[0].v, v, 1e-12, "center deflection");
  checkClose(sol.probes[0].M, M, 1e-7, "center moment");
  checkClose(sol.leftEndReaction + sol.rightEndReaction + sol.totalAppliedLoad, 0.0, 1e-8,
             "reactions balance load");
  checkClose(sol.leftEndReaction, 500.0, 1e-8, "left reaction");
}

// Uniform load, simply supported: v(L/2) = -5 q L^4 / (384 EI).
void testUniformLoad() {
  auto pb = uniform(2.4, 1.0e6);
  pb.distLoads.push_back({0.0, 2.4, -100.0, -100.0});
  pb.probes.push_back({"center", 1.2});
  auto sol = beam::solve(pb);
  check(sol.ok, "uniform load solves");
  const double v = -5 * 100.0 * std::pow(2.4, 4) / (384 * 1.0e6);
  checkClose(sol.probes[0].v, v, 1e-12, "uniform center deflection");
  checkClose(sol.probes[0].M, 100.0 * 2.4 * 2.4 / 8.0, 1e-6, "uniform center moment");
}

// Clamped-clamped uniform load analytic values.
void testClampedUniform() {
  auto pb = uniform(2.0, 5.0e5);
  pb.leftEnd = beam::Boundary::Clamped;
  pb.rightEnd = beam::Boundary::Clamped;
  pb.distLoads.push_back({0.0, 2.0, -100.0, -100.0});
  pb.probes.push_back({"center", 1.0});
  pb.probes.push_back({"left", 0.0});
  auto sol = beam::solve(pb);
  check(sol.ok, "clamped uniform solves");
  checkClose(sol.probes[0].v, -100.0 * 16.0 / (384 * 5.0e5), 1e-12, "clamped center deflection");
  checkClose(sol.probes[0].M, 100.0 * 4.0 / 24.0, 1e-6, "clamped center moment");
  checkClose(sol.leftEndMoment, -100.0 * 4.0 / 12.0, 1e-6, "clamped left end moment");
}

// Rigid point contacts: beam pushed up at two stations.
void testRigidContacts() {
  auto pb = uniform(10.0, 1.0e6);
  pb.pointLoads.push_back({2.0, -800.0});
  pb.pointLoads.push_back({8.0, -800.0});
  beam::Support s1;
  s1.x = 3.0;
  s1.h = -0.008;
  s1.kind = beam::SupportKind::Rigid;
  beam::Support s2 = s1;
  s2.x = 7.0;
  pb.supports = {s1, s2};
  pb.probes.push_back({"p3", 3.0});
  auto sol = beam::solve(pb);
  check(sol.ok, "rigid contact case solves");
  check(sol.supports[0].reaction > 0 && sol.supports[1].reaction > 0, "both contacts active");
  checkClose(sol.supports[0].reaction, sol.supports[1].reaction, 1e-6, "symmetric reactions");
  checkClose(sol.probes[0].v, -0.008, 1e-9, "beam touches support surface");
  checkClose(sol.supports[0].reaction + sol.supports[1].reaction + sol.leftEndReaction +
                 sol.rightEndReaction,
             1600.0, 1e-6, "global force balance with contacts");
}

// Elastic support: R = k (h - v).
void testElasticPoint() {
  auto pb = uniform(4.0, 5.0e5);
  pb.pointLoads.push_back({2.0, -1000.0});
  beam::Support s;
  s.x = 2.0;
  s.h = -0.001;
  s.kind = beam::SupportKind::Elastic;
  s.k = 5.0e5;
  pb.supports = {s};
  pb.probes.push_back({"p2", 2.0});
  auto sol = beam::solve(pb);
  check(sol.ok, "elastic support solves");
  const double R = sol.supports[0].reaction;
  check(R > 0, "elastic support carries positive load");
  checkClose(R, s.k * (s.h - sol.probes[0].v), 1e-6, "elastic reaction law");
}

// Separation: support below the free deflection must give zero reaction.
void testSeparation() {
  auto pb = uniform(4.0, 5.0e5);
  pb.pointLoads.push_back({2.0, -1000.0});
  beam::Support s;
  s.x = 2.0;
  s.h = -1.0;  // far below
  s.kind = beam::SupportKind::Rigid;
  pb.supports = {s};
  auto sol = beam::solve(pb);
  check(sol.ok, "separation solves");
  checkClose(sol.supports[0].reaction, 0.0, 1e-12, "separated support has zero reaction");
  check(sol.supports[0].maxOpenGap > 0, "separated support reports open gap");
}

// Two-sided approach to a critical height must agree (continuity at onset).
void testApproachFromBothSides() {
  const double L = 6.0, EI = 8.0e5;
  auto make = [&](double h) {
    auto pb = uniform(L, EI);
    pb.pointLoads.push_back({2.0, -900.0});
    pb.pointLoads.push_back({4.5, -500.0});
    beam::Support s;
    s.x = 3.0;
    s.kind = beam::SupportKind::Rigid;
    s.h = h;
    pb.supports = {s};
    pb.probes.push_back({"mid", 3.0});
    return pb;
  };
  auto base = make(0.0);
  base.supports.clear();
  auto baseSol = beam::solve(base);
  const double vCrit = baseSol.probes[0].v;
  const double eps = 1e-9;
  auto above = beam::solve(make(vCrit + eps));  // no contact
  auto below = beam::solve(make(vCrit - eps));  // contact
  check(above.ok && below.ok, "both sides of critical height solve");
  checkClose(above.probes[0].v, vCrit, 1e-8, "no-contact side deflection");
  checkClose(below.probes[0].v, vCrit, 1e-8, "contact side deflection");
  check(std::abs(above.probes[0].v - below.probes[0].v) < 1e-8, "approach from both sides agrees");
  check(std::abs(above.supports[0].reaction - below.supports[0].reaction) < 1e-4,
        "reaction continuous at onset");
}

// Mesh-relocation invariance: shifting the mesh must not shift the contact
// region wholesale.
void testMeshRelocation() {
  const double L = 5.0, EI = 3.0e5;
  auto make = [&](double mesh) {
    auto pb = uniform(L, EI);
    pb.meshSize = mesh;
    pb.pointLoads.push_back({1.2, -700.0});
    pb.pointLoads.push_back({3.8, -700.0});
    beam::Support s;
    s.isStrip = true;
    s.a = 1.5;
    s.b = 3.5;
    s.h = -0.004;
    s.kind = beam::SupportKind::Elastic;
    s.k = 2.0e7;
    pb.supports = {s};
    pb.probes.push_back({"c", 2.5});
    return pb;
  };
  auto a = beam::solve(make(0.02));
  auto b = beam::solve(make(0.037));  // incommensurate mesh
  check(a.ok && b.ok, "relocated meshes solve");
  checkClose(a.probes[0].v, b.probes[0].v, 2e-5 * std::abs(a.probes[0].v) + 1e-10,
             "probe deflection mesh invariant");
  check(std::abs(a.supports[0].activeFraction - b.supports[0].activeFraction) < 0.03,
        "contact fraction stable under relocation");
}

// Honest reference cross-check on a variable-stiffness beam with contact.
// Reference values are the exact flexibility integral evaluated independently
// (see reference/reference.py); we hard-code a few to guard regressions.
void testReferenceCrossCheck() {
  beam::Problem pb;
  pb.L = 2.4;
  pb.sections = {{0.0, 0.8, 30000.0}, {0.8, 1.6, 12000.0}, {1.6, 2.4, 45000.0}};
  pb.meshSize = 0.002;
  pb.pointLoads = {{0.35, -260.0}, {2.05, -200.0}};
  pb.distLoads = {{0.85, 1.55, -80.0, -80.0}};
  beam::Support s1;
  s1.x = 0.65;
  s1.h = -0.0017573535918209884;
  s1.kind = beam::SupportKind::Elastic;
  s1.k = 1.2e6;
  beam::Support s2;
  s2.x = 1.75;
  s2.h = -0.003004261593364197;
  s2.kind = beam::SupportKind::Elastic;
  s2.k = 0.8e6;
  pb.supports = {s1, s2};
  pb.probes = {{"a", 0.35}, {"b", 1.2}, {"c", 2.05}};
  auto sol = beam::solve(pb);
  check(sol.ok, "cross-check case solves");
  // Values from the independent flexibility reference (reference/reference.py).
  checkClose(sol.probes[0].v, -1.09119976516665e-3, 5e-8, "ref v at 0.35");
  checkClose(sol.probes[1].v, -2.6623860224716e-3, 5e-8, "ref v at 1.2");
  checkClose(sol.probes[2].v, -1.08876143420205e-3, 5e-8, "ref v at 2.05");
  checkClose(sol.supports[0].reaction, 1.29932339117896e+2, 1e-3, "ref left support reaction");
  checkClose(sol.supports[1].reaction, 0.0, 1e-6, "ref right support separated");
}

// Independent solvers must agree: the flexibility solver (flex.cpp) and the
// Hermite FE reference (solver.cpp) use different discretisations.
void testSolversAgree() {
  beam::Problem pb;
  pb.L = 2.4;
  pb.sections = {{0.0, 0.8, 30000.0}, {0.8, 1.6, 12000.0}, {1.6, 2.4, 45000.0}};
  pb.meshSize = 0.005;
  pb.pointLoads = {{0.35, -260.0}, {2.05, -200.0}};
  pb.distLoads = {{0.85, 1.55, -80.0, -80.0}};
  beam::Support strip;
  strip.isStrip = true;
  strip.a = 0.35;
  strip.b = 1.05;
  strip.h = -0.0016;
  strip.kind = beam::SupportKind::Elastic;
  strip.k = 2.5e7;
  beam::Support point;
  point.x = 1.9;
  point.h = -0.00155;
  point.kind = beam::SupportKind::Rigid;
  pb.supports = {strip, point};
  pb.probes = {{"a", 0.5}, {"b", 1.2}, {"c", 1.9}};
  auto flex = beam::solve(pb);
  auto ref = beam::solveReference(pb);
  check(flex.ok && ref.ok, "both independent solvers succeed");
  for (std::size_t i = 0; i < flex.probes.size(); ++i) {
    const double scale = std::max(std::abs(ref.probes[i].v), 1e-12);
    checkClose(flex.probes[i].v, ref.probes[i].v, 1e-6 * scale,
               "flexibility and FE reference agree on probe " + flex.probes[i].name);
  }
  checkClose(flex.totalReaction, ref.totalReaction, 1e-6 * std::abs(flex.totalAppliedLoad),
             "solvers agree on total reaction");
}

// Reference regimes: no contact, fixed contact and a reaction switch. Values
// are produced by the independent Python flexibility reference in
// reference/reference.py and frozen here to catch regressions.
void testReferenceRegimes() {
  beam::Problem base;
  base.L = 2.4;
  base.meshSize = 0.002;
  base.sections = {{0.0, 0.8, 30000.0}, {0.8, 1.6, 12000.0}, {1.6, 2.4, 45000.0}};
  base.pointLoads = {{0.35, -260.0}, {2.05, -200.0}};
  base.distLoads = {{0.85, 1.55, -80.0, -80.0}};

  {  // fixed contact: both rigid supports fully engaged
    beam::Problem pb = base;
    beam::Support a;
    a.x = 0.85;
    a.h = -0.0026;
    a.kind = beam::SupportKind::Rigid;
    beam::Support b;
    b.x = 1.65;
    b.h = -0.0022;
    b.kind = beam::SupportKind::Rigid;
    pb.supports = {a, b};
    pb.probes = {{"p1", 0.55}, {"p2", 1.20}, {"p3", 1.95}};
    auto sol = beam::solve(pb);
    check(sol.ok, "fixed-contact regime solves");
    checkClose(sol.probes[1].v, -0.00287457478456736, 5e-8, "fixed-contact mid deflection");
    checkClose(sol.supports[1].reaction, 68.0184077212339, 1e-4, "fixed-contact right reaction");
    check(sol.supports[0].activeFraction > 0.999 && sol.supports[1].activeFraction > 0.999,
          "fixed-contact supports fully engaged");
  }
  {  // no contact: surface far below the beam
    beam::Problem pb = base;
    pb.L = 3.0;
    pb.sections = {{0.0, 1.2, 40000.0}, {1.2, 2.1, 15000.0}, {2.1, 3.0, 55000.0}};
    pb.pointLoads = {{0.6, -300.0}, {2.4, -180.0}};
    pb.distLoads = {{1.0, 2.0, -60.0, -60.0}};
    beam::Support s;
    s.x = 1.5;
    s.h = -0.05;
    s.kind = beam::SupportKind::Rigid;
    pb.supports = {s};
    pb.probes = {{"mid", 1.5}};
    auto sol = beam::solve(pb);
    check(sol.ok, "no-contact regime solves");
    checkClose(sol.probes[0].v, -0.00859295151515151, 1e-9, "no-contact mid deflection");
    checkClose(sol.supports[0].reaction, 0.0, 1e-12, "no-contact reaction is zero");
  }
  {  // reaction switch: elastic support just engaged at the switching case
    beam::Problem pb = base;
    beam::Support s;
    s.x = 0.75;
    s.h = -0.00260;
    s.kind = beam::SupportKind::Elastic;
    s.k = 1.5e6;
    pb.supports = {s};
    pb.probes = {{"lift_station", 0.75}};
    auto sol = beam::solve(pb);
    check(sol.ok, "switching regime solves");
    checkClose(sol.probes[0].v, -0.00264830680783857, 1e-9, "switching probe deflection");
    checkClose(sol.supports[0].reaction, 72.4602117578491, 1e-4, "switching support reaction");
  }
}

// Load sweep across the contact switch of one support: as the load scale
// increases, the reaction and displacement must be continuous where the
// support starts carrying load (the "reaction switch" of the brief).
void testLoadSweepContinuity() {
  auto build = [](double lam) {
    beam::Problem pb;
    pb.L = 2.4;
    pb.meshSize = 0.002;
    pb.sections = {{0.0, 0.8, 30000.0}, {0.8, 1.6, 12000.0}, {1.6, 2.4, 45000.0}};
    pb.pointLoads = {{0.35, -260.0 * lam}, {2.05, -200.0 * lam}};
    pb.distLoads = {{0.85, 1.55, -80.0 * lam, -80.0 * lam}};
    beam::Support s;
    s.x = 0.75;
    s.h = -0.0024;
    s.kind = beam::SupportKind::Elastic;
    s.k = 1.5e6;
    pb.supports = {s};
    pb.probes = {{"station", 0.75}};
    return pb;
  };
  // Bracket the switch by scanning, then compare just below and just above.
  double lamLo = -1.0, lamHi = -1.0;
  double prevR = 0.0;
  bool found = false;
  for (int i = 1; i <= 200; ++i) {
    const double lam = i * 0.01;
    auto sol = beam::solve(build(lam));
    if (!sol.ok) continue;
    const double R = sol.supports[0].reaction;
    if (R > 1e-6 && !found) { lamHi = lam; lamLo = lam - 0.01; found = true; break; }
    prevR = R;
  }
  check(found, "load sweep finds the reaction switch");
  if (!found) return;
  (void)prevR;
  auto below = beam::solve(build(lamLo));
  auto above = beam::solve(build(lamHi));
  check(below.ok && above.ok, "both sides of the switch solve");
  if (!below.ok || !above.ok) return;
  const double dv = std::abs(below.probes[0].v - above.probes[0].v);
  const double scale = std::max(std::abs(above.probes[0].v), 1e-12);
  // The switch is detected on a 0.01 load increment; the jump across that step
  // must stay far below the deflection scale (a discontinuous solver would
  // show a jump comparable to the deflection itself).
  check(dv / scale < 5e-3, "displacement is continuous across the load switch");
  // The reaction grows from zero at the switch; over a 0.01 load step it must
  // stay small compared with the loads, i.e. there is no finite jump.
  const double maxLoad = 260.0 * lamHi + 200.0 * lamHi + 80.0 * lamHi;
  check(above.supports[0].reaction < 0.05 * maxLoad,
        "reaction is continuous (no finite jump) at the load switch");
}

}  // namespace

int main() {
  testSimplySupportedCenterLoad();
  testUniformLoad();
  testClampedUniform();
  testRigidContacts();
  testElasticPoint();
  testSeparation();
  testApproachFromBothSides();
  testMeshRelocation();
  testReferenceCrossCheck();
  testSolversAgree();
  testReferenceRegimes();
  testLoadSweepContinuity();
  std::printf("%d checks, %d failures\n", g_checks, g_failures);
  return g_failures == 0 ? 0 : 1;
}

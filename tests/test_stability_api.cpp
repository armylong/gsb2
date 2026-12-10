// Stability guard and API robustness:
//  - a dt beyond the stability limit must be rejected before time stepping;
//  - malformed configurations (bad model, empty mesh, outside-source, wrong
//    state size) must throw clear errors rather than crash;
//  - repeated runs do not leak or corrupt memory (checked under ASan in CI).
#include <cmath>
#include <functional>
#include <vector>

#include "ew/common.h"
#include "ew/solver.h"
#include "test_util.h"

using namespace ew;

static bool throws(const std::function<void()>& f) {
  try {
    f();
  } catch (const Error&) {
    return true;
  }
  return false;
}

static SimConfig baseConfig() {
  SimConfig cfg;
  cfg.mesh.x0 = 0; cfg.mesh.x1 = 1; cfg.mesh.z0 = 0; cfg.mesh.z1 = 1;
  cfg.mesh.nx = 4; cfg.mesh.nz = 4; cfg.mesh.degree = 4;
  cfg.mesh.material = homogeneousModel(1.0, 2.0, 1.0);
  return cfg;
}

static void testRejectsUnstableDt() {
  SimConfig cfg = baseConfig();
  cfg.dt = 10.0;  // grossly beyond any stable step
  CHECK_MSG(throws([&] { Simulation s(cfg); }), "an oversize dt must be rejected");
}

static void testRejectsBadModel() {
  SimConfig cfg = baseConfig();
  cfg.mesh.material = homogeneousModel(1.0, 1.0, 1.0);  // vs == vp is unphysical
  CHECK_MSG(throws([&] { Simulation s(cfg); }), "vp <= vs must be rejected");
  cfg.mesh.material = homogeneousModel(-1.0, 2.0, 1.0);
  CHECK_MSG(throws([&] { Simulation s(cfg); }), "negative density must be rejected");
}

static void testRejectsEmptyMesh() {
  SimConfig cfg = baseConfig();
  cfg.mesh.nx = 0;
  CHECK_MSG(throws([&] { Simulation s(cfg); }), "zero elements must be rejected");
}

static void testRejectsOutsideSource() {
  SimConfig cfg = baseConfig();
  Simulation sim(cfg);
  Source s;
  s.x = 5.0; s.z = 0.5; s.wavelet = ricker(1.0, 1.0);
  CHECK_MSG(throws([&] { sim.addSource(s); }), "a source outside the domain must be rejected");
}

static void testRejectsBadStateSize() {
  SimConfig cfg = baseConfig();
  Simulation sim(cfg);
  std::vector<double> ux(3, 0.0), uz(3, 0.0), vx(3, 0.0), vz(3, 0.0);
  CHECK_MSG(throws([&] { sim.setState(ux, uz, vx, vz); }),
            "a state of the wrong size must be rejected");
}

static void testCflSelectionIsStable() {
  // Default automatic dt must yield a stable run.
  SimConfig cfg = baseConfig();
  Simulation sim(cfg);
  CHECK_MSG(sim.dt() > 0.0, "automatic dt must be positive");
  std::vector<double> ux(sim.mesh().numNodes(), 0.0), uz(ux.size(), 0.0), vx(ux.size(), 0.0),
      vz(ux.size(), 0.0);
  for (size_t g = 0; g < ux.size(); ++g) ux[g] = std::sin(0.3 * g);
  sim.setState(ux, uz, vx, vz);
  double E0 = sim.energy();
  double emaxEarly = 0.0, emaxLate = 0.0;
  for (int s = 0; s < 8000; ++s) {
    sim.stepOnce();
    double E = sim.energy();
    if (s < 4000) emaxEarly = std::max(emaxEarly, E);
    else emaxLate = std::max(emaxLate, E);
  }
  CHECK_MSG(std::isfinite(sim.energy()), "automatic dt must keep the field finite");
  // A symplectic step gives a bounded energy band but no secular growth: the
  // late-time maximum must not exceed the early-time maximum appreciably.
  CHECK_MSG(emaxLate <= emaxEarly * 1.02,
            "automatic dt must not let energy grow over time (no instability)");
}

static void testRepeatedRunsNoLeak() {
  // Construct and run many simulations; with ASan this catches leaks/UAF.
  for (int k = 0; k < 5; ++k) {
    SimConfig cfg = baseConfig();
    cfg.absorb.enabled = true;
    cfg.absorb.width_x = 0.2; cfg.absorb.width_z = 0.2;
    Simulation sim(cfg);
    Source s;
    s.x = 0.5; s.z = 0.5; s.dirx = 1; s.dirz = 0; s.amplitude = 1.0; s.radius = 0.05;
    s.wavelet = ricker(4.0, 0.2);
    sim.addSource(s);
    sim.addReceiver({0.6, 0.5, 0, true});
    sim.run();
  }
  CHECK(true);
}

int main() {
  std::printf("[stability guard & API]\n");
  testRejectsUnstableDt();
  testRejectsBadModel();
  testRejectsEmptyMesh();
  testRejectsOutsideSource();
  testRejectsBadStateSize();
  testCflSelectionIsStable();
  testRepeatedRunsNoLeak();
  return ewt::finish("stability_api");
}

// Absorbing boundary check: after a wavefront has reached the outer boundary
// and left, the residual energy of the absorbing-layer run must be far below
// that of a rigid (hard-wall) run, and the run must stay stable.
#include <cmath>
#include <vector>

#include "ew/common.h"
#include "ew/solver.h"
#include "test_util.h"

using namespace ew;

// Run a body-force source in a box and return the energy remaining inside the
// physical interior after the wave has propagated through and out.
static double interiorEnergyAfter(bool rigid, double width, double depth, int power,
                                  double& peakEnergy) {
  const double L = 4.0, H = 2.0, vp = 2.0;
  SimConfig cfg;
  cfg.mesh.x0 = 0; cfg.mesh.x1 = L; cfg.mesh.z0 = 0; cfg.mesh.z1 = H;
  cfg.mesh.nx = 32; cfg.mesh.nz = 16; cfg.mesh.degree = 4;
  cfg.mesh.rigid_boundary = rigid;
  cfg.mesh.material = homogeneousModel(1.0, vp, 1.0);
  if (!rigid) {
    cfg.absorb.enabled = true;
    cfg.absorb.width_x = width;
    cfg.absorb.width_z = width;
    cfg.absorb.left = cfg.absorb.right = cfg.absorb.top = cfg.absorb.bottom = true;
    cfg.absorb.depth = depth;
    cfg.absorb.power = power;
  }
  cfg.cfl = 0.3;
  Simulation sim(cfg);

  Source s;
  s.x = 1.0; s.z = H / 2; s.dirx = 1; s.dirz = 0.4; s.amplitude = 1.0; s.radius = 0.06;
  s.wavelet = ricker(5.0, 0.3);
  sim.addSource(s);

  const double tTotal = 4.0;  // enough for the wave to reach the far boundary
  const int nsteps = static_cast<int>(tTotal / sim.dt());
  peakEnergy = 0.0;
  for (int k = 0; k < nsteps; ++k) sim.stepOnce();
  (void)peakEnergy;

  // Energy inside the physical box only (nodes with 0<=x<=L, 0<=z<=H).
  const auto& mass = sim.mesh().mass();
  double ke = 0.0;
  for (size_t g = 0; g < mass.size(); ++g) {
    double x = sim.mesh().xcoord()[g], z = sim.mesh().zcoord()[g];
    if (x >= -1e-9 && x <= L + 1e-9 && z >= -1e-9 && z <= H + 1e-9)
      ke += 0.5 * mass[g] * (sim.vx()[g] * sim.vx()[g] + sim.vz()[g] * sim.vz()[g]);
  }
  return ke;
}

// Normal-incidence reflection coefficient: launch an outgoing pulse toward the
// far wall with a body-force source and read the reflected amplitude at a probe
// that sees a clean incident and reflected window.
static double reflectionCoefficient(bool rigid, double width, double depth) {
  const double L = 4.0, H = 0.6, vp = 2.0;
  SimConfig cfg;
  cfg.mesh.x0 = 0; cfg.mesh.x1 = L; cfg.mesh.z0 = 0; cfg.mesh.z1 = H;
  cfg.mesh.nx = 64; cfg.mesh.nz = 12; cfg.mesh.degree = 4;
  cfg.mesh.rigid_boundary = rigid;
  cfg.mesh.material = homogeneousModel(1, vp, 1);
  if (!rigid) {
    cfg.absorb.enabled = true;
    cfg.absorb.width_x = width;
    cfg.absorb.width_z = width;
    cfg.absorb.left = cfg.absorb.right = cfg.absorb.top = cfg.absorb.bottom = true;
    cfg.absorb.depth = depth;
    cfg.absorb.power = 2;
  }
  cfg.cfl = 0.3;
  cfg.tEnd = 3.5;
  Simulation sim(cfg);
  Source s;
  s.x = 1.5; s.z = H / 2; s.dirx = 1; s.dirz = 0; s.amplitude = 1; s.radius = 0.07;
  s.wavelet = ricker(6, 0.2);
  sim.addSource(s);
  sim.addReceiver({1.5, H / 2, 0, true});
  Trace tr = sim.run().at(0);
  double inc = 0, ref = 0;
  for (size_t i = 0; i < tr.t.size(); ++i) {
    double a = std::abs(tr.y[i]);
    if (tr.t[i] > 0.1 && tr.t[i] < 0.8) inc = std::max(inc, a);
    if (tr.t[i] > 2.2 && tr.t[i] < 3.3) ref = std::max(ref, a);
  }
  return ref / (inc + 1e-300);
}

static void testReflectionAmplitude() {
  // At normal incidence, the absorbing layer must suppress the reflected
  // amplitude far below the rigid-wall reflection.
  double rigid = reflectionCoefficient(true, 0, 0);
  double sponge = reflectionCoefficient(false, 0.8, 8.0);
  CHECK_MSG(rigid > 0.05, "rigid wall should reflect a measurable amplitude");
  CHECK_MSG(sponge < rigid * 0.02,
            "absorbing layer must reduce the reflected amplitude by >50x vs rigid");
  std::printf("  normal-incidence reflection: rigid=%.3e sponge=%.3e (%.0fx less)\n", rigid,
              sponge, rigid / sponge);
}

static void testAbsorptionBeatsRigid() {
  double peak = 0.0;
  double rigid = interiorEnergyAfter(true, 0, 0, 0, peak);
  double sponge = interiorEnergyAfter(false, 0.5, 8.0, 2, peak);
  CHECK_MSG(rigid > 0.0, "rigid baseline should retain energy");
  CHECK_MSG(sponge < rigid * 0.05,
            "absorbing layer must leave under 5% of the rigid-wall residual energy");
  std::printf("  interior residual: rigid=%.3e sponge=%.3e ratio=%.2e\n", rigid, sponge,
              sponge / rigid);
}

static void testLongRunStability() {
  // With the absorbing layer active and a source firing, a long integration
  // must remain finite and not grow.  Energy must be monotonically bounded after
  // the source stops.
  const double L = 4.0, H = 2.0, vp = 2.0;
  SimConfig cfg;
  cfg.mesh.x0 = 0; cfg.mesh.x1 = L; cfg.mesh.z0 = 0; cfg.mesh.z1 = H;
  cfg.mesh.nx = 24; cfg.mesh.nz = 12; cfg.mesh.degree = 4;
  cfg.mesh.material = homogeneousModel(1.0, vp, 1.0);
  cfg.absorb.enabled = true;
  cfg.absorb.width_x = 0.6;
  cfg.absorb.width_z = 0.6;
  cfg.absorb.depth = 10.0;
  cfg.absorb.power = 3;
  cfg.cfl = 0.3;
  Simulation sim(cfg);

  Source s;
  s.x = 1.0; s.z = H / 2; s.dirx = 1; s.dirz = 1; s.amplitude = 1.0; s.radius = 0.05;
  s.wavelet = ricker(4.0, 0.4);
  sim.addSource(s);

  double tEnd = 20.0;  // many crossing times
  int nsteps = static_cast<int>(tEnd / sim.dt());
  double emaxLate = 0.0;
  double eAt5 = 0.0;
  for (int k = 0; k < nsteps; ++k) {
    sim.stepOnce();  // throws if the field goes non-finite
    double t = sim.time();
    if (t > 4.0) emaxLate = std::max(emaxLate, sim.energy());
    if (t > 5.0 && eAt5 == 0.0) eAt5 = sim.energy();
  }
  double eFinal = sim.energy();
  CHECK_MSG(std::isfinite(eFinal), "field must remain finite over the long run");
  CHECK_MSG(eFinal < eAt5,
            "absorbing layer must keep draining energy over the long run (no blow-up)");
  std::printf("  long run: E(5s)=%.3e E_end=%.3e E_max_late=%.3e\n", eAt5, eFinal, emaxLate);
}

int main() {
  std::printf("[absorbing boundary]\n");
  testReflectionAmplitude();
  testAbsorptionBeatsRigid();
  testLongRunStability();
  return ewt::finish("absorption");
}

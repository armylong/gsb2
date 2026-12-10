// Energy conservation: in a closed (periodic, undamped, undriven) domain the
// discrete mechanical energy must be bounded with no secular drift, and the
// oscillation band must shrink as O(dt^2).
#include <cmath>
#include <vector>

#include "ew/common.h"
#include "ew/solver.h"
#include "test_util.h"

using namespace ew;

static double runBand(int nx, int deg, double cfl, double tSim, double& drift) {
  SimConfig cfg;
  cfg.mesh.x0 = 0; cfg.mesh.x1 = 2; cfg.mesh.z0 = 0; cfg.mesh.z1 = 2;
  cfg.mesh.nx = nx; cfg.mesh.nz = nx; cfg.mesh.degree = deg;
  cfg.mesh.periodic_x = true; cfg.mesh.periodic_z = true;
  cfg.mesh.material = homogeneousModel(1.0, 2.0, 1.0);
  cfg.cfl = cfl;
  Simulation sim(cfg);
  int nn = sim.mesh().numNodes();
  std::vector<double> ux(nn, 0), uz(nn, 0), vx(nn, 0), vz(nn, 0);
  for (int g = 0; g < nn; ++g) {
    double x = sim.mesh().xcoord()[g], z = sim.mesh().zcoord()[g];
    double r2 = (x - 1) * (x - 1) + (z - 1) * (z - 1);
    ux[g] = std::exp(-r2 / 0.1);
  }
  sim.setState(ux, uz, vx, vz);
  double E0 = sim.energy(), emin = E0, emax = E0, eEnd = E0;
  int nsteps = static_cast<int>(tSim / sim.dt());
  for (int s = 0; s < nsteps; ++s) {
    sim.stepOnce();
    double E = sim.energy();
    emin = std::min(emin, E);
    emax = std::max(emax, E);
    eEnd = E;
  }
  drift = std::abs(eEnd - E0) / E0;
  return (emax - emin) / E0;
}

static void testNoSecularDrift() {
  // Long run: energy must stay within a small band and not drift away.
  SimConfig cfg;
  cfg.mesh.x0 = 0; cfg.mesh.x1 = 2; cfg.mesh.z0 = 0; cfg.mesh.z1 = 2;
  cfg.mesh.nx = 4; cfg.mesh.nz = 4; cfg.mesh.degree = 4;
  cfg.mesh.periodic_x = true; cfg.mesh.periodic_z = true;
  cfg.mesh.material = homogeneousModel(1.0, 2.0, 1.0);
  cfg.cfl = 0.3;
  Simulation sim(cfg);
  int nn = sim.mesh().numNodes();
  std::vector<double> ux(nn, 0), uz(nn, 0), vx(nn, 0), vz(nn, 0);
  for (int g = 0; g < nn; ++g) {
    double x = sim.mesh().xcoord()[g], z = sim.mesh().zcoord()[g];
    double r2 = (x - 1) * (x - 1) + (z - 1) * (z - 1);
    ux[g] = std::exp(-r2 / 0.05);
  }
  sim.setState(ux, uz, vx, vz);
  double E0 = sim.energy();
  double emin = E0, emax = E0;
  for (int s = 0; s < 50000; ++s) {
    sim.stepOnce();
    double E = sim.energy();
    emin = std::min(emin, E);
    emax = std::max(emax, E);
  }
  double band = (emax - emin) / E0;
  double finalRel = (sim.energy() - E0) / E0;
  CHECK_MSG(band < 0.02, "energy band should stay below 2% of E0");
  CHECK_MSG(std::abs(finalRel) < 0.02, "energy should not drift away from E0");
  std::printf("  energy band over 50k steps = %.3e, final relative offset = %.3e\n", band, finalRel);
}

static void testDtScaling() {
  // Band should fall roughly as dt^2 when dt is halved.
  double d1, d2, d3;
  double b1 = runBand(4, 4, 0.6, 2.0, d1);
  double b2 = runBand(4, 4, 0.3, 2.0, d2);
  double b3 = runBand(4, 4, 0.15, 2.0, d3);
  CHECK_MSG(b1 > b2 && b2 > b3, "energy band must shrink with smaller dt");
  // Ratio between successive halvings should be about 4 (order dt^2).
  double r1 = b1 / b2, r2 = b2 / b3;
  CHECK_MSG(r1 > 2.5 && r1 < 6.0, "first halving should reduce band ~4x");
  CHECK_MSG(r2 > 2.5 && r2 < 6.0, "second halving should reduce band ~4x");
  std::printf("  dt bands: %.2e %.2e %.2e (ratios %.2f %.2f)\n", b1, b2, b3, r1, r2);
}

static void testPotentialGradient() {
  // The stiffness operator must be the exact gradient of the potential energy:
  // dP/du = -(M a). Verified by finite differences.
  MeshConfig mc;
  mc.x0 = 0; mc.x1 = 2; mc.z0 = 0; mc.z1 = 2; mc.nx = 4; mc.nz = 4; mc.degree = 4;
  mc.periodic_x = true; mc.periodic_z = true;
  mc.material = homogeneousModel(1.0, 2.0, 1.0);
  AbsorbSpec as;
  Mesh mesh(mc, as);
  Operator op(mesh);
  int nn = mesh.numNodes();
  std::vector<double> ux(nn), uz(nn), zero(nn, 0.0), ax, az;
  for (int g = 0; g < nn; ++g) {
    ux[g] = std::sin(0.7 * g + 1.0) + 0.3 * std::cos(0.11 * g);
    uz[g] = std::cos(0.3 * g + 2.0);
  }
  const double h = 1e-6;
  double maxerr = 0;
  for (int g = 0; g < nn; g += 5) {
    std::vector<double> up = ux, um = ux;
    up[g] += h; um[g] -= h;
    double fd = (op.potentialEnergy(up, uz) - op.potentialEnergy(um, uz)) / (2 * h);
    op.applyStiffness(ux, uz, ax, az);
    maxerr = std::max(maxerr, std::abs(fd + mesh.mass()[g] * ax[g]));
    std::vector<double> wp = uz, wm = uz;
    wp[g] += h; wm[g] -= h;
    double fdz = (op.potentialEnergy(ux, wp) - op.potentialEnergy(ux, wm)) / (2 * h);
    maxerr = std::max(maxerr, std::abs(fdz + mesh.mass()[g] * az[g]));
  }
  double scale = 1.0;
  CHECK_MSG(maxerr < 1e-4 * scale, "operator must equal the potential-energy gradient");
  std::printf("  max |dP/du + M a| = %.3e\n", maxerr);
}

static void testOperatorSymmetry() {
  MeshConfig mc;
  mc.x0 = 0; mc.x1 = 2; mc.z0 = 0; mc.z1 = 2; mc.nx = 4; mc.nz = 4; mc.degree = 4;
  mc.periodic_x = true; mc.periodic_z = true;
  mc.material = homogeneousModel(1.0, 2.0, 1.0);
  AbsorbSpec as;
  Mesh mesh(mc, as);
  Operator op(mesh);
  int nn = mesh.numNodes();
  std::vector<double> u(nn), v(nn), zero(nn, 0.0), ku1, ku2, kv1, kv2;
  for (int g = 0; g < nn; ++g) {
    u[g] = std::sin(0.7 * g + 1.0);
    v[g] = std::cos(0.3 * g + 2.0);
  }
  op.applyStiffness(u, zero, ku1, ku2);
  op.applyStiffness(v, zero, kv1, kv2);
  double a = 0, b = 0;
  for (int g = 0; g < nn; ++g) {
    a += mesh.mass()[g] * ku1[g] * v[g];
    b += mesh.mass()[g] * kv1[g] * u[g];
  }
  double rel = std::abs(a - b) / std::max(1.0, std::abs(a));
  CHECK_MSG(rel < 1e-10, "K must be symmetric under the mass inner product");
  std::printf("  symmetry residual = %.3e\n", rel);
}

static void testNullSpace() {
  // A rigid-body translation (constant displacement) must produce zero force.
  MeshConfig mc;
  mc.x0 = 0; mc.x1 = 2; mc.z0 = 0; mc.z1 = 2; mc.nx = 4; mc.nz = 4; mc.degree = 4;
  mc.periodic_x = true; mc.periodic_z = true;
  mc.material = homogeneousModel(1.0, 2.0, 1.0);
  AbsorbSpec as;
  Mesh mesh(mc, as);
  Operator op(mesh);
  int nn = mesh.numNodes();
  std::vector<double> one(nn, 1.0), zero(nn, 0.0), ax, az;
  op.applyStiffness(one, zero, ax, az);
  double mx = 0;
  for (double q : ax) mx = std::max(mx, std::abs(q));
  CHECK_MSG(mx < 1e-10, "constant displacement must give zero acceleration");
  std::printf("  |M^-1 K 1| = %.3e\n", mx);
}

int main() {
  std::printf("[energy conservation]\n");
  testNullSpace();
  testOperatorSymmetry();
  testPotentialGradient();
  testNoSecularDrift();
  testDtScaling();
  return ewt::finish("energy");
}

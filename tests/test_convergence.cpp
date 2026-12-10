// Spatial convergence on a smooth analytic solution of the elastic system.
//
// We use an exact P-wave:  u = k cos(kx x + kz z - omega t), omega = vp |k|,
// which satisfies rho u_tt = div(sigma) exactly.  With a fixed small time step
// (so temporal error is negligible) the L2 error must fall rapidly as the
// spectral-element resolution increases; higher polynomial degree must reach a
// given accuracy with far fewer nodes than a low-order scheme.
#include <cmath>
#include <vector>

#include "ew/common.h"
#include "ew/solver.h"
#include "test_util.h"

using namespace ew;

static double l2Error(int nx, int deg, double dt) {
  const double L = 1.0, vp = 1.0, vs = 0.7;
  const double kx = 2 * kPi / L, kz = 2 * kPi / L;
  const double omega = vp * std::sqrt(kx * kx + kz * kz);

  SimConfig cfg;
  cfg.mesh.x0 = 0; cfg.mesh.x1 = L; cfg.mesh.z0 = 0; cfg.mesh.z1 = L;
  cfg.mesh.nx = nx; cfg.mesh.nz = nx; cfg.mesh.degree = deg;
  cfg.mesh.periodic_x = true; cfg.mesh.periodic_z = true;
  cfg.mesh.material = homogeneousModel(1.0, vp, vs);
  cfg.dt = dt;
  Simulation sim(cfg);
  int nn = sim.mesh().numNodes();
  std::vector<double> ux(nn), uz(nn), vx(nn), vz(nn);
  for (int g = 0; g < nn; ++g) {
    double x = sim.mesh().xcoord()[g], z = sim.mesh().zcoord()[g];
    double ph = kx * x + kz * z;
    ux[g] = kx * std::cos(ph);
    uz[g] = kz * std::cos(ph);
    vx[g] = kx * omega * std::sin(ph);
    vz[g] = kz * omega * std::sin(ph);
  }
  sim.setState(ux, uz, vx, vz);
  const double T = 2 * kPi / omega;
  const double tEnd = T / 8.0;
  int nsteps = static_cast<int>(std::round(tEnd / dt));
  for (int s = 0; s < nsteps; ++s) sim.stepOnce();
  double t = sim.time();

  double err = 0, nrm = 0;
  for (int g = 0; g < nn; ++g) {
    double x = sim.mesh().xcoord()[g], z = sim.mesh().zcoord()[g];
    double ph = kx * x + kz * z - omega * t;
    double e1 = sim.ux()[g] - kx * std::cos(ph);
    double e2 = sim.uz()[g] - kz * std::cos(ph);
    err += e1 * e1 + e2 * e2;
    nrm += (kx * std::cos(ph)) * (kx * std::cos(ph)) + (kz * std::cos(ph)) * (kz * std::cos(ph));
  }
  return std::sqrt(err / nrm);
}

static void testHighOrderBeatsSecondOrder() {
  // At the same number of nodes, degree 4 must be dramatically more accurate
  // than degree 2 (the "traditional second-order" reference).
  const double dt = 2.0e-5;
  double e2 = l2Error(16, 2, dt);
  double e4 = l2Error(16, 4, dt);
  CHECK_MSG(e4 < e2 * 1e-2, "degree 4 must beat degree 2 by >100x at equal node count");
  std::printf("  nx=16: degree2 err=%.3e  degree4 err=%.3e  ratio=%.1f\n", e2, e4, e2 / e4);

  // And a high degree should reach low error on a very coarse mesh.
  double e6coarse = l2Error(4, 8, dt);
  CHECK_MSG(e6coarse < 1e-4, "degree 8 on a 4x4 mesh must already be accurate");
  std::printf("  nx=4, degree8 err=%.3e\n", e6coarse);
}

static void testRefinementMonotoneAndAccurate() {
  // With a fixed (tiny) time step so temporal error is below the spatial error,
  // the L2 error must fall monotonically under uniform refinement, and the
  // observed order must be at least second-order (spectral elements on GLL
  // nodes are better than that even at low degree).
  const double dt = 2.0e-5;
  const int deg = 2;
  std::vector<double> errs;
  std::vector<int> nx = {16, 32, 64, 128};
  for (int n : nx) errs.push_back(l2Error(n, deg, dt));
  for (size_t i = 1; i < errs.size(); ++i)
    CHECK_MSG(errs[i] < errs[i - 1], "error must decrease with refinement");

  // Converged rate over the finest three levels should be at least 2.
  double r1 = std::log2(errs[1] / errs[2]);
  double r2 = std::log2(errs[2] / errs[3]);
  CHECK_MSG(r1 > 1.9, "degree-2 refinement rate must be at least second order");
  CHECK_MSG(r2 > 1.9, "degree-2 refinement rate must be at least second order");
  std::printf("  degree2 refinement: %.2e %.2e %.2e %.2e  (rates %.2f %.2f)\n", errs[0], errs[1],
              errs[2], errs[3], r1, r2);
}

static void testSpectralConvergence() {
  // Degree 6 should reach much lower error than degree 2 on a fine grid, and
  // the error at degree 6 must fall fast with refinement until it hits the
  // temporal floor.
  const double dt = 2.0e-5;
  double e6_nx8 = l2Error(8, 6, dt);
  double e6_nx16 = l2Error(16, 6, dt);
  CHECK_MSG(e6_nx16 <= e6_nx8, "higher resolution must not increase the error");
  CHECK_MSG(e6_nx16 < 1e-6, "degree 6 at nx=16 must be very accurate");
  std::printf("  degree6: nx8=%.3e  nx16=%.3e\n", e6_nx8, e6_nx16);
}

// Numerical phase speed of one spatial mode: omega_num^2 = -u^T (M^-1 K u) / u^T M u
// for u = sin(k x), compared with the exact omega = vp k.  This isolates the
// *spatial* dispersion error of the semi-discrete operator.
static double phaseSpeedError(int nx, int deg, int mode) {
  const double L = 1.0, vp = 1.0, vs = 0.7;
  const double k = 2 * kPi * mode / L;
  const double omega = vp * k;
  MeshConfig mc;
  mc.x0 = 0; mc.x1 = L; mc.z0 = 0; mc.z1 = L; mc.nx = nx; mc.nz = nx; mc.degree = deg;
  mc.periodic_x = true; mc.periodic_z = true;
  mc.material = homogeneousModel(1, vp, vs);
  AbsorbSpec as;
  Mesh mesh(mc, as);
  Operator op(mesh);
  int nn = mesh.numNodes();
  std::vector<double> ux(nn), uz(nn, 0.0), ax, az;
  for (int g = 0; g < nn; ++g) ux[g] = std::sin(k * mesh.xcoord()[g]);
  op.applyStiffness(ux, uz, ax, az);
  double num = 0, den = 0;
  for (int g = 0; g < nn; ++g) {
    num += -mesh.mass()[g] * ax[g] * ux[g];
    den += mesh.mass()[g] * ux[g] * ux[g];
  }
  double onum = std::sqrt(std::max(0.0, num / den));
  return std::abs(onum - omega) / omega;
}

static void testLowPhaseDispersion() {
  // One wavelength across the domain, ~17 nodes per direction.
  double e2 = phaseSpeedError(8, 2, 1);
  double e4 = phaseSpeedError(4, 4, 1);   // 17 nodes/dir as well
  CHECK_MSG(e4 < e2 * 1e-2,
            "degree 4 must have >100x less phase-dispersion error than degree 2 "
            "at equal node count");
  std::printf("  phase error (17 nodes/dir): degree2=%.3e degree4=%.3e ratio=%.0f\n", e2, e4,
              e2 / e4);

  // Short-wavelength mode, matched node counts (65 nodes/dir for both).
  double s2 = phaseSpeedError(32, 2, 3);
  double s4 = phaseSpeedError(16, 4, 3);
  CHECK_MSG(s4 < s2 * 1e-3,
            "degree 4 phase error must be >1000x below degree 2 for short waves");
  std::printf("  phase error (short wave, 65 nodes/dir): degree2=%.3e degree4=%.3e ratio=%.0f\n",
              s2, s4, s2 / s4);
}

int main() {
  std::printf("[spatial convergence]\n");
  testRefinementMonotoneAndAccurate();
  testSpectralConvergence();
  testHighOrderBeatsSecondOrder();
  testLowPhaseDispersion();
  return ewt::finish("convergence");
}

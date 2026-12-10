// Requirement 4: 2D sample (square, left+bottom edges held hot, other two
// adiabatic, solid initially at the solidus). Records the melt front and the
// energy error at two resolutions.
#include "solver2d.hpp"
#include <cmath>
#include <cstdio>

static void runCase(int n, double t_end, double& xf, double& yf, double& liq,
                    double& relErr, double& qabs) {
  Material ice{1000.0, 2000.0, 2.0, 334000.0, 0.0, 0.05};
  const double Ldom = 0.05, Tb = 8.0;
  const double Tinit = ice.Tm - ice.dT;
  Solver2D s(ice, Ldom, Ldom, n, n, Tinit,
             BC::fixedT(Tb), BC::adiabatic(), BC::fixedT(Tb), BC::adiabatic());
  const double dt = s.stableDt(0.4);
  double t = 0.0;
  while (t < t_end) { s.step(t, dt); t += dt; }
  xf = s.frontAtRow(n / 2);
  yf = s.frontAtCol(n / 2);
  liq = s.liquidFraction();
  relErr = s.relEnergyError();
  qabs = s.qabs();
}

int main() {
  const double t_end = 3000.0;
  double xf1, yf1, lq1, e1, q1, xf2, yf2, lq2, e2, q2;
  runCase(40, t_end, xf1, yf1, lq1, e1, q1);
  runCase(80, t_end, xf2, yf2, lq2, e2, q2);

  std::printf("%6s %12s %12s %12s %12s %12s\n", "grid", "x_front[m]", "y_front[m]",
              "liq.frac", "rel.E.err", "Qabs[J/m]");
  std::printf("%6s %12.6f %12.6f %12.6f %12.3e %12.4e\n", "40x40", xf1, yf1, lq1, e1, q1);
  std::printf("%6s %12.6f %12.6f %12.6f %12.3e %12.4e\n", "80x80", xf2, yf2, lq2, e2, q2);
  double dxf = std::fabs(xf2 - xf1) / xf2;
  double dyf = std::fabs(yf2 - yf1) / yf2;
  std::printf("front change with refinement: dx=%.3f%% dy=%.3f%%\n", dxf * 100, dyf * 100);

  bool ok = true;
  if (!(e1 <= 1e-3 && e2 <= 1e-3)) { std::puts("FAIL: 2D energy error above 1e-3"); ok = false; }
  if (!(dxf < 0.10 && dyf < 0.10)) { std::puts("FAIL: front not converging"); ok = false; }
  std::puts(ok ? "PASS test_2d" : "FAIL test_2d");
  return ok ? 0 : 1;
}

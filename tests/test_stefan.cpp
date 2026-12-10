// Requirement 4+5: 1D uniform sample vs the independent Neumann/Stefan
// reference solution. Fine-grid front position error must be <= 1%.
#include "solver1d.hpp"
#include "stefan.hpp"
#include <cmath>
#include <cstdio>

int main() {
  Material ice{1000.0, 2000.0, 2.0, 334000.0, 0.0, 0.02};
  const double Ldom = 0.1, Tb = 10.0;
  const double Tinit = ice.Tm - ice.dT;  // solid at solidus, fs = 0
  const int N = 400;                     // fine grid

  const double Ste = ice.cp * (Tb - ice.Tm) / ice.L;
  const double lambda = stefan::lambdaFromSte(Ste);
  const double alpha = ice.alpha();
  std::printf("Stefan number Ste = %.5f, lambda = %.6f\n", Ste, lambda);

  // Choose t_end so the exact front reaches 0.06 m (well inside the slab).
  const double x_target = 0.06;
  const double t_end = std::pow(x_target / (2.0 * lambda), 2.0) / alpha;

  Solver1D s(ice, Ldom, N, Tinit, BC::fixedT(Tb), BC::adiabatic());
  const double dt = s.stableDt(0.45);
  std::printf("N=%d dx=%.2e m dt=%.4f s t_end=%.0f s\n", N, s.dx(), dt, t_end);

  const double check_x[] = {0.02, 0.03, 0.04, 0.05, 0.06};
  int next = 0;
  double worst = 0.0, final_err = 0.0;
  std::printf("%10s %12s %12s %10s\n", "t[s]", "x_num[m]", "x_exact[m]", "rel_err");
  double t = 0.0;
  while (t < t_end) {
    s.step(t, dt);
    t += dt;
    if (next < 5) {
      double t_check = std::pow(check_x[next] / (2.0 * lambda), 2.0) / alpha;
      if (t >= t_check) {
        double xn = s.front();
        double xe = stefan::front(lambda, alpha, t);
        double err = std::fabs(xn - xe) / xe;
        std::printf("%10.0f %12.6f %12.6f %10.4f%%\n", t, xn, xe, err * 100.0);
        if (xe >= 0.04) worst = std::max(worst, err);
        final_err = err;
        ++next;
      }
    }
  }
  std::printf("liquid fraction = %.4f, rel energy error = %.3e\n",
              s.liquidFraction(), s.relEnergyError());

  bool ok = true;
  if (!(final_err <= 0.01)) { std::printf("FAIL: front error %.4f%% > 1%%\n", final_err * 100); ok = false; }
  if (!(worst <= 0.01))     { std::printf("FAIL: late-time worst error %.4f%% > 1%%\n", worst * 100); ok = false; }
  if (!(s.relEnergyError() <= 1e-3)) { std::printf("FAIL: energy error\n"); ok = false; }
  std::puts(ok ? "PASS test_stefan" : "FAIL test_stefan");
  return ok ? 0 : 1;
}

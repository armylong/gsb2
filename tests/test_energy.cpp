// Requirement 3+5: imposed heat flux is reversed halfway (heating then
// cooling). The slab must melt and then refreeze; the front must move
// continuously (never jumping more than one cell per step); the total
// energy error must stay below 1e-3 of the cumulative absolute input heat.
#include "solver1d.hpp"
#include <cmath>
#include <cstdio>

int main() {
  Material ice{1000.0, 2000.0, 2.0, 334000.0, 0.0, 0.5};
  const double Ldom = 0.05;
  const int N = 100;
  const double Tinit = -2.0;
  const double q0 = 800.0;          // W/m^2
  const double t_switch = 30000.0;  // heat in, then heat out
  const double t_off = 60000.0;     // then adiabatic equilibration
  const double t_end = 120000.0;

  BC left = BC::fluxSchedule({{0.0, q0}, {t_switch, -q0}, {t_off, 0.0}});
  Solver1D s(ice, Ldom, N, Tinit, left, BC::adiabatic());
  const double dt = s.stableDt(0.45);

  double maxLiq = 0.0, maxJump = 0.0, prevFront = std::nan("");
  double t = 0.0;
  while (t < t_end) {
    s.step(t, dt);
    t += dt;
    maxLiq = std::max(maxLiq, s.liquidFraction());
    double f = s.front();
    if (!std::isnan(f) && !std::isnan(prevFront))
      maxJump = std::max(maxJump, std::fabs(f - prevFront));
    prevFront = f;
  }

  std::printf("max liquid fraction      = %.4f (expect full melt)\n", maxLiq);
  std::printf("final liquid fraction    = %.4f (expect refrozen)\n", s.liquidFraction());
  std::printf("max front jump per step  = %.3e m (dx = %.3e m)\n", maxJump, s.dx());
  std::printf("cumulative |Q| input     = %.6e J/m^2\n", s.qabs());
  std::printf("net Q                    = %.6e J/m^2\n", s.qnet());
  std::printf("energy ledger error      = %.6e J/m^2\n", s.energyError());
  std::printf("relative energy error    = %.3e (limit 1e-3)\n", s.relEnergyError());

  bool ok = true;
  if (!(maxLiq > 0.99))            { std::puts("FAIL: slab never fully melted"); ok = false; }
  if (!(s.liquidFraction() < 0.01)){ std::puts("FAIL: slab did not refreeze"); ok = false; }
  if (!(maxJump <= s.dx() * 1.001)){ std::puts("FAIL: front jumped more than one cell"); ok = false; }
  if (!(s.relEnergyError() <= 1e-3)){ std::puts("FAIL: energy error above 1e-3"); ok = false; }
  std::puts(ok ? "PASS test_energy" : "FAIL test_energy");
  return ok ? 0 : 1;
}

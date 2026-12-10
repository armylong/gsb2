#pragma once
#include <utility>
#include <vector>

// Boundary condition for one domain edge.
//   FixedT    : boundary held at `value` [K]
//   Flux      : imposed heat flux [W/m^2], positive = into the domain;
//               constant `value`, or piecewise-constant `schedule` of (t, q)
//   Adiabatic : zero flux
struct BC {
  enum Type { FixedT, Flux, Adiabatic };
  Type type = Adiabatic;
  double value = 0.0;
  std::vector<std::pair<double, double>> schedule;  // (time, q) piecewise constant

  static BC fixedT(double T) { BC b; b.type = FixedT; b.value = T; return b; }
  static BC flux(double q)   { BC b; b.type = Flux;   b.value = q; return b; }
  static BC fluxSchedule(std::vector<std::pair<double, double>> s) {
    BC b; b.type = Flux; b.schedule = std::move(s); return b;
  }
  static BC adiabatic() { return BC{}; }

  // Imposed flux at time t (Flux/Adiabatic only; positive = into domain)
  double q(double t) const {
    if (type != Flux) return 0.0;
    if (schedule.empty()) return value;
    double qq = schedule.front().second;
    for (const auto& pr : schedule) {
      if (t >= pr.first) qq = pr.second; else break;
    }
    return qq;
  }
};

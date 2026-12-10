#pragma once
#include <cmath>

// Material with a narrow artificial mushy interval [Tm-dT, Tm+dT].
// Enthalpy H [J/m^3] is measured relative to solid at the solidus Tm-dT.
struct Material {
  double rho;  // kg/m^3
  double cp;   // J/(kg K), same for both phases
  double k;    // W/(m K), same for both phases
  double L;    // J/kg, latent heat of fusion
  double Tm;   // K, melting point (centre of mushy interval)
  double dT;   // K, half-width of mushy interval

  double alpha() const { return k / (rho * cp); }        // thermal diffusivity
  double Hl() const { return 2.0 * rho * cp * dT + rho * L; } // enthalpy span of mushy zone
};

// Temperature -> volumetric enthalpy
inline double H_of_T(const Material& m, double T) {
  const double Ts = m.Tm - m.dT;  // solidus
  const double Tl = m.Tm + m.dT;  // liquidus
  if (T <= Ts) return m.rho * m.cp * (T - Ts);
  if (T >= Tl) return m.Hl() + m.rho * m.cp * (T - Tl);
  double fs = (T - Ts) / (2.0 * m.dT);
  return fs * m.Hl();
}

// Enthalpy -> temperature
inline double T_of_H(const Material& m, double H) {
  const double Ts = m.Tm - m.dT;
  const double Tl = m.Tm + m.dT;
  if (H <= 0.0) return Ts + H / (m.rho * m.cp);
  if (H >= m.Hl()) return Tl + (H - m.Hl()) / (m.rho * m.cp);
  double fs = H / m.Hl();
  return Ts + 2.0 * m.dT * fs;
}

// Enthalpy -> liquid fraction (0 solid .. 1 liquid)
inline double fs_of_H(const Material& m, double H) {
  if (H <= 0.0) return 0.0;
  if (H >= m.Hl()) return 1.0;
  return H / m.Hl();
}

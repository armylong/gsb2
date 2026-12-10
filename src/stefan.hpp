#pragma once
#include <cmath>

// Independent reference: Neumann analytic solution of the one-phase Stefan
// problem (semi-infinite slab, solid initially at the melting point,
// boundary x=0 held at Tb > Tm).
namespace stefan {

// Stefan number Ste = cp*(Tb-Tm)/L  ->  dimensionless front constant lambda,
// root of  Ste = sqrt(pi) * lambda * exp(lambda^2) * erf(lambda).
inline double lambdaFromSte(double Ste) {
  auto f = [&](double lam) {
    return std::sqrt(M_PI) * lam * std::exp(lam * lam) * std::erf(lam) - Ste;
  };
  double lo = 1e-12, hi = 1.0;
  while (f(hi) < 0.0) hi *= 2.0;
  for (int it = 0; it < 200; ++it) {
    double mid = 0.5 * (lo + hi);
    if (f(mid) > 0.0) hi = mid; else lo = mid;
  }
  return 0.5 * (lo + hi);
}

// Front position x_f(t) = 2*lambda*sqrt(alpha*t)
inline double front(double lambda, double alpha, double t) {
  return 2.0 * lambda * std::sqrt(alpha * t);
}

// Liquid temperature profile
inline double liquidT(double Tb, double Tm, double lambda, double alpha,
                      double x, double t) {
  return Tb + (Tm - Tb) * std::erf(x / (2.0 * std::sqrt(alpha * t))) / std::erf(lambda);
}

}  // namespace stefan

#include "ew/wavelet.h"

#include <cmath>

#include "ew/common.h"

namespace ew {

Wavelet ricker(double f0, double t0) {
  require(f0 > 0.0, "Ricker frequency must be positive");
  return [f0, t0](double t) {
    double a = kPi * f0 * (t - t0);
    double a2 = a * a;
    return (1.0 - 2.0 * a2) * std::exp(-a2);
  };
}

Wavelet gaussianDerivative(double f0, double t0) {
  require(f0 > 0.0, "wavelet frequency must be positive");
  // d/dt exp(-a t^2) with a = (pi f0)^2, normalised to peak amplitude 1.
  return [f0, t0](double t) {
    double a = kPi * f0;
    double tau = t - t0;
    double e = std::exp(-a * a * tau * tau);
    double val = -2.0 * a * a * tau * e;
    // peak of |val| is at tau = 1/(sqrt(2) a); scale to unit amplitude.
    double norm = 2.0 * a * a * (1.0 / (std::sqrt(2.0) * a)) * std::exp(-0.5);
    return val / norm;
  };
}

Wavelet linearSweep(double fStart, double fEnd, double t0, double t1) {
  require(fStart > 0.0 && fEnd > 0.0, "sweep frequencies must be positive");
  require(t1 > t0, "sweep window must have positive length");
  double T = t1 - t0;
  double rate = (fEnd - fStart) / T;
  return [=](double t) {
    if (t <= t0 || t >= t1) return 0.0;
    double tau = t - t0;
    double phase = 2.0 * kPi * (fStart * tau + 0.5 * rate * tau * tau);
    // Cosine taper over the full window avoids spectral leakage at the ends.
    double taper = 0.5 * (1.0 - std::cos(2.0 * kPi * tau / T));
    return taper * std::sin(phase);
  };
}

}  // namespace ew

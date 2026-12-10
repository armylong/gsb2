#pragma once
// Controlled seismic source wavelets: Ricker, Gaussian-derivative and a
// linear frequency sweep (Vibroseis / "controlled source").
#include <functional>
#include <string>

namespace ew {

using Wavelet = std::function<double(double t)>;

// Ricker wavelet with peak frequency f0, delayed so the peak sits at t = t0.
Wavelet ricker(double f0, double t0 = 3.0);
// First derivative of a Gaussian with characteristic frequency f0.
Wavelet gaussianDerivative(double f0, double t0 = 3.0);
// Linear chirp from f_start to f_end over [t0, t1], cosine-tapered; returns 0
// outside the sweep window.
Wavelet linearSweep(double fStart, double fEnd, double t0, double t1);

}  // namespace ew

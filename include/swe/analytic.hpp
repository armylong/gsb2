#pragma once
// Analytic / reference solutions used by the verification scenarios:
//  - Ritter (1892) dry-bed dam break
//  - Stoker (1957) wet-bed dam break (scalar solve for the plateau state)
//  - smooth manufactured travelling wave (1D and 2D) with forcing source
//  - standard benchmark topographies (1D bump, 2D bumps / conical islands)
#include "common.hpp"

#include <cmath>
#include <functional>
#include <string>

namespace swe {

// ---------------------------------------------------------------------------
// Topographies
// ---------------------------------------------------------------------------

// Classic 1D bump used in well-balancing benchmarks (domain [0,20]):
//   b(x) = 0.2 * exp(-(x-10)^2)          (smooth Gaussian bump, max 0.2)
// A second, sharper parabolic bump is also provided.
inline double bumpGaussian1D(double x) {
  const double t = (x - 10.0) / 2.0;
  return 0.2 * std::exp(-t * t);
}
inline double bumpParabolic1D(double x) {
  // b = max(0, 0.2 - 0.05 (x-10)^2) on [0,20], peak 0.2 at x=10.
  return std::max(0.0, 0.2 - 0.05 * (x - 10.0) * (x - 10.0));
}
// Higher bump that pokes through a typical level eta=0.3 -> dry island.
inline double bumpIsland1D(double x) {
  return std::max(0.0, 0.55 - 0.10 * (x - 10.0) * (x - 10.0));
}

// 2D complex terrain: several smooth Gaussian hills + a conical island.
// Domain [0, 20] x [0, 20]. Peaks up to ~0.95; reference level ~0.5
// leaves some hills exposed as dry islands.
inline double terrainComplex2D(double x, double y) {
  double b = 0.0;
  auto gauss = [&](double cx, double cy, double amp, double sx, double sy) {
    const double dx = (x - cx) / sx, dy = (y - cy) / sy;
    b += amp * std::exp(-(dx * dx + dy * dy));
  };
  gauss(5.0, 5.0, 0.70, 1.6, 1.6);    // large hill
  gauss(14.0, 6.5, 0.95, 1.2, 1.2);   // tall conical-ish island
  gauss(15.0, 14.0, 0.55, 2.2, 1.6);  // elongated ridge
  gauss(7.5, 15.5, 0.45, 1.4, 2.0);   // ridge
  // A gentle channel-shaped depression (negative bump) for routing.
  b -= 0.12 * std::exp(-((y - 10.0) / 1.1) * ((y - 10.0) / 1.1))
            * std::exp(-((x - 10.0) / 6.0) * ((x - 10.0) / 6.0));
  return std::max(0.0, b);
}

// Radial parabolic bowl bottom b = h0 * r^2 / a^2 (Thacker geometry).
inline double parabolicBowl2D(double x, double y, double a = 1.0,
                              double h0 = 0.1) {
  const double r2 = x * x + y * y;
  return h0 * r2 / (a * a);
}

// ---------------------------------------------------------------------------
// Ritter dry-bed dam break.
//   dam at xd, initial h = hL for x < xd, dry for x >= xd, u = 0.
// Returns exact (h, u) at (x, t); x is absolute coordinate.
// ---------------------------------------------------------------------------
struct DamBreakExact1D {
  double xd = 0.0;   // dam position
  double hL = 1.0;   // upstream depth
  double g = kGravity;

  double c0() const { return std::sqrt(g * hL); }
  // Wet/dry front position (absolute x) and speed.
  double frontX(double t) const { return xd + 2.0 * c0() * t; }
  double frontSpeed() const { return 2.0 * c0(); }

  void state(double x, double t, double& h, double& u) const {
    const double c = c0();
    const double xi = x - xd;
    if (t <= 0.0) {
      h = (xi < 0.0 ? hL : 0.0);
      u = 0.0;
      return;
    }
    const double s = xi / t; // similarity coordinate
    if (s <= -c) {
      h = hL;
      u = 0.0;
    } else if (s < 2.0 * c) {
      const double v = 2.0 * c - s;
      h = v * v / (9.0 * g);
      u = (2.0 / 3.0) * (s + c);
    } else {
      h = 0.0;
      u = 2.0 * c; // front velocity (only meaningful at the front)
    }
  }
};

// ---------------------------------------------------------------------------
// Stoker wet-bed dam break.
//   Left state (h1, 0), right state (h0, 0), h1 > h0 > 0.
// Solves for the intermediate plateau (h2, u2) and shock speed S.
// ---------------------------------------------------------------------------
struct StokerDamBreak1D {
  double xd = 0.0;
  double h1 = 1.0; // upstream (left)
  double h0 = 0.1; // downstream (right)
  double g = 1.0;

  double h2 = 0.0;
  double u2 = 0.0;
  double shockSpeed = 0.0;
  double fanTailSpeed = 0.0; // xi/t at the rarefaction tail

  StokerDamBreak1D() = default;
  StokerDamBreak1D(double damX, double hLeft, double hRight, double grav)
      : xd(damX), h1(hLeft), h0(hRight), g(grav) {
    solve();
  }

  double residual(double h2) const {
    const double c1 = std::sqrt(g * h1);
    const double c2 = std::sqrt(g * h2);
    const double sShock = std::sqrt(g * h2 * (h2 + h0) / (2.0 * h0));
    const double uFromShock = sShock * (h2 - h0) / h2;
    const double uFromFan = 2.0 * (c1 - c2);
    return uFromShock - uFromFan;
  }

  void solve() {
    // h2 lies between h0 and h1. Bisection on the matching equation.
    double lo = h0, hi = h1;
    double flo = residual(lo), fhi = residual(hi);
    if (flo * fhi > 0.0) {
      // Fallback: scan for a sign change.
      double prev = lo;
      for (int k = 1; k <= 2000; ++k) {
        double hh = h0 + (h1 - h0) * k / 2000.0;
        double fh = residual(hh);
        if (residual(prev) * fh <= 0.0) { lo = prev; hi = hh; break; }
        prev = hh;
      }
    }
    for (int it = 0; it < 200; ++it) {
      const double mid = 0.5 * (lo + hi);
      const double fm = residual(mid);
      if (std::abs(fm) < 1.0e-14) { lo = hi = mid; break; }
      if (residual(lo) * fm <= 0.0) hi = mid;
      else lo = mid;
    }
    h2 = 0.5 * (lo + hi);
    const double c1 = std::sqrt(g * h1);
    const double c2 = std::sqrt(g * h2);
    shockSpeed = std::sqrt(g * h2 * (h2 + h0) / (2.0 * h0));
    u2 = shockSpeed * (h2 - h0) / h2;
    fanTailSpeed = 2.0 * c1 - 3.0 * c2; // xi/t of fan tail
  }

  // Exact state at (x, t).
  void state(double x, double t, double& h, double& u) const {
    const double c1 = std::sqrt(g * h1);
    const double xi = x - xd;
    if (t <= 0.0) {
      h = (xi < 0.0 ? h1 : h0);
      u = 0.0;
      return;
    }
    const double s = xi / t;
    const double xHead = -c1;      // rarefaction leading edge speed
    const double xTail = fanTailSpeed;
    const double xShock = shockSpeed;
    if (s <= xHead) {
      h = h1; u = 0.0;
    } else if (s < xTail) {
      const double v = 2.0 * c1 - s;
      h = v * v / (9.0 * g);
      u = (2.0 / 3.0) * (s + c1);
    } else if (s < xShock) {
      h = h2; u = u2;
    } else {
      h = h0; u = 0.0;
    }
  }

  double shockX(double t) const { return xd + shockSpeed * t; }
};

// ---------------------------------------------------------------------------
// Smooth manufactured travelling wave on flat bottom (periodic domain).
//   h(x,t) = H0 + A sin(k x - omega t),  u = U0 = const
//   mass is satisfied when omega = k*U0.
// The momentum equation needs the manufactured body force
//   S_man = (0, g h h_x)   (1D), added to the momentum RHS.
// ---------------------------------------------------------------------------
struct ManufacturedWave1D {
  double H0 = 1.0, A = 0.2, k = 1.0, U0 = 0.5, g = kGravity;
  double omega() const { return k * U0; }
  double theta(double x, double t) const { return k * x - omega() * t; }
  double h(double x, double t) const { return H0 + A * std::sin(theta(x, t)); }
  double u(double, double) const { return U0; }
  double q(double x, double t) const { return h(x, t) * U0; }
  double hx(double x, double t) const { return A * k * std::cos(theta(x, t)); }
  // Momentum source that makes the fields an exact solution of
  // q_t + (q^2/h + 1/2 g h^2)_x = S_man.
  double momentumSource(double x, double t) const {
    return g * h(x, t) * hx(x, t);
  }
};

struct ManufacturedWave2D {
  double H0 = 1.0, A = 0.2, kx = 1.0, ky = 1.0;
  double U0 = 0.3, V0 = 0.2, g = kGravity;
  double omega() const { return kx * U0 + ky * V0; }
  double theta(double x, double y, double t) const {
    return kx * x + ky * y - omega() * t;
  }
  double h(double x, double y, double t) const {
    return H0 + A * std::sin(theta(x, y, t));
  }
  double u(double, double, double) const { return U0; }
  double v(double, double, double) const { return V0; }
  double hx(double x, double y, double t) const {
    return A * kx * std::cos(theta(x, y, t));
  }
  double hy(double x, double y, double t) const {
    return A * ky * std::cos(theta(x, y, t));
  }
  double sourceX(double x, double y, double t) const {
    return g * h(x, y, t) * hx(x, y, t);
  }
  double sourceY(double x, double y, double t) const {
    return g * h(x, y, t) * hy(x, y, t);
  }
};

} // namespace swe

#pragma once
// Core primitives for the 1D/2D shallow-water solver:
//  - scalar helpers / enums / boundary configuration
//  - MUSCL slope limiters (difference form)
//  - positivity-aware HLL / HLLC Riemann fluxes for the SW system
//
// Conventions:
//  * conserved state in 1D: U = (h, q) with q = h*u
//  * 2D x-sweep state:       U = (h, qx, qy), qx = h*u, qy = h*v
//  * gravity constant g is passed explicitly everywhere.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <string>
#include <vector>

namespace swe {

constexpr double kGravity = 9.81;
// Depth (m) below which a cell/interface is treated as dry for velocity
// desingularisation. The HR reconstruction itself keeps h >= 0 exactly.
constexpr double kDryTol = 1.0e-12;
// Any post-step depth more negative than this is a scheme failure.
constexpr double kNegFail = 1.0e-9;

enum class BCType { Open, Reflect, Inflow, Periodic };
enum class LimiterKind { Minmod, VanLeer, None, FirstOrder };
enum class RiemannKind { HLL, HLLC };

inline const char* toString(BCType b) {
  switch (b) {
    case BCType::Open: return "open";
    case BCType::Reflect: return "reflect";
    case BCType::Inflow: return "inflow";
    case BCType::Periodic: return "periodic";
  }
  return "?";
}
inline BCType parseBC(const std::string& s) {
  if (s == "reflect" || s == "wall" || s == "reflection") return BCType::Reflect;
  if (s == "inflow" || s == "inlet") return BCType::Inflow;
  if (s == "periodic" || s == "period") return BCType::Periodic;
  return BCType::Open;
}
inline LimiterKind parseLimiter(const std::string& s) {
  if (s == "vanleer" || s == "vl") return LimiterKind::VanLeer;
  if (s == "none" || s == "linear" || s == "unlimited") return LimiterKind::None;
  if (s == "first" || s == "firstorder" || s == "fo") return LimiterKind::FirstOrder;
  return LimiterKind::Minmod;
}
inline RiemannKind parseRiemann(const std::string& s) {
  if (s == "hll") return RiemannKind::HLL;
  return RiemannKind::HLLC;
}

inline bool finiteAll(double x) { return std::isfinite(x); }

// ---------------------------------------------------------------------------
// Slope limiting in *difference* form.
// Given cell-centered value c and neighbour differences
//   dl = c_i - c_{i-1},  dr = c_{i+1} - c_i,
// return the limited half-cell increment s such that the edge traces are
//   c_left  = c - 0.5*s,  c_right = c + 0.5*s.
// All limiters are odd and preserve nonnegative reconstructed depths when
// the cell values are nonnegative.
// ---------------------------------------------------------------------------
inline double minmod2(double a, double b) {
  if (a * b <= 0.0) return 0.0;
  return std::abs(a) <= std::abs(b) ? a : b;
}

inline double limitedIncrement(double dl, double dr, LimiterKind kind) {
  switch (kind) {
    case LimiterKind::FirstOrder:
      return 0.0; // piecewise-constant (first-order Godunov baseline)
    case LimiterKind::None:
      // Centered (unlimited) linear reconstruction: formal second order.
      return 0.5 * (dl + dr);
    case LimiterKind::VanLeer: {
      if (dl * dr <= 0.0) return 0.0;
      const double sgn = (dl > 0.0 ? 1.0 : -1.0);
      return sgn * (2.0 * std::abs(dl * dr) / (std::abs(dl) + std::abs(dr)));
    }
    case LimiterKind::Minmod:
    default:
      return minmod2(dl, dr);
  }
}

// ---------------------------------------------------------------------------
// Riemann solvers. States are already hydrostatic-reconstructed and have
// h >= 0; momenta are qn = h*u_normal and qt = h*u_tangent (2D only).
// The returned flux vector is (mass, normal momentum, tangential momentum);
// for 1D callers only component 0 and 1 are used.
// ---------------------------------------------------------------------------

struct FaceFlux {
  double mass = 0.0;   // h * u_n
  double normal = 0.0; // h u_n^2 + 1/2 g h^2
  double tangent = 0.0;// h u_n u_t
};

inline FaceFlux physicalFlux3(double h, double un, double ut, double g) {
  FaceFlux f;
  f.mass = h * un;
  f.normal = h * un * un + 0.5 * g * h * h;
  f.tangent = h * un * ut;
  return f;
}

// Extremal eigenvalue bounds that always contain the true Riemann speeds.
inline void waveSpeeds(double hL, double uL, double hR, double uR, double g,
                       double& sL, double& sR) {
  const double cL = std::sqrt(g * std::max(hL, 0.0));
  const double cR = std::sqrt(g * std::max(hR, 0.0));
  sL = std::min(uL - cL, uR - cR);
  sR = std::max(uL + cL, uR + cR);
  // Degenerate dry/dry interface.
  if (!(sR > sL)) { sL = 0.0; sR = 0.0; }
}

inline FaceFlux hllFlux3(double hL, double uL, double utL,
                         double hR, double uR, double utR, double g) {
  const FaceFlux fL = physicalFlux3(hL, uL, utL, g);
  const FaceFlux fR = physicalFlux3(hR, uR, utR, g);
  double sL, sR;
  waveSpeeds(hL, uL, hR, uR, g, sL, sR);
  if (sL >= 0.0) return fL;
  if (sR <= 0.0) return fR;
  const double inv = 1.0 / (sR - sL);
  FaceFlux out;
  // Conserved vectors U = (h, h*un, h*ut)
  const double uqL = hL * uL, uqR = hR * uR;
  const double utqL = hL * utL, utqR = hR * utR;
  out.mass = (sR * fL.mass - sL * fR.mass + sL * sR * (hR - hL)) * inv;
  out.normal = (sR * fL.normal - sL * fR.normal + sL * sR * (uqR - uqL)) * inv;
  out.tangent = (sR * fL.tangent - sL * fR.tangent + sL * sR * (utqR - utqL)) * inv;
  return out;
}

// HLLC (Toro-style) for the shallow-water system with an advected tangential
// component. Falls back to HLL if the intermediate state is unphysical.
inline FaceFlux hllcFlux3(double hL, double uL, double utL,
                          double hR, double uR, double utR, double g) {
  double sL, sR;
  waveSpeeds(hL, uL, hR, uR, g, sL, sR);
  if (sL >= 0.0) return physicalFlux3(hL, uL, utL, g);
  if (sR <= 0.0) return physicalFlux3(hR, uR, utR, g);

  const double den = hR * (sR - uR) - hL * (sL - uL);
  // Middle (contact) speed from the normal-momentum Rankine-Hugoniot.
  const double num = hR * uR * (sR - uR) - hL * uL * (sL - uL)
                   + 0.5 * g * (hL * hL - hR * hR);
  if (std::abs(den) < 1.0e-300) return hllFlux3(hL, uL, utL, hR, uR, utR, g);
  const double sM = num / den;

  const double hStarL = hL * (sL - uL) / (sL - sM);
  const double hStarR = hR * (sR - uR) / (sR - sM);
  if (!std::isfinite(sM) || !std::isfinite(hStarL) || !std::isfinite(hStarR) ||
      hStarL < 0.0 || hStarR < 0.0 || std::abs(sL - sM) < 1.0e-300 ||
      std::abs(sR - sM) < 1.0e-300) {
    return hllFlux3(hL, uL, utL, hR, uR, utR, g);
  }

  const FaceFlux fL = physicalFlux3(hL, uL, utL, g);
  const FaceFlux fR = physicalFlux3(hR, uR, utR, g);

  FaceFlux out;
  if (sM >= 0.0) {
    // Left star state: U*L = (h*L, h*L*sM, h*L*utL)
    const double usN = hStarL * sM;
    const double usT = hStarL * utL;
    out.mass = fL.mass + sL * (hStarL - hL);
    out.normal = fL.normal + sL * (usN - hL * uL);
    out.tangent = fL.tangent + sL * (usT - hL * utL);
  } else {
    // Right star state: U*R = (h*R, h*R*sM, h*R*utR)
    const double usN = hStarR * sM;
    const double usT = hStarR * utR;
    out.mass = fR.mass + sR * (hStarR - hR);
    out.normal = fR.normal + sR * (usN - hR * uR);
    out.tangent = fR.tangent + sR * (usT - hR * utR);
  }
  // Safety: a non-finite flux must never propagate.
  if (!std::isfinite(out.mass) || !std::isfinite(out.normal) ||
      !std::isfinite(out.tangent)) {
    out = hllFlux3(hL, uL, utL, hR, uR, utR, g);
  }
  return out;
}

inline FaceFlux riemann3(double hL, double uL, double utL,
                         double hR, double uR, double utR, double g,
                         RiemannKind kind) {
  if (kind == RiemannKind::HLL)
    return hllFlux3(hL, uL, utL, hR, uR, utR, g);
  return hllcFlux3(hL, uL, utL, hR, uR, utR, g);
}

// Convenience 1D wrapper (no tangential component).
inline FaceFlux riemann1(double hL, double qL, double hR, double qR, double g,
                         RiemannKind kind) {
  const double uL = hL > kDryTol ? qL / hL : 0.0;
  const double uR = hR > kDryTol ? qR / hR : 0.0;
  return riemann3(hL, uL, 0.0, hR, uR, 0.0, g, kind);
}

// ---------------------------------------------------------------------------
// Tiny JSON-ish result printing helpers
// ---------------------------------------------------------------------------
inline void printJsonLine(const std::string& key, const std::string& payload) {
  std::printf("JSON_RESULT {\"%s\": %s}\n", key.c_str(), payload.c_str());
}

} // namespace swe

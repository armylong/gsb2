#pragma once
// 1D shallow-water solver:
//   d/dt (h, hu) + d/dx (hu, hu^2 + 1/2 g h^2) = (0, -g h b_x)
//
// Numerical method (Audusse et al. 2004, sect. 3):
//   * finite volumes on a uniform cell-centred grid
//   * MUSCL reconstruction of (h, eta = h+b, u = q/h) with minmod /
//     vanLeer / unlimited centered limiter, edge traces at every face.
//     Reconstructing the primitive velocity (rather than momentum) keeps
//     the HR states consistent at wet/dry fronts and avoids spurious
//     high velocities from q/h trace mismatches.
//   * second-order hydrostatic reconstruction at each face with
//       z_*   = max(z_L^tr, z_R^tr)
//       h^-  = max(0, eta_L^tr - z_*),  h^+ = max(0, eta_R^tr - z_*)
//     and HR momenta h^- u_L^tr, h^+ u_R^tr
//   * HLL / HLLC Riemann flux on the HR states
//   * cell source = interface HR corrections + centered 2nd-order source
//       S_ci = (0, g (h_l+h_r)/2 (z_l - z_r))
//     which makes a lake-at-rest (including dry islands) an exact discrete
//     equilibrium down to roundoff
//   * SSP-RK3 time integration with adaptive CFL dt
//   * BCs: open (zero-gradient edge state), reflect (mirrored edge trace,
//     exact zero mass flux), inflow (prescribed h,u), periodic (seam face
//     rebuilt with full MUSCL traces)
#include "analytic.hpp"
#include "common.hpp"

#include <cmath>
#include <cstdint>
#include <functional>
#include <limits>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace swe {

struct BC1D {
  BCType left = BCType::Open;
  BCType right = BCType::Open;
  double hInL = 1.0, uInL = 0.0;
  double hInR = 1.0, uInR = 0.0;
};

struct Solver1DConfig {
  double x0 = 0.0;
  double L = 20.0;
  int N = 200;
  double g = kGravity;
  double cfl = 0.45;
  double dtFixed = -1.0; // <0 -> adaptive
  LimiterKind limiter = LimiterKind::Minmod;
  RiemannKind riemann = RiemannKind::HLL;
  BC1D bc;
  std::function<double(double)> topo; // bed elevation b(x)
  double dryTol = kDryTol;
};

class Solver1D {
public:
  explicit Solver1D(Solver1DConfig cfg) : cfg_(std::move(cfg)) {
    if (cfg_.N < 3) throw std::invalid_argument("Solver1D: N must be >= 3");
    dx_ = cfg_.L / cfg_.N;
    xc_.resize(cfg_.N);
    b_.resize(cfg_.N);
    h_.assign(cfg_.N, 0.0);
    q_.assign(cfg_.N, 0.0);
    for (int i = 0; i < cfg_.N; ++i) {
      xc_[i] = cfg_.x0 + (i + 0.5) * dx_;
      b_[i] = cfg_.topo ? cfg_.topo(xc_[i]) : 0.0;
    }
    bLeft_ = cfg_.topo ? cfg_.topo(cfg_.x0) : 0.0;
    bRight_ = cfg_.topo ? cfg_.topo(cfg_.x0 + cfg_.L) : 0.0;
    allocWork_();
  }

  const Solver1DConfig& config() const { return cfg_; }
  double dx() const { return dx_; }
  const std::vector<double>& x() const { return xc_; }
  const std::vector<double>& bed() const { return b_; }
  const std::vector<double>& h() const { return h_; }
  const std::vector<double>& q() const { return q_; }
  std::vector<double>& hMutable() { return h_; }
  std::vector<double>& qMutable() { return q_; }
  double time() const { return t_; }
  long long steps() const { return steps_; }
  long long clampCount() const { return clampCount_; }
  double minDepthEver() const { return minHEver_; }
  double rawMinDepth() const { return rawMin_; }
  double firstNegTime() const { return firstNegT_; }
  int firstNegCell() const { return firstNegI_; }
  bool failed() const { return failed_; }

  // Optional smooth manufactured body force: returns (mass source, momentum
  // source) at (x, t) for state (h, u). Mass source is normally zero.
  std::function<std::array<double, 2>(double x, double t, double h, double u)>
      extraSource;
  // Called after every completed step.
  std::function<void(const Solver1D&, double t)> observer;

  void initializeFromFunctions(
      const std::function<double(double)>& hFun,
      const std::function<double(double)>& uFun) {
    for (int i = 0; i < cfg_.N; ++i) {
      h_[i] = std::max(0.0, hFun(xc_[i]));
      const double u = uFun ? uFun(xc_[i]) : 0.0;
      q_[i] = h_[i] * u;
    }
    t_ = 0.0;
    steps_ = 0;
    clampCount_ = 0;
    failed_ = false;
    minHEver_ = std::numeric_limits<double>::infinity();
    rawMin_ = std::numeric_limits<double>::infinity();
    firstNegT_ = -1.0;
    firstNegI_ = -1;
    recordMin_();
  }

  double volume() const {
    double v = 0.0;
    for (double hh : h_) v += hh;
    return v * dx_;
  }

  double maxAbsVelocity() const {
    double m = 0.0;
    for (int i = 0; i < cfg_.N; ++i) {
      if (h_[i] > cfg_.dryTol) m = std::max(m, std::abs(q_[i] / h_[i]));
    }
    return m;
  }

  double maxWaveSpeed() const {
    double m = 0.0;
    for (int i = 0; i < cfg_.N; ++i) {
      const double u = h_[i] > cfg_.dryTol ? q_[i] / h_[i] : 0.0;
      m = std::max(m, std::abs(u) + std::sqrt(cfg_.g * std::max(h_[i], 0.0)));
    }
    return m;
  }

  double dtCfl() const {
    if (cfg_.dtFixed > 0.0) return cfg_.dtFixed;
    double smax = maxWaveSpeed();
    if (!(smax > 1.0e-14)) smax = std::sqrt(cfg_.g * 1.0e-3);
    return cfg_.cfl * dx_ / smax;
  }

  void runTo(double tEnd) {
    int guard = 0;
    while (t_ < tEnd - 1.0e-12 && guard++ < 100000000) {
      double dt = dtCfl();
      if (t_ + dt > tEnd) dt = tEnd - t_;
      if (dt <= 0.0) break;
      step(dt);
      if (observer) observer(*this, t_);
      if (failed_) break;
    }
  }

  void step(double dt) {
    const int n = cfg_.N;
    rhs_(h_, q_, t_, dh_, dq_);
    for (int i = 0; i < n; ++i) {
      h1_[i] = h_[i] + dt * dh_[i];
      q1_[i] = q_[i] + dt * dq_[i];
    }
    rhs_(h1_, q1_, t_ + dt, dh1_, dq1_);
    for (int i = 0; i < n; ++i) {
      h2_[i] = 0.75 * h_[i] + 0.25 * (h1_[i] + dt * dh1_[i]);
      q2_[i] = 0.75 * q_[i] + 0.25 * (q1_[i] + dt * dq1_[i]);
    }
    rhs_(h2_, q2_, t_ + 0.5 * dt, dh2_, dq2_);
    for (int i = 0; i < n; ++i) {
      h_[i] = (1.0 / 3.0) * h_[i] + (2.0 / 3.0) * (h2_[i] + dt * dh2_[i]);
      q_[i] = (1.0 / 3.0) * q_[i] + (2.0 / 3.0) * (q2_[i] + dt * dq2_[i]);
    }
    t_ += dt;
    ++steps_;
    sanitize_();
  }

  void rhs(const std::vector<double>& hh, const std::vector<double>& qq,
           double t, std::vector<double>& dh, std::vector<double>& dq) {
    rhs_(hh, qq, t, dh, dq);
  }

private:
  Solver1DConfig cfg_;
  double dx_ = 1.0, t_ = 0.0, bLeft_ = 0.0, bRight_ = 0.0;
  int N_ = 0;
  std::vector<double> xc_, b_, h_, q_;
  std::vector<double> eh_, ee_, eu_;            // extended (N+2): h, eta, u
  std::vector<double> hL_, hR_, eL_, eR_, uLtr_, uRtr_; // traces (N)
  std::vector<double> Fh_, Fq_, Hm_, Hp_;     // faces (N+1)
  std::vector<double> dh_, dq_, dh1_, dq1_, dh2_, dq2_;
  std::vector<double> h1_, q1_, h2_, q2_;
  long long steps_ = 0, clampCount_ = 0;
  double minHEver_ = 0.0;
  double rawMin_ = 0.0;
  double firstNegT_ = -1.0;
  int firstNegI_ = -1;
  bool failed_ = false;

  void allocWork_() {
    const int n = cfg_.N;
    N_ = n;
    eh_.assign(n + 2, 0); ee_.assign(n + 2, 0); eu_.assign(n + 2, 0);
    hL_.resize(n); hR_.resize(n); eL_.resize(n); eR_.resize(n);
    uLtr_.resize(n); uRtr_.resize(n);
    Fh_.assign(n + 1, 0); Fq_.assign(n + 1, 0);
    Hm_.assign(n + 1, 0); Hp_.assign(n + 1, 0);
    dh_.resize(n); dq_.resize(n); dh1_.resize(n); dq1_.resize(n);
    dh2_.resize(n); dq2_.resize(n);
    h1_.resize(n); q1_.resize(n); h2_.resize(n); q2_.resize(n);
  }

  void recordMin_() {
    for (double hh : h_) minHEver_ = std::min(minHEver_, hh);
  }

  void sanitize_() {
    for (int i = 0; i < N_; ++i) {
      rawMin_ = std::min(rawMin_, h_[i]);
      if (!std::isfinite(h_[i]) || !std::isfinite(q_[i])) {
        failed_ = true;
        h_[i] = 0.0;
        q_[i] = 0.0;
        continue;
      }
      if (h_[i] < 0.0) {
        ++clampCount_;
        if (firstNegT_ < 0.0) { firstNegT_ = t_; firstNegI_ = i; }
        if (h_[i] < -kNegFail) failed_ = true;
        h_[i] = 0.0;
        q_[i] = 0.0;
      } else if (h_[i] <= cfg_.dryTol) {
        // Numerically dry cell: drop momentum (velocity undefined there).
        q_[i] = 0.0;
      }
      minHEver_ = std::min(minHEver_, h_[i]);
    }
  }

  static double velOf(double hh, double qq, double dryTol) {
    return hh > dryTol ? qq / hh : 0.0;
  }

  struct FaceData { double fh, fq, hm, hp; };

  // Hydrostatic reconstruction + Riemann flux for one face given the two
  // edge traces (h, eta=h+b, u).
  FaceData evalFace_(double hLtr, double eLtr, double uLtr,
                     double hRtr, double eRtr, double uRtr) const {
    const double zL = eLtr - hLtr;
    const double zR = eRtr - hRtr;
    const double zs = std::max(zL, zR);
    const double hmL = std::max(0.0, eLtr - zs);
    const double hpR = std::max(0.0, eRtr - zs);
    const FaceFlux ff = riemann3(hmL, uLtr, 0.0, hpR, uRtr, 0.0,
                                 cfg_.g, cfg_.riemann);
    return {ff.mass, ff.normal, hmL, hpR};
  }

  void fillGhosts_(const std::vector<double>& hh,
                   const std::vector<double>& qq) {
    const int n = N_;
    for (int i = 0; i < n; ++i) {
      const int k = i + 1;
      eh_[k] = hh[i];
      ee_[k] = hh[i] + b_[i];
      eu_[k] = velOf(hh[i], qq[i], cfg_.dryTol);
    }
    // Left ghost (extended index 0).
    switch (cfg_.bc.left) {
      case BCType::Open:
        eh_[0] = eh_[1]; ee_[0] = ee_[1]; eu_[0] = eu_[1];
        break;
      case BCType::Reflect:
        eh_[0] = eh_[1]; ee_[0] = ee_[1]; eu_[0] = -eu_[1];
        break;
      case BCType::Inflow:
        eh_[0] = cfg_.bc.hInL;
        ee_[0] = cfg_.bc.hInL + bLeft_;
        eu_[0] = cfg_.bc.uInL;
        break;
      case BCType::Periodic:
        eh_[0] = eh_[n]; ee_[0] = ee_[n]; eu_[0] = eu_[n];
        break;
    }
    // Right ghost (extended index n+1).
    switch (cfg_.bc.right) {
      case BCType::Open:
        eh_[n + 1] = eh_[n]; ee_[n + 1] = ee_[n]; eu_[n + 1] = eu_[n];
        break;
      case BCType::Reflect:
        eh_[n + 1] = eh_[n]; ee_[n + 1] = ee_[n]; eu_[n + 1] = -eu_[n];
        break;
      case BCType::Inflow:
        eh_[n + 1] = cfg_.bc.hInR;
        ee_[n + 1] = cfg_.bc.hInR + bRight_;
        eu_[n + 1] = cfg_.bc.uInR;
        break;
      case BCType::Periodic:
        eh_[n + 1] = eh_[1]; ee_[n + 1] = ee_[1]; eu_[n + 1] = eu_[1];
        break;
    }
  }

  void reconstruct_() {
    const LimiterKind lk = cfg_.limiter;
    for (int i = 0; i < N_; ++i) {
      const int k = i + 1;
      const double sH = limitedIncrement(eh_[k] - eh_[k - 1],
                                         eh_[k + 1] - eh_[k], lk);
      const double sE = limitedIncrement(ee_[k] - ee_[k - 1],
                                         ee_[k + 1] - ee_[k], lk);
      const double sU = limitedIncrement(eu_[k] - eu_[k - 1],
                                         eu_[k + 1] - eu_[k], lk);
      hL_[i] = eh_[k] - 0.5 * sH;
      hR_[i] = eh_[k] + 0.5 * sH;
      eL_[i] = ee_[k] - 0.5 * sE;
      eR_[i] = ee_[k] + 0.5 * sE;
      uLtr_[i] = eu_[k] - 0.5 * sU;
      uRtr_[i] = eu_[k] + 0.5 * sU;
    }
  }

  void rhs_(const std::vector<double>& hh, const std::vector<double>& qq,
            double t, std::vector<double>& dh, std::vector<double>& dq) {
    fillGhosts_(hh, qq);
    reconstruct_();

    const int n = N_;
    // Interior faces j = 1..n-1: face j separates cell j-1 (left) and j.
    for (int j = 1; j < n; ++j) {
      const FaceData fd = evalFace_(hR_[j - 1], eR_[j - 1], uRtr_[j - 1],
                                   hL_[j], eL_[j], uLtr_[j]);
      Fh_[j] = fd.fh; Fq_[j] = fd.fq; Hm_[j] = fd.hm; Hp_[j] = fd.hp;
    }

    // Left boundary face j = 0 (left of cell 0).
    if (cfg_.bc.left == BCType::Periodic) {
      // Seam rebuilt with the right boundary below.
    } else if (cfg_.bc.left == BCType::Reflect) {
      const FaceData fd = evalFace_(hL_[0], eL_[0], -uLtr_[0],
                                    hL_[0], eL_[0], uLtr_[0]);
      Fh_[0] = 0.0; // exact wall: zero normal mass flux
      Fq_[0] = fd.fq; Hm_[0] = fd.hm; Hp_[0] = fd.hp;
    } else if (cfg_.bc.left == BCType::Inflow) {
      const double hb = cfg_.bc.hInL;
      const double eb = hb + bLeft_;
      const FaceData fd = evalFace_(hb, eb, cfg_.bc.uInL,
                                    hL_[0], eL_[0], uLtr_[0]);
      Fh_[0] = fd.fh; Fq_[0] = fd.fq; Hm_[0] = fd.hm; Hp_[0] = fd.hp;
    } else { // Open: zero-gradient edge state on both sides
      const FaceData fd = evalFace_(hL_[0], eL_[0], uLtr_[0],
                                    hL_[0], eL_[0], uLtr_[0]);
      Fh_[0] = fd.fh; Fq_[0] = fd.fq; Hm_[0] = fd.hm; Hp_[0] = fd.hp;
    }

    // Right boundary face j = n (right of cell n-1).
    if (cfg_.bc.right == BCType::Periodic) {
      // Periodic seam: pair right trace of last cell with left trace of first.
      const FaceData seam = evalFace_(hR_[n - 1], eR_[n - 1], uRtr_[n - 1],
                                     hL_[0], eL_[0], uLtr_[0]);
      Fh_[0] = seam.fh; Fq_[0] = seam.fq; Hm_[0] = seam.hm; Hp_[0] = seam.hp;
      Fh_[n] = seam.fh; Fq_[n] = seam.fq; Hm_[n] = seam.hm; Hp_[n] = seam.hp;
    } else if (cfg_.bc.right == BCType::Reflect) {
      const FaceData fd = evalFace_(hR_[n - 1], eR_[n - 1], uRtr_[n - 1],
                                    hR_[n - 1], eR_[n - 1], -uRtr_[n - 1]);
      Fh_[n] = 0.0;
      Fq_[n] = fd.fq; Hm_[n] = fd.hm; Hp_[n] = fd.hp;
    } else if (cfg_.bc.right == BCType::Inflow) {
      const double hb = cfg_.bc.hInR;
      const double eb = hb + bRight_;
      const FaceData fd = evalFace_(hR_[n - 1], eR_[n - 1], uRtr_[n - 1],
                                    hb, eb, cfg_.bc.uInR);
      Fh_[n] = fd.fh; Fq_[n] = fd.fq; Hm_[n] = fd.hm; Hp_[n] = fd.hp;
    } else { // Open
      const FaceData fd = evalFace_(hR_[n - 1], eR_[n - 1], uRtr_[n - 1],
                                    hR_[n - 1], eR_[n - 1], uRtr_[n - 1]);
      Fh_[n] = fd.fh; Fq_[n] = fd.fq; Hm_[n] = fd.hm; Hp_[n] = fd.hp;
    }

    // Cell updates with the Audusse second-order HR source (paper eq. 3.1-3.9).
    for (int i = 0; i < n; ++i) {
      const int jL = i;       // left face of cell i
      const int jR = i + 1;   // right face of cell i
      dh[i] = -(Fh_[jR] - Fh_[jL]) / dx_;

      const double hr = hR_[i], hl = hL_[i];
      const double zr = eR_[i] - hr;
      const double zl = eL_[i] - hl;
      // S_i = S_{i+1/2}^- + S_{i-1/2}^+ (interface HR corrections).
      const double S = 0.5 * cfg_.g *
          (Hm_[jR] * Hm_[jR] - hr * hr + hl * hl - Hp_[jL] * Hp_[jL]);
      // S_ci: centered second-order topography source.
      const double Sci = cfg_.g * 0.5 * (hl + hr) * (zl - zr);

      dq[i] = (-(Fq_[jR] - Fq_[jL]) + S + Sci) / dx_;

      if (extraSource) {
        const double u = velOf(hh[i], qq[i], cfg_.dryTol);
        const auto src = extraSource(xc_[i], t, hh[i], u);
        dh[i] += src[0];
        dq[i] += src[1];
      }
    }
  }
};

} // namespace swe

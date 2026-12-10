#pragma once
// 2D shallow-water solver on a uniform structured Cartesian grid:
//   dU/dt + dF/dx + dG/dy = S,
//   U = (h, hu, hv),
//   F = (hu, hu^2 + 1/2 g h^2, huv),
//   G = (hv, huv, hv^2 + 1/2 g h^2),
//   S = (0, -g h b_x, -g h b_y).
//
// Same well-balanced second-order hydrostatic-reconstruction / MUSCL /
// SSP-RK3 machinery as Solver1D, applied dimension by dimension. Each
// direction reconstructs (h, eta=h+b, u, v) with the limiter and applies the
// HR source to its normal momentum; the tangential velocity is advected by
// the 3-component Riemann flux. Reconstructing primitive velocities avoids
// inconsistent q/h traces at wet/dry fronts. Supports independent open /
// reflect / inflow / periodic configuration on all four sides.
#include "analytic.hpp"
#include "common.hpp"

#include <array>
#include <cmath>
#include <functional>
#include <limits>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace swe {

struct BC2D {
  BCType left = BCType::Open;    // x = x0,  normal +x
  BCType right = BCType::Open;   // x = x0+Lx
  BCType bottom = BCType::Open;  // y = y0,  normal +y
  BCType top = BCType::Open;     // y = y0+Ly
  // Inflow prescribed depth and velocity components (u along x, v along y).
  // On x-sides u is the normal speed; on y-sides v is the normal speed.
  double hInL = 1.0, uInL = 0.0, vInL = 0.0;
  double hInR = 1.0, uInR = 0.0, vInR = 0.0;
  double hInB = 1.0, uInB = 0.0, vInB = 0.0;
  double hInT = 1.0, uInT = 0.0, vInT = 0.0;
};

struct Solver2DConfig {
  double x0 = 0.0, y0 = 0.0;
  double Lx = 20.0, Ly = 20.0;
  int Nx = 100, Ny = 100;
  double g = kGravity;
  double cfl = 0.45;
  double dtFixed = -1.0;
  LimiterKind limiter = LimiterKind::Minmod;
  RiemannKind riemann = RiemannKind::HLL; // HLL is the positivity-safe default
  BC2D bc;
  std::function<double(double, double)> topo; // b(x,y)
  double dryTol = kDryTol;
};

class Solver2D {
public:
  explicit Solver2D(Solver2DConfig cfg) : cfg_(std::move(cfg)) {
    if (cfg_.Nx < 3 || cfg_.Ny < 3)
      throw std::invalid_argument("Solver2D: Nx,Ny must be >= 3");
    dx_ = cfg_.Lx / cfg_.Nx;
    dy_ = cfg_.Ly / cfg_.Ny;
    nx_ = cfg_.Nx; ny_ = cfg_.Ny;
    xc_.resize(nx_); yc_.resize(ny_);
    for (int i = 0; i < nx_; ++i) xc_[i] = cfg_.x0 + (i + 0.5) * dx_;
    for (int j = 0; j < ny_; ++j) yc_[j] = cfg_.y0 + (j + 0.5) * dy_;
    const int n = nx_ * ny_;
    b_.resize(n); h_.assign(n, 0.0); qx_.assign(n, 0.0); qy_.assign(n, 0.0);
    for (int j = 0; j < ny_; ++j)
      for (int i = 0; i < nx_; ++i)
        b_[id_(i, j)] = cfg_.topo ? cfg_.topo(xc_[i], yc_[j]) : 0.0;
    bL_.resize(ny_); bR_.resize(ny_);
    bB_.resize(nx_); bT_.resize(nx_);
    for (int j = 0; j < ny_; ++j) {
      bL_[j] = cfg_.topo ? cfg_.topo(cfg_.x0, yc_[j]) : 0.0;
      bR_[j] = cfg_.topo ? cfg_.topo(cfg_.x0 + cfg_.Lx, yc_[j]) : 0.0;
    }
    for (int i = 0; i < nx_; ++i) {
      bB_[i] = cfg_.topo ? cfg_.topo(xc_[i], cfg_.y0) : 0.0;
      bT_[i] = cfg_.topo ? cfg_.topo(xc_[i], cfg_.y0 + cfg_.Ly) : 0.0;
    }
    allocWork_();
  }

  const Solver2DConfig& config() const { return cfg_; }
  double dx() const { return dx_; }
  double dy() const { return dy_; }
  int nx() const { return nx_; }
  int ny() const { return ny_; }
  const std::vector<double>& x() const { return xc_; }
  const std::vector<double>& y() const { return yc_; }
  const std::vector<double>& bed() const { return b_; }
  const std::vector<double>& h() const { return h_; }
  const std::vector<double>& qx() const { return qx_; }
  const std::vector<double>& qy() const { return qy_; }
  std::vector<double>& hMutable() { return h_; }
  std::vector<double>& qxMutable() { return qx_; }
  std::vector<double>& qyMutable() { return qy_; }
  int id(int i, int j) const { return id_(i, j); }
  double time() const { return t_; }
  long long steps() const { return steps_; }
  long long clampCount() const { return clampCount_; }
  double rawMinDepth() const { return rawMin_; }
  bool failed() const { return failed_; }

  std::function<std::array<double, 3>(double x, double y, double t,
                                     double h, double u, double v)>
      extraSource;
  std::function<void(const Solver2D&, double t)> observer;

  void initializeFromFunctions(
      const std::function<double(double, double)>& hFun,
      const std::function<double(double, double)>& uFun,
      const std::function<double(double, double)>& vFun) {
    for (int j = 0; j < ny_; ++j)
      for (int i = 0; i < nx_; ++i) {
        const int c = id_(i, j);
        h_[c] = std::max(0.0, hFun(xc_[i], yc_[j]));
        const double u = uFun ? uFun(xc_[i], yc_[j]) : 0.0;
        const double v = vFun ? vFun(xc_[i], yc_[j]) : 0.0;
        qx_[c] = h_[c] * u;
        qy_[c] = h_[c] * v;
      }
    t_ = 0.0;
    steps_ = 0;
    clampCount_ = 0;
    failed_ = false;
    rawMin_ = std::numeric_limits<double>::infinity();
  }

  double volume() const {
    double v = 0.0;
    for (double hh : h_) v += hh;
    return v * dx_ * dy_;
  }

  double maxAbsVelocity() const {
    double m = 0.0;
    for (int c = 0; c < nx_ * ny_; ++c) {
      if (h_[c] > cfg_.dryTol) {
        m = std::max(m, std::abs(qx_[c] / h_[c]));
        m = std::max(m, std::abs(qy_[c] / h_[c]));
      }
    }
    return m;
  }

  double dtCfl() const {
    if (cfg_.dtFixed > 0.0) return cfg_.dtFixed;
    double rate = 1.0e-14;
    for (int c = 0; c < nx_ * ny_; ++c) {
      const double hh = std::max(h_[c], 0.0);
      const double cx = std::sqrt(cfg_.g * hh);
      const double u = h_[c] > cfg_.dryTol ? qx_[c] / h_[c] : 0.0;
      const double v = h_[c] > cfg_.dryTol ? qy_[c] / h_[c] : 0.0;
      rate = std::max(rate, (std::abs(u) + cx) / dx_ + (std::abs(v) + cx) / dy_);
    }
    return cfg_.cfl / rate;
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
    const int n = nx_ * ny_;
    rhs_(h_, qx_, qy_, t_, dh_, dqx_, dqy_);
    for (int c = 0; c < n; ++c) {
      h1_[c] = h_[c] + dt * dh_[c];
      qx1_[c] = qx_[c] + dt * dqx_[c];
      qy1_[c] = qy_[c] + dt * dqy_[c];
    }
    rhs_(h1_, qx1_, qy1_, t_ + dt, dh1_, dqx1_, dqy1_);
    for (int c = 0; c < n; ++c) {
      h2_[c] = 0.75 * h_[c] + 0.25 * (h1_[c] + dt * dh1_[c]);
      qx2_[c] = 0.75 * qx_[c] + 0.25 * (qx1_[c] + dt * dqx1_[c]);
      qy2_[c] = 0.75 * qy_[c] + 0.25 * (qy1_[c] + dt * dqy1_[c]);
    }
    rhs_(h2_, qx2_, qy2_, t_ + 0.5 * dt, dh2_, dqx2_, dqy2_);
    for (int c = 0; c < n; ++c) {
      h_[c] = (1.0 / 3.0) * h_[c] + (2.0 / 3.0) * (h2_[c] + dt * dh2_[c]);
      qx_[c] = (1.0 / 3.0) * qx_[c] + (2.0 / 3.0) * (qx2_[c] + dt * dqx2_[c]);
      qy_[c] = (1.0 / 3.0) * qy_[c] + (2.0 / 3.0) * (qy2_[c] + dt * dqy2_[c]);
    }
    t_ += dt;
    ++steps_;
    sanitize_();
  }

  void rhs(const std::vector<double>& hh, const std::vector<double>& qx,
           const std::vector<double>& qy, double t,
           std::vector<double>& dh, std::vector<double>& dqx,
           std::vector<double>& dqy) {
    rhs_(hh, qx, qy, t, dh, dqx, dqy);
  }

private:
  Solver2DConfig cfg_;
  double dx_ = 1, dy_ = 1, t_ = 0;
  int nx_ = 0, ny_ = 0;
  std::vector<double> xc_, yc_, b_;
  std::vector<double> bL_, bR_, bB_, bT_;
  std::vector<double> h_, qx_, qy_;

  int ex_ = 0, ey_ = 0;
  // Extended ghost-ring arrays: h, eta=h+b, u, v.
  std::vector<double> eh_, ee_, eu_, ev_;
  // X-direction traces (per cell): west/east edges.
  std::vector<double> hXL_, hXR_, eXL_, eXR_, uXL_, uXR_, vXL_, vXR_;
  // Y-direction traces (per cell): south/bottom and north/top edges.
  std::vector<double> hYB_, hYT_, eYB_, eYT_, vYB_, vYT_, uYB_, uYT_;
  // X faces: (Nx+1)*Ny ; Y faces: Nx*(Ny+1).
  std::vector<double> Fxh_, Fxqx_, Fxqy_, Hxm_, Hxp_;
  std::vector<double> Fyh_, Fyqx_, Fyqy_, Hym_, Hyp_;
  std::vector<double> dh_, dqx_, dqy_;
  std::vector<double> dh1_, dqx1_, dqy1_;
  std::vector<double> dh2_, dqx2_, dqy2_;
  std::vector<double> h1_, qx1_, qy1_, h2_, qx2_, qy2_;
  long long steps_ = 0, clampCount_ = 0;
  double rawMin_ = 0.0;
  bool failed_ = false;

  inline int id_(int i, int j) const { return j * nx_ + i; }
  inline int eid_(int ie, int je) const { return je * ex_ + ie; }
  inline int xid_(int fx, int j) const { return j * (nx_ + 1) + fx; }
  inline int yid_(int i, int fy) const { return fy * nx_ + i; }

  static double velOf(double hh, double qq, double tol) {
    return hh > tol ? qq / hh : 0.0;
  }

  void allocWork_() {
    ex_ = nx_ + 2;
    ey_ = ny_ + 2;
    const int eN = ex_ * ey_;
    eh_.assign(eN, 0); ee_.assign(eN, 0); eu_.assign(eN, 0); ev_.assign(eN, 0);
    const int n = nx_ * ny_;
    hXL_.resize(n); hXR_.resize(n); eXL_.resize(n); eXR_.resize(n);
    uXL_.resize(n); uXR_.resize(n); vXL_.resize(n); vXR_.resize(n);
    hYB_.resize(n); hYT_.resize(n); eYB_.resize(n); eYT_.resize(n);
    vYB_.resize(n); vYT_.resize(n); uYB_.resize(n); uYT_.resize(n);
    Fxh_.assign((nx_ + 1) * ny_, 0); Fxqx_.assign((nx_ + 1) * ny_, 0);
    Fxqy_.assign((nx_ + 1) * ny_, 0); Hxm_.assign((nx_ + 1) * ny_, 0);
    Hxp_.assign((nx_ + 1) * ny_, 0);
    Fyh_.assign(nx_ * (ny_ + 1), 0); Fyqx_.assign(nx_ * (ny_ + 1), 0);
    Fyqy_.assign(nx_ * (ny_ + 1), 0); Hym_.assign(nx_ * (ny_ + 1), 0);
    Hyp_.assign(nx_ * (ny_ + 1), 0);
    dh_.resize(n); dqx_.resize(n); dqy_.resize(n);
    dh1_.resize(n); dqx1_.resize(n); dqy1_.resize(n);
    dh2_.resize(n); dqx2_.resize(n); dqy2_.resize(n);
    h1_.resize(n); qx1_.resize(n); qy1_.resize(n);
    h2_.resize(n); qx2_.resize(n); qy2_.resize(n);
  }

  void sanitize_() {
    for (int c = 0; c < nx_ * ny_; ++c) {
      rawMin_ = std::min(rawMin_, h_[c]);
      if (!std::isfinite(h_[c]) || !std::isfinite(qx_[c]) ||
          !std::isfinite(qy_[c])) {
        failed_ = true;
        h_[c] = qx_[c] = qy_[c] = 0.0;
        continue;
      }
      if (h_[c] < 0.0) {
        ++clampCount_;
        if (h_[c] < -kNegFail) failed_ = true;
        h_[c] = 0.0; qx_[c] = 0.0; qy_[c] = 0.0;
      } else if (h_[c] <= cfg_.dryTol) {
        qx_[c] = 0.0;
        qy_[c] = 0.0;
      }
    }
  }

  struct FaceData3 { double fh, fn, ft, hm, hp; };

  // HR + Riemann face. Velocities are already reconstructed edge values;
  // qn = normal velocity, qt = tangential velocity.
  FaceData3 evalFace_(double hLtr, double eLtr, double uNL, double uTL,
                      double hRtr, double eRtr, double uNR, double uTR) const {
    const double zL = eLtr - hLtr;
    const double zR = eRtr - hRtr;
    const double zs = std::max(zL, zR);
    const double hmL = std::max(0.0, eLtr - zs);
    const double hpR = std::max(0.0, eRtr - zs);
    const FaceFlux ff = riemann3(hmL, uNL, uTL, hpR, uNR, uTR,
                                cfg_.g, cfg_.riemann);
    return {ff.mass, ff.normal, ff.tangent, hmL, hpR};
  }

  void setExt_(int ie, int je, double hh, double ee, double u, double v) {
    const int k = eid_(ie, je);
    eh_[k] = hh; ee_[k] = ee; eu_[k] = u; ev_[k] = v;
  }

  void fillGhosts_(const std::vector<double>& hh,
                   const std::vector<double>& qqx,
                   const std::vector<double>& qqy) {
    for (int j = 0; j < ny_; ++j)
      for (int i = 0; i < nx_; ++i) {
        const int c = id_(i, j), k = eid_(i + 1, j + 1);
        eh_[k] = hh[c];
        ee_[k] = hh[c] + b_[c];
        eu_[k] = velOf(hh[c], qqx[c], cfg_.dryTol);
        ev_[k] = velOf(hh[c], qqy[c], cfg_.dryTol);
      }
    // Left / right ghost columns (ext i = 0 and nx+1), ext j = 1..ny.
    for (int j = 0; j < ny_; ++j) {
      const int p = id_(0, j), pr = id_(nx_ - 1, j);
      switch (cfg_.bc.left) {
        case BCType::Open:
          setExt_(0, j + 1, eh_[eid_(1, j + 1)], ee_[eid_(1, j + 1)],
                  eu_[eid_(1, j + 1)], ev_[eid_(1, j + 1)]); break;
        case BCType::Reflect:
          setExt_(0, j + 1, hh[p], hh[p] + b_[p], -eu_[eid_(1, j + 1)],
                  ev_[eid_(1, j + 1)]); break;
        case BCType::Inflow: {
          const double hb = cfg_.bc.hInL;
          setExt_(0, j + 1, hb, hb + bL_[j], cfg_.bc.uInL, cfg_.bc.vInL);
          break;
        }
        case BCType::Periodic:
          setExt_(0, j + 1, hh[pr], hh[pr] + b_[pr],
                  velOf(hh[pr], qqx[pr], cfg_.dryTol),
                  velOf(hh[pr], qqy[pr], cfg_.dryTol));
          break;
      }
      switch (cfg_.bc.right) {
        case BCType::Open:
          setExt_(nx_ + 1, j + 1, eh_[eid_(nx_, j + 1)],
                  ee_[eid_(nx_, j + 1)], eu_[eid_(nx_, j + 1)],
                  ev_[eid_(nx_, j + 1)]); break;
        case BCType::Reflect:
          setExt_(nx_ + 1, j + 1, hh[pr], hh[pr] + b_[pr],
                  -eu_[eid_(nx_, j + 1)], ev_[eid_(nx_, j + 1)]);
          break;
        case BCType::Inflow: {
          const double hb = cfg_.bc.hInR;
          setExt_(nx_ + 1, j + 1, hb, hb + bR_[j], cfg_.bc.uInR,
                  cfg_.bc.vInR); break;
        }
        case BCType::Periodic:
          setExt_(nx_ + 1, j + 1, hh[p], hh[p] + b_[p],
                  velOf(hh[p], qqx[p], cfg_.dryTol),
                  velOf(hh[p], qqy[p], cfg_.dryTol));
          break;
      }
    }
    // Bottom / top ghost rows (ext j = 0 and ny+1), ext i = 1..nx.
    for (int i = 0; i < nx_; ++i) {
      const int pb = id_(i, 0), pt = id_(i, ny_ - 1);
      switch (cfg_.bc.bottom) {
        case BCType::Open:
          setExt_(i + 1, 0, eh_[eid_(i + 1, 1)], ee_[eid_(i + 1, 1)],
                  eu_[eid_(i + 1, 1)], ev_[eid_(i + 1, 1)]); break;
        case BCType::Reflect:
          setExt_(i + 1, 0, hh[pb], hh[pb] + b_[pb],
                  eu_[eid_(i + 1, 1)], -ev_[eid_(i + 1, 1)]);
          break;
        case BCType::Inflow: {
          const double hb = cfg_.bc.hInB;
          setExt_(i + 1, 0, hb, hb + bB_[i], cfg_.bc.uInB, cfg_.bc.vInB);
          break;
        }
        case BCType::Periodic:
          setExt_(i + 1, 0, hh[pt], hh[pt] + b_[pt],
                  velOf(hh[pt], qqx[pt], cfg_.dryTol),
                  velOf(hh[pt], qqy[pt], cfg_.dryTol));
          break;
      }
      switch (cfg_.bc.top) {
        case BCType::Open:
          setExt_(i + 1, ny_ + 1, eh_[eid_(i + 1, ny_)],
                  ee_[eid_(i + 1, ny_)], eu_[eid_(i + 1, ny_)],
                  ev_[eid_(i + 1, ny_)]); break;
        case BCType::Reflect:
          setExt_(i + 1, ny_ + 1, hh[pt], hh[pt] + b_[pt],
                  eu_[eid_(i + 1, ny_)], -ev_[eid_(i + 1, ny_)]);
          break;
        case BCType::Inflow: {
          const double hb = cfg_.bc.hInT;
          setExt_(i + 1, ny_ + 1, hb, hb + bT_[i], cfg_.bc.uInT,
                  cfg_.bc.vInT); break;
        }
        case BCType::Periodic:
          setExt_(i + 1, ny_ + 1, hh[pb], hh[pb] + b_[pb],
                  velOf(hh[pb], qqx[pb], cfg_.dryTol),
                  velOf(hh[pb], qqy[pb], cfg_.dryTol));
          break;
      }
    }
  }

  void reconstruct_() {
    const LimiterKind lk = cfg_.limiter;
    for (int j = 0; j < ny_; ++j) {
      for (int i = 0; i < nx_; ++i) {
        const int c = id_(i, j);
        const int ci = i + 1, cj = j + 1;
        // X traces.
        {
          const int k = eid_(ci, cj);
          const double sH = limitedIncrement(eh_[k] - eh_[eid_(ci - 1, cj)],
                                             eh_[eid_(ci + 1, cj)] - eh_[k], lk);
          const double sE = limitedIncrement(ee_[k] - ee_[eid_(ci - 1, cj)],
                                            ee_[eid_(ci + 1, cj)] - ee_[k], lk);
          const double sU = limitedIncrement(eu_[k] - eu_[eid_(ci - 1, cj)],
                                             eu_[eid_(ci + 1, cj)] - eu_[k], lk);
          const double sV = limitedIncrement(ev_[k] - ev_[eid_(ci - 1, cj)],
                                             ev_[eid_(ci + 1, cj)] - ev_[k], lk);
          hXL_[c] = eh_[k] - 0.5 * sH; hXR_[c] = eh_[k] + 0.5 * sH;
          eXL_[c] = ee_[k] - 0.5 * sE; eXR_[c] = ee_[k] + 0.5 * sE;
          uXL_[c] = eu_[k] - 0.5 * sU; uXR_[c] = eu_[k] + 0.5 * sU;
          vXL_[c] = ev_[k] - 0.5 * sV; vXR_[c] = ev_[k] + 0.5 * sV;
        }
        // Y traces.
        {
          const int k = eid_(ci, cj);
          const double sH = limitedIncrement(eh_[k] - eh_[eid_(ci, cj - 1)],
                                             eh_[eid_(ci, cj + 1)] - eh_[k], lk);
          const double sE = limitedIncrement(ee_[k] - ee_[eid_(ci, cj - 1)],
                                            ee_[eid_(ci, cj + 1)] - ee_[k], lk);
          const double sV = limitedIncrement(ev_[k] - ev_[eid_(ci, cj - 1)],
                                             ev_[eid_(ci, cj + 1)] - ev_[k], lk);
          const double sU = limitedIncrement(eu_[k] - eu_[eid_(ci, cj - 1)],
                                            eu_[eid_(ci, cj + 1)] - eu_[k], lk);
          hYB_[c] = eh_[k] - 0.5 * sH; hYT_[c] = eh_[k] + 0.5 * sH;
          eYB_[c] = ee_[k] - 0.5 * sE; eYT_[c] = ee_[k] + 0.5 * sE;
          vYB_[c] = ev_[k] - 0.5 * sV; vYT_[c] = ev_[k] + 0.5 * sV;
          uYB_[c] = eu_[k] - 0.5 * sU; uYT_[c] = eu_[k] + 0.5 * sU;
        }
      }
    }
  }

  void storeX_(int fx, int j, const FaceData3& fd) {
    const int k = xid_(fx, j);
    Fxh_[k] = fd.fh; Fxqx_[k] = fd.fn; Fxqy_[k] = fd.ft;
    Hxm_[k] = fd.hm; Hxp_[k] = fd.hp;
  }
  void storeY_(int i, int fy, const FaceData3& fd) {
    const int k = yid_(i, fy);
    // Y-sweep Riemann vector: (mass, NORMAL=qy flux, TANGENT=qx flux).
    Fyh_[k] = fd.fh; Fyqy_[k] = fd.fn; Fyqx_[k] = fd.ft;
    Hym_[k] = fd.hm; Hyp_[k] = fd.hp;
  }

  void computeXFaces_() {
    for (int j = 0; j < ny_; ++j) {
      for (int fx = 1; fx < nx_; ++fx) {
        const int cL = id_(fx - 1, j), cR = id_(fx, j);
        FaceData3 fd = evalFace_(hXR_[cL], eXR_[cL], uXR_[cL], vXR_[cL],
                                 hXL_[cR], eXL_[cR], uXL_[cR], vXL_[cR]);
        storeX_(fx, j, fd);
      }
      // Left boundary fx = 0.
      if (cfg_.bc.left == BCType::Periodic) {
        // seam handled with the right boundary
      } else if (cfg_.bc.left == BCType::Reflect) {
        const int c = id_(0, j);
        FaceData3 fd = evalFace_(hXL_[c], eXL_[c], -uXL_[c], vXL_[c],
                                 hXL_[c], eXL_[c], uXL_[c], vXL_[c]);
        fd.fh = 0.0;
        storeX_(0, j, fd);
      } else if (cfg_.bc.left == BCType::Inflow) {
        const double hb = cfg_.bc.hInL;
        FaceData3 fd = evalFace_(hb, hb + bL_[j], cfg_.bc.uInL, cfg_.bc.vInL,
                                 hXL_[id_(0, j)], eXL_[id_(0, j)],
                                 uXL_[id_(0, j)], vXL_[id_(0, j)]);
        storeX_(0, j, fd);
      } else {
        const int c = id_(0, j);
        FaceData3 fd = evalFace_(hXL_[c], eXL_[c], uXL_[c], vXL_[c],
                                 hXL_[c], eXL_[c], uXL_[c], vXL_[c]);
        storeX_(0, j, fd);
      }
      // Right boundary fx = Nx.
      if (cfg_.bc.right == BCType::Periodic || cfg_.bc.left == BCType::Periodic) {
        const int cL = id_(nx_ - 1, j), cR = id_(0, j);
        FaceData3 seam = evalFace_(hXR_[cL], eXR_[cL], uXR_[cL], vXR_[cL],
                                   hXL_[cR], eXL_[cR], uXL_[cR], vXL_[cR]);
        storeX_(0, j, seam);
        storeX_(nx_, j, seam);
      } else if (cfg_.bc.right == BCType::Reflect) {
        const int c = id_(nx_ - 1, j);
        FaceData3 fd = evalFace_(hXR_[c], eXR_[c], uXR_[c], vXR_[c],
                                 hXR_[c], eXR_[c], -uXR_[c], vXR_[c]);
        fd.fh = 0.0;
        storeX_(nx_, j, fd);
      } else if (cfg_.bc.right == BCType::Inflow) {
        const double hb = cfg_.bc.hInR;
        const int c = id_(nx_ - 1, j);
        FaceData3 fd = evalFace_(hXR_[c], eXR_[c], uXR_[c], vXR_[c],
                                 hb, hb + bR_[j], cfg_.bc.uInR, cfg_.bc.vInR);
        storeX_(nx_, j, fd);
      } else {
        const int c = id_(nx_ - 1, j);
        FaceData3 fd = evalFace_(hXR_[c], eXR_[c], uXR_[c], vXR_[c],
                                 hXR_[c], eXR_[c], uXR_[c], vXR_[c]);
        storeX_(nx_, j, fd);
      }
    }
  }

  void computeYFaces_() {
    for (int i = 0; i < nx_; ++i) {
      for (int fy = 1; fy < ny_; ++fy) {
        const int cL = id_(i, fy - 1), cR = id_(i, fy);
        // Normal is v (y), tangential is u (x).
        FaceData3 fd = evalFace_(hYT_[cL], eYT_[cL], vYT_[cL], uYT_[cL],
                                 hYB_[cR], eYB_[cR], vYB_[cR], uYB_[cR]);
        storeY_(i, fy, fd);
      }
      // Bottom boundary fy = 0 (cell (i,0) is the right/upper state).
      if (cfg_.bc.bottom == BCType::Periodic) {
        // seam handled with top
      } else if (cfg_.bc.bottom == BCType::Reflect) {
        const int c = id_(i, 0);
        FaceData3 fd = evalFace_(hYB_[c], eYB_[c], -vYB_[c], uYB_[c],
                                 hYB_[c], eYB_[c], vYB_[c], uYB_[c]);
        fd.fh = 0.0;
        storeY_(i, 0, fd);
      } else if (cfg_.bc.bottom == BCType::Inflow) {
        const double hb = cfg_.bc.hInB;
        FaceData3 fd = evalFace_(hb, hb + bB_[i], cfg_.bc.vInB, cfg_.bc.uInB,
                                 hYB_[id_(i, 0)], eYB_[id_(i, 0)],
                                 vYB_[id_(i, 0)], uYB_[id_(i, 0)]);
        storeY_(i, 0, fd);
      } else {
        const int c = id_(i, 0);
        FaceData3 fd = evalFace_(hYB_[c], eYB_[c], vYB_[c], uYB_[c],
                                 hYB_[c], eYB_[c], vYB_[c], uYB_[c]);
        storeY_(i, 0, fd);
      }
      // Top boundary fy = Ny (cell (i,Ny-1) is the left/lower state).
      if (cfg_.bc.top == BCType::Periodic || cfg_.bc.bottom == BCType::Periodic) {
        const int cL = id_(i, ny_ - 1), cR = id_(i, 0);
        FaceData3 seam = evalFace_(hYT_[cL], eYT_[cL], vYT_[cL], uYT_[cL],
                                   hYB_[cR], eYB_[cR], vYB_[cR], uYB_[cR]);
        storeY_(i, 0, seam);
        storeY_(i, ny_, seam);
      } else if (cfg_.bc.top == BCType::Reflect) {
        const int c = id_(i, ny_ - 1);
        FaceData3 fd = evalFace_(hYT_[c], eYT_[c], vYT_[c], uYT_[c],
                                 hYT_[c], eYT_[c], -vYT_[c], uYT_[c]);
        fd.fh = 0.0;
        storeY_(i, ny_, fd);
      } else if (cfg_.bc.top == BCType::Inflow) {
        const double hb = cfg_.bc.hInT;
        const int c = id_(i, ny_ - 1);
        FaceData3 fd = evalFace_(hYT_[c], eYT_[c], vYT_[c], uYT_[c],
                                 hb, hb + bT_[i], cfg_.bc.vInT, cfg_.bc.uInT);
        storeY_(i, ny_, fd);
      } else {
        const int c = id_(i, ny_ - 1);
        FaceData3 fd = evalFace_(hYT_[c], eYT_[c], vYT_[c], uYT_[c],
                                 hYT_[c], eYT_[c], vYT_[c], uYT_[c]);
        storeY_(i, ny_, fd);
      }
    }
  }

  void rhs_(const std::vector<double>& hh, const std::vector<double>& qqx,
            const std::vector<double>& qqy, double t,
            std::vector<double>& dh, std::vector<double>& dqx,
            std::vector<double>& dqy) {
    fillGhosts_(hh, qqx, qqy);
    reconstruct_();
    computeXFaces_();
    computeYFaces_();

    const double g = cfg_.g;
    for (int j = 0; j < ny_; ++j) {
      for (int i = 0; i < nx_; ++i) {
        const int c = id_(i, j);
        const int xW = xid_(i, j), xE = xid_(i + 1, j);
        const int yS = yid_(i, j), yN = yid_(i, j + 1);

        dh[c] = -(Fxh_[xE] - Fxh_[xW]) / dx_
                -(Fyh_[yN] - Fyh_[yS]) / dy_;

        // --- x momentum (normal in x): x flux + x HR source ---
        const double hrx = hXR_[c], hlx = hXL_[c];
        const double zrx = eXR_[c] - hrx, zlx = eXL_[c] - hlx;
        const double Sx = 0.5 * g *
            (Hxm_[xE] * Hxm_[xE] - hrx * hrx +
             hlx * hlx - Hxp_[xW] * Hxp_[xW]);
        const double Scix = g * 0.5 * (hlx + hrx) * (zlx - zrx);
        dqx[c] = -(Fxqx_[xE] - Fxqx_[xW]) / dx_
                 -(Fyqx_[yN] - Fyqx_[yS]) / dy_
                 + (Sx + Scix) / dx_;

        // --- y momentum (normal in y): y flux + y HR source ---
        const double hty = hYT_[c], hby = hYB_[c];
        const double zty = eYT_[c] - hty, zby = eYB_[c] - hby;
        const double Sy = 0.5 * g *
            (Hym_[yN] * Hym_[yN] - hty * hty +
             hby * hby - Hyp_[yS] * Hyp_[yS]);
        const double Sciy = g * 0.5 * (hby + hty) * (zby - zty);
        dqy[c] = -(Fyqy_[yN] - Fyqy_[yS]) / dy_
                 -(Fxqy_[xE] - Fxqy_[xW]) / dx_
                 + (Sy + Sciy) / dy_;

        if (extraSource) {
          const double u = velOf(hh[c], qqx[c], cfg_.dryTol);
          const double v = velOf(hh[c], qqy[c], cfg_.dryTol);
          const auto src = extraSource(xc_[i], yc_[j], t, hh[c], u, v);
          dh[c] += src[0];
          dqx[c] += src[1];
          dqy[c] += src[2];
        }
      }
    }
  }
};

} // namespace swe

#include "ew/mesh.h"

#include <algorithm>
#include <cmath>

#include "ew/common.h"

namespace ew {

Mesh::Mesh(const MeshConfig& cfg, const AbsorbSpec& absorb)
    : cfg_(cfg), absorb_(absorb), gll_(cfg.degree) {
  require(cfg_.nx >= 1 && cfg_.nz >= 1, "mesh needs at least one element in each direction");
  require(cfg_.x1 > cfg_.x0 && cfg_.z1 > cfg_.z0, "domain must have positive extent");
  require(!(cfg_.periodic_x && absorb_.enabled && (absorb_.left || absorb_.right)),
          "periodic x cannot be combined with left/right absorbing layers");
  require(!(cfg_.periodic_z && absorb_.enabled && (absorb_.top || absorb_.bottom)),
          "periodic z cannot be combined with top/bottom absorbing layers");
  require(!(cfg_.periodic_z && absorb_.enabled && (absorb_.top || absorb_.bottom)),
          "periodic z cannot be combined with top/bottom absorbing layers");
  nloc_ = nodesPerDir() * nodesPerDir();

  const int np = nodesPerDir();
  double spa = (cfg_.x1 - cfg_.x0) / cfg_.nx;
  double spz = (cfg_.z1 - cfg_.z0) / cfg_.nz;
  std::vector<std::pair<double, double>> segx, segz;

  int el_l = 0, el_r = 0, el_t = 0, el_b = 0;
  if (absorb_.enabled) {
    if (absorb_.left) el_l = std::max(1, static_cast<int>(std::lround(absorb_.width_x / spa)));
    if (absorb_.right) el_r = std::max(1, static_cast<int>(std::lround(absorb_.width_x / spa)));
    if (absorb_.top) el_t = std::max(1, static_cast<int>(std::lround(absorb_.width_z / spz)));
    if (absorb_.bottom) el_b = std::max(1, static_cast<int>(std::lround(absorb_.width_z / spz)));
  }

  if (el_l) {
    double w = absorb_.width_x / el_l;
    for (int k = el_l; k > 0; --k) segx.push_back({cfg_.x0 - k * w, cfg_.x0 - (k - 1) * w});
  }
  for (int k = 0; k < cfg_.nx; ++k) segx.push_back({cfg_.x0 + k * spa, cfg_.x0 + (k + 1) * spa});
  if (el_r) {
    double w = absorb_.width_x / el_r;
    for (int k = 0; k < el_r; ++k) segx.push_back({cfg_.x1 + k * w, cfg_.x1 + (k + 1) * w});
  }
  if (el_t) {
    double w = absorb_.width_z / el_t;
    for (int k = el_t; k > 0; --k) segz.push_back({cfg_.z0 - k * w, cfg_.z0 - (k - 1) * w});
  }
  for (int k = 0; k < cfg_.nz; ++k) segz.push_back({cfg_.z0 + k * spz, cfg_.z0 + (k + 1) * spz});
  if (el_b) {
    double w = absorb_.width_z / el_b;
    for (int k = 0; k < el_b; ++k) segz.push_back({cfg_.z1 + k * w, cfg_.z1 + (k + 1) * w});
  }

  xlo_ = segx.front().first;
  xhi_ = segx.back().second;
  zlo_ = segz.front().first;
  zhi_ = segz.back().second;
  ne_x_ = static_cast<int>(segx.size());
  ne_z_ = static_cast<int>(segz.size());

  // Each element owns `degree` new nodes plus the shared starting node: with
  // ne_x elements and (degree+1) nodes each, the distinct node count is
  // ne_x*degree + 1.
  int nnx_full = ne_x_ * cfg_.degree + 1;
  int nnz_full = ne_z_ * cfg_.degree + 1;
  // With periodicity the last node line of the last element coincides with the
  // first one, so it is omitted and connectivity wraps to index 0.  A periodic
  // axis therefore has ne_x*degree distinct nodes.
  nnx_ = cfg_.periodic_x ? ne_x_ * cfg_.degree : nnx_full;
  nnz_ = cfg_.periodic_z ? ne_z_ * cfg_.degree : nnz_full;
  require(nnx_ >= 1 && nnz_ >= 1, "periodic mesh has too few nodes");

  std::vector<double> xfull(nnx_full), zfull(nnz_full);
  for (int e = 0; e < ne_x_; ++e) {
    int base = e * cfg_.degree;
    double a = segx[e].first, b = segx[e].second;
    for (int i = 0; i < np; ++i) xfull[base + i] = a + 0.5 * (gll_.x[i] + 1.0) * (b - a);
  }
  for (int e = 0; e < ne_z_; ++e) {
    int base = e * cfg_.degree;
    double a = segz[e].first, b = segz[e].second;
    for (int j = 0; j < np; ++j) zfull[base + j] = a + 0.5 * (gll_.x[j] + 1.0) * (b - a);
  }

  xc_.resize(static_cast<size_t>(nnx_) * nnz_);
  zc_.resize(xc_.size());
  for (int i = 0; i < nnx_; ++i)
    for (int j = 0; j < nnz_; ++j) {
      xc_[nodeIndex(i, j)] = xfull[i];
      zc_[nodeIndex(i, j)] = zfull[j];
    }

  elems_.reserve(static_cast<size_t>(ne_x_) * ne_z_);
  for (int ez = 0; ez < ne_z_; ++ez)
    for (int ex = 0; ex < ne_x_; ++ex) {
      Element el;
      el.xa = segx[ex].first;
      el.za = segz[ez].first;
      el.hx = segx[ex].second - segx[ex].first;
      el.hz = segz[ez].second - segz[ez].first;
      el.ax = 2.0 / el.hx;
      el.az = 2.0 / el.hz;
      el.jac = 0.25 * el.hx * el.hz;
      el.node.resize(nloc_);
      int i0 = ex * cfg_.degree, j0 = ez * cfg_.degree;
      for (int i = 0; i < np; ++i)
        for (int j = 0; j < np; ++j) {
          int gi = i0 + i, gj = j0 + j;
          if (cfg_.periodic_x) gi %= nnx_;
          if (cfg_.periodic_z) gj %= nnz_;
          el.node[i * np + j] = static_cast<int>(nodeIndex(gi, gj));
        }
      elems_.push_back(el);
      hmin_ = std::min(hmin_, std::min(el.hx, el.hz));
    }

  sampleMaterials();
  assembleMass();
  setDamping();
  buildRigidBoundary();
  computeSpectralBound();
}

void Mesh::sampleMaterials() {
  size_t n = static_cast<size_t>(nloc_) * elems_.size();
  rho_.resize(n);
  mu_.resize(n);
  lambda_.resize(n);
  vp_.resize(n);
  vs_.resize(n);
  const int np = nodesPerDir();
  for (size_t e = 0; e < elems_.size(); ++e) {
    const Element& el = elems_[e];
    for (int i = 0; i < np; ++i)
      for (int j = 0; j < np; ++j) {
        int l = i * np + j;
        double x = el.xa + 0.5 * (gll_.x[i] + 1.0) * el.hx;
        double z = el.za + 0.5 * (gll_.x[j] + 1.0) * el.hz;
        Material m = sampleMaterial(cfg_.material, x, z, "mesh");
        size_t o = e * nloc_ + l;
        rho_[o] = m.rho;
        mu_[o] = m.mu;
        lambda_[o] = m.lambda;
        vp_[o] = m.vp;
        vs_[o] = m.vs;
        vp_max_ = std::max(vp_max_, m.vp);
        vp_min_ = std::min(vp_min_, m.vp);
      }
  }
}

void Mesh::assembleMass() {
  mass_.assign(numNodes(), 0.0);
  const int np = nodesPerDir();
  for (size_t e = 0; e < elems_.size(); ++e) {
    const Element& el = elems_[e];
    for (int i = 0; i < np; ++i)
      for (int j = 0; j < np; ++j) {
        int l = i * np + j;
        double w = gll_.w[i] * gll_.w[j] * el.jac;
        mass_[el.node[l]] += w * rho_[e * nloc_ + l];
      }
  }
  for (size_t g = 0; g < mass_.size(); ++g) require(mass_[g] > 0.0, "assembled mass is not positive");
}

void Mesh::setDamping() {
  damp_.assign(numNodes(), 0.0);
  if (!absorb_.enabled) return;
  const double c = vp_max_;
  const double p = static_cast<double>(absorb_.power);
  double dxmax = 0.0, dzmax = 0.0;
  if ((absorb_.left || absorb_.right) && absorb_.width_x > 0)
    dxmax = absorb_.depth * c * (p + 1.0) / absorb_.width_x;
  if ((absorb_.top || absorb_.bottom) && absorb_.width_z > 0)
    dzmax = absorb_.depth * c * (p + 1.0) / absorb_.width_z;
  // At the corners two layers overlap; take the larger of the two directional
  // rates rather than summing them.  Summing over-counts the damping and, more
  // importantly, can exceed the explicit-damping stability limit and blow up
  // the run, so we clamp to the directional maximum.
  dmax_ = std::max(dxmax, dzmax);
  for (size_t g = 0; g < damp_.size(); ++g) {
    double x = xc_[g], z = zc_[g];
    double d = 0.0;
    if (absorb_.left && x < cfg_.x0) d = std::max(d, dxmax * std::pow((cfg_.x0 - x) / absorb_.width_x, p));
    if (absorb_.right && x > cfg_.x1) d = std::max(d, dxmax * std::pow((x - cfg_.x1) / absorb_.width_x, p));
    if (absorb_.top && z < cfg_.z0) d = std::max(d, dzmax * std::pow((cfg_.z0 - z) / absorb_.width_z, p));
    if (absorb_.bottom && z > cfg_.z1) d = std::max(d, dzmax * std::pow((z - cfg_.z1) / absorb_.width_z, p));
    damp_[g] = d;
  }
}

void Mesh::buildRigidBoundary() {
  rigid_nodes_.clear();
  if (!cfg_.rigid_boundary) return;
  int ex0 = -1, ex1 = -1, ez0 = -1, ez1 = -1;
  if (!cfg_.periodic_x) { ex0 = 0; ex1 = nnx_ - 1; }
  if (!cfg_.periodic_z) { ez0 = 0; ez1 = nnz_ - 1; }
  for (int i = 0; i < nnx_; ++i)
    for (int j = 0; j < nnz_; ++j)
      if ((ex0 >= 0 && (i == ex0 || i == ex1)) || (ez0 >= 0 && (j == ez0 || j == ez1)))
        rigid_nodes_.push_back(static_cast<int>(nodeIndex(i, j)));
  std::sort(rigid_nodes_.begin(), rigid_nodes_.end());
  rigid_nodes_.erase(std::unique(rigid_nodes_.begin(), rigid_nodes_.end()), rigid_nodes_.end());
}

int Mesh::findElement(double x, double z) const {
  if (x < xlo_ - 1e-12 || x > xhi_ + 1e-12 || z < zlo_ - 1e-12 || z > zhi_ + 1e-12) return -1;
  // Elements are stored ez-major, ex-minor.  Because the partition is a tensor
  // product of 1D segments, the containing element follows from binary search
  // on each axis; we recover it from a short linear scan, which is inexpensive
  // at the element counts used here.
  for (size_t e = 0; e < elems_.size(); ++e) {
    const Element& el = elems_[e];
    if (x >= el.xa - 1e-12 && x <= el.xa + el.hx + 1e-12 && z >= el.za - 1e-12 &&
        z <= el.za + el.hz + 1e-12)
      return static_cast<int>(e);
  }
  return -1;
}

int Mesh::interpolationWeights(double x, double z, std::vector<double>& w, std::vector<double>* dwx,
                               std::vector<double>* dwz) const {
  int e = findElement(x, z);
  if (e < 0) {
    w.assign(nloc_, 0.0);
    if (dwx) dwx->assign(nloc_, 0.0);
    if (dwz) dwz->assign(nloc_, 0.0);
    return -1;
  }
  const Element& el = elems_[e];
  double xi = 2.0 * (x - el.xa) / el.hx - 1.0;
  double ze = 2.0 * (z - el.za) / el.hz - 1.0;
  xi = std::min(1.0, std::max(-1.0, xi));
  ze = std::min(1.0, std::max(-1.0, ze));
  std::vector<double> bx, bz;
  gll_.basis(xi, bx);
  gll_.basis(ze, bz);
  const int np = nodesPerDir();
  w.assign(nloc_, 0.0);
  if (dwx) dwx->assign(nloc_, 0.0);
  if (dwz) dwz->assign(nloc_, 0.0);
  for (int i = 0; i < np; ++i)
    for (int j = 0; j < np; ++j) {
      int l = i * np + j;
      w[l] = bx[i] * bz[j];
      if (dwx) {
        // d(phi_i)/dxi at xi (note basis() already gave phi at xi; we need the
        // derivative of each basis function at the query point).
        double s = 0.0;
        for (int a = 0; a < np; ++a) s += gll_.deriv(i, a) * bz[j];  // d(l_i)/dxi
        (*dwx)[l] = s * el.ax;
      }
      if (dwz) {
        double s = 0.0;
        for (int b = 0; b < np; ++b) s += bx[i] * gll_.deriv(j, b);
        (*dwz)[l] = s * el.az;
      }
    }
  return e;
}

std::size_t Mesh::nearestNode(double x, double z) const {
  std::size_t best = 0;
  double bd = 1e300;
  for (int i = 0; i < nnx_; ++i)
    for (int j = 0; j < nnz_; ++j) {
      double dx = x - xc_[nodeIndex(i, j)], dz = z - zc_[nodeIndex(i, j)];
      double dd = dx * dx + dz * dz;
      if (dd < bd) {
        bd = dd;
        best = nodeIndex(i, j);
      }
    }
  return best;
}

void Mesh::computeSpectralBound() {
  // Largest eigenvalue of the 1D lumped GLL Laplacian operator
  //   L1 = diag(1/w) (D^T W D).
  // L1 is similar to the symmetric positive semi-definite matrix
  //   B = W^{1/2} L1 W^{-1/2},
  //   B[a][b] = (1/sqrt(w_a w_b)) sum_k D[k][a] w_k D[k][b],
  // so we power-iterate on B (Rayleigh quotient converges to lambda_max).
  const int np = nodesPerDir();
  std::vector<double> B(np * np, 0.0);
  for (int a = 0; a < np; ++a)
    for (int b = 0; b < np; ++b) {
      double s = 0.0;
      for (int k = 0; k < np; ++k) s += gll_.deriv(k, a) * gll_.w[k] * gll_.deriv(k, b);
      B[a * np + b] = s / std::sqrt(gll_.w[a] * gll_.w[b]);
    }

  std::vector<double> v(np, 0.0), out(np, 0.0);
  for (int a = 0; a < np; ++a) v[a] = (a % 2 == 0) ? 1.0 : -0.5;
  double vn = 0.0;
  for (int a = 0; a < np; ++a) vn = std::max(vn, std::abs(v[a]));
  for (int a = 0; a < np; ++a) v[a] /= vn;

  double lam = 0.0;
  for (int it = 0; it < 1000; ++it) {
    for (int a = 0; a < np; ++a) {
      double s = 0.0;
      for (int b = 0; b < np; ++b) s += B[a * np + b] * v[b];
      out[a] = s;
    }
    double num = 0.0, den = 0.0;
    for (int a = 0; a < np; ++a) {
      num += v[a] * out[a];
      den += v[a] * v[a];
    }
    double lamNew = num / den;
    if (it > 2 && std::abs(lamNew - lam) <= 1e-13 * std::max(1.0, std::abs(lamNew))) {
      lam = lamNew;
      break;
    }
    lam = lamNew;
    vn = 0.0;
    for (int a = 0; a < np; ++a) vn = std::max(vn, std::abs(out[a]));
    if (vn <= 0.0) break;
    for (int a = 0; a < np; ++a) v[a] = out[a] / vn;
  }
  lap1d_ = lam;

  // Rigorous global bound.  Each element's local quadratic form is bounded by
  //   omega_e^2 = vp_max(e)^2 * (ax^2 lamx + az^2 lamz),
  // where lamx = lamz = lap1d_ (the two tensor directions commute and their
  // eigenvalues add).  The element-local mass matrices sum exactly to the
  // global lumped mass matrix, so the global operator satisfies
  //   u^T K u <= max_e(omega_e^2) * u^T M u,
  // i.e. lambda_max(M^{-1}K) <= max_e omega_e^2.
  double best = 0.0;
  for (size_t e = 0; e < elems_.size(); ++e) {
    const Element& el = elems_[e];
    double vp2 = 0.0;
    for (int l = 0; l < nloc_; ++l) {
      double v = vp_[e * nloc_ + l];
      vp2 = std::max(vp2, v * v);
    }
    double lb = vp2 * lap1d_ * (el.ax * el.ax + el.az * el.az);
    best = std::max(best, lb);
  }
  omega2_ = best;
}

}  // namespace ew

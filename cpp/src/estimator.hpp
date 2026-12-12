// estimator.hpp — bounded least-squares material identification.
//
// Unknowns are the three zone moduli (base, patch A, patch B) in log space.
// Each reading supplies a measured displacement and a standard uncertainty.
// The Gauss-Newton / Levenberg-Marquardt iteration is bounded (all moduli
// stay positive) and reports:
//   * the best-fit moduli,
//   * the 3x3 Fisher information matrix in relative (log) coordinates,
//     whose eigen-analysis distinguishes "readings mutually inconsistent"
//     (large residual, full-rank information) from "a parameter is not
//     determined by these readings" (near-null eigen-direction of the
//     information, i.e. a family of moduli fits equally well).
#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>
#include <stdexcept>
#include <vector>

#include "linalg.hpp"

namespace est {

constexpr int kNZones = 3;

struct Observation {
  int case_id = 0;
  int reading_id = 0;
  double value = 0.0;
  double sigma = 1.0;   // standard uncertainty of this reading (same units)
  bool active = true;   // false = held out (validation only)
};

struct FitOptions {
  int max_iterations = 100;
  double tol_grad = 1e-10;   // relative gradient tolerance
  double tol_cost = 1e-7;    // stop when the cost improves by less than this
  double log_lo = std::log(1e-6);
  double log_hi = std::log(1e9);
  bool verbose = false;
};

enum class Status {
  Determined,    // finite, small interval
  Interval,      // bounded but wide interval: report range
  Unidentified   // no bound from the data at all
};

struct FitResult {
  double E[kNZones] = {0, 0, 0};
  double log_E[kNZones] = {0, 0, 0};
  bool converged = false;
  int iterations = 0;
  double cost = 0.0;          // sum of squared weighted residuals
  std::size_t n_active = 0;
  double dof = 0.0;
  double rms_weighted = 0.0;
  // Fisher information in log-moduli coordinates: F[i][j] = sum (d r/d ln E_i)(d r/d ln E_j).
  double fisher[kNZones][kNZones] = {{0}};
  double fisher_eig[kNZones] = {0, 0, 0};       // ascending
  double fisher_vec[kNZones][kNZones] = {{0}};  // columns = eigenvectors
  double rel_sigma[kNZones] = {0, 0, 0};        // marginal 1-sigma from inv(F)
  Status status[kNZones] = {Status::Determined, Status::Determined, Status::Determined};
  // Log-space bounds for Interval status (lo/hi at the reported confidence).
  double log_lo[kNZones] = {0, 0, 0};
  double log_hi[kNZones] = {0, 0, 0};
};

// Interface the estimator uses to evaluate a model at given moduli.
class Problem {
 public:
  virtual ~Problem() = default;
  virtual int case_count() const = 0;
  virtual std::size_t reading_count(int case_id) const = 0;
  // Fill `out[reading_id]` with model displacement for one case at moduli E.
  virtual void evaluate(int case_id, const double E[kNZones],
                        std::vector<double>& out) const = 0;
  // Fill `out[reading_id]` with d(displacement)/d(ln E_zone).
  virtual void sensitivity(int case_id, const double E[kNZones], int zone,
                           std::vector<double>& out) const = 0;
};

struct NormalEquations {
  double cost = 0.0;
  std::size_t used = 0;
  double grad[kNZones] = {0, 0, 0};
  double fisher[kNZones][kNZones] = {{0}};
};

// Evaluate model, cost, gradient and Fisher matrix at log-moduli theta.
// Cost and residual count only, without sensitivities.
inline void build_cost(const Problem& p, const std::vector<Observation>& obs,
                       const double E[kNZones], double& cost, std::size_t& used) {
  cost = 0.0;
  used = 0;
  std::vector<double> model;
  for (int c = 0; c < p.case_count(); ++c) {
    p.evaluate(c, E, model);
    for (const Observation& o : obs) {
      if (!o.active || o.case_id != c) continue;
      double rw = (model[o.reading_id] - o.value) / o.sigma;
      cost += rw * rw;
      ++used;
    }
  }
}

inline NormalEquations build_normal(const Problem& p,
                                    const std::vector<Observation>& obs,
                                    const double E[kNZones]) {
  NormalEquations ne;
  std::vector<double> model, sens;
  for (int c = 0; c < p.case_count(); ++c) {
    p.evaluate(c, E, model);
    std::vector<double> J[kNZones];
    for (int z = 0; z < kNZones; ++z) p.sensitivity(c, E, z, J[z]);
    for (const Observation& o : obs) {
      if (!o.active || o.case_id != c) continue;
      if (o.reading_id < 0 || static_cast<std::size_t>(o.reading_id) >= model.size())
        throw std::runtime_error("observation reading_id out of range");
      const double rw = (model[o.reading_id] - o.value) / o.sigma;
      ne.cost += rw * rw;
      ++ne.used;
      double j[kNZones];
      for (int i = 0; i < kNZones; ++i) j[i] = J[i][o.reading_id] / o.sigma;
      for (int i = 0; i < kNZones; ++i) {
        ne.grad[i] += j[i] * rw;
        for (int k = 0; k < kNZones; ++k) ne.fisher[i][k] += j[i] * j[k];
      }
    }
  }
  return ne;
}

namespace detail {
// Invert a 3x3 matrix (cofactor expansion).  Returns false if singular.
inline bool invert3(const double A[kNZones][kNZones], double out[kNZones][kNZones]) {
  const double c00 = A[1][1]*A[2][2] - A[1][2]*A[2][1];
  const double c01 = A[1][2]*A[2][0] - A[1][0]*A[2][2];
  const double c02 = A[1][0]*A[2][1] - A[1][1]*A[2][0];
  const double det = A[0][0]*c00 + A[0][1]*c01 + A[0][2]*c02;
  if (!(std::fabs(det) > 0.0) || !std::isfinite(det)) return false;
  const double id = 1.0 / det;
  out[0][0] = c00 * id;
  out[1][0] = c01 * id;
  out[2][0] = c02 * id;
  out[0][1] = (A[0][2]*A[2][1] - A[0][1]*A[2][2]) * id;
  out[1][1] = (A[0][0]*A[2][2] - A[0][2]*A[2][0]) * id;
  out[2][1] = (A[0][1]*A[2][0] - A[0][0]*A[2][1]) * id;
  out[0][2] = (A[0][1]*A[1][2] - A[0][2]*A[1][1]) * id;
  out[1][2] = (A[0][2]*A[1][0] - A[0][0]*A[1][2]) * id;
  out[2][2] = (A[0][0]*A[1][1] - A[0][1]*A[1][0]) * id;
  return true;
}

inline void fill_fisher(FitResult& r, const double F[kNZones][kNZones]) {
  for (int i = 0; i < kNZones; ++i)
    for (int j = 0; j < kNZones; ++j) r.fisher[i][j] = F[i][j];
  linalg::eigen3_sym(r.fisher, r.fisher_eig, r.fisher_vec);
  // Marginal 1-sigma of each parameter in log space is sqrt((F^-1)_ii); the
  // eigenvalues themselves belong to eigen-directions, not to parameters.
  double inv[kNZones][kNZones];
  const bool have_inv = invert3(r.fisher, inv);
  for (int i = 0; i < kNZones; ++i) {
    if (!have_inv) {
      r.rel_sigma[i] = std::numeric_limits<double>::infinity();
    } else {
      double d = inv[i][i];
      r.rel_sigma[i] = d > 0 ? std::sqrt(d) : std::numeric_limits<double>::infinity();
    }
  }
}
}  // namespace detail

inline FitResult fit(const Problem& p, const std::vector<Observation>& obs,
                     const double E0[kNZones], const FitOptions& opt = {}) {
  if (p.case_count() <= 0) throw std::runtime_error("fit: no load cases");
  FitResult r;
  double th[kNZones];
  for (int i = 0; i < kNZones; ++i) {
    if (!(E0[i] > 0.0)) throw std::runtime_error("fit: initial moduli must be positive");
    th[i] = std::clamp(std::log(E0[i]), opt.log_lo, opt.log_hi);
  }
  auto makeE = [](const double* t, double* E) {
    for (int i = 0; i < kNZones; ++i) E[i] = std::exp(t[i]);
  };
  double E[kNZones];
  makeE(th, E);
  NormalEquations ne = build_normal(p, obs, E);
  double cost = ne.cost;
  double lambda = 1e-3;
  bool converged = false;
  int iter = 0;
  double prev_cost = std::numeric_limits<double>::infinity();
  for (; iter < opt.max_iterations; ++iter) {
    // Stop once the weighted residual stops improving meaningfully.
    if (cost > 0.0 && prev_cost - cost <= opt.tol_cost * cost) {
      converged = true;
      break;
    }
    prev_cost = cost;
    makeE(th, E);
    ne = build_normal(p, obs, E);
    cost = ne.cost;
    double gn = 0.0, fs = 0.0;
    for (int i = 0; i < kNZones; ++i) {
      gn += ne.grad[i] * ne.grad[i];
      fs += ne.fisher[i][i];
    }
    gn = std::sqrt(gn);
    if (opt.verbose)
      std::printf("iter %3d cost %.10e rms %.4e E=(%.6g %.6g %.6g) |g|=%.3e\n", iter,
                  cost, ne.used ? std::sqrt(cost / ne.used) : 0.0, E[0], E[1], E[2], gn);
    if (gn <= opt.tol_grad * std::max(1.0, std::sqrt(fs))) {
      converged = true;
      break;
    }
    bool accepted = false;
    for (int trial = 0; trial < 50 && !accepted; ++trial) {
      double H[kNZones][kNZones];
      for (int i = 0; i < kNZones; ++i)
        for (int j = 0; j < kNZones; ++j) H[i][j] = ne.fisher[i][j];
      for (int i = 0; i < kNZones; ++i)
        H[i][i] += lambda * std::max(ne.fisher[i][i], 1e-12);
      double d[kNZones];
      if (!linalg::solve3_spd(H, ne.grad, d, 0.0)) {
        lambda *= 10.0;
        continue;
      }
      // solve3_spd returns d = -H^{-1} g, i.e. the descent direction.
      double th_new[kNZones];
      for (int i = 0; i < kNZones; ++i)
        th_new[i] = std::clamp(th[i] + std::clamp(d[i], -2.5, 2.5), opt.log_lo, opt.log_hi);
      double E_new[kNZones];
      makeE(th_new, E_new);
      double cost2 = 0.0;
      std::size_t used2 = 0;
      build_cost(p, obs, E_new, cost2, used2);
      if (cost2 < cost) {
        for (int i = 0; i < kNZones; ++i) th[i] = th_new[i];
        cost = cost2;
        lambda = std::max(lambda / 3.0, 1e-10);
        accepted = true;
      } else {
        lambda *= 4.0;
        if (lambda > 1e12) break;
      }
    }
    if (!accepted) {
      converged = true;
      break;
    }
  }
  r.iterations = iter;
  r.converged = converged;
  makeE(th, E);
  for (int i = 0; i < kNZones; ++i) {
    r.E[i] = E[i];
    r.log_E[i] = th[i];
  }
  ne = build_normal(p, obs, E);
  r.cost = ne.cost;
  r.n_active = ne.used;
  r.dof = static_cast<double>(ne.used) - kNZones;
  r.rms_weighted = ne.used ? std::sqrt(ne.cost / static_cast<double>(ne.used)) : 0.0;
  detail::fill_fisher(r, ne.fisher);
  return r;
}

// Classify each parameter using the eigen-structure of the Fisher information.
//
// The Fisher matrix is expressed in log-moduli coordinates, so a direction v
// with a vanishing Rayleigh quotient corresponds to a one-parameter family of
// moduli that fits the readings equally well.  A parameter with a large
// component along such a direction cannot be pinned down; we report a range
// instead of a number.
//
// Two thresholds drive the classification:
//   * null_ratio: eigenvalues below this fraction of the largest are treated
//     as unconstrained directions (the data carries no information along them,
//     e.g. a stiffness change that leaves every reading unchanged).
//   * wide_sigma: even when fully informed, a parameter whose 1-sigma log
//     uncertainty exceeds this is reported as an interval rather than a point
//     estimate, because the number would look more precise than the readings
//     justify.
struct AnalyzeOptions {
  double null_ratio = 1e-6;
  double wide_sigma = 0.10;    // ~10% relative, 1 sigma
  double confidence = 2.0;     // sigmas spanned by the reported interval
};

inline void analyze(FitResult& r, const AnalyzeOptions& ao = {}) {
  const double emax = r.fisher_eig[kNZones - 1];
  for (int i = 0; i < kNZones; ++i) {
    // Largest component of parameter i in an unconstrained direction.
    double worst = 0.0;
    for (int k = 0; k < kNZones; ++k) {
      if (emax > 0 && r.fisher_eig[k] <= ao.null_ratio * emax) {
        worst = std::max(worst, std::fabs(r.fisher_vec[i][k]));
      }
    }
    if (worst > 0.5) {
      r.status[i] = Status::Unidentified;
    } else if (worst > 0.1 || r.rel_sigma[i] > ao.wide_sigma) {
      r.status[i] = Status::Interval;
    } else {
      r.status[i] = Status::Determined;
    }
    double half = ao.confidence * r.rel_sigma[i];
    if (!std::isfinite(half)) half = 1e3;
    r.log_lo[i] = r.log_E[i] - std::min(half, 20.0);
    r.log_hi[i] = r.log_E[i] + std::min(half, 20.0);
  }
}

// Goodness-of-fit p-value for the weighted residual: the probability of
// seeing a chi-square at least this large when the readings are consistent
// with the model at their stated uncertainties.  Near 1 means the readings
// are consistent; very near 0 means they cannot be reconciled (mutually
// inconsistent), as opposed to merely leaving some parameter undetermined.
inline double residual_p_value(const FitResult& r) {
  if (!(r.dof > 0.0)) return 1.0;
  // Wilson-Hilferty: (chi2/k)^(1/3) is approximately normal.
  const double x = r.cost;
  const double k = r.dof;
  const double t = (std::cbrt(x / k) - (1.0 - 2.0 / (9.0 * k))) /
                   std::sqrt(2.0 / (9.0 * k));
  // Upper-tail probability of the standard normal.
  const double cdf = 0.5 * (1.0 + std::erf(t / std::sqrt(2.0)));
  return 1.0 - cdf;  // P(chi-square >= observed)
}

}  // namespace est

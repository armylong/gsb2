// A single multivariate Gaussian density stored and evaluated entirely in the
// log domain through a Cholesky factor of a *stabilised* covariance.
//
// The covariance passed in is always pushed through stabilizeCovariance(),
// which removes exact rank deficiency (collinear features) and floors tiny
// eigenvalues relative to the matrix's own largest eigenvalue.  Consequently:
//   * logDensity() never divides by a zero pivot,
//   * logdet / Mahalanobis terms stay finite for arbitrarily tight clusters
//     down to the documented floor,
//   * the result is invariant to uniform rescaling when the caller transforms
//     mean and covariance consistently (mean -> c*mean, cov -> c^2 * cov).
#pragma once

#include "gmm_hmm/matrix.hpp"

#include <vector>

namespace gmh {

struct GaussianEmission {
    int dim = 0;
    std::vector<double> mean;          // length dim, in observation coordinates
    Matrix cov;                        // stabilised covariance (same coordinates)
    Matrix chol;                       // lower Cholesky factor of cov
    double logdet = 0.0;               // log |cov|
    double logNormalizer = 0.0;        // -0.5 * (d*log(2pi) + logdet)

    GaussianEmission() = default;

    GaussianEmission(const std::vector<double>& mean_value,
                     const Matrix& raw_cov,
                     double rel_floor = 1e-12,
                     double abs_floor = 1e-18);

    // Re-stabilise a new raw covariance in place.
    void setParameters(const std::vector<double>& mean_value,
                        const Matrix& raw_cov,
                        double rel_floor = 1e-12,
                        double abs_floor = 1e-18);

    // log N(x | mean, cov) for a raw pointer to dim doubles.
    double logDensity(const double* x) const;

    double logDensity(const std::vector<double>& x) const {
        return logDensity(x.data());
    }

    // Direct (non-log) density; only for small/diagnostic use.  The log path
    // is the one used by inference.
    double density(const double* x) const;
};

}  // namespace gmh

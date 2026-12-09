#include "gmm_hmm/gaussian.hpp"

#include <algorithm>
#include <cmath>
#include <stdexcept>

#include "gmm_hmm/numerics.hpp"

namespace gmh {

GaussianEmission::GaussianEmission(const std::vector<double>& mean_value,
                                   const Matrix& raw_cov,
                                   double rel_floor,
                                   double abs_floor) {
    setParameters(mean_value, raw_cov, rel_floor, abs_floor);
}

void GaussianEmission::setParameters(const std::vector<double>& mean_value,
                                    const Matrix& raw_cov,
                                    double rel_floor,
                                    double abs_floor) {
    dim = static_cast<int>(mean_value.size());
    if (dim == 0) {
        throw std::invalid_argument("GaussianEmission: empty dimension");
    }
    if (raw_cov.rows() != dim || raw_cov.cols() != dim) {
        throw std::invalid_argument("GaussianEmission: covariance dimension mismatch");
    }
    if (!raw_cov.allFinite()) {
        throw std::invalid_argument("GaussianEmission: non-finite covariance");
    }

    mean = mean_value;
    if (!stabilizeCovariance(raw_cov, rel_floor, abs_floor, cov, chol, logdet)) {
        throw std::runtime_error("GaussianEmission: covariance stabilization failed");
    }
    logNormalizer = -0.5 * (static_cast<double>(dim) * kLogTwoPi + logdet);
}

double GaussianEmission::logDensity(const double* x) const {
    if (x == nullptr) throw std::invalid_argument("GaussianEmission: null observation");

    // Solve L y = (x - mu) on the fly and accumulate the Mahalanobis norm.
    // Use a stack scratch for the common small-dimensional case and fall back
    // to heap only for large D, keeping the hot path allocation-free.
    double y_stack[32];
    std::vector<double> y_heap;
    double* y = y_stack;
    if (dim > 32) {
        y_heap.assign(static_cast<std::size_t>(dim), 0.0);
        y = y_heap.data();
    }
    double mahalanobis = 0.0;
    for (int i = 0; i < dim; ++i) {
        double s = x[i] - mean[static_cast<std::size_t>(i)];
        for (int j = 0; j < i; ++j) {
            s -= chol(i, j) * y[j];
        }
        const double pivot = chol(i, i);
        // Stabilisation guarantees a strictly positive finite pivot.
        y[i] = s / pivot;
        mahalanobis += y[i] * y[i];
    }

    double result = logNormalizer - 0.5 * mahalanobis;
    // Defensive: never leak NaN/Inf into a log-sum-exp.  With the floors in
    // place this branch is unreachable for finite x, but it keeps the library
    // total even if a caller hand-builds a pathological factor.
    if (!std::isfinite(result)) {
        result = kNegInf;
    }
    return result;
}

double GaussianEmission::density(const double* x) const {
    const double lp = logDensity(x);
    if (lp == kNegInf) return 0.0;
    return std::exp(lp);
}

}  // namespace gmh

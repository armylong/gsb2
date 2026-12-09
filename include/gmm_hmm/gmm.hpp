// Numerical-robust Gaussian Mixture Model with EM fitting.
//
// Design invariants (see README.md for the full argumentation):
//   * All likelihood / responsibility arithmetic is done in log space with
//     max-shift log-sum-exp, so probabilities never underflow to zero and
//     log-densities never overflow.
//   * Every covariance is pushed through eigenvalue clipping + Cholesky
//     stabilisation, so collinear features and near-zero-variance clusters
//     cannot cause singular-matrix crashes or NaN propagation.
//   * Fitting internally standardises every feature with a data-derived scale
//     that scales linearly with any uniform input rescaling.  EM is therefore
//     equivariant under x -> c*x (c != 0): the partition and the component
//     responsibility matrix are invariant (up to floating-point round-off and
//     a fixed component-slot correspondence), while the reported input-space
//     log-likelihood moves by exactly the change-of-variables constant
//     -N*D*log|c|.
//   * Each EM candidate is accepted only when its measured observed
//     log-likelihood is exactly not below the previous point; a regressing
//     M-step is rescued by a damping line search, and if no non-decreasing
//     point exists the run stops keeping the current parameters.  The recorded
//     history is therefore exactly (bitwise) monotonically non-decreasing.
#pragma once

#include <cstdint>
#include <utility>
#include <vector>

#include "gmm_hmm/gaussian.hpp"
#include "gmm_hmm/matrix.hpp"

namespace gmh {

struct GmmOptions {
    int k = 3;                    // number of mixture components (1..N)
    int n_init = 6;               // deterministic EM restarts; best LL kept
    int max_iter = 200;           // maximum EM iterations per restart
    double tolerance = 1e-12;     // relative log-likelihood convergence threshold
    double cov_floor_rel = 1e-12; // eigen floor = rel * lambda_max (cond <= ~1e12)
    double cov_floor_abs = 1e-18; // absolute eigen floor in standardised coordinates
    double min_mix_weight = 1e-10;// minimum component weight (keeps slots alive)
    std::uint64_t seed = 20261210ULL;
    int kmeans_iter = 40;         // deterministic warm-start Lloyd iterations
    int line_search_depth = 6;    // damping steps tried when an EM step regresses
    bool verbose = false;         // print iteration trace to stderr
};

class GaussianMixture {
public:
    GaussianMixture() = default;
    explicit GaussianMixture(GmmOptions options) : options_(std::move(options)) {}

    // Fit K full-covariance Gaussians to the N x D row-major matrix X.
    // Throws std::invalid_argument on empty / non-finite / mismatched input.
    void fit(const Matrix& X);

    // ---- inference on (possibly new) observations in the training units ----
    Matrix responsibilities(const Matrix& X) const;  // N x K, rows sum to 1
    std::vector<int> predict(const Matrix& X) const;  // argmax responsibility

    // Total log p(X) in the ORIGINAL input coordinates (includes the
    // standardisation Jacobian).  For the training data this is the value
    // whose per-iteration history is reported by logLikelihoodHistory().
    double logLikelihood(const Matrix& X) const;

    // Total log q(Z) in the internal standardised coordinates.  This quantity
    // is exactly scale-invariant under uniform rescaling of the raw features.
    double logLikelihoodStandardized(const Matrix& X) const;

    // Per-sample log mixture density in standardised coordinates (N values).
    std::vector<double> perSampleLogLikelihoodStandardized(const Matrix& X) const;

    // ---- fitted parameters (mapped back to the original input units) -----
    int k() const noexcept { return k_; }
    int dimension() const noexcept { return d_; }
    bool fitted() const noexcept { return fitted_; }
    bool converged() const noexcept { return converged_; }
    int iterations() const noexcept { return iterations_; }
    const std::vector<double>& weights() const noexcept { return weights_orig_; }
    const std::vector<std::vector<double>>& means() const noexcept { return means_orig_; }
    const std::vector<Matrix>& covariances() const noexcept { return covs_orig_; }

    // Monotonically non-decreasing observed log-likelihood history in original
    // input units (one entry per evaluated EM point, starting from the init).
    const std::vector<double>& logLikelihoodHistory() const noexcept {
        return ll_history_orig_;
    }
    // Same history in standardised coordinates (scale-invariant).
    const std::vector<double>& logLikelihoodHistoryStandardized() const noexcept {
        return ll_history_z_;
    }

    // Feature standardisation parameters used internally:
    //   z_j = (x_j - shift_j) / scale_j
    const std::vector<double>& featureShift() const noexcept { return shift_; }
    const std::vector<double>& featureScale() const noexcept { return scale_; }

    // Maximum |sum_k r_ik - 1| observed during the last responsibility pass
    // on the training data (a diagnostic of the normalisation guarantee).
    double lastNormalizationError() const noexcept { return last_norm_error_; }

private:
    struct Params {
        std::vector<double> weights;
        std::vector<std::vector<double>> means_z;
        std::vector<GaussianEmission> comps_z;
    };

    void validateFitted(const Matrix& X) const;
    Matrix standardize(const Matrix& X) const;
    double logLikZ(const Matrix& Z, const Params& p) const;
    // Log-space E-step: fills R (if non-null), total standardized LL and the
    // max row-normalisation error.
    void computeEStep(const Matrix& Z, const Params& p, Matrix* R_out,
                      double& total_ll_z, double& max_norm_error) const;
    Params mStep(const Matrix& Z, const Matrix& R, const Params& current) const;
    Params blend(const Params& a, const Params& b, double alpha) const;
    void mapToOriginal();

    GmmOptions options_;

    int n_ = 0;
    int d_ = 0;
    int k_ = 0;
    bool fitted_ = false;
    bool converged_ = false;
    int iterations_ = 0;

    std::vector<double> shift_;
    std::vector<double> scale_;

    Params params_;  // final parameters in standardised coordinates

    std::vector<double> weights_orig_;
    std::vector<std::vector<double>> means_orig_;
    std::vector<Matrix> covs_orig_;

    std::vector<double> ll_history_z_;
    std::vector<double> ll_history_orig_;
    double jacobian_constant_ = 0.0;  // -N * sum log(scale_j)
    double last_norm_error_ = 0.0;
};

}  // namespace gmh

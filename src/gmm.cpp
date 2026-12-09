#include "gmm_hmm/gmm.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdint>
#include <stdexcept>
#include <utility>

#include "kmeans.hpp"
#include "gmm_hmm/numerics.hpp"

namespace gmh {

void GaussianMixture::fit(const Matrix& X) {
    if (X.rows() == 0 || X.cols() == 0) {
        throw std::invalid_argument("GaussianMixture::fit: empty data matrix");
    }
    if (!X.allFinite()) {
        throw std::invalid_argument("GaussianMixture::fit: input contains NaN or Inf");
    }
    n_ = X.rows();
    d_ = X.cols();
    k_ = options_.k;
    if (k_ < 1 || k_ > n_) {
        throw std::invalid_argument("GaussianMixture::fit: require 1 <= k <= N");
    }
    const int n_init = std::max(1, options_.n_init);

    // ---- Data-derived feature scales (scale-invariance anchor) ------------
    // shift_j = mean, scale_j = population std (with a global-spread fallback
    // for constant columns).  Under x -> c*x every non-degenerate scale
    // satisfies scale'_j = |c| scale_j, hence Z transforms by the global sign
    // flip sign(c) * I, under which full-covariance GMM EM is equivariant.
    shift_.assign(static_cast<std::size_t>(d_), 0.0);
    std::vector<double> std_dev(static_cast<std::size_t>(d_), 0.0);
    for (int j = 0; j < d_; ++j) {
        KahanSum mean_acc;
        for (int i = 0; i < n_; ++i) mean_acc.add(X(i, j));
        const double mean = mean_acc.value() / static_cast<double>(n_);
        shift_[static_cast<std::size_t>(j)] = mean;

        KahanSum var_acc;
        for (int i = 0; i < n_; ++i) {
            const double diff = X(i, j) - mean;
            var_acc.add(diff * diff);
        }
        const double variance = var_acc.value() / static_cast<double>(n_);
        std_dev[static_cast<std::size_t>(j)] = std::sqrt(std::max(0.0, variance));
    }
    double global_scale = 0.0;
    for (double s : std_dev) global_scale = std::max(global_scale, s);
    scale_.assign(static_cast<std::size_t>(d_), 0.0);
    double sum_log_scale = 0.0;
    for (int j = 0; j < d_; ++j) {
        double s = std_dev[static_cast<std::size_t>(j)];
        if (!std::isfinite(s) || s <= 0.0) s = global_scale;
        if (!std::isfinite(s) || s <= 0.0) s = 1.0;
        scale_[static_cast<std::size_t>(j)] = s;
        sum_log_scale += std::log(s);
    }
    jacobian_constant_ = -static_cast<double>(n_) * sum_log_scale;

    const Matrix Z = standardize(X);

    // ---- One complete EM run from a k-means warm start --------------------
    struct EmRun {
        Params params;
        std::vector<double> hist_z;
        std::vector<double> hist_orig;
        double final_ll_z = -std::numeric_limits<double>::infinity();
        double norm_err = 0.0;
        int iterations = 0;
        bool converged = false;
    };

    auto build_init_params = [&](const KMeansResult& km) -> Params {
        Params p;
        p.weights.assign(static_cast<std::size_t>(k_), 1.0 / static_cast<double>(k_));
        p.means_z.assign(static_cast<std::size_t>(k_),
                         std::vector<double>(static_cast<std::size_t>(d_), 0.0));
        p.comps_z.resize(static_cast<std::size_t>(k_));

        for (int k = 0; k < k_; ++k) {
            const std::size_t kk = static_cast<std::size_t>(k);
            p.means_z[kk] = km.centers[kk];
            const int count = km.counts[kk];
            Matrix cov(d_, d_, 0.0);
            if (count > 0) {
                for (int i = 0; i < n_; ++i) {
                    if (km.labels[static_cast<std::size_t>(i)] != k) continue;
                    for (int a = 0; a < d_; ++a) {
                        const double da =
                            Z(i, a) - p.means_z[kk][static_cast<std::size_t>(a)];
                        for (int b = 0; b < d_; ++b) {
                            const double db =
                                Z(i, b) - p.means_z[kk][static_cast<std::size_t>(b)];
                            cov(a, b) += da * db;
                        }
                    }
                }
                for (int a = 0; a < d_; ++a) {
                    for (int b = 0; b < d_; ++b) cov(a, b) /= static_cast<double>(count);
                }
            } else {
                cov = Matrix::identity(d_).scaled(1e-2);
            }
            p.comps_z[kk].setParameters(p.means_z[kk], cov,
                                        options_.cov_floor_rel, options_.cov_floor_abs);
            p.weights[kk] =
                static_cast<double>(std::max(count, 1)) / static_cast<double>(n_);
        }
        double wsum = 0.0;
        for (double& w : p.weights) {
            w = std::max(w, options_.min_mix_weight);
            wsum += w;
        }
        for (double& w : p.weights) w /= wsum;
        return p;
    };

    auto run_em = [&](const KMeansResult& km, int restart_id) -> EmRun {
        EmRun run;
        run.params = build_init_params(km);

        double ll_init = 0.0;
        computeEStep(Z, run.params, nullptr, ll_init, run.norm_err);
        run.hist_z.push_back(ll_init);
        run.hist_orig.push_back(ll_init + jacobian_constant_);

        for (int iter = 0; iter < options_.max_iter; ++iter) {
            Matrix R;
            double ll_cur = 0.0;
            double norm_err = 0.0;
            computeEStep(Z, run.params, &R, ll_cur, norm_err);
            run.norm_err = norm_err;

            const Params candidate = mStep(Z, R, run.params);
            const double ll_candidate = logLikZ(Z, candidate);
            const double ll_previous = run.hist_z.back();

            // The recorded history is required to be exactly non-decreasing in
            // floating point: a step is accepted only when its measured
            // observed LL is not below the previous point.  A regressing exact
            // M-step (only possible when covariance floors are active at the
            // rank boundary) is rescued by a damping line search; if no point
            // on the search path improves, the run stops and keeps the current
            // parameters (history unchanged).
            Params accepted;
            double ll_accepted = ll_previous;
            bool advanced = false;

            if (ll_candidate >= ll_previous) {
                accepted = candidate;
                ll_accepted = ll_candidate;
                advanced = true;
            } else {
                Params best = candidate;
                double best_ll = ll_candidate;
                double alpha = 0.5;
                for (int ls = 0; ls < options_.line_search_depth; ++ls) {
                    Params trial = blend(run.params, candidate, alpha);
                    const double ll_trial = logLikZ(Z, trial);
                    if (ll_trial > best_ll) {
                        best_ll = ll_trial;
                        best = std::move(trial);
                    }
                    alpha *= 0.5;
                }
                if (best_ll >= ll_previous) {
                    accepted = std::move(best);
                    ll_accepted = best_ll;
                    advanced = true;
                }
            }

            run.iterations = iter + 1;
            if (!advanced) {
                if (options_.verbose) {
                    std::fprintf(stderr, "[gmm r%d] iter %d: no non-decreasing step; stop\n",
                                 restart_id, run.iterations);
                }
                run.converged = true;  // at a stable / regularised optimum
                break;
            }

            run.params = std::move(accepted);
            run.hist_z.push_back(ll_accepted);
            run.hist_orig.push_back(ll_accepted + jacobian_constant_);

            if (options_.verbose) {
                std::fprintf(stderr,
                             "[gmm r%d] iter %d ll_z=%.12f delta=%+.3e normErr=%.2e\n",
                             restart_id, run.iterations, ll_accepted,
                             ll_accepted - run.hist_z[run.hist_z.size() - 2],
                             run.norm_err);
            }

            const double delta = ll_accepted - run.hist_z[run.hist_z.size() - 2];
            if (std::abs(delta) <= options_.tolerance *
                                       std::max(1.0, std::abs(ll_accepted))) {
                run.converged = true;
                break;
            }
        }
        run.final_ll_z = run.hist_z.back();
        return run;
    };

    // ---- Deterministic multi-start; keep the best observed likelihood ------
    // Restart 0 is the fully deterministic farthest-point seeder (exactly
    // scale-equivariant).  Later restarts are deterministic k-means++ runs.
    // Selection uses a small equivalence tolerance with earliest-index
    // preference, so scale-equivalent runs pick the same restart and the
    // reported trajectory is itself scale-invariant.
    EmRun best;
    bool have_best = false;
    for (int r = 0; r < n_init; ++r) {
        KMeansResult km = (r == 0)
            ? kmeansInitialize(Z, k_, options_.kmeans_iter, options_.seed)
            : kmeansInitializePP(
                  Z, k_, options_.kmeans_iter,
                  options_.seed + 0x9e3779b97f4a7c15ULL * static_cast<std::uint64_t>(r + 1));
        EmRun run = run_em(km, r);

        if (options_.verbose) {
            std::fprintf(stderr, "[gmm] restart %d/%d final ll_z=%.12f iters=%d conv=%d\n",
                         r + 1, n_init, run.final_ll_z, run.iterations,
                         static_cast<int>(run.converged));
        }

        const double select_tol = 1e-10 * std::max(1.0, std::abs(run.final_ll_z));
        if (!have_best || run.final_ll_z > best.final_ll_z + select_tol) {
            best = std::move(run);
            have_best = true;
        }
        // If the new run is within select_tol of the current best, keep the
        // earlier restart (deterministic tie-break).
    }

    params_ = std::move(best.params);
    ll_history_z_ = std::move(best.hist_z);
    ll_history_orig_ = std::move(best.hist_orig);
    last_norm_error_ = best.norm_err;
    iterations_ = best.iterations;
    converged_ = best.converged;
    fitted_ = true;
    mapToOriginal();
}

Matrix GaussianMixture::standardize(const Matrix& X) const {
    Matrix Z(X.rows(), d_);
    for (int i = 0; i < X.rows(); ++i) {
        for (int j = 0; j < d_; ++j) {
            Z(i, j) = (X(i, j) - shift_[static_cast<std::size_t>(j)]) /
                      scale_[static_cast<std::size_t>(j)];
        }
    }
    return Z;
}

void GaussianMixture::computeEStep(const Matrix& Z, const Params& p, Matrix* R_out,
                                   double& total_ll_z, double& max_norm_error) const {
    const int n = Z.rows();
    const int k = k_;
    Matrix R;
    if (R_out != nullptr) {
        R = Matrix(n, k, 0.0);
    }
    std::vector<double> log_components(static_cast<std::size_t>(k), 0.0);
    std::vector<double> row_r(static_cast<std::size_t>(k), 0.0);
    KahanSum ll_acc;
    max_norm_error = 0.0;

    for (int i = 0; i < n; ++i) {
        const double* xrow = Z.data() + static_cast<std::size_t>(i) * Z.cols();
        for (int kk = 0; kk < k; ++kk) {
            log_components[static_cast<std::size_t>(kk)] =
                safeLog(p.weights[static_cast<std::size_t>(kk)]) +
                p.comps_z[static_cast<std::size_t>(kk)].logDensity(xrow);
        }
        const double log_norm = logSumExp(log_components);
        ll_acc.add(log_norm);

        double row_sum = 0.0;
        for (int kk = 0; kk < k; ++kk) {
            row_r[static_cast<std::size_t>(kk)] =
                std::exp(log_components[static_cast<std::size_t>(kk)] - log_norm);
            row_sum += row_r[static_cast<std::size_t>(kk)];
        }
        // Explicit renormalisation drives the row-sum error to machine epsilon
        // regardless of K and of the log-sum-exp rounding path.
        if (!(row_sum > 0.0) || !std::isfinite(row_sum)) {
            // Defensive uniform fallback; unreachable with the floored model.
            row_sum = 1.0;
            for (int kk = 0; kk < k; ++kk) row_r[static_cast<std::size_t>(kk)] = 1.0 / k;
        }
        double renorm_sum = 0.0;
        for (int kk = 0; kk < k; ++kk) {
            const double r = row_r[static_cast<std::size_t>(kk)] / row_sum;
            row_r[static_cast<std::size_t>(kk)] = r;
            renorm_sum += r;
            if (R_out != nullptr) R(i, kk) = r;
        }
        max_norm_error = std::max(max_norm_error, std::abs(renorm_sum - 1.0));
    }

    total_ll_z = ll_acc.value();
    if (R_out != nullptr) *R_out = std::move(R);
}

double GaussianMixture::logLikZ(const Matrix& Z, const Params& p) const {
    double ll = 0.0;
    double err = 0.0;
    computeEStep(Z, p, nullptr, ll, err);
    return ll;
}

GaussianMixture::Params GaussianMixture::mStep(const Matrix& Z, const Matrix& R,
                                               const Params& current) const {
    const int n = Z.rows();
    Params out;
    out.weights.assign(static_cast<std::size_t>(k_), 0.0);
    out.means_z.assign(static_cast<std::size_t>(k_),
                       std::vector<double>(static_cast<std::size_t>(d_), 0.0));
    out.comps_z.resize(static_cast<std::size_t>(k_));

    std::vector<double> nk(static_cast<std::size_t>(k_), 0.0);
    for (int k = 0; k < k_; ++k) {
        KahanSum acc;
        for (int i = 0; i < n; ++i) acc.add(R(i, k));
        nk[static_cast<std::size_t>(k)] = acc.value();
    }

    double weight_sum = 0.0;
    for (int k = 0; k < k_; ++k) {
        double w = nk[static_cast<std::size_t>(k)] / static_cast<double>(n);
        w = std::max(w, options_.min_mix_weight);
        out.weights[static_cast<std::size_t>(k)] = w;
        weight_sum += w;
    }
    for (double& w : out.weights) w /= weight_sum;

    const double kMinMass = 1e-9;
    for (int k = 0; k < k_; ++k) {
        const std::size_t kk = static_cast<std::size_t>(k);
        if (nk[kk] < kMinMass) {
            // Component effectively unsupported: keep its previous parameters
            // so a slot never collapses into a zero-covariance undefined MLE.
            out.means_z[kk] = current.means_z[kk];
            out.comps_z[kk] = current.comps_z[kk];
            continue;
        }

        for (int j = 0; j < d_; ++j) {
            KahanSum acc;
            for (int i = 0; i < n; ++i) acc.add(R(i, k) * Z(i, j));
            out.means_z[kk][static_cast<std::size_t>(j)] =
                acc.value() / nk[kk];
        }

        Matrix cov(d_, d_, 0.0);
        for (int i = 0; i < n; ++i) {
            const double r_ik = R(i, k);
            if (r_ik == 0.0) continue;
            for (int a = 0; a < d_; ++a) {
                const double da = Z(i, a) - out.means_z[kk][static_cast<std::size_t>(a)];
                for (int b = 0; b < d_; ++b) {
                    const double db = Z(i, b) - out.means_z[kk][static_cast<std::size_t>(b)];
                    cov(a, b) += r_ik * da * db;
                }
            }
        }
        for (int a = 0; a < d_; ++a) {
            for (int b = 0; b < d_; ++b) cov(a, b) /= nk[kk];
        }
        out.comps_z[kk].setParameters(out.means_z[kk], cov,
                                      options_.cov_floor_rel, options_.cov_floor_abs);
    }
    return out;
}

GaussianMixture::Params GaussianMixture::blend(const Params& a, const Params& b,
                                               double alpha) const {
    Params out;
    out.weights.resize(static_cast<std::size_t>(k_));
    out.means_z.assign(static_cast<std::size_t>(k_),
                       std::vector<double>(static_cast<std::size_t>(d_), 0.0));
    out.comps_z.resize(static_cast<std::size_t>(k_));

    double wsum = 0.0;
    for (int k = 0; k < k_; ++k) {
        const std::size_t kk = static_cast<std::size_t>(k);
        out.weights[kk] = (1.0 - alpha) * a.weights[kk] + alpha * b.weights[kk];
        wsum += out.weights[kk];
    }
    for (double& w : out.weights) w /= wsum;

    for (int k = 0; k < k_; ++k) {
        const std::size_t kk = static_cast<std::size_t>(k);
        for (int j = 0; j < d_; ++j) {
            const std::size_t jj = static_cast<std::size_t>(j);
            out.means_z[kk][jj] =
                (1.0 - alpha) * a.means_z[kk][jj] + alpha * b.means_z[kk][jj];
        }
        Matrix cov_blend(d_, d_, 0.0);
        for (int i = 0; i < d_; ++i) {
            for (int j = 0; j < d_; ++j) {
                cov_blend(i, j) =
                    (1.0 - alpha) * a.comps_z[kk].cov(i, j) +
                    alpha * b.comps_z[kk].cov(i, j);
            }
        }
        out.comps_z[kk].setParameters(out.means_z[kk], cov_blend,
                                      options_.cov_floor_rel, options_.cov_floor_abs);
    }
    return out;
}

void GaussianMixture::mapToOriginal() {
    weights_orig_ = params_.weights;
    means_orig_.assign(static_cast<std::size_t>(k_),
                       std::vector<double>(static_cast<std::size_t>(d_), 0.0));
    covs_orig_.clear();
    covs_orig_.reserve(static_cast<std::size_t>(k_));
    for (int k = 0; k < k_; ++k) {
        const std::size_t kk = static_cast<std::size_t>(k);
        for (int j = 0; j < d_; ++j) {
            means_orig_[kk][static_cast<std::size_t>(j)] =
                shift_[static_cast<std::size_t>(j)] +
                scale_[static_cast<std::size_t>(j)] * params_.means_z[kk][static_cast<std::size_t>(j)];
        }
        Matrix cov_orig(d_, d_, 0.0);
        for (int a = 0; a < d_; ++a) {
            for (int b = 0; b < d_; ++b) {
                cov_orig(a, b) = scale_[static_cast<std::size_t>(a)] *
                                 scale_[static_cast<std::size_t>(b)] *
                                 params_.comps_z[kk].cov(a, b);
            }
        }
        covs_orig_.push_back(std::move(cov_orig));
    }
}

void GaussianMixture::validateFitted(const Matrix& X) const {
    if (!fitted_) throw std::runtime_error("GaussianMixture: call fit() first");
    if (X.cols() != d_) {
        throw std::invalid_argument("GaussianMixture: feature dimension mismatch");
    }
    if (X.rows() == 0 || !X.allFinite()) {
        throw std::invalid_argument("GaussianMixture: empty or non-finite query data");
    }
}

Matrix GaussianMixture::responsibilities(const Matrix& X) const {
    validateFitted(X);
    const Matrix Z = standardize(X);
    double ll = 0.0;
    double err = 0.0;
    Matrix R;
    computeEStep(Z, params_, &R, ll, err);
    return R;
}

std::vector<int> GaussianMixture::predict(const Matrix& X) const {
    const Matrix R = responsibilities(X);
    std::vector<int> labels(static_cast<std::size_t>(R.rows()), 0);
    for (int i = 0; i < R.rows(); ++i) {
        int best = 0;
        for (int k = 1; k < k_; ++k) {
            if (R(i, k) > R(i, best)) best = k;
        }
        labels[static_cast<std::size_t>(i)] = best;
    }
    return labels;
}

double GaussianMixture::logLikelihoodStandardized(const Matrix& X) const {
    validateFitted(X);
    const Matrix Z = standardize(X);
    return logLikZ(Z, params_);
}

std::vector<double> GaussianMixture::perSampleLogLikelihoodStandardized(const Matrix& X) const {
    validateFitted(X);
    const Matrix Z = standardize(X);
    std::vector<double> out(static_cast<std::size_t>(X.rows()), 0.0);
    std::vector<double> lc(static_cast<std::size_t>(k_), 0.0);
    for (int i = 0; i < Z.rows(); ++i) {
        const double* row = Z.data() + static_cast<std::size_t>(i) * Z.cols();
        for (int k = 0; k < k_; ++k) {
            lc[static_cast<std::size_t>(k)] =
                safeLog(params_.weights[static_cast<std::size_t>(k)]) +
                params_.comps_z[static_cast<std::size_t>(k)].logDensity(row);
        }
        out[static_cast<std::size_t>(i)] = logSumExp(lc);
    }
    return out;
}

double GaussianMixture::logLikelihood(const Matrix& X) const {
    validateFitted(X);
    const Matrix Z = standardize(X);
    const double ll_z = logLikZ(Z, params_);
    double sum_log_scale = 0.0;
    for (double s : scale_) sum_log_scale += std::log(s);
    // Change of variables: p_X(x) = q_Z(z) / prod_j scale_j.
    return ll_z - static_cast<double>(X.rows()) * sum_log_scale;
}

}  // namespace gmh

#include "gmm_hmm/hmm.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <numeric>
#include <stdexcept>
#include <utility>

#include "kmeans.hpp"
#include "gmm_hmm/numerics.hpp"

namespace gmh {

namespace {

// Normalise a probability vector; zero/negative entries become 0.  Returns
// false only when the whole vector is non-positive / non-finite.
bool normaliseVector(std::vector<double>& v, double floor_value = 0.0) {
    double sum = 0.0;
    for (double& x : v) {
        if (!std::isfinite(x) || x < 0.0) x = 0.0;
        x = std::max(x, floor_value);
        sum += x;
    }
    if (!(sum > 0.0) || !std::isfinite(sum)) return false;
    for (double& x : v) x /= sum;
    return true;
}

// Row-normalise a K x K stochastic matrix; all-zero rows become uniform.
void normaliseRows(Matrix& A, double floor_value = 0.0) {
    const int k = A.rows();
    for (int i = 0; i < k; ++i) {
        double row_sum = 0.0;
        for (int j = 0; j < k; ++j) {
            double x = A(i, j);
            if (!std::isfinite(x) || x < 0.0) x = 0.0;
            x = std::max(x, floor_value);
            A(i, j) = x;
            row_sum += x;
        }
        if (!(row_sum > 0.0) || !std::isfinite(row_sum)) {
            for (int j = 0; j < k; ++j) A(i, j) = 1.0 / static_cast<double>(k);
        } else {
            for (int j = 0; j < k; ++j) A(i, j) /= row_sum;
        }
    }
}

}  // namespace

GaussianHMM::GaussianHMM(std::vector<double> start_prob,
                         Matrix transition,
                         std::vector<GaussianEmission> emissions,
                         double cov_floor_rel,
                         double cov_floor_abs) {
    buildFromParams(std::move(start_prob), std::move(transition),
                    std::move(emissions), cov_floor_rel, cov_floor_abs);
}

void GaussianHMM::buildFromParams(std::vector<double> start_prob,
                                  Matrix transition,
                                  std::vector<GaussianEmission> emissions,
                                  double floor_rel,
                                  double floor_abs) {
    if (emissions.empty()) throw std::invalid_argument("GaussianHMM: no emissions");
    k_ = static_cast<int>(emissions.size());
    d_ = emissions[0].dim;
    if (d_ <= 0) throw std::invalid_argument("GaussianHMM: bad emission dimension");
    for (const auto& e : emissions) {
        if (e.dim != d_) throw std::invalid_argument("GaussianHMM: inconsistent emission dims");
    }
    if (static_cast<int>(start_prob.size()) != k_) {
        throw std::invalid_argument("GaussianHMM: start probability length != K");
    }
    if (transition.rows() != k_ || transition.cols() != k_) {
        throw std::invalid_argument("GaussianHMM: transition matrix must be K x K");
    }

    start_ = std::move(start_prob);
    if (!normaliseVector(start_)) {
        throw std::invalid_argument("GaussianHMM: start distribution is all zero");
    }
    trans_ = std::move(transition);
    normaliseRows(trans_);

    emit_ = std::move(emissions);
    for (auto& e : emit_) {
        // Re-stabilise with the caller's floors; the stored covariance is
        // already PD so this is a safe, idempotent pass.
        e.setParameters(e.mean, e.cov, floor_rel, floor_abs);
    }
    fitted_ = true;
    converged_ = true;  // a directly constructed model needs no learning
}

std::vector<double> GaussianHMM::emissionLogLikelihoods(
    const Matrix& seq, const std::vector<GaussianEmission>& emit) {
    const int t = seq.rows();
    const int k = static_cast<int>(emit.size());
    std::vector<double> B(static_cast<std::size_t>(t) * static_cast<std::size_t>(k), 0.0);
    for (int ti = 0; ti < t; ++ti) {
        const double* row = seq.data() + static_cast<std::size_t>(ti) * seq.cols();
        for (int ki = 0; ki < k; ++ki) {
            B[static_cast<std::size_t>(ti) * static_cast<std::size_t>(k) +
              static_cast<std::size_t>(ki)] = emit[static_cast<std::size_t>(ki)].logDensity(row);
        }
    }
    return B;
}

HmmPosterior GaussianHMM::inferOne(const Matrix& seq,
                                   const std::vector<double>& start_prob,
                                   const Matrix& transition,
                                   const std::vector<GaussianEmission>& emissions) const {
    const int T = seq.rows();
    const int K = static_cast<int>(start_prob.size());
    if (T == 0) throw std::invalid_argument("GaussianHMM: empty sequence");
    if (seq.cols() != d_ && d_ != 0) {
        // Direct construction fixes d_; fit path calls with z sequences whose
        // dim equals d_ as well.
        if (seq.cols() != static_cast<int>(emissions[0].dim)) {
            throw std::invalid_argument("GaussianHMM: sequence dimension mismatch");
        }
    }

    const std::vector<double> Bflat = emissionLogLikelihoods(seq, emissions);
    Matrix B(T, K);
    for (int t = 0; t < T; ++t) {
        for (int k = 0; k < K; ++k) {
            B(t, k) = Bflat[static_cast<std::size_t>(t) * K + static_cast<std::size_t>(k)];
        }
    }

    Matrix logA(K, K);
    std::vector<double> logStart(K);
    for (int i = 0; i < K; ++i) {
        logStart[i] = safeLog(start_prob[static_cast<std::size_t>(i)]);
        for (int j = 0; j < K; ++j) {
            logA(i, j) = safeLog(transition(i, j));
        }
    }

    // ---- log forward -----------------------------------------------------
    std::vector<std::vector<double>> la(
        T, std::vector<double>(static_cast<std::size_t>(K), kNegInf));
    std::vector<double> terms(static_cast<std::size_t>(K), 0.0);
    for (int k = 0; k < K; ++k) {
        la[0][static_cast<std::size_t>(k)] =
            logStart[static_cast<std::size_t>(k)] + B(0, k);
    }
    for (int t = 1; t < T; ++t) {
        for (int k = 0; k < K; ++k) {
            for (int j = 0; j < K; ++j) {
                terms[static_cast<std::size_t>(j)] =
                    la[t - 1][static_cast<std::size_t>(j)] + logA(j, k);
            }
            la[t][static_cast<std::size_t>(k)] =
                B(t, k) + logSumExp(terms);
        }
    }
    const double log_likelihood = logSumExp(la[T - 1]);

    // ---- log backward -----------------------------------------------------
    std::vector<std::vector<double>> lb(
        T, std::vector<double>(static_cast<std::size_t>(K), 0.0));
    for (int t = T - 2; t >= 0; --t) {
        for (int j = 0; j < K; ++j) {
            for (int k = 0; k < K; ++k) {
                terms[static_cast<std::size_t>(k)] =
                    logA(j, k) + B(t + 1, k) + lb[t + 1][static_cast<std::size_t>(k)];
            }
            lb[t][static_cast<std::size_t>(j)] = logSumExp(terms);
        }
    }

    // ---- smoothed marginals gamma ----------------------------------------
    HmmPosterior post;
    post.log_likelihood = log_likelihood;
    post.log_alpha = std::move(la);
    post.log_beta = std::move(lb);
    post.emission_loglik = B;
    post.gamma = Matrix(T, K, 0.0);

    double max_err = 0.0;
    std::vector<double> g(static_cast<std::size_t>(K), 0.0);
    for (int t = 0; t < T; ++t) {
        double row_sum = 0.0;
        for (int k = 0; k < K; ++k) {
            const double log_g =
                post.log_alpha[t][static_cast<std::size_t>(k)] +
                post.log_beta[t][static_cast<std::size_t>(k)] - log_likelihood;
            g[static_cast<std::size_t>(k)] = std::exp(log_g);
            row_sum += g[static_cast<std::size_t>(k)];
        }
        if (!(row_sum > 0.0) || !std::isfinite(row_sum)) {
            for (int k = 0; k < K; ++k) g[static_cast<std::size_t>(k)] = 1.0 / K;
            row_sum = 1.0;
        }
        double renorm = 0.0;
        for (int k = 0; k < K; ++k) {
            const double v = g[static_cast<std::size_t>(k)] / row_sum;
            post.gamma(t, k) = v;
            renorm += v;
        }
        max_err = std::max(max_err, std::abs(renorm - 1.0));
    }
    post.max_normalization_error = max_err;

    // ---- pairwise posteriors xi ------------------------------------------
    post.xi.reserve(static_cast<std::size_t>(std::max(0, T - 1)));
    for (int t = 0; t < T - 1; ++t) {
        Matrix xi(K, K, 0.0);
        double xi_sum = 0.0;
        for (int j = 0; j < K; ++j) {
            for (int k = 0; k < K; ++k) {
                const double log_xi =
                    post.log_alpha[t][static_cast<std::size_t>(j)] +
                    logA(j, k) + B(t + 1, k) +
                    post.log_beta[t + 1][static_cast<std::size_t>(k)] -
                    log_likelihood;
                const double v = std::exp(log_xi);
                xi(j, k) = v;
                xi_sum += v;
            }
        }
        if (!(xi_sum > 0.0) || !std::isfinite(xi_sum)) {
            for (int j = 0; j < K; ++j)
                for (int k = 0; k < K; ++k) xi(j, k) = 1.0 / (K * K);
        } else {
            for (int j = 0; j < K; ++j)
                for (int k = 0; k < K; ++k) xi(j, k) /= xi_sum;
        }
        post.xi.push_back(std::move(xi));
    }

    return post;
}

HmmPosterior GaussianHMM::forwardBackward(const Matrix& sequence) const {
    validateSequence(sequence);
    return inferOne(sequence, start_, trans_, emit_);
}

Matrix GaussianHMM::posterior(const Matrix& sequence) const {
    return forwardBackward(sequence).gamma;
}

double GaussianHMM::logLikelihood(const Matrix& sequence) const {
    return forwardBackward(sequence).log_likelihood;
}

std::vector<int> GaussianHMM::viterbi(const Matrix& sequence, double* log_path) const {
    validateSequence(sequence);
    return viterbiImpl(sequence, start_, trans_, emit_, log_path);
}

std::vector<int> GaussianHMM::viterbiImpl(const Matrix& seq,
                                         const std::vector<double>& start_prob,
                                         const Matrix& transition,
                                         const std::vector<GaussianEmission>& emissions,
                                         double* log_path) const {
    const int T = seq.rows();
    const int K = static_cast<int>(start_prob.size());
    const std::vector<double> Bflat = emissionLogLikelihoods(seq, emissions);

    Matrix logA(K, K);
    std::vector<double> logStart(K);
    for (int i = 0; i < K; ++i) {
        logStart[i] = safeLog(start_prob[static_cast<std::size_t>(i)]);
        for (int j = 0; j < K; ++j) logA(i, j) = safeLog(transition(i, j));
    }

    std::vector<std::vector<double>> delta(
        T, std::vector<double>(static_cast<std::size_t>(K), kNegInf));
    std::vector<std::vector<int>> psi(
        T, std::vector<int>(static_cast<std::size_t>(K), 0));

    for (int k = 0; k < K; ++k) {
        delta[0][static_cast<std::size_t>(k)] =
            logStart[static_cast<std::size_t>(k)] +
            Bflat[static_cast<std::size_t>(k)];  // t=0 offset 0*K
    }
    for (int t = 1; t < T; ++t) {
        for (int k = 0; k < K; ++k) {
            double best = kNegInf;
            int best_j = 0;
            for (int j = 0; j < K; ++j) {
                const double v =
                    delta[t - 1][static_cast<std::size_t>(j)] + logA(j, k);
                if (v > best) {  // strict: smallest j wins ties
                    best = v;
                    best_j = j;
                }
            }
            psi[t][static_cast<std::size_t>(k)] = best_j;
            delta[t][static_cast<std::size_t>(k)] =
                best + Bflat[static_cast<std::size_t>(t) * K + static_cast<std::size_t>(k)];
        }
    }

    int last = 0;
    double best_final = kNegInf;
    for (int k = 0; k < K; ++k) {
        if (delta[T - 1][static_cast<std::size_t>(k)] > best_final) {
            best_final = delta[T - 1][static_cast<std::size_t>(k)];
            last = k;
        }
    }
    if (log_path != nullptr) *log_path = best_final;

    std::vector<int> path(static_cast<std::size_t>(T), 0);
    path[static_cast<std::size_t>(T - 1)] = last;
    for (int t = T - 1; t >= 1; --t) {
        path[static_cast<std::size_t>(t - 1)] =
            psi[t][static_cast<std::size_t>(path[static_cast<std::size_t>(t)])];
    }
    return path;
}

void GaussianHMM::validateSequence(const Matrix& seq) const {
    if (!fitted_) throw std::runtime_error("GaussianHMM: model not initialised/fitted");
    if (seq.rows() == 0 || seq.cols() == 0 || !seq.allFinite()) {
        throw std::invalid_argument("GaussianHMM: empty or non-finite sequence");
    }
    if (seq.cols() != d_) {
        throw std::invalid_argument("GaussianHMM: sequence dimension mismatch");
    }
}

std::vector<Matrix> GaussianHMM::standardizeSequences(
    const std::vector<Matrix>& seqs) const {
    std::vector<Matrix> out;
    out.reserve(seqs.size());
    for (const Matrix& s : seqs) {
        Matrix Z(s.rows(), d_);
        for (int i = 0; i < s.rows(); ++i) {
            for (int j = 0; j < d_; ++j) {
                Z(i, j) = (s(i, j) - shift_[static_cast<std::size_t>(j)]) /
                          scale_[static_cast<std::size_t>(j)];
            }
        }
        out.push_back(std::move(Z));
    }
    return out;
}

void GaussianHMM::fit(const Matrix& sequence, const HmmOptions& options) {
    fit(std::vector<Matrix>{sequence}, options);
}

void GaussianHMM::fit(const std::vector<Matrix>& sequences, const HmmOptions& options) {
    if (sequences.empty()) throw std::invalid_argument("GaussianHMM::fit: no sequences");
    for (const Matrix& s : sequences) {
        if (s.rows() == 0 || s.cols() == 0 || !s.allFinite()) {
            throw std::invalid_argument("GaussianHMM::fit: empty or non-finite sequence");
        }
    }
    d_ = sequences[0].cols();
    for (const Matrix& s : sequences) {
        if (s.cols() != d_) throw std::invalid_argument("GaussianHMM::fit: inconsistent dimensions");
    }
    k_ = options.k;
    long long total_frames = 0;
    for (const Matrix& s : sequences) total_frames += s.rows();
    if (k_ < 1 || static_cast<long long>(k_) > total_frames) {
        throw std::invalid_argument("GaussianHMM::fit: require 1 <= K <= total frames");
    }

    // ---- pooled feature scaling for scale-invariant learning --------------
    shift_.assign(static_cast<std::size_t>(d_), 0.0);
    scale_.assign(static_cast<std::size_t>(d_), 0.0);
    if (options.standardize) {
        std::vector<double> std_dev(static_cast<std::size_t>(d_), 0.0);
        for (int j = 0; j < d_; ++j) {
            KahanSum mean_acc;
            for (const Matrix& s : sequences) {
                for (int i = 0; i < s.rows(); ++i) mean_acc.add(s(i, j));
            }
            const double mean = mean_acc.value() / static_cast<double>(total_frames);
            shift_[static_cast<std::size_t>(j)] = mean;

            KahanSum var_acc;
            for (const Matrix& s : sequences) {
                for (int i = 0; i < s.rows(); ++i) {
                    const double diff = s(i, j) - mean;
                    var_acc.add(diff * diff);
                }
            }
            std_dev[static_cast<std::size_t>(j)] =
                std::sqrt(std::max(0.0, var_acc.value() / static_cast<double>(total_frames)));
        }
        double global_scale = 0.0;
        for (double s : std_dev) global_scale = std::max(global_scale, s);
        for (int j = 0; j < d_; ++j) {
            double s = std_dev[static_cast<std::size_t>(j)];
            if (!std::isfinite(s) || s <= 0.0) s = global_scale;
            if (!std::isfinite(s) || s <= 0.0) s = 1.0;
            scale_[static_cast<std::size_t>(j)] = s;
        }
    } else {
        // Identity scaling: z == x.
        for (int j = 0; j < d_; ++j) {
            shift_[static_cast<std::size_t>(j)] = 0.0;
            scale_[static_cast<std::size_t>(j)] = 1.0;
        }
    }

    const std::vector<Matrix> zseqs = standardizeSequences(sequences);

    // ---- deterministic k-means warm start on pooled frames ----------------
    Matrix pooled(static_cast<int>(total_frames), d_);
    std::vector<int> offsets(sequences.size() + 1, 0);
    int cursor = 0;
    for (std::size_t si = 0; si < zseqs.size(); ++si) {
        offsets[si] = cursor;
        const Matrix& z = zseqs[si];
        for (int i = 0; i < z.rows(); ++i) {
            for (int j = 0; j < d_; ++j) pooled(cursor + i, j) = z(i, j);
        }
        cursor += z.rows();
    }
    offsets[sequences.size()] = cursor;

    KMeansResult km = kmeansInitialize(pooled, k_, options.kmeans_iter, options.seed);

    Params params;
    params.start.assign(static_cast<std::size_t>(k_), 0.0);
    params.trans = Matrix(k_, k_, 0.0);
    params.emit.resize(static_cast<std::size_t>(k_));

    // Occupancy -> initial start.
    for (int lab : km.labels) {
        params.start[static_cast<std::size_t>(lab)] += 1.0;
    }
    normaliseVector(params.start, options.trans_floor);

    // Adjacent-label pair counts per sequence -> initial transition.
    for (std::size_t si = 0; si < sequences.size(); ++si) {
        const int begin = offsets[si];
        const int len = sequences[si].rows();
        for (int t = 0; t + 1 < len; ++t) {
            const int a = km.labels[static_cast<std::size_t>(begin + t)];
            const int b = km.labels[static_cast<std::size_t>(begin + t + 1)];
            params.trans(a, b) += 1.0;
        }
    }
    for (int i = 0; i < k_; ++i) {
        for (int j = 0; j < k_; ++j) params.trans(i, j) += options.trans_floor;
    }
    normaliseRows(params.trans);

    // Cluster means / covariances -> initial emissions.
    for (int k = 0; k < k_; ++k) {
        const std::size_t kk = static_cast<std::size_t>(k);
        std::vector<double> mean_z = km.centers[kk];
        const int count = km.counts[kk];
        Matrix cov(d_, d_, 0.0);
        if (count > 0) {
            for (int i = 0; i < pooled.rows(); ++i) {
                if (km.labels[static_cast<std::size_t>(i)] != k) continue;
                for (int a = 0; a < d_; ++a) {
                    const double da = pooled(i, a) - mean_z[static_cast<std::size_t>(a)];
                    for (int b = 0; b < d_; ++b) {
                        const double db = pooled(i, b) - mean_z[static_cast<std::size_t>(b)];
                        cov(a, b) += da * db;
                    }
                }
            }
            for (int a = 0; a < d_; ++a)
                for (int b = 0; b < d_; ++b) cov(a, b) /= static_cast<double>(count);
        } else {
            cov = Matrix::identity(d_).scaled(1e-2);
        }
        params.emit[kk].setParameters(mean_z, cov,
                                      options.cov_floor_rel, options.cov_floor_abs);
    }

    // ---- Baum-Welch EM with monotonicity acceptance ----------------------
    // The EM driver works in standardised coordinates (hist_z); the public
    // history is published in the original input units by adding the shared
    // change-of-variables constant -total_frames * sum_j log(scale_j).
    double sum_log_scale = 0.0;
    for (double s : scale_) sum_log_scale += std::log(s);
    const double history_jacobian =
        -static_cast<double>(total_frames) * sum_log_scale;

    std::vector<double> hist_z;
    converged_ = false;
    iterations_ = 0;
    last_norm_error_ = 0.0;

    auto evaluateAll = [&](const Params& p, std::vector<HmmPosterior>* posts_out) {
        KahanSum ll_acc;
        double norm_err = 0.0;
        std::vector<HmmPosterior> posts;
        posts.reserve(zseqs.size());
        for (const Matrix& z : zseqs) {
            HmmPosterior post = inferOne(z, p.start, p.trans, p.emit);
            ll_acc.add(post.log_likelihood);
            norm_err = std::max(norm_err, post.max_normalization_error);
            if (posts_out != nullptr) posts.push_back(std::move(post));
        }
        if (posts_out != nullptr) *posts_out = std::move(posts);
        return std::make_pair(ll_acc.value(), norm_err);
    };

    auto [ll_init, norm_init] = evaluateAll(params, nullptr);
    hist_z.push_back(ll_init);
    last_norm_error_ = norm_init;

    for (int iter = 0; iter < options.max_iter; ++iter) {
        std::vector<HmmPosterior> posts;
        const auto [ll_cur, norm_err] = evaluateAll(params, &posts);
        (void)ll_cur;
        last_norm_error_ = std::max(last_norm_error_, norm_err);

        const Params candidate = bwStep(zseqs, posts, options, params);
        const double ll_candidate = evaluateAll(candidate, nullptr).first;
        const double ll_previous = hist_z.back();

        // Exact non-decreasing recorded history (see GaussianMixture::fit).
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
            for (int ls = 0; ls < options.line_search_depth; ++ls) {
                Params trial = blendParams(params, candidate, alpha, options);
                const double ll_trial = evaluateAll(trial, nullptr).first;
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

        iterations_ = iter + 1;
        if (!advanced) {
            if (options.verbose) {
                std::fprintf(stderr, "[hmm] iter %d: no non-decreasing step; stopping\n",
                             iterations_);
            }
            converged_ = true;
            break;
        }

        params = std::move(accepted);
        hist_z.push_back(ll_accepted);

        if (options.verbose) {
            std::fprintf(stderr, "[hmm] iter %d ll_z=%.12f delta=%+.3e normErr=%.2e\n",
                         iterations_, ll_accepted,
                         ll_accepted - hist_z[hist_z.size() - 2],
                         last_norm_error_);
        }

        const double delta = ll_accepted - hist_z[hist_z.size() - 2];
        if (std::abs(delta) <= options.tolerance * std::max(1.0, std::abs(ll_accepted))) {
            converged_ = true;
            break;
        }
    }

    // Publish the history in the original input units (constant Jacobian
    // offset; monotonicity is unaffected by the additive constant).
    ll_history_ = hist_z;
    for (double& v : ll_history_) v += history_jacobian;

    storeZParamsToOriginal(params, options);
    fitted_ = true;
}

GaussianHMM::Params GaussianHMM::bwStep(const std::vector<Matrix>& zseqs,
                                         const std::vector<HmmPosterior>& posts,
                                         const HmmOptions& opt,
                                         const Params& current) const {
    const int K = k_;
    const int D = d_;
    const std::size_t nseq = zseqs.size();

    std::vector<double> start_acc(static_cast<std::size_t>(K), 0.0);
    Matrix trans_num(K, K, 0.0);
    std::vector<double> trans_den(static_cast<std::size_t>(K), 0.0);
    std::vector<double> nk(static_cast<std::size_t>(K), 0.0);
    std::vector<std::vector<double>> mean_acc(
        K, std::vector<double>(static_cast<std::size_t>(D), 0.0));

    for (std::size_t si = 0; si < nseq; ++si) {
        const Matrix& Z = zseqs[si];
        const HmmPosterior& post = posts[si];
        const int T = Z.rows();

        for (int k = 0; k < K; ++k) {
            start_acc[static_cast<std::size_t>(k)] += post.gamma(0, k);
        }
        for (int t = 0; t + 1 < T; ++t) {
            for (int j = 0; j < K; ++j) {
                trans_den[static_cast<std::size_t>(j)] += post.gamma(t, j);
                for (int k = 0; k < K; ++k) {
                    trans_num(j, k) += post.xi[static_cast<std::size_t>(t)](j, k);
                }
            }
        }
        for (int t = 0; t < T; ++t) {
            for (int k = 0; k < K; ++k) {
                const double g = post.gamma(t, k);
                nk[static_cast<std::size_t>(k)] += g;
                for (int j = 0; j < D; ++j) {
                    mean_acc[static_cast<std::size_t>(k)][static_cast<std::size_t>(j)] +=
                        g * Z(t, j);
                }
            }
        }
    }

    Params out;
    out.start.resize(static_cast<std::size_t>(K));
    for (int k = 0; k < K; ++k) {
        out.start[static_cast<std::size_t>(k)] =
            start_acc[static_cast<std::size_t>(k)] / static_cast<double>(nseq);
    }
    normaliseVector(out.start, opt.trans_floor);

    out.trans = Matrix(K, K, 0.0);
    for (int j = 0; j < K; ++j) {
        for (int k = 0; k < K; ++k) {
            out.trans(j, k) = (trans_num(j, k) + opt.trans_floor) /
                              (trans_den[static_cast<std::size_t>(j)] +
                               static_cast<double>(K) * opt.trans_floor);
        }
    }
    normaliseRows(out.trans);

    out.emit.resize(static_cast<std::size_t>(K));
    for (int k = 0; k < K; ++k) {
        const std::size_t kk = static_cast<std::size_t>(k);
        if (nk[kk] < opt.min_state_mass) {
            out.emit[kk] = current.emit[kk];
            continue;
        }
        std::vector<double> mean(D, 0.0);
        for (int j = 0; j < D; ++j) {
            mean[static_cast<std::size_t>(j)] =
                mean_acc[kk][static_cast<std::size_t>(j)] / nk[kk];
        }
        Matrix cov(D, D, 0.0);
        for (std::size_t si = 0; si < nseq; ++si) {
            const Matrix& Z = zseqs[si];
            const HmmPosterior& post = posts[si];
            for (int t = 0; t < Z.rows(); ++t) {
                const double g = post.gamma(t, k);
                if (g == 0.0) continue;
                for (int a = 0; a < D; ++a) {
                    const double da = Z(t, a) - mean[static_cast<std::size_t>(a)];
                    for (int b = 0; b < D; ++b) {
                        const double db = Z(t, b) - mean[static_cast<std::size_t>(b)];
                        cov(a, b) += g * da * db;
                    }
                }
            }
        }
        for (int a = 0; a < D; ++a)
            for (int b = 0; b < D; ++b) cov(a, b) /= nk[kk];
        out.emit[kk].setParameters(mean, cov, opt.cov_floor_rel, opt.cov_floor_abs);
    }
    return out;
}

GaussianHMM::Params GaussianHMM::blendParams(const Params& a, const Params& b,
                                             double alpha, const HmmOptions& opt) const {
    Params out;
    out.start.resize(static_cast<std::size_t>(k_));
    for (int k = 0; k < k_; ++k) {
        out.start[static_cast<std::size_t>(k)] =
            (1.0 - alpha) * a.start[static_cast<std::size_t>(k)] +
            alpha * b.start[static_cast<std::size_t>(k)];
    }
    normaliseVector(out.start, opt.trans_floor);

    out.trans = Matrix(k_, k_, 0.0);
    for (int i = 0; i < k_; ++i) {
        for (int j = 0; j < k_; ++j) {
            out.trans(i, j) =
                (1.0 - alpha) * a.trans(i, j) + alpha * b.trans(i, j);
        }
    }
    normaliseRows(out.trans);

    out.emit.resize(static_cast<std::size_t>(k_));
    for (int k = 0; k < k_; ++k) {
        const std::size_t kk = static_cast<std::size_t>(k);
        std::vector<double> mean(d_, 0.0);
        for (int j = 0; j < d_; ++j) {
            mean[static_cast<std::size_t>(j)] =
                (1.0 - alpha) * a.emit[kk].mean[static_cast<std::size_t>(j)] +
                alpha * b.emit[kk].mean[static_cast<std::size_t>(j)];
        }
        Matrix cov_blend(d_, d_, 0.0);
        for (int i = 0; i < d_; ++i) {
            for (int j = 0; j < d_; ++j) {
                cov_blend(i, j) =
                    (1.0 - alpha) * a.emit[kk].cov(i, j) +
                    alpha * b.emit[kk].cov(i, j);
            }
        }
        out.emit[kk].setParameters(mean, cov_blend,
                                   opt.cov_floor_rel, opt.cov_floor_abs);
    }
    return out;
}

void GaussianHMM::storeZParamsToOriginal(const Params& p, const HmmOptions& opt) {
    start_ = p.start;
    trans_ = p.trans;
    emit_.resize(static_cast<std::size_t>(k_));
    for (int k = 0; k < k_; ++k) {
        const std::size_t kk = static_cast<std::size_t>(k);
        std::vector<double> orig_mean(d_, 0.0);
        for (int j = 0; j < d_; ++j) {
            orig_mean[static_cast<std::size_t>(j)] =
                shift_[static_cast<std::size_t>(j)] +
                scale_[static_cast<std::size_t>(j)] *
                    p.emit[kk].mean[static_cast<std::size_t>(j)];
        }
        Matrix orig_cov(d_, d_, 0.0);
        for (int a = 0; a < d_; ++a) {
            for (int b = 0; b < d_; ++b) {
                orig_cov(a, b) =
                    scale_[static_cast<std::size_t>(a)] *
                    scale_[static_cast<std::size_t>(b)] * p.emit[kk].cov(a, b);
            }
        }
        emit_[kk].setParameters(orig_mean, orig_cov,
                                opt.cov_floor_rel, opt.cov_floor_abs);
    }
}

}  // namespace gmh

// Comprehensive statistical-invariant test suite for gmm_hmm.
//
// Covers the five delivery requirements directly:
//   1. multi-dimensional GMM estimation + long-sequence HMM inference on
//      collinear / variance-disparate / ultra-tight data;
//   2. monotone non-decreasing log-likelihood and valid (non-negative,
//      unit-sum) posteriors with tiny normalisation error;
//   3. uniform scale invariance of partitions, responsibilities and the
//      scale-invariant likelihood component, plus the Jacobian LL identity;
//   4. thousands-of-steps sequences and tiny-variance clusters without
//      underflow / singular matrices / NaN;
//   5. (verified separately with -fsanitize=address,undefined) memory safety.
//
// The HMM posterior is additionally cross-checked against an independently
// written classic *scaled* forward-backward implementation in this file.

#include <gmm_hmm/gmm_hmm.hpp>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <limits>
#include <numeric>
#include <string>
#include <vector>

using namespace gmh;

// ---------------------------------------------------------------------------
// Tiny test framework
// ---------------------------------------------------------------------------
static int g_checks = 0;
static int g_failures = 0;
static std::string g_current_test;

#define CHECK(cond)                                                           \
    do {                                                                      \
        ++g_checks;                                                           \
        if (!(cond)) {                                                        \
            ++g_failures;                                                     \
            std::printf("  FAIL [%s] %s:%d: CHECK(%s)\n",                     \
                        g_current_test.c_str(), __FILE__, __LINE__, #cond);   \
        }                                                                     \
    } while (0)

#define CHECK_NEAR(a, b, tol)                                                 \
    do {                                                                      \
        ++g_checks;                                                           \
        double _va = static_cast<double>(a);                                  \
        double _vb = static_cast<double>(b);                                  \
        double _tol = static_cast<double>(tol);                               \
        if (!std::isfinite(_va) || !std::isfinite(_vb) ||                      \
            std::fabs(_va - _vb) > _tol) {                                    \
            ++g_failures;                                                     \
            std::printf("  FAIL [%s] %s:%d: |%s - %s| = %.6g > %.3g "        \
                        "(values %.17g vs %.17g)\n",                          \
                        g_current_test.c_str(), __FILE__, __LINE__, #a, #b,  \
                        std::fabs(_va - _vb), _tol, _va, _vb);                \
        }                                                                     \
    } while (0)

#define CHECK_THROWS(expr)                                                    \
    do {                                                                      \
        ++g_checks;                                                           \
        bool _threw = false;                                                  \
        try {                                                                 \
            (void)(expr);                                                     \
        } catch (const std::exception&) {                                     \
            _threw = true;                                                    \
        }                                                                     \
        if (!_threw) {                                                        \
            ++g_failures;                                                     \
            std::printf("  FAIL [%s] %s:%d: expected exception from %s\n",    \
                        g_current_test.c_str(), __FILE__, __LINE__, #expr);   \
        }                                                                     \
    } while (0)

#define CHECK_NO_THROW(expr)                                                  \
    do {                                                                      \
        ++g_checks;                                                           \
        try {                                                                 \
            (void)(expr);                                                     \
        } catch (const std::exception& _e) {                                  \
            ++g_failures;                                                     \
            std::printf("  FAIL [%s] %s:%d: unexpected exception from %s: %s\n", \
                        g_current_test.c_str(), __FILE__, __LINE__, #expr,    \
                        _e.what());                                           \
        }                                                                     \
    } while (0)

// ---------------------------------------------------------------------------
// Label / permutation utilities
// ---------------------------------------------------------------------------

// Find the permutation `perm` (perm[i] = B-label matched to A-label i) that
// maximises label agreement between two K-label vectors.
static std::vector<int> bestLabelPermutation(const std::vector<int>& a,
                                             const std::vector<int>& b, int K,
                                             double* agreement_out = nullptr) {
    std::vector<int> perm(K);
    std::iota(perm.begin(), perm.end(), 0);
    std::vector<int> best_perm = perm;
    long long best_score = -1;
    const long long n = static_cast<long long>(a.size());
    do {
        long long score = 0;
        for (std::size_t i = 0; i < a.size(); ++i) {
            if (perm[static_cast<std::size_t>(a[i])] == b[i]) ++score;
        }
        if (score > best_score) {
            best_score = score;
            best_perm = perm;
        }
    } while (std::next_permutation(perm.begin(), perm.end()));
    if (agreement_out != nullptr) {
        *agreement_out = static_cast<double>(best_score) / static_cast<double>(n);
    }
    return best_perm;
}

static double permutedResponsibilityDiff(const Matrix& RA, const Matrix& RB,
                                         const std::vector<int>& perm) {
    double max_diff = 0.0;
    const int K = static_cast<int>(perm.size());
    for (int i = 0; i < RA.rows(); ++i) {
        for (int k = 0; k < K; ++k) {
            max_diff = std::max(max_diff,
                                std::fabs(RA(i, k) - RB(i, perm[static_cast<std::size_t>(k)])));
        }
    }
    return max_diff;
}

// Assert every row of R is finite, non-negative and sums to 1 within tol.
static void checkResponsibilityMatrix(const Matrix& R, double tol = 1e-11) {
    CHECK(R.rows() > 0 && R.cols() > 0);
    for (int i = 0; i < R.rows(); ++i) {
        double sum = 0.0;
        for (int k = 0; k < R.cols(); ++k) {
            const double v = R(i, k);
            CHECK(std::isfinite(v));
            CHECK(v >= 0.0);
            sum += v;
        }
        CHECK_NEAR(sum, 1.0, tol);
    }
}

static void checkHistoryMonotone(const std::vector<double>& h, double rel_tol = 1e-9) {
    CHECK(!h.empty());
    if (h.size() < 2) return;  // a single evaluated point is trivially non-decreasing
    for (std::size_t i = 1; i < h.size(); ++i) {
        const double slack = rel_tol * std::max(1.0, std::fabs(h[i - 1]));
        if (h[i] < h[i - 1] - slack) {
            ++g_failures;
            std::printf("  FAIL [monotone] step %zu: ll %.12g -> %.12g "
                        "(drop %.3g, slack %.3g)\n",
                        i, h[i - 1], h[i], h[i - 1] - h[i], slack);
        }
        ++g_checks;
    }
}

// ---------------------------------------------------------------------------
// Independent reference: classic scaled forward-backward with a test-local
// naive Gaussian log-density (explicit Gauss-Jordan inverse).
// ---------------------------------------------------------------------------
static Matrix gaussJordanInverse(const Matrix& A) {
    const int n = A.rows();
    Matrix M(n, 2 * n);
    for (int i = 0; i < n; ++i) {
        for (int j = 0; j < n; ++j) M(i, j) = A(i, j);
        M(i, n + i) = 1.0;
    }
    for (int col = 0; col < n; ++col) {
        int pivot = col;
        for (int r = col + 1; r < n; ++r) {
            if (std::fabs(M(r, col)) > std::fabs(M(pivot, col))) pivot = r;
        }
        for (int j = 0; j < 2 * n; ++j) std::swap(M(col, j), M(pivot, j));
        const double pv = M(col, col);
        CHECK(std::fabs(pv) > 1e-14);
        for (int j = 0; j < 2 * n; ++j) M(col, j) /= pv;
        for (int r = 0; r < n; ++r) {
            if (r == col) continue;
            const double factor = M(r, col);
            for (int j = 0; j < 2 * n; ++j) M(r, j) -= factor * M(col, j);
        }
    }
    Matrix inv(n, n);
    for (int i = 0; i < n; ++i)
        for (int j = 0; j < n; ++j) inv(i, j) = M(i, n + j);
    return inv;
}

static double naiveLogGaussian(const std::vector<double>& x,
                              const std::vector<double>& mu,
                              const Matrix& cov) {
    const int d = static_cast<int>(x.size());
    Matrix inv = gaussJordanInverse(cov);
    double mah = 0.0;
    for (int i = 0; i < d; ++i) {
        double row = 0.0;
        for (int j = 0; j < d; ++j) {
            row += inv(i, j) * (x[static_cast<std::size_t>(j)] - mu[static_cast<std::size_t>(j)]);
        }
        mah += (x[static_cast<std::size_t>(i)] - mu[static_cast<std::size_t>(i)]) * row;
    }
    Matrix L;
    double logdet = 0.0;
    CHECK(choleskyLower(cov, L));
    for (int i = 0; i < d; ++i) logdet += 2.0 * std::log(L(i, i));
    return -0.5 * (static_cast<double>(d) * kLogTwoPi + logdet + mah);
}

struct RefFbResult {
    Matrix gamma;
    double log_likelihood;
};

static RefFbResult scaledForwardBackwardReference(
    const Matrix& X, const std::vector<double>& pi, const Matrix& A,
    const std::vector<std::vector<double>>& means, const std::vector<Matrix>& covs) {
    const int T = X.rows();
    const int K = static_cast<int>(pi.size());

    Matrix B(T, K);  // raw densities
    for (int t = 0; t < T; ++t) {
        std::vector<double> x(static_cast<std::size_t>(X.cols()));
        for (int j = 0; j < X.cols(); ++j) x[static_cast<std::size_t>(j)] = X(t, j);
        for (int k = 0; k < K; ++k) {
            const double lp = naiveLogGaussian(x, means[static_cast<std::size_t>(k)],
                                              covs[static_cast<std::size_t>(k)]);
            B(t, k) = std::exp(lp);
        }
    }

    std::vector<double> scale(static_cast<std::size_t>(T), 1.0);
    Matrix alpha(T, K);
    for (int k = 0; k < K; ++k) alpha(0, k) = pi[static_cast<std::size_t>(k)] * B(0, k);
    scale[0] = 0.0;
    for (int k = 0; k < K; ++k) scale[0] += alpha(0, k);
    for (int k = 0; k < K; ++k) alpha(0, k) /= scale[0];

    for (int t = 1; t < T; ++t) {
        for (int k = 0; k < K; ++k) {
            double v = 0.0;
            for (int j = 0; j < K; ++j) v += alpha(t - 1, j) * A(j, k);
            alpha(t, k) = v * B(t, k);
        }
        scale[static_cast<std::size_t>(t)] = 0.0;
        for (int k = 0; k < K; ++k) scale[static_cast<std::size_t>(t)] += alpha(t, k);
        for (int k = 0; k < K; ++k) alpha(t, k) /= scale[static_cast<std::size_t>(t)];
    }

    Matrix beta(T, K, 1.0);
    for (int t = T - 2; t >= 0; --t) {
        for (int j = 0; j < K; ++j) {
            double v = 0.0;
            for (int k = 0; k < K; ++k) {
                v += A(j, k) * B(t + 1, k) * beta(t + 1, k);
            }
            beta(t, j) = v / scale[static_cast<std::size_t>(t + 1)];
        }
    }

    RefFbResult res;
    res.gamma = Matrix(T, K);
    res.log_likelihood = 0.0;
    for (double s : scale) res.log_likelihood += std::log(s);
    for (int t = 0; t < T; ++t) {
        double sum = 0.0;
        for (int k = 0; k < K; ++k) {
            res.gamma(t, k) = alpha(t, k) * beta(t, k);
            sum += res.gamma(t, k);
        }
        for (int k = 0; k < K; ++k) res.gamma(t, k) /= sum;
    }
    return res;
}

// Random PD covariance with controlled eigenvalue range and random orientation.
static Matrix randomPdCovariance(Rng& rng, int d, double log_lam_min, double log_lam_max) {
    // Random orthogonal-ish Q via Gram-Schmidt on random vectors.
    Matrix Q(d, d);
    for (int j = 0; j < d; ++j) {
        for (int i = 0; i < d; ++i) Q(i, j) = rng.uniform01() * 2.0 - 1.0;
        for (int k = 0; k < j; ++k) {
            double dot = 0.0;
            for (int i = 0; i < d; ++i) dot += Q(i, j) * Q(i, k);
            for (int i = 0; i < d; ++i) Q(i, j) -= dot * Q(i, k);
        }
        double norm = 0.0;
        for (int i = 0; i < d; ++i) norm += Q(i, j) * Q(i, j);
        norm = std::sqrt(norm);
        for (int i = 0; i < d; ++i) Q(i, j) /= norm;
    }
    Matrix C(d, d, 0.0);
    for (int k = 0; k < d; ++k) {
        const double u = rng.uniform01();
        const double log_lam = log_lam_min + u * (log_lam_max - log_lam_min);
        const double lam = std::exp(log_lam);
        for (int i = 0; i < d; ++i) {
            for (int j = 0; j < d; ++j) C(i, j) += lam * Q(i, k) * Q(j, k);
        }
    }
    return C;
}

// ---------------------------------------------------------------------------
// Test cases
// ---------------------------------------------------------------------------

static void test_matrix_primitives() {
    g_current_test = "matrix_primitives";
    Rng rng(101);
    const int d = 5;
    Matrix A(d, d);
    for (int i = 0; i < d; ++i)
        for (int j = 0; j < d; ++j) A(i, j) = rng.uniform01() - 0.5;
    Matrix Pd = A * A.transposed();
    for (int i = 0; i < d; ++i) Pd(i, i) += 1.0;

    Matrix L;
    CHECK(choleskyLower(Pd, L));
    Matrix recon = L * L.transposed();
    for (int i = 0; i < d; ++i)
        for (int j = 0; j < d; ++j) CHECK_NEAR(recon(i, j), Pd(i, j), 1e-12);

    std::vector<double> b(d), y_solved;
    for (int i = 0; i < d; ++i) b[static_cast<std::size_t>(i)] = rng.normal();
    y_solved = solveLowerTriangular(L, b);
    for (int i = 0; i < d; ++i) {
        double lhs = 0.0;
        for (int j = 0; j <= i; ++j) lhs += L(i, j) * y_solved[static_cast<std::size_t>(j)];
        CHECK_NEAR(lhs, b[static_cast<std::size_t>(i)], 1e-12);
    }

    // Known diagonal eigen problem.
    Matrix diag = Matrix::zeros(3, 3);
    diag(0, 0) = 3.0; diag(1, 1) = 1.0; diag(2, 2) = 2.0;
    EigenSymmetric eig = jacobiEigenSymmetric(diag);
    CHECK_NEAR(eig.values[0], 1.0, 1e-12);
    CHECK_NEAR(eig.values[1], 2.0, 1e-12);
    CHECK_NEAR(eig.values[2], 3.0, 1e-12);

    // Exact rank-1 (collinear) covariance must stabilise to a PD factor.
    Matrix rank1(4, 4, 0.0);
    const std::array<double, 4> v = {1.0, 2.0, 3.0, 4.0};
    for (int i = 0; i < 4; ++i)
        for (int j = 0; j < 4; ++j) rank1(i, j) = v[i] * v[j];
    Matrix sc, chol;
    double logdet = 0.0;
    CHECK(stabilizeCovariance(rank1, 1e-12, 1e-18, sc, chol, logdet));
    CHECK(sc.allFinite() && chol.allFinite() && std::isfinite(logdet));
    for (int i = 0; i < 4; ++i) CHECK(chol(i, i) > 0.0);
    // Density at a point far along the null direction must stay finite.
    GaussianEmission ge(std::vector<double>{0, 0, 0, 0}, rank1);
    const double lp = ge.logDensity(std::vector<double>{1e6, 2e6, 3e6, 4e6});
    CHECK(std::isfinite(lp));

    // All-zero covariance (identical points) must not crash / NaN.
    Matrix zero_cov = Matrix::zeros(2, 2);
    GaussianEmission zero_ge(std::vector<double>{0.0, 0.0}, zero_cov);
    CHECK(std::isfinite(zero_ge.logDensity(std::vector<double>{0.0, 0.0})));
    CHECK(std::isfinite(zero_ge.logDensity(std::vector<double>{1.0, 1.0})));

    // Gaussian log-density vs explicit-inverse naive formula.
    Matrix cov = randomPdCovariance(rng, 3, std::log(1e-4), std::log(1e2));
    std::vector<double> mu = {0.5, -1.0, 2.0};
    GaussianEmission ge2(mu, cov);
    std::vector<double> x = {0.2, -0.7, 1.5};
    CHECK_NEAR(ge2.logDensity(x), naiveLogGaussian(x, mu, cov), 1e-8);

    // Non-finite input is rejected, not propagated.
    Matrix bad(2, 2);
    bad(0, 0) = std::numeric_limits<double>::quiet_NaN();
    CHECK_THROWS(GaussianMixture().fit(bad));
}

static std::vector<BlobSpec> cleanThreeBlobs(int d = 2, std::uint64_t seed = 42) {
    (void)seed;
    std::vector<BlobSpec> blobs;
    if (d == 2) {
        blobs = {
            {{{0.0, 0.0}}, Matrix::identity(2).scaled(0.25), 300, 0},
            {{{5.0, 5.0}}, Matrix::identity(2).scaled(0.40), 300, 1},
            {{{-5.0, 5.0}}, Matrix::identity(2).scaled(0.30), 300, 2},
        };
    } else {
        blobs = {
            {std::vector<double>(d, 0.0), Matrix::identity(d).scaled(0.25), 300, 0},
            {std::vector<double>(d, 1.0), Matrix::identity(d).scaled(0.40), 300, 1},
            {[&] { std::vector<double> m(d, 0.0); m[0] = -5; m[1] = 5; return m; }(),
             Matrix::identity(d).scaled(0.30), 300, 2},
        };
    }
    return blobs;
}

static void test_gmm_recovery_and_invariants() {
    g_current_test = "gmm_recovery";
    std::vector<int> truth;
    Matrix X = makeBlobs(cleanThreeBlobs(2), truth, 42);

    GmmOptions opt;
    opt.k = 3;
    opt.max_iter = 100;
    GaussianMixture model(opt);
    model.fit(X);

    CHECK(model.fitted() && model.converged());
    CHECK(model.iterations() >= 1);
    checkHistoryMonotone(model.logLikelihoodHistory());
    checkHistoryMonotone(model.logLikelihoodHistoryStandardized());
    // The deterministic warm start can already sit at the optimum for clean,
    // well-separated blobs; the invariant we require is non-decrease (checked
    // above).  The dedicated trajectory test asserts real progress.
    CHECK(model.logLikelihoodHistory().back() >=
          model.logLikelihoodHistory().front() -
              1e-9 * std::max(1.0, std::fabs(model.logLikelihoodHistory().front())));

    Matrix R = model.responsibilities(X);
    checkResponsibilityMatrix(R);
    CHECK_NEAR(model.lastNormalizationError(), 0.0, 1e-12);

    std::vector<int> labels = model.predict(X);
    double agreement = 0.0;
    std::vector<int> perm = bestLabelPermutation(labels, truth, 3, &agreement);
    CHECK(agreement >= 0.97);

    // Recovered means close to the generating ones after slot alignment.
    const std::vector<BlobSpec> true_blobs = cleanThreeBlobs(2);
    for (int i = 0; i < 3; ++i) {
        const int true_k = static_cast<int>(perm[static_cast<std::size_t>(i)]);  // model slot i -> truth
        const BlobSpec& spec = true_blobs.at(static_cast<std::size_t>(true_k));
        const auto& m = model.means()[static_cast<std::size_t>(i)];
        double dist = 0.0;
        for (int j = 0; j < 2; ++j) {
            const double dd = m[static_cast<std::size_t>(j)] - spec.mean[static_cast<std::size_t>(j)];
            dist += dd * dd;
        }
        CHECK(std::sqrt(dist) < 0.45);
    }

    // predict == argmax responsibilities.
    for (int i = 0; i < X.rows(); ++i) {
        int arg = 0;
        for (int k = 1; k < 3; ++k)
            if (R(i, k) > R(i, arg)) arg = k;
        CHECK(labels[static_cast<std::size_t>(i)] == arg);
    }

    // Determinism: identical fit reproduces identical history and labels.
    GaussianMixture model2(opt);
    model2.fit(X);
    CHECK(model2.logLikelihoodHistory() == model.logLikelihoodHistory());
    CHECK(model2.predict(X) == labels);
}

static void test_gmm_long_monotone_trajectory() {
    g_current_test = "gmm_monotone_trajectory";
    // Overlapping blobs so EM takes many real steps rather than one warm start.
    std::vector<int> truth;
    std::vector<BlobSpec> blobs = {
        {{{0.0, 0.0}}, Matrix::identity(2).scaled(1.2), 250, 0},
        {{{2.2, 0.6}}, Matrix::identity(2).scaled(1.0), 250, 1},
        {{{0.4, 2.4}}, Matrix::identity(2).scaled(1.1), 250, 2},
    };
    Matrix X = makeBlobs(blobs, truth, 7);

    GmmOptions opt;
    opt.k = 3;
    opt.max_iter = 60;
    opt.tolerance = 0.0;  // force the full trajectory
    GaussianMixture model(opt);
    model.fit(X);

    const auto& h = model.logLikelihoodHistory();
    CHECK(h.size() >= 4);
    checkHistoryMonotone(h, 1e-10);
    CHECK(h.back() > h.front() + 1.0);  // meaningful optimisation progress
    Matrix R = model.responsibilities(X);
    checkResponsibilityMatrix(R, 1e-11);
}

static void test_pathological_data() {
    g_current_test = "pathological_collinear_tiny";

    // 4-D data lying near a 2-D subspace (highly collinear features), plus a
    // fourth ultra-tight cluster with variance 1e-10 I.
    Rng rng(999);
    std::vector<int> truth;
    const int N0 = 260, N1 = 260, N2 = 260, Nt = 140;
    const int D = 4;
    Matrix X(N0 + N1 + N2 + Nt, D);
    // Projection B (4 x 2) with rank 2.
    const double B[4][2] = {{1.0, 0.0}, {2.0, 0.0}, {0.0, 1.0}, {1.0, 1.0}};
    const double centers[3][2] = {{0.0, 0.0}, {6.0, 1.0}, {-1.0, 6.0}};
    int row = 0;
    auto fillLatentBlob = [&](int n, const double c[2], int label) {
        for (int i = 0; i < n; ++i) {
            const double z1 = c[0] + rng.normal() * 0.6;
            const double z2 = c[1] + rng.normal() * 0.6;
            for (int j = 0; j < D; ++j) {
                const double noise = rng.normal() * 1e-4;  // near-exact collinearity
                X(row, j) = B[j][0] * z1 + B[j][1] * z2 + noise;
            }
            truth.push_back(label);
            ++row;
        }
    };
    fillLatentBlob(N0, centers[0], 0);
    fillLatentBlob(N1, centers[1], 1);
    fillLatentBlob(N2, centers[2], 2);
    // Ultra-tight cluster at (3, -3) latent -> projected; variance ~1e-10.
    for (int i = 0; i < Nt; ++i) {
        const double z1 = 3.0 + rng.normal() * 1e-5;
        const double z2 = -3.0 + rng.normal() * 1e-5;
        for (int j = 0; j < D; ++j) {
            X(row, j) = B[j][0] * z1 + B[j][1] * z2 + rng.normal() * 1e-6;
        }
        truth.push_back(3);
        ++row;
    }

    GmmOptions opt;
    opt.k = 4;
    opt.max_iter = 120;
    opt.tolerance = 1e-13;
    GaussianMixture model(opt);
    model.fit(X);

    for (const auto& h : {model.logLikelihoodHistory(),
                          model.logLikelihoodHistoryStandardized()}) {
        for (double v : h) CHECK(std::isfinite(v));
        checkHistoryMonotone(h, 1e-8);
    }
    for (const Matrix& c : model.covariances()) {
        CHECK(c.allFinite());
        for (int i = 0; i < c.rows(); ++i) CHECK(c(i, i) > 0.0);
    }
    Matrix R = model.responsibilities(X);
    checkResponsibilityMatrix(R, 1e-10);

    std::vector<int> labels = model.predict(X);
    double agree = 0.0;
    // perm[model_slot] = truth_label (best bijection).
    std::vector<int> perm = bestLabelPermutation(labels, truth, 4, &agree);
    std::vector<int> inv_perm(4);
    for (int m = 0; m < 4; ++m) inv_perm[static_cast<std::size_t>(perm[static_cast<std::size_t>(m)])] = m;
    CHECK(agree >= 0.90);

    // The ultra-tight cluster (truth label 3) must be identified as its own
    // model slot.
    int tight_hit = 0, tight_total = 0;
    const int tight_model_slot = inv_perm[3];
    for (int i = 0; i < X.rows(); ++i) {
        if (truth[static_cast<std::size_t>(i)] == 3) {
            ++tight_total;
            if (labels[static_cast<std::size_t>(i)] == tight_model_slot) ++tight_hit;
        }
    }
    CHECK(static_cast<double>(tight_hit) / tight_total >= 0.95);
    std::printf("    pathological: overall agree=%.4f tight-cluster recovery=%.4f "
                "(selected iters=%d)\n",
                agree, static_cast<double>(tight_hit) / tight_total, model.iterations());

    // Extreme single tight blob pair: variance 1e-20 in raw units.
    std::vector<int> t2;
    std::vector<BlobSpec> extreme = {
        {{{0.0, 0.0}}, Matrix::identity(2).scaled(1.0), 200, 0},
        {{{10.0, 10.0}}, Matrix::identity(2).scaled(1e-20), 100, 1},
    };
    Matrix Xe = makeBlobs(extreme, t2, 31);
    GmmOptions o2; o2.k = 2; o2.max_iter = 80;
    GaussianMixture m2(o2);
    m2.fit(Xe);
    CHECK(std::isfinite(m2.logLikelihood(Xe)));
    checkResponsibilityMatrix(m2.responsibilities(Xe), 1e-10);
    checkHistoryMonotone(m2.logLikelihoodHistory(), 1e-8);

    // A constant feature column must not cause division-by-zero / NaN.
    Matrix Xc(200, 3);
    for (int i = 0; i < 200; ++i) {
        Xc(i, 0) = (i < 100 ? 0.0 : 4.0) + rng.normal() * 0.1;
        Xc(i, 1) = 7.0;  // constant
        Xc(i, 2) = (i < 100 ? 1.0 : -1.0) + rng.normal() * 0.1;
    }
    GmmOptions o3; o3.k = 2;
    GaussianMixture m3(o3);
    m3.fit(Xc);
    CHECK(m3.responsibilities(Xc).allFinite());
    checkResponsibilityMatrix(m3.responsibilities(Xc), 1e-10);
}

static void test_scale_invariance() {
    g_current_test = "scale_invariance_gmm";
    std::vector<int> truth;
    const Matrix X = makeBlobs(cleanThreeBlobs(2), truth, 42);

    GmmOptions base;
    base.k = 3;
    base.max_iter = 100;
    base.tolerance = 1e-13;
    GaussianMixture ref(base);
    ref.fit(X);
    const Matrix R0 = ref.responsibilities(X);
    const std::vector<int> lab0 = ref.predict(X);
    const auto& hz0 = ref.logLikelihoodHistoryStandardized();

    const double factors[] = {1000.0, 0.001, -1.0, -1000.0, 2.718281828, 1e4};
    for (double c : factors) {
        Matrix Xc(X.rows(), X.cols());
        for (int i = 0; i < X.rows(); ++i)
            for (int j = 0; j < X.cols(); ++j) Xc(i, j) = c * X(i, j);

        GaussianMixture scaled(base);
        scaled.fit(Xc);
        const Matrix Rc = scaled.responsibilities(Xc);
        const std::vector<int> labc = scaled.predict(Xc);

        double part_agree = 0.0;
        // perm maps a scaled-run slot -> the reference-run slot.
        std::vector<int> perm = bestLabelPermutation(labc, lab0, 3, &part_agree);
        CHECK(part_agree == 1.0);  // deterministic equivariant init -> identical partition
        std::vector<int> invperm(3);
        for (int a = 0; a < 3; ++a) invperm[perm[static_cast<std::size_t>(a)]] = a;

        // Helper aligns R_A column k to R_B column perm[k]; here A=reference,
        // B=scaled, so use the inverse mapping.
        const double rdiff = permutedResponsibilityDiff(R0, Rc, invperm);
        CHECK_NEAR(rdiff, 0.0, 1e-8);

        const auto& hzc = scaled.logLikelihoodHistoryStandardized();
        const std::size_t ncmp = std::min(hz0.size(), hzc.size());
        double hdiff = 0.0;
        for (std::size_t i = 0; i < ncmp; ++i) {
            hdiff = std::max(hdiff, std::fabs(hz0[i] - hzc[i]));
        }
        CHECK_NEAR(hdiff, 0.0, 1e-7 * std::max(1.0, std::fabs(hz0.back())));
        CHECK_NEAR(hz0.back(), hzc.back(), 1e-9 * std::max(1.0, std::fabs(hz0.back())));

        // Change-of-variables identity for the input-space log-likelihood:
        // LL(cX) = LL(X) - N*D*log|c|  (the fitted models are equivariant).
        const double ll_shift = scaled.logLikelihood(Xc) - ref.logLikelihood(X);
        const double expected_shift =
            -static_cast<double>(X.rows()) * X.cols() * std::log(std::fabs(c));
        CHECK_NEAR(ll_shift, expected_shift,
                   1e-7 * std::max(1.0, std::fabs(expected_shift)));

        // Mapped parameters scale covariantly: mu_c = c mu, Cov_c = c^2 Cov.
        for (int k = 0; k < 3; ++k) {
            const int sc_slot = invperm[static_cast<std::size_t>(k)];
            for (int j = 0; j < 2; ++j) {
                CHECK_NEAR(scaled.means()[static_cast<std::size_t>(sc_slot)][static_cast<std::size_t>(j)],
                           c * ref.means()[static_cast<std::size_t>(k)][static_cast<std::size_t>(j)],
                           1e-6 * std::max(1.0, std::fabs(c) *
                                                    ref.means()[static_cast<std::size_t>(k)][static_cast<std::size_t>(j)]));
                for (int b = 0; b < 2; ++b) {
                    CHECK_NEAR(scaled.covariances()[static_cast<std::size_t>(sc_slot)](j, b),
                               c * c * ref.covariances()[static_cast<std::size_t>(k)](j, b),
                               1e-5 * std::max(1.0, c * c *
                                                         std::fabs(ref.covariances()[static_cast<std::size_t>(k)](j, b))));
                }
            }
        }

        std::printf("    scale c=%9.4g  partAgree=%.4f  RmaxDiff=%.2e  LLhistDiff=%.2e  "
                    "JacobianShift err=%.2e\n",
                    c, part_agree, rdiff, hdiff,
                    std::fabs(ll_shift - expected_shift));
    }

    // Bonus: independent per-dimension rescaling (stronger than the required
    // uniform scaling) must also preserve the partition thanks to per-feature
    // standardisation.
    Matrix Xd(X.rows(), X.cols());
    const double dj[2] = {1000.0, 0.01};
    for (int i = 0; i < X.rows(); ++i)
        for (int j = 0; j < 2; ++j) Xd(i, j) = dj[j] * X(i, j);
    GaussianMixture md(base);
    md.fit(Xd);
    const std::vector<int> labd = md.predict(Xd);
    double agree_d = 0.0;
    bestLabelPermutation(labd, lab0, 3, &agree_d);
    CHECK(agree_d >= 0.999);
}

static void test_hmm_long_sequence_oracle() {
    g_current_test = "hmm_long_sequence";
    const int T = 8000;
    const int K = 3;
    const int D = 3;
    Rng rng(2024);

    std::vector<double> pi = {0.5, 0.3, 0.2};
    Matrix A(K, K);
    A(0, 0) = 0.995; A(0, 1) = 0.003; A(0, 2) = 0.002;
    A(1, 0) = 0.004; A(1, 1) = 0.994; A(1, 2) = 0.002;
    A(2, 0) = 0.002; A(2, 1) = 0.003; A(2, 2) = 0.995;
    std::vector<std::vector<double>> means = {
        {0.0, 0.0, 0.0}, {5.0, -2.0, 1.0}, {-4.0, 4.0, -1.0}};
    std::vector<Matrix> covs = {
        Matrix::identity(D).scaled(0.30),
        Matrix::identity(D).scaled(0.60),
        Matrix::identity(D).scaled(1e-4),  // very tight state
    };

    std::vector<int> true_path;
    Matrix X = sampleHmmSequence(rng, pi, A, means, covs, T, &true_path);
    CHECK(X.allFinite());

    std::vector<GaussianEmission> emit;
    for (int k = 0; k < K; ++k)
        emit.emplace_back(means[static_cast<std::size_t>(k)], covs[static_cast<std::size_t>(k)]);
    GaussianHMM hmm(pi, A, std::move(emit));

    HmmPosterior post = hmm.forwardBackward(X);
    CHECK(std::isfinite(post.log_likelihood));
    CHECK_NEAR(post.max_normalization_error, 0.0, 1e-12);
    checkResponsibilityMatrix(post.gamma, 1e-11);
    CHECK(post.xi.size() == static_cast<std::size_t>(T - 1));
    for (const Matrix& xi : post.xi) {
        double s = 0.0;
        for (int i = 0; i < K; ++i)
            for (int j = 0; j < K; ++j) {
                CHECK(xi(i, j) >= 0.0);
                CHECK(std::isfinite(xi(i, j)));
                s += xi(i, j);
            }
        CHECK_NEAR(s, 1.0, 1e-10);
    }

    // No posterior collapse: clear emissions + sticky dynamics => most rows
    // are near one-hot and decoding recovers the generated path.
    int confident = 0;
    for (int t = 0; t < T; ++t) {
        double mx = 0.0;
        for (int k = 0; k < K; ++k) mx = std::max(mx, post.gamma(t, k));
        if (mx > 0.9) ++confident;
    }
    CHECK(static_cast<double>(confident) / T > 0.90);

    double vlog = 0.0;
    std::vector<int> path = hmm.viterbi(X, &vlog);
    CHECK(std::isfinite(vlog));
    int agree = 0;
    for (int t = 0; t < T; ++t)
        if (path[static_cast<std::size_t>(t)] == true_path[static_cast<std::size_t>(t)]) ++agree;
    CHECK(static_cast<double>(agree) / T > 0.90);

    // Independent scaled FB oracle (same true parameters).
    RefFbResult ref = scaledForwardBackwardReference(X, pi, A, means, covs);
    CHECK_NEAR(post.log_likelihood, ref.log_likelihood,
               1e-8 * std::max(1.0, std::fabs(ref.log_likelihood)));
    double gamma_diff = 0.0;
    for (int t = 0; t < T; ++t)
        for (int k = 0; k < K; ++k)
            gamma_diff = std::max(gamma_diff,
                                  std::fabs(post.gamma(t, k) - ref.gamma(t, k)));
    CHECK_NEAR(gamma_diff, 0.0, 1e-9);

    std::printf("    HMM T=%d ll=%.2f normErr=%.1e viterbiAgree=%.4f "
                "gammaOracleDiff=%.2e confident=%.4f\n",
                T, post.log_likelihood, post.max_normalization_error,
                static_cast<double>(agree) / T, gamma_diff,
                static_cast<double>(confident) / T);

    // Extreme length smoke: 30k steps must stay finite and fast-ish.
    const int T2 = 30000;
    Matrix X2 = sampleHmmSequence(rng, pi, A, means, covs, T2, nullptr);
    HmmPosterior post2 = hmm.forwardBackward(X2);
    CHECK(std::isfinite(post2.log_likelihood));
    CHECK_NEAR(post2.max_normalization_error, 0.0, 1e-11);
    checkResponsibilityMatrix(post2.gamma, 1e-10);
}

static void test_hmm_scale_equivariance() {
    g_current_test = "hmm_scale_equivariance";
    const int T = 1200, K = 3, D = 2;
    Rng rng(55);
    std::vector<double> pi = {0.4, 0.35, 0.25};
    Matrix A(K, K);
    A(0, 0) = 0.97; A(0, 1) = 0.02; A(0, 2) = 0.01;
    A(1, 0) = 0.02; A(1, 1) = 0.96; A(1, 2) = 0.02;
    A(2, 0) = 0.01; A(2, 1) = 0.02; A(2, 2) = 0.97;
    std::vector<std::vector<double>> means = {{0, 0}, {6, 0}, {0, 6}};
    std::vector<Matrix> covs = {Matrix::identity(D).scaled(0.2),
                                 Matrix::identity(D).scaled(0.3),
                                 Matrix::identity(D).scaled(0.05)};
    Matrix X = sampleHmmSequence(rng, pi, A, means, covs, T, nullptr);

    std::vector<GaussianEmission> emit0;
    for (int k = 0; k < K; ++k)
        emit0.emplace_back(means[static_cast<std::size_t>(k)], covs[static_cast<std::size_t>(k)]);
    GaussianHMM h0(pi, A, std::move(emit0));
    HmmPosterior p0 = h0.forwardBackward(X);
    std::vector<int> path0 = h0.viterbi(X);

    for (double c : {1000.0, -3.0, 0.001}) {
        Matrix Xc(T, D);
        for (int t = 0; t < T; ++t)
            for (int j = 0; j < D; ++j) Xc(t, j) = c * X(t, j);
        std::vector<std::vector<double>> mc(K, std::vector<double>(D));
        std::vector<Matrix> cc;
        for (int k = 0; k < K; ++k) {
            for (int j = 0; j < D; ++j) mc[static_cast<std::size_t>(k)][static_cast<std::size_t>(j)] =
                c * means[static_cast<std::size_t>(k)][static_cast<std::size_t>(j)];
            cc.push_back(covs[static_cast<std::size_t>(k)].scaled(c * c));
        }
        std::vector<GaussianEmission> emitc;
        for (int k = 0; k < K; ++k)
            emitc.emplace_back(mc[static_cast<std::size_t>(k)], cc[static_cast<std::size_t>(k)]);
        GaussianHMM hc(pi, A, std::move(emitc));
        HmmPosterior pc = hc.forwardBackward(Xc);
        double gd = 0.0;
        for (int t = 0; t < T; ++t)
            for (int k = 0; k < K; ++k)
                gd = std::max(gd, std::fabs(p0.gamma(t, k) - pc.gamma(t, k)));
        CHECK_NEAR(gd, 0.0, 1e-9);
        std::vector<int> pathc = hc.viterbi(Xc);
        CHECK(pathc == path0);
        // LL shifts by the per-frame Jacobian constant.
        CHECK_NEAR(pc.log_likelihood - p0.log_likelihood,
                   -static_cast<double>(T) * D * std::log(std::fabs(c)),
                   1e-7 * std::max(1.0, std::fabs(T * D * std::log(std::fabs(c)))));
        std::printf("    HMM scale c=%9.4g gammaDiff=%.2e pathIdentical=%d\n",
                    c, gd, pathc == path0);
    }
}

static void test_hmm_bw_learning() {
    g_current_test = "hmm_baum_welch";
    const int T = 2000, K = 3, D = 2;
    Rng rng(808);
    std::vector<double> pi = {0.4, 0.3, 0.3};
    Matrix A(K, K);
    A(0, 0) = 0.98; A(0, 1) = 0.015; A(0, 2) = 0.005;
    A(1, 0) = 0.01; A(1, 1) = 0.97; A(1, 2) = 0.02;
    A(2, 0) = 0.02; A(2, 1) = 0.01; A(2, 2) = 0.97;
    std::vector<std::vector<double>> means = {{0.0, 0.0}, {4.5, 1.0}, {-3.5, 4.0}};
    std::vector<Matrix> covs = {Matrix::identity(D).scaled(0.35),
                                 Matrix::identity(D).scaled(0.5),
                                 Matrix::identity(D).scaled(0.25)};
    std::vector<int> truth;
    Matrix X = sampleHmmSequence(rng, pi, A, means, covs, T, &truth);

    HmmOptions opt;
    opt.k = K;
    opt.max_iter = 80;
    opt.tolerance = 1e-12;
    GaussianHMM hmm;
    hmm.fit(X, opt);
    CHECK(hmm.fitted() && hmm.converged());
    checkHistoryMonotone(hmm.logLikelihoodHistory(), 1e-9);
    CHECK(hmm.logLikelihoodHistory().back() > hmm.logLikelihoodHistory().front());

    HmmPosterior post = hmm.forwardBackward(X);
    checkResponsibilityMatrix(post.gamma, 1e-10);
    CHECK_NEAR(post.max_normalization_error, 0.0, 1e-12);

    std::vector<int> decoded = hmm.viterbi(X);
    double agree = 0.0;
    std::vector<int> perm = bestLabelPermutation(decoded, truth, K, &agree);
    CHECK(agree >= 0.85);

    // Learned transition is sticky and close to the generating one after slot
    // alignment.
    const Matrix& Ah = hmm.transition();
    double diag_err = 0.0;
    for (int k = 0; k < K; ++k) {
        const int tk = perm[static_cast<std::size_t>(k)];  // decoded slot k -> truth tk
        diag_err = std::max(diag_err, std::fabs(Ah(k, k) - A(tk, tk)));
    }
    CHECK(diag_err < 0.08);
    for (int i = 0; i < K; ++i) {
        double rs = 0.0;
        for (int j = 0; j < K; ++j) rs += Ah(i, j);
        CHECK_NEAR(rs, 1.0, 1e-10);
    }
    for (const auto& e : hmm.emissions()) CHECK(e.mean.size() == static_cast<std::size_t>(D));

    // Multi-sequence fit path.
    Matrix X2 = sampleHmmSequence(rng, pi, A, means, covs, 600, nullptr);
    Matrix X3 = sampleHmmSequence(rng, pi, A, means, covs, 700, nullptr);
    GaussianHMM hmm2;
    HmmOptions opt2 = opt;
    opt2.max_iter = 40;
    CHECK_NO_THROW(hmm2.fit(std::vector<Matrix>{X, X2, X3}, opt2));
    checkHistoryMonotone(hmm2.logLikelihoodHistory(), 1e-8);
    CHECK(hmm2.forwardBackward(X2).gamma.allFinite());

    std::printf("    BW iters=%d ll %.2f -> %.2f viterbiAgree=%.4f transDiagErr=%.3f\n",
                hmm.iterations(), hmm.logLikelihoodHistory().front(),
                hmm.logLikelihoodHistory().back(), agree, diag_err);
}

static void test_random_stress() {
    g_current_test = "random_stress";
    Rng master(20261210);
    int gmm_cases = 0;
    for (int tc = 0; tc < 60; ++tc) {
        Rng rng(master.nextU64());
        const int D = 1 + static_cast<int>(rng.uniform01() * 5.0);  // 1..5
        const int K = 1 + static_cast<int>(rng.uniform01() * 4.0);   // 1..4
        std::vector<BlobSpec> blobs;
        std::vector<int> truth;
        for (int k = 0; k < K; ++k) {
            std::vector<double> mean(D);
            for (int j = 0; j < D; ++j) mean[static_cast<std::size_t>(j)] =
                (rng.uniform01() * 2.0 - 1.0) * 6.0;
            Matrix cov;
            const int kind = static_cast<int>(rng.uniform01() * 3.0);
            if (kind == 0) {
                // Extreme variance disparity.
                cov = randomPdCovariance(rng, D, std::log(1e-8), std::log(1e3));
            } else if (kind == 1 && D >= 2) {
                // Collinear / rank-deficient covariance.
                std::vector<double> v(D);
                for (double& x : v) x = rng.normal();
                cov = Matrix(D, D, 0.0);
                const double scale = std::exp(rng.uniform01() * std::log(1e4));
                for (int i = 0; i < D; ++i)
                    for (int j = 0; j < D; ++j) cov(i, j) = scale * v[i] * v[j];
            } else {
                cov = randomPdCovariance(rng, D, std::log(1e-2), std::log(1e1));
            }
            const int n = 40 + static_cast<int>(rng.uniform01() * 90.0);
            blobs.push_back({mean, cov, n, k});
        }
        Matrix X = makeBlobs(blobs, truth, static_cast<std::uint64_t>(rng.nextU64()));

        // Random uniform rescaling, including extreme factors.
        const double c_choices[] = {1.0, 1e-3, 1e3, -1.0, 1e6};
        const double c = c_choices[static_cast<int>(rng.uniform01() * 5.0)];
        if (c != 1.0) {
            for (int i = 0; i < X.rows(); ++i)
                for (int j = 0; j < D; ++j) X(i, j) *= c;
        }

        GmmOptions opt;
        opt.k = K;
        opt.n_init = 2;  // stress coverage vs runtime
        opt.max_iter = 50;
        opt.tolerance = 1e-11;
        opt.seed = rng.nextU64();
        GaussianMixture model(opt);
        bool ok = true;
        try {
            model.fit(X);
        } catch (const std::exception& e) {
            ok = false;
            std::printf("  FAIL [stress gmm tc=%d] threw: %s\n", tc, e.what());
        }
        CHECK(ok);
        if (!ok) continue;
        ++gmm_cases;

        for (double h : model.logLikelihoodHistory()) CHECK(std::isfinite(h));
        checkHistoryMonotone(model.logLikelihoodHistory(), 1e-7);
        Matrix R = model.responsibilities(X);
        CHECK(R.allFinite());
        checkResponsibilityMatrix(R, 1e-9);
        for (int i = 0; i < X.rows(); ++i) {
            const int lab = model.predict(X)[static_cast<std::size_t>(i)];
            CHECK(lab >= 0 && lab < K);
        }
        for (const Matrix& covm : model.covariances()) {
            CHECK(covm.allFinite());
        }
    }

    int hmm_cases = 0;
    for (int tc = 0; tc < 24; ++tc) {
        Rng rng(master.nextU64());
        const int D = 1 + static_cast<int>(rng.uniform01() * 3.0);
        const int K = 2 + static_cast<int>(rng.uniform01() * 2.0);  // 2..3
        const int T = 150 + static_cast<int>(rng.uniform01() * 400.0);
        std::vector<double> pi(K, 1.0 / K);
        Matrix A(K, K, 0.0);
        for (int i = 0; i < K; ++i) {
            double diag = 0.85 + rng.uniform01() * 0.13;
            A(i, i) = diag;
            double rest = 1.0 - diag;
            for (int j = 0; j < K; ++j)
                if (j != i) A(i, j) = rest / (K - 1);
        }
        std::vector<std::vector<double>> means(K, std::vector<double>(D));
        std::vector<Matrix> covs;
        for (int k = 0; k < K; ++k) {
            for (int j = 0; j < D; ++j) means[static_cast<std::size_t>(k)][static_cast<std::size_t>(j)] =
                rng.normal() * 4.0;
            covs.push_back(randomPdCovariance(rng, D, std::log(1e-3), std::log(2.0)));
        }
        Matrix X = sampleHmmSequence(rng, pi, A, means, covs, T, nullptr);
        HmmOptions opt;
        opt.k = K;
        opt.max_iter = 25;
        opt.tolerance = 1e-9;
        GaussianHMM hmm;
        bool ok = true;
        try {
            hmm.fit(X, opt);
            HmmPosterior post = hmm.forwardBackward(X);
            CHECK(std::isfinite(post.log_likelihood));
            checkResponsibilityMatrix(post.gamma, 1e-9);
            CHECK(hmm.viterbi(X).size() == static_cast<std::size_t>(T));
        } catch (const std::exception& e) {
            ok = false;
            std::printf("  FAIL [stress hmm tc=%d] threw: %s\n", tc, e.what());
        }
        CHECK(ok);
        if (ok) {
            ++hmm_cases;
            checkHistoryMonotone(hmm.logLikelihoodHistory(), 1e-7);
        }
    }
    std::printf("    stress completed: %d GMM cases, %d HMM cases, all invariants held\n",
                gmm_cases, hmm_cases);
    CHECK(gmm_cases == 60);
    CHECK(hmm_cases == 24);
}

static void test_csv_io() {
    g_current_test = "csv_io";
    const std::string path = "/tmp/gmh_test_data.csv";
    {
        std::ofstream out(path);
        out << "f1,f2,f3\n";
        out << "1.0,2.0,3.0\n";
        out << "4.0,5.0,6.0\n";
        out << "7.0,8.0,9.0\n";
    }
    Matrix X = readCsvMatrix(path);
    CHECK(X.rows() == 3 && X.cols() == 3);
    CHECK_NEAR(X(1, 2), 6.0, 1e-15);

    writeCsvMatrix("/tmp/gmh_test_out.csv", X);
    Matrix Y = readCsvMatrix("/tmp/gmh_test_out.csv");
    CHECK_NEAR(Y(2, 0), 7.0, 1e-12);

    CHECK_THROWS(readCsvMatrix("/tmp/gmh_does_not_exist_xyz.csv"));
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

struct TestCase {
    const char* name;
    std::function<void()> fn;
};

int main() {
    const std::vector<TestCase> tests = {
        {"matrix_primitives", test_matrix_primitives},
        {"gmm_recovery_invariants", test_gmm_recovery_and_invariants},
        {"gmm_monotone_trajectory", test_gmm_long_monotone_trajectory},
        {"pathological_data", test_pathological_data},
        {"scale_invariance", test_scale_invariance},
        {"hmm_long_sequence_oracle", test_hmm_long_sequence_oracle},
        {"hmm_scale_equivariance", test_hmm_scale_equivariance},
        {"hmm_baum_welch", test_hmm_bw_learning},
        {"random_stress", test_random_stress},
        {"csv_io", test_csv_io},
    };

    std::printf("gmm_hmm invariant test suite (%zu cases)\n", tests.size());
    for (const TestCase& tc : tests) {
        const int before = g_failures;
        std::printf("\n=== %s ===\n", tc.name);
        try {
            tc.fn();
        } catch (const std::exception& e) {
            ++g_failures;
            std::printf("  FAIL [%s] uncaught exception: %s\n", tc.name, e.what());
        } catch (...) {
            ++g_failures;
            std::printf("  FAIL [%s] unknown exception\n", tc.name);
        }
        std::printf("  -> %s\n", g_failures == before ? "PASS" : "FAILURES");
    }

    std::printf("\n==================================================\n");
    std::printf("checks=%d failures=%d\n", g_checks, g_failures);
    if (g_failures == 0) {
        std::printf("ALL TESTS PASSED\n");
        return 0;
    }
    std::printf("TEST SUITE FAILED\n");
    return 1;
}

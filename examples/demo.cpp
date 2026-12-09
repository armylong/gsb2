// End-to-end demonstration and self-verification of gmm_hmm.
//
// Runs the five scenarios called out in the task prompt and prints concrete
// numerical evidence:
//   1. multi-dimensional GMM recovery on well-separated blobs;
//   2. pathological data: near-exact collinearity + ultra-tight cluster +
//      constant feature column;
//   3. uniform scale invariance (metres -> millimetres, negative and tiny
//      factors) with partition / responsibility / likelihood checks;
//   4. a thousands-of-steps HMM with a near-zero-variance state: log-domain
//      forward-backward, normalisation error and Viterbi recovery, plus
//      Baum-Welch monotonic learning;
//   5. a deterministic random stress batch.
//
// The process exits non-zero if any internal invariant check fails, so it can
// be used as a smoke/acceptance gate (`./gmm_hmm_demo`).

#include <gmm_hmm/gmm_hmm.hpp>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <functional>
#include <numeric>
#include <string>
#include <vector>

using namespace gmh;

namespace {

int g_failures = 0;
int g_checks = 0;

void check(bool cond, const std::string& what) {
    ++g_checks;
    if (!cond) {
        ++g_failures;
        std::printf("  [FAIL] %s\n", what.c_str());
    }
}

// Best bijection between two K-label vectors: perm[a-label] = b-label.
std::vector<int> bestPerm(const std::vector<int>& a, const std::vector<int>& b, int K,
                          double* agreement = nullptr) {
    std::vector<int> p(K);
    std::iota(p.begin(), p.end(), 0);
    std::vector<int> best = p;
    long long best_score = -1;
    do {
        long long s = 0;
        for (std::size_t i = 0; i < a.size(); ++i)
            if (p[static_cast<std::size_t>(a[i])] == b[i]) ++s;
        if (s > best_score) {
            best_score = s;
            best = p;
        }
    } while (std::next_permutation(p.begin(), p.end()));
    if (agreement) *agreement = static_cast<double>(best_score) / static_cast<double>(a.size());
    return best;
}

double respDiffAligned(const Matrix& RA, const Matrix& RB, const std::vector<int>& map_a_to_b) {
    double md = 0.0;
    const int K = static_cast<int>(map_a_to_b.size());
    for (int i = 0; i < RA.rows(); ++i)
        for (int k = 0; k < K; ++k)
            md = std::max(md, std::fabs(RA(i, k) - RB(i, map_a_to_b[static_cast<std::size_t>(k)])));
    return md;
}

void printHeader(const std::string& title) {
    std::printf("\n======================================================================\n");
    std::printf("  %s\n", title.c_str());
    std::printf("======================================================================\n");
}

std::vector<BlobSpec> cleanBlobsForDemo();

// ---------------------------------------------------------------------------
// Scenario 1: basic multi-dimensional GMM recovery + monotone EM
// ---------------------------------------------------------------------------
void scenarioBasicGmm() {
    printHeader("Scenario 1: 3-component 2-D Gaussian mixture, EM recovery");
    std::vector<int> truth;
    std::vector<BlobSpec> blobs = {
        {{{0.0, 0.0}}, Matrix::identity(2).scaled(0.25), 300, 0},
        {{{5.0, 5.0}}, Matrix::identity(2).scaled(0.40), 300, 1},
        {{{-5.0, 5.0}}, Matrix::identity(2).scaled(0.30), 300, 2},
    };
    Matrix X = makeBlobs(blobs, truth, 42);

    GmmOptions opt;
    opt.k = 3;
    opt.verbose = false;
    GaussianMixture model(opt);
    model.fit(X);

    const auto& h = model.logLikelihoodHistory();
    std::printf("  EM iterations (selected restart): %d, converged=%d, history points=%zu\n",
                model.iterations(), static_cast<int>(model.converged()), h.size());
    std::printf("  log-likelihood (input units): start=%.6f final=%.6f\n", h.front(), h.back());
    double min_delta = std::numeric_limits<double>::infinity();
    bool monotone = true;
    for (std::size_t i = 1; i < h.size(); ++i) {
        min_delta = std::min(min_delta, h[i] - h[i - 1]);
        if (h[i] < h[i - 1] - 1e-9 * std::max(1.0, std::fabs(h[i - 1]))) monotone = false;
    }
    std::printf("  min adjacent LL delta = %.3e; monotone(non-decreasing)=%s\n",
                min_delta == std::numeric_limits<double>::infinity() ? 0.0 : min_delta,
                monotone ? "YES" : "NO");
    check(monotone, "GMM LL history must be non-decreasing");

    Matrix R = model.responsibilities(X);
    double max_err = 0.0;
    for (int i = 0; i < R.rows(); ++i) {
        double s = 0.0;
        for (int k = 0; k < R.cols(); ++k) {
            check(R(i, k) >= 0.0 && std::isfinite(R(i, k)), "responsibility finite/non-negative");
            s += R(i, k);
        }
        max_err = std::max(max_err, std::fabs(s - 1.0));
    }
    std::printf("  max responsibility row-sum error = %.3e\n", max_err);
    check(max_err < 1e-12, "responsibility normalization error < 1e-12");

    std::vector<int> labels = model.predict(X);
    double agree = 0.0;
    bestPerm(labels, truth, 3, &agree);
    std::printf("  assignment agreement with ground truth (best label permutation) = %.4f\n", agree);
    check(agree >= 0.97, "basic GMM recovers >=97%% of labels");
}

// ---------------------------------------------------------------------------
// Scenario 2: collinear features + ultra-tight cluster + constant column
// ---------------------------------------------------------------------------
void scenarioPathological() {
    printHeader("Scenario 2: collinear 4-D features + 1e-5-std cluster + constant column");
    Rng rng(999);
    std::vector<int> truth;
    const int N0 = 260, N1 = 260, N2 = 260, Nt = 140, D = 4;
    Matrix X(N0 + N1 + N2 + Nt, D);
    const double B[4][2] = {{1, 0}, {2, 0}, {0, 1}, {1, 1}};
    const double ctr[3][2] = {{0, 0}, {6, 1}, {-1, 6}};
    int row = 0;
    auto fillBlob = [&](int n, const double c[2], int label, double spread, double noise) {
        for (int i = 0; i < n; ++i) {
            const double z1 = c[0] + rng.normal() * spread;
            const double z2 = c[1] + rng.normal() * spread;
            for (int j = 0; j < D; ++j)
                X(row, j) = B[j][0] * z1 + B[j][1] * z2 + rng.normal() * noise;
            truth.push_back(label);
            ++row;
        }
    };
    fillBlob(N0, ctr[0], 0, 0.6, 1e-4);
    fillBlob(N1, ctr[1], 1, 0.6, 1e-4);
    fillBlob(N2, ctr[2], 2, 0.6, 1e-4);
    for (int i = 0; i < Nt; ++i) {
        const double z1 = 3.0 + rng.normal() * 1e-5;
        const double z2 = -3.0 + rng.normal() * 1e-5;
        for (int j = 0; j < D; ++j)
            X(row, j) = B[j][0] * z1 + B[j][1] * z2 + rng.normal() * 1e-6;
        truth.push_back(3);
        ++row;
    }

    GmmOptions opt;
    opt.k = 4;
    opt.max_iter = 150;
    GaussianMixture model(opt);
    model.fit(X);  // must not throw / NaN

    bool finite_params = true;
    for (double v : model.logLikelihoodHistory()) finite_params &= std::isfinite(v);
    for (const Matrix& c : model.covariances()) {
        finite_params &= c.allFinite();
        for (int i = 0; i < c.rows(); ++i) finite_params &= c(i, i) > 0.0;
    }
    check(finite_params, "pathological fit: all LL/covariance values finite and PD");

    Matrix R = model.responsibilities(X);
    check(R.allFinite(), "pathological responsibilities finite");
    double norm_err = 0;
    for (int i = 0; i < R.rows(); ++i) {
        double s = 0;
        for (int k = 0; k < R.cols(); ++k) s += R(i, k);
        norm_err = std::max(norm_err, std::fabs(s - 1));
    }
    check(norm_err < 1e-10, "pathological normalization error tiny");

    std::vector<int> labels = model.predict(X);
    double agree = 0;
    std::vector<int> perm = bestPerm(labels, truth, 4, &agree);
    std::vector<int> inv(4);
    for (int m = 0; m < 4; ++m) inv[perm[static_cast<std::size_t>(m)]] = m;
    int tight_hit = 0;
    for (int i = 0; i < X.rows(); ++i)
        if (truth[static_cast<std::size_t>(i)] == 3 &&
            labels[static_cast<std::size_t>(i)] == inv[3])
            ++tight_hit;
    const double tight_recall = static_cast<double>(tight_hit) / Nt;
    std::printf("  overall agreement=%.4f  ultra-tight cluster recall=%.4f  normErr=%.2e\n",
                agree, tight_recall, norm_err);
    check(agree >= 0.95, "pathological overall recovery >=95%");
    check(tight_recall >= 0.98, "ultra-tight cluster recovered >=98%");

    // Constant feature column.
    Matrix Xc(160, 3);
    for (int i = 0; i < 160; ++i) {
        Xc(i, 0) = (i < 80 ? 0.0 : 4.0) + rng.normal() * 0.1;
        Xc(i, 1) = 7.0;
        Xc(i, 2) = (i < 80 ? 1.0 : -1.0) + rng.normal() * 0.1;
    }
    GmmOptions o3;
    o3.k = 2;
    GaussianMixture m3(o3);
    m3.fit(Xc);
    check(m3.responsibilities(Xc).allFinite(), "constant-column data does not produce NaN");
    std::printf("  constant-column case: OK (scale fallback engaged)\n");
}

// ---------------------------------------------------------------------------
// Scenario 3: scale invariance across units and signs
// ---------------------------------------------------------------------------
void scenarioScaleInvariance() {
    printHeader("Scenario 3: uniform scale invariance (m -> mm, negative, tiny)");
    std::vector<int> truth;
    const Matrix X = makeBlobs(cleanBlobsForDemo(), truth, 42);

    GmmOptions base;
    base.k = 3;
    base.tolerance = 1e-13;
    GaussianMixture ref(base);
    ref.fit(X);
    const Matrix R0 = ref.responsibilities(X);
    const std::vector<int> lab0 = ref.predict(X);
    const auto& hz0 = ref.logLikelihoodHistoryStandardized();

    const double factors[] = {1000.0, 0.001, -1.0, -1000.0, 2.71828, 1e5};
    bool all_ok = true;
    for (double c : factors) {
        Matrix Xc(X.rows(), X.cols());
        for (int i = 0; i < X.rows(); ++i)
            for (int j = 0; j < X.cols(); ++j) Xc(i, j) = c * X(i, j);
        GaussianMixture sc(base);
        sc.fit(Xc);
        const Matrix Rc = sc.responsibilities(Xc);
        const std::vector<int> labc = sc.predict(Xc);

        double agree = 0;
        std::vector<int> perm_sc_to_ref = bestPerm(labc, lab0, 3, &agree);
        std::vector<int> inv(3);
        for (int a = 0; a < 3; ++a) inv[perm_sc_to_ref[static_cast<std::size_t>(a)]] = a;
        const double rdiff = respDiffAligned(R0, Rc, inv);

        const auto& hz = sc.logLikelihoodHistoryStandardized();
        double hdiff = 0;
        const std::size_t ncmp = std::min(hz0.size(), hz.size());
        for (std::size_t i = 0; i < ncmp; ++i) hdiff = std::max(hdiff, std::fabs(hz0[i] - hz[i]));

        const double shift_ll = sc.logLikelihood(Xc) - ref.logLikelihood(X);
        const double expected = -static_cast<double>(X.rows()) * X.cols() * std::log(std::fabs(c));
        const double jac_err = std::fabs(shift_ll - expected);

        std::printf("  c=%9.4g | partition agree=%.4f (exact=%s) | maxRespDiff=%.2e | "
                    "stdLLhistDiff=%.2e | Jacobian err=%.2e\n",
                    c, agree, agree == 1.0 ? "YES" : "NO", rdiff, hdiff, jac_err);

        const bool ok = agree == 1.0 && rdiff < 1e-8 &&
                        hdiff < 1e-7 * std::max(1.0, std::fabs(hz0.back())) &&
                        jac_err < 1e-6 * std::max(1.0, std::fabs(expected));
        all_ok &= ok;
        check(ok, "scale factor " + std::to_string(c) + " preserves partition/responsibilities/LL");
    }
    check(all_ok, "all scale factors satisfy invariance");
    std::printf("  => scaling metres to millimetres (c=1000) changes the raw LL by exactly the\n");
    std::printf("     Jacobian constant -N*D*log(1000); assignments and relative likelihoods unchanged.\n");
}

// ---------------------------------------------------------------------------
// Scenario 4: long HMM sequence, log-domain inference + Baum-Welch
// ---------------------------------------------------------------------------
void scenarioHmmLong() {
    printHeader("Scenario 4: HMM on T=8000 steps with a tight state (no underflow)");
    const int T = 8000, K = 3, D = 3;
    Rng rng(2024);
    std::vector<double> pi = {0.5, 0.3, 0.2};
    Matrix A(K, K);
    A(0, 0) = 0.995; A(0, 1) = 0.003; A(0, 2) = 0.002;
    A(1, 0) = 0.004; A(1, 1) = 0.994; A(1, 2) = 0.002;
    A(2, 0) = 0.002; A(2, 1) = 0.003; A(2, 2) = 0.995;
    std::vector<std::vector<double>> means = {{0, 0, 0}, {5, -2, 1}, {-4, 4, -1}};
    std::vector<Matrix> covs = {Matrix::identity(D).scaled(0.30),
                                Matrix::identity(D).scaled(0.60),
                                Matrix::identity(D).scaled(1e-4)};
    std::vector<int> truth;
    Matrix X = sampleHmmSequence(rng, pi, A, means, covs, T, &truth);

    std::vector<GaussianEmission> emit;
    for (int k = 0; k < K; ++k)
        emit.emplace_back(means[static_cast<std::size_t>(k)], covs[static_cast<std::size_t>(k)]);
    GaussianHMM hmm(pi, A, std::move(emit));

    HmmPosterior post = hmm.forwardBackward(X);
    check(std::isfinite(post.log_likelihood), "HMM log-likelihood finite at T=8000");
    check(post.max_normalization_error < 1e-12, "HMM gamma normalization < 1e-12");
    double min_row_max = 1.0;
    int confident = 0;
    for (int t = 0; t < T; ++t) {
        double s = 0, mx = 0;
        for (int k = 0; k < K; ++k) {
            const double g = post.gamma(t, k);
            check(g >= 0 && std::isfinite(g), "gamma non-negative finite");
            s += g;
            mx = std::max(mx, g);
        }
        check(std::fabs(s - 1.0) < 1e-11, "gamma row sums to 1");
        min_row_max = std::min(min_row_max, mx);
        if (mx > 0.9) ++confident;
    }
    double vlog = 0;
    std::vector<int> path = hmm.viterbi(X, &vlog);
    int agree = 0;
    for (int t = 0; t < T; ++t)
        if (path[static_cast<std::size_t>(t)] == truth[static_cast<std::size_t>(t)]) ++agree;
    std::printf("  logL=%.2f  normErr=%.2e  min row max-gamma=%.3f  confident rows=%.4f\n",
                post.log_likelihood, post.max_normalization_error, min_row_max,
                static_cast<double>(confident) / T);
    std::printf("  Viterbi path agreement with generated states = %.4f (log path=%.2f)\n",
                static_cast<double>(agree) / T, vlog);
    check(agree / static_cast<double>(T) > 0.90, "Viterbi recovers >90% of states at T=8000");

    // Baum-Welch learning with monotone LL on a shorter sequence.
    const int Tb = 2000;
    Matrix Xb = sampleHmmSequence(rng, pi, A, means, covs, Tb, &truth);
    HmmOptions hopt;
    hopt.k = K;
    hopt.max_iter = 80;
    GaussianHMM learner;
    learner.fit(Xb, hopt);
    const auto& hh = learner.logLikelihoodHistory();
    bool mono = true;
    for (std::size_t i = 1; i < hh.size(); ++i)
        if (hh[i] < hh[i - 1] - 1e-9 * std::max(1.0, std::fabs(hh[i - 1]))) mono = false;
    std::printf("  Baum-Welch: %d iters, LL %.3f -> %.3f, monotone=%s, normErr=%.2e\n",
                learner.iterations(), hh.front(), hh.back(), mono ? "YES" : "NO",
                learner.lastNormalizationError());
    check(mono && hh.back() >= hh.front(), "Baum-Welch LL non-decreasing");
    check(learner.forwardBackward(Xb).gamma.allFinite(), "learned HMM posterior finite");

    // Very long sequence smoke (30k steps).
    Matrix Xlong = sampleHmmSequence(rng, pi, A, means, covs, 30000, nullptr);
    HmmPosterior pl = hmm.forwardBackward(Xlong);
    check(std::isfinite(pl.log_likelihood) && pl.max_normalization_error < 1e-10,
          "T=30000 forward-backward stable");
    std::printf("  T=30000 smoke: logL=%.1f normErr=%.2e OK\n",
                pl.log_likelihood, pl.max_normalization_error);
}

// ---------------------------------------------------------------------------
// Scenario 5: compact random stress batch
// ---------------------------------------------------------------------------
void scenarioStress() {
    printHeader("Scenario 5: deterministic random stress batch (60 GMM + 12 HMM)");
    Rng master(20261210);
    int gmm_ok = 0, hmm_ok = 0;
    for (int tc = 0; tc < 60; ++tc) {
        Rng rng(master.nextU64());
        const int D = 1 + static_cast<int>(rng.uniform01() * 4.0);
        const int K = 1 + static_cast<int>(rng.uniform01() * 4.0);
        std::vector<BlobSpec> blobs;
        std::vector<int> tl;
        for (int k = 0; k < K; ++k) {
            std::vector<double> mean(D);
            for (double& m : mean) m = (rng.uniform01() * 2 - 1) * 6;
            Matrix cov = Matrix::identity(D).scaled(
                std::exp(std::log(1e-3) + rng.uniform01() * (std::log(1e2) - std::log(1e-3))));
            if (rng.uniform01() < 0.4 && D >= 2) {
                std::vector<double> v(D);
                for (double& x : v) x = rng.normal();
                cov = Matrix(D, D, 0.0);
                const double s = std::exp(rng.uniform01() * std::log(1e4));
                for (int i = 0; i < D; ++i)
                    for (int j = 0; j < D; ++j) cov(i, j) = s * v[i] * v[j];
            }
            blobs.push_back({mean, cov, 40 + static_cast<int>(rng.uniform01() * 80), k});
        }
        Matrix X = makeBlobs(blobs, tl, static_cast<std::uint64_t>(rng.nextU64()));
        const double cs[] = {1.0, 1e-3, 1e3, -1.0};
        const double c = cs[static_cast<int>(rng.uniform01() * 4.0)];
        if (c != 1.0)
            for (int i = 0; i < X.rows(); ++i)
                for (int j = 0; j < D; ++j) X(i, j) *= c;
        GmmOptions opt;
        opt.k = K;
        opt.n_init = 2;
        opt.max_iter = 40;
        try {
            GaussianMixture m(opt);
            m.fit(X);
            Matrix R = m.responsibilities(X);
            bool ok = R.allFinite();
            double e = 0;
            for (int i = 0; i < R.rows(); ++i) {
                double s = 0;
                for (int k = 0; k < R.cols(); ++k) s += R(i, k);
                e = std::max(e, std::fabs(s - 1));
            }
            ok &= e < 1e-9;
            const auto& h = m.logLikelihoodHistory();
            for (std::size_t i = 1; i < h.size(); ++i)
                ok &= h[i] >= h[i - 1] - 1e-7 * std::max(1.0, std::fabs(h[i - 1]));
            if (ok) ++gmm_ok;
            else check(false, "stress GMM tc=" + std::to_string(tc) + " invariant violated");
        } catch (const std::exception& e) {
            check(false, std::string("stress GMM tc=") + std::to_string(tc) + " threw: " + e.what());
        }
    }
    for (int tc = 0; tc < 12; ++tc) {
        Rng rng(master.nextU64());
        const int D = 1 + static_cast<int>(rng.uniform01() * 3.0);
        const int K = 2 + static_cast<int>(rng.uniform01() * 2.0);
        const int T = 200 + static_cast<int>(rng.uniform01() * 500);
        std::vector<double> pi(K, 1.0 / K);
        Matrix A(K, K);
        for (int i = 0; i < K; ++i) {
            A(i, i) = 0.9 + rng.uniform01() * 0.08;
            for (int j = 0; j < K; ++j)
                if (j != i) A(i, j) = (1.0 - A(i, i)) / (K - 1);
        }
        std::vector<std::vector<double>> means(K, std::vector<double>(D));
        std::vector<Matrix> covs;
        for (int k = 0; k < K; ++k) {
            for (int j = 0; j < D; ++j)
                means[static_cast<std::size_t>(k)][static_cast<std::size_t>(j)] = rng.normal() * 4;
            covs.push_back(Matrix::identity(D).scaled(0.1 + rng.uniform01() * 2.0));
        }
        Matrix X = sampleHmmSequence(rng, pi, A, means, covs, T, nullptr);
        HmmOptions opt;
        opt.k = K;
        opt.max_iter = 20;
        try {
            GaussianHMM h;
            h.fit(X, opt);
            HmmPosterior p = h.forwardBackward(X);
            bool ok = std::isfinite(p.log_likelihood) && p.gamma.allFinite() &&
                      p.max_normalization_error < 1e-9;
            const auto& hh = h.logLikelihoodHistory();
            for (std::size_t i = 1; i < hh.size(); ++i)
                ok &= hh[i] >= hh[i - 1] - 1e-7 * std::max(1.0, std::fabs(hh[i - 1]));
            if (ok) ++hmm_ok;
            else check(false, "stress HMM tc=" + std::to_string(tc) + " invariant violated");
        } catch (const std::exception& e) {
            check(false, std::string("stress HMM tc=") + std::to_string(tc) + " threw: " + e.what());
        }
    }
    std::printf("  stress batch passed: %d/60 GMM cases, %d/12 HMM cases\n", gmm_ok, hmm_ok);
    check(gmm_ok == 60, "all 60 stress GMM cases passed");
    check(hmm_ok == 12, "all 12 stress HMM cases passed");
}

// Demo data helper kept here so scenario 3 shares the exact clean geometry.
std::vector<BlobSpec> cleanBlobsForDemo() {
    return {
        {{{0.0, 0.0}}, Matrix::identity(2).scaled(0.25), 300, 0},
        {{{5.0, 5.0}}, Matrix::identity(2).scaled(0.40), 300, 1},
        {{{-5.0, 5.0}}, Matrix::identity(2).scaled(0.30), 300, 2},
    };
}

}  // namespace

int main() {
    std::printf("gmm_hmm numerical-robust inference library — demonstration\n");
    std::printf("C++17, standard library only, double precision with log-space arithmetic\n");

    scenarioBasicGmm();
    scenarioPathological();
    scenarioScaleInvariance();
    scenarioHmmLong();
    scenarioStress();

    std::printf("\n======================================================================\n");
    std::printf("  demo checks: %d, failures: %d\n", g_checks, g_failures);
    if (g_failures == 0) {
        std::printf("  DEMO RESULT: ALL SCENARIOS PASSED\n");
        return 0;
    }
    std::printf("  DEMO RESULT: FAILURES PRESENT\n");
    return 1;
}

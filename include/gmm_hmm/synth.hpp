// Deterministic synthetic data generators for tests, demos and independent
// probes.  All generators use the library Rng (splitmix64) so runs are
// reproducible without any external data files.
#pragma once

#include <vector>

#include "gmm_hmm/matrix.hpp"
#include "gmm_hmm/numerics.hpp"

namespace gmh {

// Sample n independent N(mean, cov) rows using a Cholesky factor and
// Box-Muller normals.  If labels_out is non-null it is filled with `label`.
inline Matrix sampleGaussian(Rng& rng, const std::vector<double>& mean,
                             const Matrix& cov, int n, int label = 0,
                             std::vector<int>* labels_out = nullptr) {
    const int d = static_cast<int>(mean.size());
    Matrix L;
    if (!choleskyLower(cov, L)) {
        // Fall back to a diagonal jittered factor for pathological caller
        // matrices; the stabilised path is the normal route.
        Matrix stab, chol;
        double logdet = 0.0;
        stabilizeCovariance(cov, 1e-12, 1e-18, stab, chol, logdet);
        L = chol;
    }
    Matrix X(n, d);
    for (int i = 0; i < n; ++i) {
        std::vector<double> z(d);
        for (int j = 0; j < d; ++j) z[static_cast<std::size_t>(j)] = rng.normal();
        for (int a = 0; a < d; ++a) {
            double v = mean[static_cast<std::size_t>(a)];
            for (int b = 0; b <= a; ++b) {
                v += L(a, b) * z[static_cast<std::size_t>(b)];
            }
            X(i, a) = v;
        }
        if (labels_out != nullptr) labels_out->push_back(label);
    }
    return X;
}

struct BlobSpec {
    std::vector<double> mean;
    Matrix cov;
    int count = 100;
    int label = 0;
};

// Concatenate several Gaussian blobs into one N x D matrix and return the
// ground-truth component label per row.
inline Matrix makeBlobs(const std::vector<BlobSpec>& blobs, std::vector<int>& true_labels,
                        std::uint64_t seed = 12345) {
    Rng rng(seed);
    int total = 0;
    for (const auto& b : blobs) total += b.count;
    const int d = static_cast<int>(blobs.front().mean.size());
    Matrix X(total, d);
    true_labels.clear();
    true_labels.reserve(static_cast<std::size_t>(total));
    int row = 0;
    for (const auto& b : blobs) {
        Matrix block = sampleGaussian(rng, b.mean, b.cov, b.count, b.label, &true_labels);
        for (int i = 0; i < b.count; ++i) {
            for (int j = 0; j < d; ++j) X(row + i, j) = block(i, j);
        }
        row += b.count;
    }
    return X;
}

// Generate a Gaussian-emission HMM sequence from explicit ground-truth
// parameters.  Returns observations; if true_states is non-null it receives
// the sampled state path.
inline Matrix sampleHmmSequence(Rng& rng, const std::vector<double>& start,
                                const Matrix& trans,
                                const std::vector<std::vector<double>>& means,
                                const std::vector<Matrix>& covs,
                                int T, std::vector<int>* true_states = nullptr) {
    const int K = static_cast<int>(start.size());
    const int D = static_cast<int>(means.front().size());
    Matrix X(T, D);
    std::vector<int> path;
    path.reserve(static_cast<std::size_t>(T));

    auto draw_state = [&](const std::vector<double>& probs) {
        const double u = rng.uniform01();
        double cum = 0.0;
        for (int k = 0; k < K; ++k) {
            cum += probs[static_cast<std::size_t>(k)];
            if (u <= cum) return k;
        }
        return K - 1;
    };

    int s = draw_state(start);
    for (int t = 0; t < T; ++t) {
        path.push_back(s);
        Matrix B = sampleGaussian(rng, means[static_cast<std::size_t>(s)],
                                   covs[static_cast<std::size_t>(s)], 1);
        for (int j = 0; j < D; ++j) X(t, j) = B(0, j);
        std::vector<double> row(K);
        for (int k = 0; k < K; ++k) row[static_cast<std::size_t>(k)] = trans(s, k);
        s = draw_state(row);
    }
    if (true_states != nullptr) *true_states = std::move(path);
    return X;
}

}  // namespace gmh

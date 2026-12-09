#include "kmeans.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>

#include "gmm_hmm/numerics.hpp"

namespace gmh {

double squaredDistance(const Matrix& Z, int i, const std::vector<double>& center) {
    const int d = Z.cols();
    double dist = 0.0;
    for (int j = 0; j < d; ++j) {
        const double diff = Z(i, j) - center[static_cast<std::size_t>(j)];
        dist += diff * diff;
    }
    return dist;
}

namespace {

// Run Lloyd's algorithm from the supplied initial centers (moved in/out).
KMeansResult runLloyd(const Matrix& Z, int K, int max_iter,
                      std::vector<std::vector<double>> centers) {
    const int n = Z.rows();
    const int d = Z.cols();

    KMeansResult result;
    result.centers = std::move(centers);
    result.labels.assign(static_cast<std::size_t>(n), 0);
    result.counts.assign(static_cast<std::size_t>(K), 0);

    std::vector<int> labels(static_cast<std::size_t>(n), 0);
    int used_iters = 0;
    for (int iter = 0; iter < max_iter; ++iter) {
        used_iters = iter + 1;
        bool changed = false;
        std::vector<int> counts(K, 0);
        for (int i = 0; i < n; ++i) {
            int best_k = 0;
            double best_d = std::numeric_limits<double>::infinity();
            for (int k = 0; k < K; ++k) {
                const double dd = squaredDistance(
                    Z, i, result.centers[static_cast<std::size_t>(k)]);
                if (dd < best_d) {  // strict: smallest k wins ties
                    best_d = dd;
                    best_k = k;
                }
            }
            if (labels[static_cast<std::size_t>(i)] != best_k) changed = true;
            labels[static_cast<std::size_t>(i)] = best_k;
            ++counts[static_cast<std::size_t>(best_k)];
        }

        std::vector<std::vector<double>> new_centers(
            K, std::vector<double>(d, 0.0));
        for (int i = 0; i < n; ++i) {
            const int k = labels[static_cast<std::size_t>(i)];
            for (int j = 0; j < d; ++j) {
                new_centers[static_cast<std::size_t>(k)][static_cast<std::size_t>(j)] += Z(i, j);
            }
        }
        for (int k = 0; k < K; ++k) {
            if (counts[static_cast<std::size_t>(k)] > 0) {
                const double inv = 1.0 / static_cast<double>(counts[static_cast<std::size_t>(k)]);
                for (int j = 0; j < d; ++j) {
                    result.centers[static_cast<std::size_t>(k)][static_cast<std::size_t>(j)] =
                        new_centers[static_cast<std::size_t>(k)][static_cast<std::size_t>(j)] * inv;
                }
            } else {
                // Empty cluster: move its centre to the worst-explained point
                // (largest distance to its current assigned centre).
                int worst = 0;
                double worst_d = -1.0;
                for (int i = 0; i < n; ++i) {
                    const int assigned = labels[static_cast<std::size_t>(i)];
                    const double dd = squaredDistance(
                        Z, i, result.centers[static_cast<std::size_t>(assigned)]);
                    if (dd > worst_d) {
                        worst_d = dd;
                        worst = i;
                    }
                }
                for (int j = 0; j < d; ++j) {
                    result.centers[static_cast<std::size_t>(k)][static_cast<std::size_t>(j)] = Z(worst, j);
                }
                labels[static_cast<std::size_t>(worst)] = k;
                changed = true;
            }
        }

        result.labels = labels;
        result.counts = counts;
        if (!changed) break;
    }

    result.labels = labels;
    result.iterations = used_iters;
    std::fill(result.counts.begin(), result.counts.end(), 0);
    for (int lab : result.labels) ++result.counts[static_cast<std::size_t>(lab)];
    return result;
}

}  // namespace

KMeansResult kmeansInitialize(const Matrix& Z, int K, int max_iter,
                              std::uint64_t /*seed*/) {
    const int n = Z.rows();
    const int d = Z.cols();
    if (n == 0 || d == 0) throw std::invalid_argument("kmeans: empty data");
    if (K < 1 || K > n) throw std::invalid_argument("kmeans: K out of range");

    // ---- Farthest-point seeding (deterministic; index tie-break) ----------
    std::vector<int> seeds;
    seeds.reserve(static_cast<std::size_t>(K));
    seeds.push_back(0);
    std::vector<double> nearest(static_cast<std::size_t>(n),
                                std::numeric_limits<double>::infinity());
    for (int k = 1; k < K; ++k) {
        const int last = seeds.back();
        std::vector<double> last_center(static_cast<std::size_t>(d));
        for (int j = 0; j < d; ++j) {
            last_center[static_cast<std::size_t>(j)] = Z(last, j);
        }
        for (int i = 0; i < n; ++i) {
            nearest[static_cast<std::size_t>(i)] =
                std::min(nearest[static_cast<std::size_t>(i)],
                         squaredDistance(Z, i, last_center));
        }
        int best = -1;
        double best_dist = -1.0;
        for (int i = 0; i < n; ++i) {
            if (nearest[static_cast<std::size_t>(i)] > best_dist) {
                best_dist = nearest[static_cast<std::size_t>(i)];
                best = i;
            }
        }
        seeds.push_back(best >= 0 ? best : 0);
    }

    std::vector<std::vector<double>> centers(
        static_cast<std::size_t>(K), std::vector<double>(static_cast<std::size_t>(d), 0.0));
    for (int k = 0; k < K; ++k) {
        const int s = seeds[static_cast<std::size_t>(k)];
        for (int j = 0; j < d; ++j) {
            centers[static_cast<std::size_t>(k)][static_cast<std::size_t>(j)] = Z(s, j);
        }
    }
    return runLloyd(Z, K, max_iter, std::move(centers));
}

KMeansResult kmeansInitializePP(const Matrix& Z, int K, int max_iter,
                                std::uint64_t seed) {
    const int n = Z.rows();
    const int d = Z.cols();
    if (n == 0 || d == 0) throw std::invalid_argument("kmeans++: empty data");
    if (K < 1 || K > n) throw std::invalid_argument("kmeans++: K out of range");

    Rng rng(seed);

    // First seed: a deterministic-index draw from the RNG (uniform index).
    // Using index draws (rather than value-dependent randomness) keeps the
    // selection invariant under coordinate transforms of the data.
    std::vector<int> seeds;
    seeds.reserve(static_cast<std::size_t>(K));
    int first = static_cast<int>(rng.uniform01() * static_cast<double>(n));
    if (first >= n) first = n - 1;
    seeds.push_back(first);

    std::vector<double> nearest_sq(static_cast<std::size_t>(n),
                                   std::numeric_limits<double>::infinity());
    for (int k = 1; k < K; ++k) {
        const int last = seeds.back();
        std::vector<double> last_center(static_cast<std::size_t>(d));
        for (int j = 0; j < d; ++j) {
            last_center[static_cast<std::size_t>(j)] = Z(last, j);
        }
        double weight_sum = 0.0;
        for (int i = 0; i < n; ++i) {
            nearest_sq[static_cast<std::size_t>(i)] =
                std::min(nearest_sq[static_cast<std::size_t>(i)],
                         squaredDistance(Z, i, last_center));
            weight_sum += nearest_sq[static_cast<std::size_t>(i)];
        }

        int chosen = 0;
        if (!(weight_sum > 0.0) || !std::isfinite(weight_sum)) {
            // All points coincide with chosen centers: pick the next index
            // deterministically (a duplicate seed is harmless; Lloyd's empty
            // cluster handling separates centers if needed).
            chosen = k % n;
        } else {
            double u = rng.uniform01() * weight_sum;
            double cum = 0.0;
            chosen = n - 1;
            for (int i = 0; i < n; ++i) {
                cum += nearest_sq[static_cast<std::size_t>(i)];
                if (u <= cum) {
                    chosen = i;
                    break;
                }
            }
        }
        seeds.push_back(chosen);
    }

    std::vector<std::vector<double>> centers(
        static_cast<std::size_t>(K), std::vector<double>(static_cast<std::size_t>(d), 0.0));
    for (int k = 0; k < K; ++k) {
        const int s = seeds[static_cast<std::size_t>(k)];
        for (int j = 0; j < d; ++j) {
            centers[static_cast<std::size_t>(k)][static_cast<std::size_t>(j)] = Z(s, j);
        }
    }
    return runLloyd(Z, K, max_iter, std::move(centers));
}

}  // namespace gmh

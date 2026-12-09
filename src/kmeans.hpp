// Deterministic, scale/orthogonal-transform invariant k-means initialisation.
//
// Two seeders are provided:
//   * kmeansInitialize:     farthest-point traversal (first seed = row 0,
//                           ties broken by smallest index).  Fully
//                           deterministic and exactly equivariant under any
//                           orthogonal coordinate transform (in particular the
//                           global sign flip induced by a uniform rescale after
//                           per-feature standardisation).
//   * kmeansInitializePP:  deterministic k-means++ seeding driven by a
//                           splitmix64 RNG whose draw sequence depends only on
//                           the seed and the number of draws (indices only).
//                           Distance weights are transform-invariant, so the
//                           selected index sequence is invariant as well.
//
// Both are followed by identical Lloyd iterations with deterministic
// empty-cluster re-seeding.
#pragma once

#include <cstdint>
#include <vector>

#include "gmm_hmm/matrix.hpp"

namespace gmh {

struct KMeansResult {
    std::vector<std::vector<double>> centers;  // K x D
    std::vector<int> labels;                   // N, cluster id per row
    std::vector<int> counts;                   // K
    int iterations = 0;
};

// Farthest-point seeding + Lloyd.  The seed argument is accepted for API
// symmetry; this seeder is fully deterministic.
KMeansResult kmeansInitialize(const Matrix& Z, int K, int max_iter = 40,
                              std::uint64_t seed = 0);

// Deterministic k-means++ seeding + Lloyd.
KMeansResult kmeansInitializePP(const Matrix& Z, int K, int max_iter = 40,
                                std::uint64_t seed = 1);

// Squared Euclidean distance between row i of Z and center c.
double squaredDistance(const Matrix& Z, int i, const std::vector<double>& center);

}  // namespace gmh

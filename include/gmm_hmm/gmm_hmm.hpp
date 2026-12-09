// gmm_hmm: numerical-robust multivariate Gaussian mixture clustering and
// hidden-state sequence inference.  Pure standard C++17, no dependencies.
//
// Quick start:
//
//   #include <gmm_hmm/gmm_hmm.hpp>
//   using namespace gmh;
//
//   Matrix X = readCsvMatrix("data.csv");          // N rows x D columns
//   GmmOptions opt;
//   opt.k = 3;
//   GaussianMixture gmm(opt);
//   gmm.fit(X);
//   std::vector<int> labels = gmm.predict(X);
//   Matrix r = gmm.responsibilities(X);            // N x K, rows sum to 1
//
//   HmmOptions hopt; hopt.k = 3;
//   GaussianHMM hmm;
//   hmm.fit(X, hopt);                              // rows = time steps
//   HmmPosterior post = hmm.forwardBackward(X);
//   std::vector<int> path = hmm.viterbi(X);
//
// See README.md for the numerical-stability and scale-invariance guarantees.
#pragma once

#include "gmm_hmm/gaussian.hpp"
#include "gmm_hmm/gmm.hpp"
#include "gmm_hmm/hmm.hpp"
#include "gmm_hmm/matrix.hpp"
#include "gmm_hmm/numerics.hpp"
#include "gmm_hmm/synth.hpp"
#include "gmm_hmm/csv.hpp"

// linalg.hpp — banded symmetric positive-definite solver and small dense
// linear algebra (3x3 / n<=8) used by the model and the estimator.
#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <stdexcept>
#include <vector>

namespace linalg {

// Lower-band storage of a symmetric matrix: B[i, k] = A(i, i-k), k = 0..band.
// The same layout stores the Cholesky factor L.
struct BandMatrix {
  std::size_t n = 0;
  std::size_t band = 0;
  std::vector<double> data;  // n * (band+1)

  BandMatrix() = default;
  BandMatrix(std::size_t n_, std::size_t band_)
      : n(n_), band(band_), data(n_ * (band_ + 1), 0.0) {}

  double& at(std::size_t i, std::size_t k) { return data[i * (band + 1) + k]; }
  double at(std::size_t i, std::size_t k) const { return data[i * (band + 1) + k]; }
  void add(std::size_t i, std::size_t k, double v) { data[i * (band + 1) + k] += v; }
};

// In-place Cholesky factorisation of a band matrix (lower triangle stored).
// Throws std::runtime_error if the matrix is not positive definite.
inline void band_cholesky(BandMatrix& A) {
  const std::size_t n = A.n;
  const std::size_t b = A.band;
  for (std::size_t i = 0; i < n; ++i) {
    const std::size_t j0 = (i > b) ? i - b : 0;
    for (std::size_t j = j0; j < i; ++j) {
      const std::size_t k = i - j;
      const std::size_t lo = (j > b) ? std::max(j0, j - b) : j0;
      double s = A.at(i, k);
      if (j > lo) {
        // m = lo .. j-1 : L(i,m) * L(j,m)
        const double* Li = &A.data[i * (b + 1) + (i - (j - 1))];
        const double* Lj = &A.data[j * (b + 1) + (j - (j - 1))];
        const std::size_t cnt = j - lo;
        for (std::size_t t = 0; t < cnt; ++t) s -= Li[t] * Lj[t];
      }
      A.at(i, k) = s / A.at(j, 0);
    }
    double d = A.at(i, 0);
    const std::size_t kk = i - j0;
    for (std::size_t k = 1; k <= kk; ++k) d -= A.at(i, k) * A.at(i, k);
    if (!(d > 0.0)) throw std::runtime_error("band_cholesky: matrix is not positive definite");
    A.at(i, 0) = std::sqrt(d);
  }
}

// Solve A x = rhs given the Cholesky factor produced by band_cholesky.
inline void band_solve(const BandMatrix& L, const std::vector<double>& rhs,
                       std::vector<double>& x) {
  const std::size_t n = L.n;
  const std::size_t b = L.band;
  x.assign(rhs.begin(), rhs.end());
  for (std::size_t i = 0; i < n; ++i) {
    const std::size_t kk = (i < b) ? i : b;
    double s = x[i];
    for (std::size_t k = 1; k <= kk; ++k) s -= L.at(i, k) * x[i - k];
    x[i] = s / L.at(i, 0);
  }
  for (std::size_t ii = n; ii-- > 0;) {
    const std::size_t j1 = std::min(n, ii + b + 1);
    double s = x[ii];
    for (std::size_t j = ii + 1; j < j1; ++j) s -= L.at(j, j - ii) * x[j];
    x[ii] = s / L.at(ii, 0);
  }
}

// y = A x for a symmetric band matrix stored as its lower triangle.
inline void band_matvec(const BandMatrix& A, const std::vector<double>& x,
                        std::vector<double>& y) {
  const std::size_t n = A.n;
  const std::size_t b = A.band;
  y.assign(n, 0.0);
  // For each stored entry A(i, i-k) with k >= 1 also contribute to row i-k,
  // so sweep stored lower-triangle entries once and add both symmetric terms.
  for (std::size_t i = 0; i < n; ++i) {
    const std::size_t kk = (i < b) ? i : b;
    const double xi = x[i];
    y[i] += A.at(i, 0) * xi;
    for (std::size_t k = 1; k <= kk; ++k) {
      const double v = A.at(i, k);
      y[i] += v * x[i - k];
      y[i - k] += v * xi;
    }
  }
}

// --- small dense linear algebra ------------------------------------------- //
// Solve the symmetric positive definite system H d = -g for a 3x3 matrix.
// Returns false when the factorisation fails.
inline bool solve3_spd(const double H[3][3], const double g[3], double d[3],
                       double ridge) {
  double A[3][3];
  double b[3];
  for (int i = 0; i < 3; ++i) {
    for (int j = 0; j < 3; ++j) A[i][j] = H[i][j];
    A[i][i] += ridge;
    b[i] = -g[i];
  }
  // Cholesky
  double L[3][3] = {{0, 0, 0}, {0, 0, 0}, {0, 0, 0}};
  for (int i = 0; i < 3; ++i) {
    for (int j = 0; j <= i; ++j) {
      double s = A[i][j];
      for (int k = 0; k < j; ++k) s -= L[i][k] * L[j][k];
      if (i == j) {
        if (!(s > 0.0)) return false;
        L[i][i] = std::sqrt(s);
      } else {
        L[i][j] = s / L[j][j];
      }
    }
  }
  double y[3];
  for (int i = 0; i < 3; ++i) {
    double s = b[i];
    for (int k = 0; k < i; ++k) s -= L[i][k] * y[k];
    y[i] = s / L[i][i];
  }
  for (int i = 2; i >= 0; --i) {
    double s = y[i];
    for (int k = i + 1; k < 3; ++k) s -= L[k][i] * d[k];
    d[i] = s / L[i][i];
  }
  return true;
}

// Eigen-decomposition of a symmetric 3x3 matrix (Jacobi).  Eigenvalues in
// ascending order, eigenvectors as columns of V.  Used for the
// identifiability analysis (null-space / interval detection).
inline void eigen3_sym(const double A[3][3], double eval[3], double V[3][3]) {
  double a[3][3];
  for (int i = 0; i < 3; ++i)
    for (int j = 0; j < 3; ++j) {
      a[i][j] = A[i][j];
      V[i][j] = (i == j) ? 1.0 : 0.0;
    }
  for (int sweep = 0; sweep < 60; ++sweep) {
    double off = a[0][1] * a[0][1] + a[0][2] * a[0][2] + a[1][2] * a[1][2];
    double diag = a[0][0] * a[0][0] + a[1][1] * a[1][1] + a[2][2] * a[2][2];
    if (off <= 1e-30 * std::max(diag, 1e-300)) break;
    for (int p = 0; p < 2; ++p) {
      for (int q = p + 1; q < 3; ++q) {
        if (std::fabs(a[p][q]) < 1e-300) continue;
        double theta = (a[q][q] - a[p][p]) / (2.0 * a[p][q]);
        double t = (theta >= 0 ? 1.0 : -1.0) /
                   (std::fabs(theta) + std::sqrt(theta * theta + 1.0));
        double c = 1.0 / std::sqrt(t * t + 1.0);
        double s = t * c;
        for (int k = 0; k < 3; ++k) {
          double akp = a[k][p], akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (int k = 0; k < 3; ++k) {
          double apk = a[p][k], aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (int k = 0; k < 3; ++k) {
          double vkp = V[k][p], vkq = V[k][q];
          V[k][p] = c * vkp - s * vkq;
          V[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  int idx[3] = {0, 1, 2};
  std::sort(idx, idx + 3, [&](int x, int y) { return a[x][x] < a[y][y]; });
  double Vs[3][3];
  for (int j = 0; j < 3; ++j) {
    eval[j] = a[idx[j]][idx[j]];
    for (int i = 0; i < 3; ++i) Vs[i][j] = V[i][idx[j]];
  }
  for (int i = 0; i < 3; ++i)
    for (int j = 0; j < 3; ++j) V[i][j] = Vs[i][j];
}

}  // namespace linalg

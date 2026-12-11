// Banded symmetric positive-definite matrix with Cholesky factorisation.
// The beam stiffness matrix has half-bandwidth 3 (Hermite element couples
// two adjacent nodes, four dofs each); elastic contact adds only diagonal
// terms, so the bandwidth never grows.
#pragma once

#include <cmath>
#include <stdexcept>
#include <vector>

namespace beam {

class BandMatrix {
 public:
  BandMatrix(int n, int bw) : n_(n), bw_(bw), a_(static_cast<std::size_t>(n) * (bw + 1), 0.0) {}

  int n() const { return n_; }
  int bw() const { return bw_; }

  long double get(int i, int j) const {
    if (i < j) std::swap(i, j);
    if (i - j > bw_) return 0.0;
    return a_[static_cast<std::size_t>(i) * (bw_ + 1) + (j - (i - bw_))];
  }
  void add(int i, int j, long double v) {
    if (i < j) std::swap(i, j);
    if (i - j > bw_) throw std::logic_error("bandwidth exceeded");
    a_[static_cast<std::size_t>(i) * (bw_ + 1) + (j - (i - bw_))] += v;
  }
  void setZero() { std::fill(a_.begin(), a_.end(), 0.0L); }
  void scaleAll(long double s) { for (auto& v : a_) v *= s; }

  // In-place Cholesky of a copy; throws on non-positive pivots.
  void factor() {
    int n = n_;
    int bw = bw_;
    for (int i = 0; i < n; ++i) {
      int jlo = std::max(0, i - bw);
      for (int j = jlo; j <= i; ++j) {
        long double sum = get(i, j);
        int klo = std::max(0, i - bw);
        for (int k = klo; k < j; ++k) {
          long double lik = getL(i, k);
          long double ljk = getL(j, k);
          sum -= lik * ljk;
        }
        if (i == j) {
          if (!(sum > 0.0)) throw std::runtime_error("matrix is not positive definite");
          setL(i, j, std::sqrt(sum));
        } else {
          setL(i, j, sum / getL(j, j));
        }
      }
    }
  }

  // Solves A x = b using the factor stored by factor().
  std::vector<double> solve(const std::vector<double>& b) const {
    int n = n_;
    int bw = bw_;
    std::vector<double> y(n, 0.0);
    for (int i = 0; i < n; ++i) {
      long double s = b[i];
      for (int k = std::max(0, i - bw); k < i; ++k) s -= getL(i, k) * y[k];
      y[i] = static_cast<double>(s / getL(i, i));
    }
    std::vector<double> x(n, 0.0);
    for (int i = n - 1; i >= 0; --i) {
      long double s = y[i];
      for (int k = i + 1; k <= std::min(n - 1, i + bw); ++k) s -= getL(k, i) * x[k];
      x[i] = static_cast<double>(s / getL(i, i));
    }
    return x;
  }

 private:
  long double getL(int i, int j) const {
    if (i < j) std::swap(i, j);
    if (i - j > bw_) return 0.0;
    return a_[static_cast<std::size_t>(i) * (bw_ + 1) + (j - (i - bw_))];
  }
  void setL(int i, int j, long double v) {
    a_[static_cast<std::size_t>(i) * (bw_ + 1) + (j - (i - bw_))] = v;
  }
  int n_;
  int bw_;
  std::vector<long double> a_;
};

}  // namespace beam

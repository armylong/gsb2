// Shared unilateral-contact QP solver.
//
// Problem: given a symmetric positive-definite compliance matrix C (m x m),
// targets e (m) and non-negative forces R (m), find R minimising
//   1/2 R' C R - e' R   subject to  R >= 0.
// For the beam this is exactly the contact problem: deflection at sample i is
// w0_i + (C R)_i (C already includes 1/k on elastic diagonals), and contact
// requires w_i = h_i, i.e. (C R)_i = h_i - w0_i = e_i; separation requires
// (C R)_i >= e_i with R_i = 0. The KKT conditions are those of the QP.
//
// The primal active-set method below uses an exact ratio (interpolation) test
// between the previous feasible iterate and the unconstrained minimiser on the
// working set, so it is finite for positive-definite C and cannot cycle.
#pragma once

#include <cmath>
#include <vector>

namespace beam {

inline bool qpCholesky(std::vector<std::vector<double>> A, std::vector<double> b,
                       std::vector<double>& x) {
  const int n = static_cast<int>(b.size());
  std::vector<std::vector<double>> Lm(n, std::vector<double>(n, 0.0));
  for (int i = 0; i < n; ++i) {
    for (int j = 0; j <= i; ++j) {
      double sum = A[i][j];
      for (int k = 0; k < j; ++k) sum -= Lm[i][k] * Lm[j][k];
      if (i == j) {
        if (!(sum > 0.0)) return false;
        Lm[i][j] = std::sqrt(sum);
      } else {
        Lm[i][j] = sum / Lm[j][j];
      }
    }
  }
  std::vector<double> y(n, 0.0);
  for (int i = 0; i < n; ++i) {
    double s = b[i];
    for (int k = 0; k < i; ++k) s -= Lm[i][k] * y[k];
    y[i] = s / Lm[i][i];
  }
  x.assign(n, 0.0);
  for (int i = n - 1; i >= 0; --i) {
    double s = y[i];
    for (int k = i + 1; k < n; ++k) s -= Lm[k][i] * x[k];
    x[i] = s / Lm[i][i];
  }
  return true;
}

// Solves the contact QP. Returns false if C is not positive definite on some
// working set (degenerate layout). `converged` is false if the iteration cap
// was reached.
inline bool solveContactQP(const std::vector<std::vector<double>>& C,
                           const std::vector<double>& e, std::vector<double>& R, int& iterations,
                           bool& converged, double relTol = 1e-12) {
  const int m = static_cast<int>(e.size());
  R.assign(m, 0.0);
  iterations = 0;
  if (m == 0) { converged = true; return true; }

  double scale = 0.0;
  for (double v : e) scale = std::max(scale, std::abs(v));
  const double tol = relTol * (scale > 0 ? scale : 1.0);

  std::vector<char> inWork(m, 0);
  std::vector<double> x(m, 0.0);  // feasible iterate

  auto solveWork = [&](std::vector<double>& z) -> bool {
    std::vector<int> idx;
    for (int i = 0; i < m; ++i) if (inWork[i]) idx.push_back(i);
    const int n = static_cast<int>(idx.size());
    std::vector<std::vector<double>> A(n, std::vector<double>(n, 0.0));
    std::vector<double> b(n, 0.0);
    for (int a = 0; a < n; ++a) {
      b[a] = e[idx[a]];
      for (int c = 0; c < n; ++c) A[a][c] = C[idx[a]][idx[c]];
    }
    std::vector<double> w;
    if (!qpCholesky(A, b, w)) return false;
    z.assign(m, 0.0);
    for (int a = 0; a < n; ++a) z[idx[a]] = w[a];
    return true;
  };

  converged = false;
  for (int iter = 0; iter < 200000; ++iter) {
    iterations = iter + 1;
    std::vector<double> z;
    if (!solveWork(z)) return false;
    int block = -1;
    double mostNeg = -tol;
    for (int i = 0; i < m; ++i) {
      if (inWork[i] && z[i] < mostNeg) { mostNeg = z[i]; block = i; }
    }
    if (block >= 0) {
      double alpha = 1.0;
      int leave = -1;
      for (int i = 0; i < m; ++i) {
        if (!inWork[i]) continue;
        if (z[i] < 0.0 && x[i] - z[i] > 0.0) {
          double a = x[i] / (x[i] - z[i]);
          if (a < alpha) { alpha = a; leave = i; }
        }
      }
      if (leave < 0) { leave = block; alpha = 0.0; }
      for (int i = 0; i < m; ++i) x[i] += alpha * (z[i] - x[i]);
      for (int i = 0; i < m; ++i)
        if (inWork[i] && x[i] <= tol) { x[i] = 0.0; inWork[i] = 0; }
      if (leave >= 0) { x[leave] = 0.0; inWork[leave] = 0; }
      continue;
    }
    x = z;
    // Gradient C x - e; for variables at zero a negative gradient means the
    // objective decreases by releasing them.
    std::vector<double> g(m, 0.0);
    for (int a = 0; a < m; ++a) {
      double s = -e[a];
      for (int b = 0; b < m; ++b) s += C[a][b] * x[b];
      g[a] = s;
    }
    int enter = -1;
    double worst = -tol;
    for (int i = 0; i < m; ++i) {
      if (inWork[i]) continue;
      if (g[i] < worst) { worst = g[i]; enter = i; }
    }
    if (enter < 0) { converged = true; R = x; return true; }
    inWork[enter] = 1;
  }
  R = x;
  return true;
}

}  // namespace beam

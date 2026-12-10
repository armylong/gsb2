#include "ew/gll.h"

#include <cmath>
#include <stdexcept>

#include "ew/common.h"

namespace ew {

void legendre(int l, double x, double& p, double& dp) {
  // P_0 = 1, P_1 = x, recurrence (l+1) P_{l+1} = (2l+1) x P_l - l P_{l-1}
  double p0 = 1.0;
  double p1 = x;
  if (l == 0) {
    p = 1.0;
    dp = 0.0;
    return;
  }
  if (l == 1) {
    p = x;
    dp = 1.0;
    return;
  }
  double d0 = 0.0, d1 = 1.0;
  for (int k = 1; k < l; ++k) {
    double p2 = ((2.0 * k + 1.0) * x * p1 - k * p0) / (k + 1.0);
    double d2 = ((2.0 * k + 1.0) * (p1 + x * d1) - k * d0) / (k + 1.0);
    p0 = p1;
    p1 = p2;
    d0 = d1;
    d1 = d2;
  }
  p = p1;
  // d/dx P_l = l (x P_l - P_{l-1}) / (x^2 - 1)
  if (std::abs(x) < 1.0 - 1e-16) {
    dp = (l * (x * p1 - p0)) / (x * x - 1.0);
  } else {
    dp = d1;
  }
}

GLLRule::GLLRule(int degree) : n(degree) {
  if (n < 1) throw Error("GLL degree must be >= 1");
  if (n > 16) throw Error(fmt("GLL degree %d is too large (max 16)", n));

  x.resize(n + 1);
  w.resize(n + 1);
  d.resize(static_cast<std::size_t>(n + 1) * (n + 1));

  // Nodes: endpoints plus the n-1 interior roots of P'_n.
  x[0] = -1.0;
  x[n] = 1.0;
  for (int k = 1; k < n; ++k) {
    // Initial guess from the asymptotic estimate for the roots of P'_n.
    double theta = kPi * k / n;
    double guess = -std::cos(theta);
    double root = guess;
    for (int it = 0; it < 200; ++it) {
      double pv, dpv;
      legendre(n, root, pv, dpv);
      // Newton's method for a root of P'_n, using the Legendre ODE to express
      // P''_n = (2 x P'_n - n(n+1) P_n) / (1 - x^2).
      double denom = 2.0 * root * dpv - n * (n + 1.0) * pv;
      double delta = (root * root - 1.0) * dpv / denom;
      root += delta;
      if (std::abs(delta) < 1e-15) break;
    }
    x[k] = root;
  }
  // Ensure strictly ascending order (Newton from cos guesses can swap nothing,
  // but guard anyway).
  for (int k = 1; k <= n; ++k)
    if (x[k] <= x[k - 1]) throw Error("GLL node ordering failed");

  // Weights: w_i = 2 / (n(n+1) P_n(x_i)^2).
  for (int i = 0; i <= n; ++i) {
    double pv, dpv;
    legendre(n, x[i], pv, dpv);
    w[i] = 2.0 / (n * (n + 1.0) * pv * pv);
  }

  // Derivative matrix from the barycentric formula
  //   D_ij = (b_j/b_i) / (x_i - x_j),  i != j
  //   D_ii = -sum_{j != i} D_ij.
  // Barycentric weights b_i = 1 / prod_{j != i} (x_i - x_j).
  std::vector<double> b(n + 1);
  for (int i = 0; i <= n; ++i) {
    double prod = 1.0;
    for (int j = 0; j <= n; ++j)
      if (j != i) prod *= (x[i] - x[j]);
    b[i] = 1.0 / prod;
  }
  for (int i = 0; i <= n; ++i) {
    double diag = 0.0;
    for (int j = 0; j <= n; ++j) {
      if (i == j) continue;
      double dij = (b[j] / b[i]) / (x[i] - x[j]);
      d[static_cast<std::size_t>(i) * size() + j] = dij;
      diag -= dij;
    }
    d[static_cast<std::size_t>(i) * size() + i] = diag;
  }
}

void GLLRule::basis(double xq, std::vector<double>& out) const {
  out.resize(size());
  // Barycentric Lagrange: phi_i(xq) = w_i/(xq-x_i) / sum_j w_j/(xq-x_j).
  double denom = 0.0;
  bool hitNode = false;
  int hit = 0;
  for (int i = 0; i <= n; ++i) {
    if (std::abs(xq - x[i]) < 1e-14) {
      hitNode = true;
      hit = i;
      break;
    }
  }
  if (hitNode) {
    for (int i = 0; i <= n; ++i) out[i] = (i == hit) ? 1.0 : 0.0;
    return;
  }
  for (int i = 0; i <= n; ++i) {
    double t = w[i] / (xq - x[i]);
    out[i] = t;
    denom += t;
  }
  for (int i = 0; i <= n; ++i) out[i] /= denom;
}

double GLLRule::interp(const double* coeff, double xq) const {
  std::vector<double> phi;
  basis(xq, phi);
  double s = 0.0;
  for (int i = 0; i <= n; ++i) s += coeff[i] * phi[i];
  return s;
}

double GLLRule::rowSum(int i) const {
  double s = 0.0;
  for (int j = 0; j <= n; ++j) s += deriv(i, j);
  return s;
}

}  // namespace ew

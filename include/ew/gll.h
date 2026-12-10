#pragma once
// Gauss-Lobatto-Legendre (GLL) nodes, weights and derivative matrices used by
// the spectral-element discretisation.
#include <vector>

namespace ew {

// A 1D GLL quadrature rule on [-1, 1] with (n+1) points.
struct GLLRule {
  int n = 0;                 // polynomial degree (number of points is n+1)
  std::vector<double> x;     // nodes, ascending, x[0] = -1, x[n] = +1
  std::vector<double> w;     // quadrature weights
  std::vector<double> d;     // d[i*(n+1)+j] = d(phi_i)/d(xi) evaluated at x[j]

  explicit GLLRule(int degree = 4);

  int size() const { return n + 1; }
  double deriv(int i, int j) const { return d[static_cast<std::size_t>(i) * size() + j]; }

  // Evaluate the Lagrange interpolant built on the nodes at position xq.
  // Returns a vector of (n+1) basis values.
  void basis(double xq, std::vector<double>& out) const;

  // Evaluate sum_i coeff[i] * phi_i(xq) (nodal interpolation).
  double interp(const double* coeff, double xq) const;

  // Derivative-matrix check helper: exactness for polynomials of degree <= n.
  double rowSum(int i) const;
};

// Legendre polynomial P_l(x) together with its first derivative.
void legendre(int l, double x, double& p, double& dp);

}  // namespace ew

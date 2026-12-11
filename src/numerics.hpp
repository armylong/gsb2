#pragma once

#include "plate_core.hpp"

#include <Eigen/Dense>
#include <Eigen/Sparse>

#include <array>
#include <vector>

namespace plate::num {

using D3 = Eigen::Matrix<double, 3, 3>;
using Vector9 = Eigen::Matrix<double, 9, 1>;
using Matrix9 = Eigen::Matrix<double, 9, 9>;
using SparseMatrix = Eigen::SparseMatrix<double>;
using Triplet = Eigen::Triplet<double>;

// DKT curvature-displacement matrix at reference coordinates (xi, eta).
// DOF order is [w1, theta_x1, theta_y1, w2, ...].
Eigen::Matrix<double, 3, 9> dkt_B(const std::array<Vec2, 3> &p, double xi, double eta,
                                  double &det2a);

Matrix9 dkt_stiffness(const std::array<Vec2, 3> &p, const Mat3 &D);

// Cubic boundary interpolation used for consistent loads and post-processing.
// It reproduces w and the rotation convention theta_x = w_y, theta_y = -w_x
// at the three vertices.  One coefficient gauge removes the interior bubble.
struct WMap {
  // C[k][j]: reference monomial k coefficient contributed by local DOF j.
  std::array<double, 10 * 9> C{};

  void build(const std::array<Vec2, 3> &p);
  double value(double xi, double eta, const Eigen::VectorXd &u_local) const;
  void value_gradient(double xi, double eta, const std::array<Vec2, 3> &p,
                      const Eigen::VectorXd &u_local, double &w, double &wx,
                      double &wy) const;
  Eigen::Vector<double, 9> shape(double xi, double eta) const;
};

// DKT rotation shape vectors beta_x = Hx^T U, beta_y = Hy^T U.
void dkt_rotation_shapes(const std::array<Vec2, 3> &p, double xi, double eta,
                         Vector9 &Hx, Vector9 &Hy);

Mat3 orthotropic_D(double e1, double e2, double g12, double nu12, double thickness);
Mat3 transform_D(const Mat3 &D_local, double angle_deg);
Mat3 laminate_D(const OrthotropicMaterial &m);

// Triangle quadrature rule: seven points, degree 5, weights sum to 1/2.
struct QuadPoint { double xi, eta, weight; };
const std::vector<QuadPoint> &triangle_quadrature_7();

// Point location in a triangle using the reference mapping.
bool barycentric(const std::array<Vec2, 3> &p, double x, double y, double &xi, double &eta);

} // namespace plate::num

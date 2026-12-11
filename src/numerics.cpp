#include "numerics.hpp"

#include <cmath>
#include <stdexcept>

namespace plate::num {

namespace {

constexpr double PI = 3.14159265358979323846;

std::array<double, 10> mono(double xi, double eta) {
  return {1.0, xi, eta, xi * xi, xi * eta, eta * eta,
          xi * xi * xi, xi * xi * eta, xi * eta * eta, eta * eta * eta};
}

struct SideConstants {
  std::array<double, 8> p{{0, 0, 0, 0, 0, 0, 0, 0}};
  std::array<double, 8> q{{0, 0, 0, 0, 0, 0, 0, 0}};
  std::array<double, 8> r{{0, 0, 0, 0, 0, 0, 0, 0}};
  std::array<double, 8> t{{0, 0, 0, 0, 0, 0, 0, 0}};
  double det = 0.0;
};

SideConstants side_constants(const std::array<Vec2, 3> &p) {
  SideConstants c;
  const double x1 = p[0][0], y1 = p[0][1];
  const double x2 = p[1][0], y2 = p[1][1];
  const double x3 = p[2][0], y3 = p[2][1];
  const double x31 = x3 - x1, y31 = y3 - y1;
  const double x12 = x1 - x2, y12 = y1 - y2;
  c.det = x31 * y12 - x12 * y31;
  if (std::abs(c.det) < 1e-18) throw std::runtime_error("degenerate DKT triangle");

  auto fill = [&](int k, int i, int j) {
    double xij = p[i][0] - p[j][0];
    double yij = p[i][1] - p[j][1];
    double l2 = xij * xij + yij * yij;
    if (l2 < 1e-24) throw std::runtime_error("zero-length DKT side");
    c.p[k] = -6.0 * xij / l2;
    c.q[k] = 3.0 * xij * yij / l2;
    c.r[k] = 3.0 * yij * yij / l2;
    c.t[k] = -6.0 * yij / l2;
  };
  fill(4, 1, 2); // side 23, mid-node 4
  fill(5, 2, 0); // side 31, mid-node 5
  fill(6, 0, 1); // side 12, mid-node 6
  return c;
}

Eigen::Matrix<double, 3, 3> q_matrix(double e1, double e2, double g12, double nu12) {
  if (e1 <= 0 || e2 <= 0 || g12 <= 0)
    throw std::runtime_error("material stiffnesses must be positive");
  double nu21 = nu12 * e2 / e1;
  double delta = 1.0 - nu12 * nu21;
  if (delta <= 0) throw std::runtime_error("invalid Poisson ratio");
  Eigen::Matrix<double, 3, 3> q = Eigen::Matrix<double, 3, 3>::Zero();
  q(0, 0) = e1 / delta;
  q(1, 1) = e2 / delta;
  q(0, 1) = q(1, 0) = nu12 * e2 / delta;
  q(2, 2) = g12;
  return q;
}

} // namespace

const std::vector<QuadPoint> &triangle_quadrature_7() {
  const double a = 0.7974269853530873;
  const double b = 0.1012865073234563;
  const double c = 0.0597158717897700;
  const double d = 0.4701420641051150;
  static const std::vector<QuadPoint> q = {
      {1.0 / 3.0, 1.0 / 3.0, 9.0 / 80.0},
      {b, b, 0.0629695902724138},
      {a, b, 0.0629695902724138},
      {b, a, 0.0629695902724138},
      {d, d, 0.0661970763942530},
      {c, d, 0.0661970763942530},
      {d, c, 0.0661970763942530}};
  return q;
}

Eigen::Matrix<double, 3, 9> dkt_B(const std::array<Vec2, 3> &p, double xi, double eta,
                                  double &det2a) {
  SideConstants c = side_constants(p);
  det2a = c.det;
  const double x1 = p[0][0], y1 = p[0][1];
  const double x2 = p[1][0], y2 = p[1][1];
  const double x3 = p[2][0], y3 = p[2][1];
  const double x31 = x3 - x1, y31 = y3 - y1;
  const double x12 = x1 - x2, y12 = y1 - y2;
  const auto &P = c.p;
  const auto &Q = c.q;
  const auto &R = c.r;
  const auto &T = c.t;

  Vector9 hx_xi;
  hx_xi <<
      P[6] * (1 - 2 * xi) + (P[5] - P[6]) * eta,
      Q[6] * (1 - 2 * xi) - (Q[5] + Q[6]) * eta,
      -4 + 6 * (xi + eta) + R[6] * (1 - 2 * xi) - eta * (R[5] + R[6]),
      -P[6] * (1 - 2 * xi) + eta * (P[4] + P[6]),
      Q[6] * (1 - 2 * xi) - eta * (Q[6] - Q[4]),
      -2 + 6 * xi + R[6] * (1 - 2 * xi) + eta * (R[4] - R[6]),
      -eta * (P[5] + P[4]),
      eta * (Q[4] - Q[5]),
      -eta * (R[5] - R[4]);

  Vector9 hy_xi;
  hy_xi <<
      T[6] * (1 - 2 * xi) + eta * (T[5] - T[6]),
      1 + R[6] * (1 - 2 * xi) - eta * (R[5] + R[6]),
      -Q[6] * (1 - 2 * xi) + eta * (Q[5] + Q[6]),
      -T[6] * (1 - 2 * xi) + eta * (T[4] + T[6]),
      -1 + R[6] * (1 - 2 * xi) + eta * (R[4] - R[6]),
      -Q[6] * (1 - 2 * xi) - eta * (Q[4] - Q[6]),
      -eta * (T[4] + T[5]),
      eta * (R[4] - R[5]),
      -eta * (Q[4] - Q[5]);

  Vector9 hx_eta;
  hx_eta <<
      -P[5] * (1 - 2 * eta) - xi * (P[6] - P[5]),
      Q[5] * (1 - 2 * eta) - xi * (Q[5] + Q[6]),
      -4 + 6 * (xi + eta) + R[5] * (1 - 2 * eta) - xi * (R[5] + R[6]),
      xi * (P[4] + P[6]),
      xi * (Q[4] - Q[6]),
      -xi * (R[6] - R[4]),
      P[5] * (1 - 2 * eta) - xi * (P[4] + P[5]),
      Q[5] * (1 - 2 * eta) + xi * (Q[4] - Q[5]),
      -2 + 6 * eta + R[5] * (1 - 2 * eta) + xi * (R[4] - R[5]);

  Vector9 hy_eta;
  hy_eta <<
      -T[5] * (1 - 2 * eta) - xi * (T[6] - T[5]),
      1 + R[5] * (1 - 2 * eta) - xi * (R[5] + R[6]),
      -Q[5] * (1 - 2 * eta) + xi * (Q[5] + Q[6]),
      xi * (T[4] + T[6]),
      xi * (R[4] - R[6]),
      -xi * (Q[4] - Q[6]),
      T[5] * (1 - 2 * eta) - xi * (T[4] + T[5]),
      -1 + R[5] * (1 - 2 * eta) + xi * (R[4] - R[5]),
      -Q[5] * (1 - 2 * eta) - xi * (Q[4] - Q[5]);

  Eigen::Matrix<double, 3, 9> B;
  B.setZero();
  B.row(0) = (y31 * hx_xi + y12 * hx_eta) / c.det;
  B.row(1) = (-x31 * hy_xi - x12 * hy_eta) / c.det;
  B.row(2) = (-x31 * hx_xi - x12 * hx_eta + y31 * hy_xi + y12 * hy_eta) / c.det;
  return B;
}

Matrix9 dkt_stiffness(const std::array<Vec2, 3> &p, const Mat3 &D) {
  Eigen::Matrix<double, 3, 3> Dm;
  for (int i = 0; i < 3; ++i)
    for (int j = 0; j < 3; ++j)
      Dm(i, j) = D[i * 3 + j];

  Matrix9 K = Matrix9::Zero();
  // Three-point rule exact for the quadratic integrand B^T D B.
  const std::array<QuadPoint, 3> pts = {{
      {1.0 / 6.0, 1.0 / 6.0, 1.0 / 6.0},
      {2.0 / 3.0, 1.0 / 6.0, 1.0 / 6.0},
      {1.0 / 6.0, 2.0 / 3.0, 1.0 / 6.0}}};
  for (const auto &q : pts) {
    double det2a;
    auto B = dkt_B(p, q.xi, q.eta, det2a);
    K += det2a * q.weight * (B.transpose() * Dm * B);
  }
  return K;
}

void WMap::build(const std::array<Vec2, 3> &p) {
  const double x1 = p[0][0], y1 = p[0][1];
  const double x2 = p[1][0], y2 = p[1][1];
  const double x3 = p[2][0], y3 = p[2][1];
  const double x21 = x2 - x1, y21 = y2 - y1;
  const double x31 = x3 - x1, y31 = y3 - y1;
  const double det = x21 * y31 - y21 * x31;

  Eigen::Matrix<double, 10, 10> A = Eigen::Matrix<double, 10, 10>::Zero();
  Eigen::Matrix<double, 10, 9> R = Eigen::Matrix<double, 10, 9>::Zero();
  const std::array<Vec2, 3> nodes = {{{0, 0}, {1, 0}, {0, 1}}};
  int row = 0;
  for (int li = 0; li < 3; ++li) {
    double xi = nodes[li][0], eta = nodes[li][1];
    auto m = mono(xi, eta);
    A.row(row) = Eigen::Map<const Eigen::Vector<double, 10>>(m.data());
    R(row, 3 * li) = 1.0;
    ++row;

    std::array<double, 10> dx{}, dy{}, ddx{}, ddy{};
    const int powers[10][2] = {{0,0},{1,0},{0,1},{2,0},{1,1},{0,2},{3,0},{2,1},{1,2},{0,3}};
    for (int k = 0; k < 10; ++k) {
      int a = powers[k][0], b = powers[k][1];
      dx[k] = a ? a * std::pow(xi, a - 1) * std::pow(eta, b) : 0.0;
      dy[k] = b ? b * std::pow(xi, a) * std::pow(eta, b - 1) : 0.0;
      ddx[k] = (y31 * dx[k] - y21 * dy[k]) / det;
      ddy[k] = (-x31 * dx[k] + x21 * dy[k]) / det;
    }
    A.row(row) = Eigen::Map<const Eigen::Vector<double, 10>>(ddx.data());
    R(row, 3 * li + 2) = -1.0; // w_x = -theta_y
    ++row;
    A.row(row) = Eigen::Map<const Eigen::Vector<double, 10>>(ddy.data());
    R(row, 3 * li + 1) = 1.0;  // w_y = theta_x
    ++row;
  }
  A(9, 4) = 1.0; // gauge: remove the xi*eta bubble coefficient
  Eigen::Matrix<double, 10, 9> Cmat = A.lu().solve(R);
  for (int k = 0; k < 10; ++k)
    for (int j = 0; j < 9; ++j)
      C[static_cast<size_t>(k) * 9 + j] = Cmat(k, j);
}

Eigen::Vector<double, 9> WMap::shape(double xi, double eta) const {
  auto m = mono(xi, eta);
  Eigen::Vector<double, 9> w = Eigen::Vector<double, 9>::Zero();
  for (int j = 0; j < 9; ++j)
    for (int k = 0; k < 10; ++k)
      w(j) += m[k] * C[static_cast<size_t>(k) * 9 + j];
  return w;
}

double WMap::value(double xi, double eta, const Eigen::VectorXd &u) const {
  return shape(xi, eta).dot(u);
}

void WMap::value_gradient(double xi, double eta, const std::array<Vec2, 3> &p,
                         const Eigen::VectorXd &u_local, double &w, double &wx,
                         double &wy) const {
  auto m = mono(xi, eta);
  std::array<double, 10> c{};
  for (int k = 0; k < 10; ++k)
    for (int j = 0; j < 9; ++j)
      c[k] += C[static_cast<size_t>(k) * 9 + j] * u_local(j);

  const double x1 = p[0][0], y1 = p[0][1];
  const double x2 = p[1][0], y2 = p[1][1];
  const double x3 = p[2][0], y3 = p[2][1];
  const double x21 = x2 - x1, y21 = y2 - y1;
  const double x31 = x3 - x1, y31 = y3 - y1;
  const double det = x21 * y31 - y21 * x31;
  const int powers[10][2] = {{0,0},{1,0},{0,1},{2,0},{1,1},{0,2},{3,0},{2,1},{1,2},{0,3}};
  w = wx = wy = 0.0;
  for (int k = 0; k < 10; ++k) {
    int a = powers[k][0], b = powers[k][1];
    double dx = a ? a * std::pow(xi, a - 1) * std::pow(eta, b) : 0.0;
    double dy = b ? b * std::pow(xi, a) * std::pow(eta, b - 1) : 0.0;
    double ddx = (y31 * dx - y21 * dy) / det;
    double ddy = (-x31 * dx + x21 * dy) / det;
    w += c[k] * m[k];
    wx += c[k] * ddx;
    wy += c[k] * ddy;
  }
}

void dkt_rotation_shapes(const std::array<Vec2, 3> &p, double xi, double eta,
                        Vector9 &Hx, Vector9 &Hy) {
  SideConstants c = side_constants(p);
  const auto &P = c.p;
  const auto &Q = c.q;
  const auto &R = c.r;
  const auto &T = c.t;
  double s = 1.0 - xi - eta;
  double N1 = 2.0 * s * (0.5 - xi - eta);
  double N2 = xi * (2.0 * xi - 1.0);
  double N3 = eta * (2.0 * eta - 1.0);
  double N4 = 4.0 * xi * eta;
  double N5 = 4.0 * eta * s;
  double N6 = 4.0 * xi * s;

  std::array<double, 8> a{}, b{}, cc{}, d{}, e{};
  for (int k = 4; k <= 6; ++k) {
    a[k] = P[k] / 6.0;
    b[k] = Q[k] / 4.0;
    cc[k] = (1.0 - R[k]) / 4.0;
    d[k] = T[k] / 6.0;
    e[k] = (R[k] - 2.0) / 4.0;
  }

  Hx <<
      1.5 * (a[6] * N6 - a[5] * N5),
      b[5] * N5 + b[6] * N6,
      N1 - cc[5] * N5 - cc[6] * N6,
      1.5 * (a[4] * N4 - a[6] * N6),
      b[4] * N4 + b[6] * N6,
      N2 - cc[4] * N4 - cc[6] * N6,
      1.5 * (a[5] * N5 - a[4] * N4),
      b[4] * N4 + b[5] * N5,
      N3 - cc[4] * N4 - cc[5] * N5;

  Hy <<
      1.5 * (d[6] * N6 - d[5] * N5),
      -N1 + e[5] * N5 + e[6] * N6,
      -Hx(1),
      1.5 * (d[4] * N4 - d[6] * N6),
      -N2 + e[4] * N4 + e[6] * N6,
      -Hx(4),
      1.5 * (d[5] * N5 - d[4] * N4),
      -N3 + e[4] * N4 + e[5] * N5,
      -Hx(7);
}

Mat3 orthotropic_D(double e1, double e2, double g12, double nu12, double thickness) {
  Eigen::Matrix<double, 3, 3> q = q_matrix(e1, e2, g12, nu12);
  double scale = thickness * thickness * thickness / 12.0;
  Mat3 out{};
  for (int i = 0; i < 3; ++i)
    for (int j = 0; j < 3; ++j)
      out[i * 3 + j] = q(i, j) * scale;
  return out;
}

Mat3 transform_D(const Mat3 &d_local, double angle_deg) {
  Eigen::Matrix<double, 3, 3> Dl;
  for (int i = 0; i < 3; ++i)
    for (int j = 0; j < 3; ++j)
      Dl(i, j) = d_local[i * 3 + j];
  double th = angle_deg * PI / 180.0;
  double c = std::cos(th), s = std::sin(th);
  Eigen::Matrix<double, 3, 3> T;
  T << c * c, s * s, c * s,
       s * s, c * c, -c * s,
       -2 * c * s, 2 * c * s, c * c - s * s;
  Eigen::Matrix<double, 3, 3> Dg = T.transpose() * Dl * T;
  Mat3 out{};
  for (int i = 0; i < 3; ++i)
    for (int j = 0; j < 3; ++j)
      out[i * 3 + j] = Dg(i, j);
  return out;
}

Mat3 laminate_D(const OrthotropicMaterial &m) {
  Eigen::Matrix<double, 3, 3> D = Eigen::Matrix<double, 3, 3>::Zero();
  if (m.symmetric_pairs) {
    double z_in = 0.0;
    for (const auto &ply : m.plies) {
      double z_out = z_in + ply.thickness;
      double factor = 2.0 * (z_out * z_out * z_out - z_in * z_in * z_in) / 3.0;
      auto q = q_matrix(ply.e1, ply.e2, ply.g12, ply.nu12);
      Mat3 qm{};
      for (int i = 0; i < 3; ++i)
        for (int j = 0; j < 3; ++j) qm[i * 3 + j] = q(i, j);
      Mat3 qg = transform_D(qm, ply.angle_deg);
      for (int i = 0; i < 3; ++i)
        for (int j = 0; j < 3; ++j) D(i, j) += factor * qg[i * 3 + j];
      z_in = z_out;
    }
  } else if (!m.plies.empty()) {
    double z = -m.thickness / 2.0;
    // If parser did not set total thickness, sum ply thicknesses.
    double total = 0;
    for (const auto &p : m.plies) total += p.thickness;
    if (m.thickness <= 0 || std::abs(m.thickness - total) > 1e-12) z = -total / 2.0;
    for (const auto &ply : m.plies) {
      double z1 = z, z2 = z + ply.thickness;
      double factor = (z2 * z2 * z2 - z1 * z1 * z1) / 3.0;
      auto q = q_matrix(ply.e1, ply.e2, ply.g12, ply.nu12);
      Mat3 qm{};
      for (int i = 0; i < 3; ++i)
        for (int j = 0; j < 3; ++j) qm[i * 3 + j] = q(i, j);
      Mat3 qg = transform_D(qm, ply.angle_deg);
      for (int i = 0; i < 3; ++i)
        for (int j = 0; j < 3; ++j) D(i, j) += factor * qg[i * 3 + j];
      z = z2;
    }
  } else {
    Mat3 d0 = orthotropic_D(m.e1, m.e2, m.g12, m.nu12, m.thickness);
    return transform_D(d0, m.angle_deg);
  }
  Mat3 out{};
  for (int i = 0; i < 3; ++i)
    for (int j = 0; j < 3; ++j) out[i * 3 + j] = D(i, j);
  return out;
}

bool barycentric(const std::array<Vec2, 3> &p, double x, double y, double &xi, double &eta) {
  double x1 = p[0][0], y1 = p[0][1];
  double dx1 = p[1][0] - x1, dy1 = p[1][1] - y1;
  double dx2 = p[2][0] - x1, dy2 = p[2][1] - y1;
  double det = dx1 * dy2 - dy1 * dx2;
  if (std::abs(det) < 1e-18) return false;
  double rx = x - x1, ry = y - y1;
  xi = (rx * dy2 - ry * dx2) / det;
  eta = (dx1 * ry - dy1 * rx) / det;
  return true;
}

} // namespace plate::num

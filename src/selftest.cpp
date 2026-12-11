#include "plate_core.hpp"
#include "numerics.hpp"

#include <cmath>
#include <iostream>
#include <stdexcept>

namespace plate {

int run_selftest() {
  using namespace plate::num;

  const double E = 1.0, nu = 0.3, h = 0.01;
  const double G = E / (2.0 * (1.0 + nu));
  Mat3 D = orthotropic_D(E, E, G, nu, h);
  std::array<Vec2, 3> p = {{{0.0, 0.0}, {1.0, 0.0}, {0.0, 1.0}}};
  Matrix9 K = dkt_stiffness(p, D);

  Eigen::VectorXd translation(9);
  translation << 1, 0, 0, 1, 0, 0, 1, 0, 0;
  // w = x: theta_x = w_y = 0, theta_y = -w_x = -1.
  Eigen::VectorXd tilt_x(9);
  tilt_x << 0, 0, -1, 1, 0, -1, 0, 0, -1;
  // w = y: theta_x = 1, theta_y = 0.
  Eigen::VectorXd tilt_y(9);
  tilt_y << 0, 1, 0, 0, 1, 0, 1, 1, 0;

  for (const auto &[name, u] :
       std::vector<std::pair<const char *, Eigen::VectorXd>>{
           {"translation", translation}, {"tilt_x", tilt_x}, {"tilt_y", tilt_y}}) {
    double residual = (K * u).norm();
    double energy = u.dot(K * u);
    std::cout << "selftest rigid " << name << ": residual=" << residual
              << " energy=" << energy << '\n';
    if (residual > 1e-10 || std::abs(energy) > 1e-12)
      throw std::runtime_error("DKT rigid-body mode check failed");
  }

  WMap wmap;
  wmap.build(p);
  Eigen::VectorXd one = Eigen::VectorXd::Ones(9); // all DOFs one is not translation; use below
  Eigen::VectorXd transl = translation;
  double w, wx, wy;
  wmap.value_gradient(0.27, 0.31, p, transl, w, wx, wy);
  if (std::abs(w - 1.0) > 1e-10 || std::abs(wx) > 1e-10 || std::abs(wy) > 1e-10)
    throw std::runtime_error("WMap translation reproduction failed");

  Eigen::VectorXd tx = tilt_x;
  wmap.value_gradient(0.27, 0.31, p, tx, w, wx, wy);
  if (std::abs(w - 0.27) > 1e-8 || std::abs(wx - 1.0) > 1e-8 || std::abs(wy) > 1e-8)
    throw std::runtime_error("WMap linear tilt reproduction failed");

  Eigen::VectorXd ty = tilt_y;
  wmap.value_gradient(0.27, 0.31, p, ty, w, wx, wy);
  if (std::abs(w - 0.31) > 1e-8 || std::abs(wx) > 1e-8 || std::abs(wy - 1.0) > 1e-8)
    throw std::runtime_error("WMap y tilt reproduction failed");

  std::cout << "plate-solver selftest passed\n";
  return 0;
}

} // namespace plate

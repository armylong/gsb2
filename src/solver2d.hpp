#pragma once
#include "bc.hpp"
#include "enthalpy.hpp"
#include <algorithm>
#include <cmath>
#include <utility>
#include <vector>

// 2D fixed-grid enthalpy solver on a rectangle, cell-centered finite volumes,
// explicit in time. Same energy-conserving construction as Solver1D.
class Solver2D {
public:
  Solver2D(const Material& m, double lx, double ly, int nx, int ny, double Tinit,
           BC left, BC right, BC bottom, BC top)
      : m_(m), dx_(lx / nx), dy_(ly / ny), nx_(nx), ny_(ny),
        bl_(std::move(left)), br_(std::move(right)),
        bb_(std::move(bottom)), bt_(std::move(top)),
        H_(nx * ny, H_of_T(m, Tinit)), T_(nx * ny, Tinit), fs_(nx * ny, 0.0),
        Fx_(ny * (nx + 1), 0.0), Fy_((ny + 1) * nx, 0.0) {
    E0_ = energy();
  }

  double dx() const { return dx_; }
  double dy() const { return dy_; }
  int nx() const { return nx_; }
  int ny() const { return ny_; }
  double stableDt(double safety) const {
    return safety / (2.0 * m_.alpha() * (1.0 / (dx_ * dx_) + 1.0 / (dy_ * dy_)));
  }

  double energy() const {  // [J per unit depth]
    double e = 0.0;
    for (double h : H_) e += h;
    return e * dx_ * dy_;
  }
  double liquidFraction() const {
    double s = 0.0;
    for (double f : fs_) s += f;
    return s / (nx_ * ny_);
  }
  double qnet() const { return Qnet_; }
  double qabs() const { return Qabs_; }
  double energyError() const { return std::fabs(energy() - E0_ - Qnet_); }
  double relEnergyError() const { return energyError() / std::max(Qabs_, 1e-30); }

  void step(double t, double dt) {
    const int nx = nx_, ny = ny_;
    for (int c = 0; c < nx * ny; ++c) {
      T_[c] = T_of_H(m_, H_[c]);
      fs_[c] = fs_of_H(m_, H_[c]);
    }
    // x-faces: Fx_[j*(nx+1)+i], flux in +x direction
    for (int j = 0; j < ny; ++j) {
      double* fx = &Fx_[j * (nx + 1)];
      const double* Tr = &T_[j * nx];
      fx[0] = (bl_.type == BC::FixedT) ? m_.k * (bl_.value - Tr[0]) / (0.5 * dx_)
                                       : bl_.q(t);
      for (int i = 1; i < nx; ++i) fx[i] = -m_.k * (Tr[i] - Tr[i - 1]) / dx_;
      fx[nx] = (br_.type == BC::FixedT) ? -m_.k * (br_.value - Tr[nx - 1]) / (0.5 * dx_)
                                        : -br_.q(t);
    }
    // y-faces: Fy_[j*nx+i], flux in +y direction
    for (int i = 0; i < nx; ++i) {
      Fy_[i] = (bb_.type == BC::FixedT) ? m_.k * (bb_.value - T_[i]) / (0.5 * dy_)
                                        : bb_.q(t);
    }
    for (int j = 1; j < ny; ++j)
      for (int i = 0; i < nx; ++i)
        Fy_[j * nx + i] = -m_.k * (T_[j * nx + i] - T_[(j - 1) * nx + i]) / dy_;
    for (int i = 0; i < nx; ++i) {
      Fy_[ny * nx + i] =
          (bt_.type == BC::FixedT) ? -m_.k * (bt_.value - T_[(ny - 1) * nx + i]) / (0.5 * dy_)
                                   : -bt_.q(t);
    }
    for (int j = 0; j < ny; ++j)
      for (int i = 0; i < nx; ++i) {
        int c = j * nx + i;
        H_[c] += dt * ((Fx_[j * (nx + 1) + i] - Fx_[j * (nx + 1) + i + 1]) / dx_ +
                       (Fy_[j * nx + i] - Fy_[(j + 1) * nx + i]) / dy_);
      }
    double qx = 0.0, qy = 0.0, ax = 0.0, ay = 0.0;
    for (int j = 0; j < ny; ++j) {
      qx += Fx_[j * (nx + 1)] - Fx_[j * (nx + 1) + nx];
      ax += std::fabs(Fx_[j * (nx + 1)]) + std::fabs(Fx_[j * (nx + 1) + nx]);
    }
    for (int i = 0; i < nx; ++i) {
      qy += Fy_[i] - Fy_[ny * nx + i];
      ay += std::fabs(Fy_[i]) + std::fabs(Fy_[ny * nx + i]);
    }
    Qnet_ += (qx * dy_ + qy * dx_) * dt;
    Qabs_ += (ax * dy_ + ay * dx_) * dt;
  }

  // Melt-front x position along row j (fs = 0.5 crossing), NaN if none.
  double frontAtRow(int j) const {
    for (int i = 0; i + 1 < nx_; ++i) {
      double a = fs_[j * nx_ + i] - 0.5, b = fs_[j * nx_ + i + 1] - 0.5;
      if (a == 0.0) return (i + 0.5) * dx_;
      if (a * b < 0.0)
        return (i + 0.5) * dx_ +
               dx_ * (0.5 - fs_[j * nx_ + i]) / (fs_[j * nx_ + i + 1] - fs_[j * nx_ + i]);
    }
    return std::nan("");
  }
  // Melt-front y position along column i, NaN if none.
  double frontAtCol(int i) const {
    for (int j = 0; j + 1 < ny_; ++j) {
      double a = fs_[j * nx_ + i] - 0.5, b = fs_[(j + 1) * nx_ + i] - 0.5;
      if (a == 0.0) return (j + 0.5) * dy_;
      if (a * b < 0.0)
        return (j + 0.5) * dy_ +
               dy_ * (0.5 - fs_[j * nx_ + i]) / (fs_[(j + 1) * nx_ + i] - fs_[j * nx_ + i]);
    }
    return std::nan("");
  }
  // Min/max front x over all rows that have a crossing.
  std::pair<double, double> frontExtentX() const {
    double lo = 1e300, hi = -1e300;
    for (int j = 0; j < ny_; ++j) {
      double f = frontAtRow(j);
      if (!std::isnan(f)) { lo = std::min(lo, f); hi = std::max(hi, f); }
    }
    if (lo > hi) return {std::nan(""), std::nan("")};
    return {lo, hi};
  }

  const std::vector<double>& T() const { return T_; }
  const std::vector<double>& fs() const { return fs_; }

private:
  Material m_;
  double dx_, dy_;
  int nx_, ny_;
  BC bl_, br_, bb_, bt_;
  std::vector<double> H_, T_, fs_, Fx_, Fy_;
  double E0_ = 0.0, Qnet_ = 0.0, Qabs_ = 0.0;
};

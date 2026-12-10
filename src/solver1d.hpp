#pragma once
#include "bc.hpp"
#include "enthalpy.hpp"
#include <cmath>
#include <utility>
#include <vector>

// 1D fixed-grid enthalpy solver, cell-centered finite volumes, explicit in time.
// Energy is conserved by construction: the enthalpy update uses exactly the
// face fluxes that are accumulated into the boundary heat ledger.
class Solver1D {
public:
  Solver1D(const Material& m, double len, int n, double Tinit, BC left, BC right)
      : m_(m), dx_(len / n), n_(n), bl_(std::move(left)), br_(std::move(right)),
        H_(n, H_of_T(m, Tinit)), T_(n, Tinit), fs_(n, 0.0), F_(n + 1, 0.0) {
    E0_ = energy();
  }

  double dx() const { return dx_; }
  int n() const { return n_; }
  double stableDt(double safety) const {
    return safety * dx_ * dx_ / (2.0 * m_.alpha());
  }

  // Total stored energy per unit area [J/m^2]
  double energy() const {
    double e = 0.0;
    for (double h : H_) e += h;
    return e * dx_;
  }
  double liquidFraction() const {
    double s = 0.0;
    for (double f : fs_) s += f;
    return s / n_;
  }
  double qnet() const { return Qnet_; }  // net heat entered through boundaries [J/m^2]
  double qabs() const { return Qabs_; }  // sum of |flux|*dt over boundaries [J/m^2]
  double energyError() const { return std::fabs(energy() - E0_ - Qnet_); }
  double relEnergyError() const { return energyError() / std::max(Qabs_, 1e-30); }

  void step(double t, double dt) {
    for (int i = 0; i < n_; ++i) {
      T_[i] = T_of_H(m_, H_[i]);
      fs_[i] = fs_of_H(m_, H_[i]);
    }
    // Face fluxes in +x direction [W/m^2]
    if (bl_.type == BC::FixedT) F_[0] = m_.k * (bl_.value - T_[0]) / (0.5 * dx_);
    else                        F_[0] = bl_.q(t);
    for (int j = 1; j < n_; ++j) F_[j] = -m_.k * (T_[j] - T_[j - 1]) / dx_;
    if (br_.type == BC::FixedT) F_[n_] = -m_.k * (br_.value - T_[n_ - 1]) / (0.5 * dx_);
    else                        F_[n_] = -br_.q(t);

    for (int i = 0; i < n_; ++i) H_[i] += dt * (F_[i] - F_[i + 1]) / dx_;
    Qnet_ += (F_[0] - F_[n_]) * dt;
    Qabs_ += (std::fabs(F_[0]) + std::fabs(F_[n_])) * dt;
  }

  // First x (from the left) where fs crosses `level`, linearly interpolated
  // between cell centres; NaN when no crossing exists.
  double crossing(double level) const {
    for (int i = 0; i + 1 < n_; ++i) {
      double a = fs_[i] - level, b = fs_[i + 1] - level;
      if (a == 0.0) return (i + 0.5) * dx_;
      if (a * b < 0.0) {
        double x0 = (i + 0.5) * dx_;
        return x0 + dx_ * (level - fs_[i]) / (fs_[i + 1] - fs_[i]);
      }
    }
    return std::nan("");
  }

  double front() const { return crossing(0.5); }  // melt front position [m]
  // Interface (mushy) extent: liquid-side edge (fs = 0.95) and solid-side
  // edge (fs = 0.05); NaN when the edge does not exist (e.g. touches boundary)
  std::pair<double, double> interfaceRange() const {
    return {crossing(0.95), crossing(0.05)};
  }

  const std::vector<double>& T() const { return T_; }
  const std::vector<double>& fs() const { return fs_; }

private:
  Material m_;
  double dx_;
  int n_;
  BC bl_, br_;
  std::vector<double> H_, T_, fs_, F_;
  double E0_ = 0.0, Qnet_ = 0.0, Qabs_ = 0.0;
};

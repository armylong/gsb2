#pragma once
// 2D elastic wave propagation solver on a spectral-element mesh.
//
// Governing equations (isotropic, spatially variable):
//     rho u_tt + d rho u_t = div(sigma) + f
//     sigma = lambda (div u) I + 2 mu eps(u)
// with optional absorbing-layer damping d(x) >= 0 (zero in the interior).
//
// Time integration is velocity-Verlet:
//     v <- v + dt/2 a_n
//     u <- u + dt v
//     a_{n+1} <- M^{-1}(K u + f(t_{n+1})) - d v
//     v <- v + dt/2 a_{n+1}
// With d = 0 and f = 0 this is the symplectic leapfrog for a second-order
// system, so the discrete energy is conserved up to bounded O(dt^2) oscillation
// (no secular drift).
#include <functional>
#include <string>
#include <vector>

#include "ew/mesh.h"
#include "ew/operator.h"
#include "ew/wavelet.h"

namespace ew {

struct Source {
  double x = 0.0, z = 0.0;
  double dirx = 1.0, dirz = 0.0;  // force direction (normalised internally)
  double amplitude = 1.0;         // peak total force
  double radius = 0.0;            // spatial smoothing radius (0 = one node)
  Wavelet wavelet;
};

struct Receiver {
  double x = 0.0, z = 0.0;
  int component = 0;   // 0 = ux, 1 = uz
  bool velocity = false;
};

struct Trace {
  double x = 0.0, z = 0.0;
  int component = 0;
  bool velocity = false;
  std::vector<double> t;
  std::vector<double> y;
};

struct SimConfig {
  MeshConfig mesh;
  AbsorbSpec absorb;
  double dt = 0.0;        // 0 => select from CFL
  double cfl = 0.5;        // safety factor for the auto-selected step
  double tEnd = 1.0;
  bool checkFinite = true;
};

class Simulation {
 public:
  explicit Simulation(const SimConfig& cfg);

  void addSource(const Source& s);
  void addReceiver(const Receiver& r);

  std::vector<Trace> run();

  double dt() const { return dt_; }
  double time() const { return t_; }
  int stepCount() const { return step_; }
  const Mesh& mesh() const { return mesh_; }

  // Mechanical energy E = 1/2 sum m|v|^2 + 1/2 u^T K u.
  double energy() const;

  const std::vector<double>& ux() const { return ux_; }
  const std::vector<double>& uz() const { return uz_; }
  const std::vector<double>& vx() const { return vx_; }
  const std::vector<double>& vz() const { return vz_; }

  // Set initial state (for tests) and initialize accelerations accordingly.
  void setState(const std::vector<double>& ux, const std::vector<double>& uz,
                const std::vector<double>& vx, const std::vector<double>& vz);

  // Evaluate total elastic energy and kinetic energy separately.
  void energies(double& kinetic, double& potential) const;

  // One velocity-Verlet step with sources evaluated at time t_ + dt.
  void stepOnce();

  // Interpolate a field component at an arbitrary point (ux/uz or vx/vz).
  double probe(double x, double z, int component, bool velocity) const;

 private:
  void setup();
  void buildSourceWeights();

  void applyForce(double t, std::vector<double>& fx, std::vector<double>& fz) const;
  void computeAcceleration(const std::vector<double>& fx, const std::vector<double>& fz,
                           const std::vector<double>& vx, const std::vector<double>& vz,
                           std::vector<double>& ax, std::vector<double>& az) const;
  void checkField() const;

  SimConfig cfg_;
  Mesh mesh_;
  Operator op_;
  double dt_ = 0.0, t_ = 0.0, omega_max_ = 0.0;
  int step_ = 0;
  std::vector<double> ux_, uz_, vx_, vz_, ax_, az_, fx_, fz_;
  std::vector<Source> sources_;
  std::vector<Receiver> receivers_;
  // Per-source spatial weights over global nodes (sum = 1).
  std::vector<std::vector<double>> src_weights_;
};

}  // namespace ew

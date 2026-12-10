#include "ew/solver.h"

#include <algorithm>
#include <cmath>

#include "ew/common.h"

namespace ew {

Simulation::Simulation(const SimConfig& cfg) : cfg_(cfg), mesh_(cfg.mesh, cfg.absorb), op_(mesh_) {
  omega_max_ = std::sqrt(mesh_.omegaMax2());
  require(omega_max_ > 0.0, "spectral bound is zero; check the mesh");
  // Two independent explicit-scheme limits:
  //  (a) wave CFL:  omega_max * dt < 2  (velocity-Verlet on a 2nd-order system)
  //  (b) damping:   d_max * dt < 1      (explicit sponge update is monotone only
  //                                      below this; above it, the damping term
  //                                      overshoots and the run diverges)
  // The auto-selected step respects both.  A user-supplied dt is accepted only
  // if it also satisfies both, otherwise we throw before any time stepping.
  const double dmax = mesh_.dmax();
  double dt_cfl = cfg_.cfl * 2.0 / omega_max_;
  double dt_damp = (dmax > 0.0) ? 0.9 / dmax : 1e300;
  double dt_limit = std::min(dt_cfl, dt_damp);
  if (cfg_.dt <= 0.0) {
    dt_ = dt_limit;
  } else {
    dt_ = cfg_.dt;
    require(dt_ <= 2.0 / omega_max_,
            fmt("time step dt=%.6g exceeds the wave CFL limit 2/omega_max=%.6g; "
                "reduce dt or use dt <= 0 for automatic selection",
                dt_, 2.0 / omega_max_));
    require(dmax <= 0.0 || dt_ <= 1.0 / dmax,
            fmt("time step dt=%.6g is too large for the absorbing layer "
                "(need dt <= 1/d_max=%.6g); reduce dt",
                dt_, dmax > 0.0 ? 1.0 / dmax : 0.0));
  }
  require(dt_ > 0.0, "time step must be positive");
  setup();
}

void Simulation::setup() {
  int nn = mesh_.numNodes();
  ux_.assign(nn, 0.0);
  uz_.assign(nn, 0.0);
  vx_.assign(nn, 0.0);
  vz_.assign(nn, 0.0);
  ax_.assign(nn, 0.0);
  az_.assign(nn, 0.0);
  fx_.assign(nn, 0.0);
  fz_.assign(nn, 0.0);
}

void Simulation::addSource(const Source& s) {
  require(static_cast<bool>(s.wavelet), "source wavelet must be provided");
  require(s.x >= mesh_.xMin() && s.x <= mesh_.xMax() && s.z >= mesh_.zMin() && s.z <= mesh_.zMax(),
          "source lies outside the domain");
  sources_.push_back(s);
  buildSourceWeights();
}

void Simulation::addReceiver(const Receiver& r) {
  require(r.x >= mesh_.xMin() && r.x <= mesh_.xMax() && r.z >= mesh_.zMin() && r.z <= mesh_.zMax(),
          "receiver lies outside the domain");
  receivers_.push_back(r);
}

void Simulation::buildSourceWeights() {
  // Spatial distribution of each source: a Gaussian (if radius > 0) over the
  // element-local basis evaluated on a stencil of nodes, or the single nearest
  // node.  Normalised to unit total weight so `amplitude` is the total force.
  int nn = mesh_.numNodes();
  src_weights_.assign(sources_.size(), std::vector<double>(nn, 0.0));
  for (size_t s = 0; s < sources_.size(); ++s) {
    const Source& src = sources_[s];
    std::vector<double>& w = src_weights_[s];
    if (src.radius <= 0.0) {
      w[mesh_.nearestNode(src.x, src.z)] = 1.0;
      continue;
    }
    // Gaussian spatial window over all nodes within a few radii.  Summing over
    // the whole neighbourhood (rather than one element) avoids truncating the
    // source when its footprint crosses an element boundary or a material
    // interface.
    const double cutoff = 4.0 * src.radius;
    double ssum = 0.0;
    for (int g = 0; g < nn; ++g) {
      double dx = mesh_.xcoord()[g] - src.x;
      double dz = mesh_.zcoord()[g] - src.z;
      double r2 = dx * dx + dz * dz;
      if (r2 > cutoff * cutoff) continue;
      double gw = std::exp(-r2 / (2.0 * src.radius * src.radius));
      w[g] = gw;
      ssum += gw;
    }
    require(ssum > 0.0, "source footprint found no mesh nodes; increase the radius");
    for (double& v : w) v /= ssum;
  }
}

void Simulation::applyForce(double t, std::vector<double>& fx, std::vector<double>& fz) const {
  std::fill(fx.begin(), fx.end(), 0.0);
  std::fill(fz.begin(), fz.end(), 0.0);
  for (size_t s = 0; s < sources_.size(); ++s) {
    const Source& src = sources_[s];
    double val = src.amplitude * src.wavelet(t);
    if (val == 0.0) continue;
    double nrm = std::sqrt(src.dirx * src.dirx + src.dirz * src.dirz);
    double dx = src.dirx / (nrm > 0 ? nrm : 1.0);
    double dz = src.dirz / (nrm > 0 ? nrm : 1.0);
    const std::vector<double>& w = src_weights_[s];
    for (size_t g = 0; g < fx.size(); ++g) {
      fx[g] += val * dx * w[g];
      fz[g] += val * dz * w[g];
    }
  }
}

void Simulation::computeAcceleration(const std::vector<double>& fx, const std::vector<double>& fz,
                                     const std::vector<double>& vx, const std::vector<double>& vz,
                                     std::vector<double>& ax, std::vector<double>& az) const {
  // a = M^{-1}(K u + f) - d v   (the damping is evaluated at the supplied
  // velocity, which is the midpoint value in velocity-Verlet).
  op_.acceleration(ux_, uz_, fx, fz, ax, az);
  const std::vector<double>& d = mesh_.damping();
  const std::size_t nn = ax.size();
  for (std::size_t g = 0; g < nn; ++g) {
    ax[g] -= d[g] * vx[g];
    az[g] -= d[g] * vz[g];
  }
  // Rigid (u = 0) boundary: no motion, so zero acceleration at those nodes.
  for (int g : mesh_.rigidNodes()) {
    ax[static_cast<std::size_t>(g)] = 0.0;
    az[static_cast<std::size_t>(g)] = 0.0;
  }
}

void Simulation::stepOnce() {
  const std::size_t nn = ux_.size();
  const double dt = dt_;

  // Velocity-Verlet for the second-order system (symplectic when d = f = 0):
  //   v <- v + dt/2 a_n
  //   u <- u + dt v
  //   a_{n+1} <- M^{-1}(K u + f(t+dt)) - d v
  //   v <- v + dt/2 a_{n+1}

  // a_n is already stored in ax_/az_ (computed at current state).
  for (std::size_t g = 0; g < nn; ++g) {
    vx_[g] += 0.5 * dt * ax_[g];
    vz_[g] += 0.5 * dt * az_[g];
    ux_[g] += dt * vx_[g];
    uz_[g] += dt * vz_[g];
  }

  // New forces at t + dt.
  applyForce(t_ + dt, fx_, fz_);
  computeAcceleration(fx_, fz_, vx_, vz_, ax_, az_);
  for (std::size_t g = 0; g < nn; ++g) {
    vx_[g] += 0.5 * dt * ax_[g];
    vz_[g] += 0.5 * dt * az_[g];
  }

  // Rigid boundary: the constraint u = 0 must be held exactly, so clamp the
  // position and velocity there after every update.
  for (int g : mesh_.rigidNodes()) {
    std::size_t i = static_cast<std::size_t>(g);
    ux_[i] = uz_[i] = vx_[i] = vz_[i] = 0.0;
  }

  t_ += dt_;
  ++step_;
  if (cfg_.checkFinite) checkField();
}

void Simulation::setState(const std::vector<double>& ux, const std::vector<double>& uz,
                          const std::vector<double>& vx, const std::vector<double>& vz) {
  const std::size_t nn = ux_.size();
  require(ux.size() == nn && uz.size() == nn && vx.size() == nn && vz.size() == nn,
          "state arrays have the wrong size");
  ux_ = ux;
  uz_ = uz;
  vx_ = vx;
  vz_ = vz;
  std::vector<double> fx(nn, 0.0), fz(nn, 0.0);
  computeAcceleration(fx, fz, vx_, vz_, ax_, az_);
}

void Simulation::checkField() const {
  for (std::size_t g = 0; g < ux_.size(); ++g) {
    if (!std::isfinite(ux_[g]) || !std::isfinite(uz_[g]) || !std::isfinite(vx_[g]) ||
        !std::isfinite(vz_[g]))
      throw Error(fmt("non-finite field value at node %zu at t=%.6g step=%d", g, t_, step_));
  }
}

double Simulation::energy() const {
  double kinetic = 0.0, potential = 0.0;
  energies(kinetic, potential);
  return kinetic + potential;
}

void Simulation::energies(double& kinetic, double& potential) const {
  // Kinetic = 1/2 sum m_i (vx^2 + vz^2).  Potential = 1/2 u^T K u, evaluated
  // element-wise (the element energy routine returns the *full* elastic
  // potential energy, so no extra factor of 1/2 here).
  const auto& mass = mesh_.mass();
  kinetic = 0.0;
  for (size_t g = 0; g < mass.size(); ++g)
    kinetic += 0.5 * mass[g] * (vx_[g] * vx_[g] + vz_[g] * vz_[g]);
  potential = op_.potentialEnergy(ux_, uz_);
}

double Simulation::probe(double x, double z, int component, bool velocity) const {
  require(component == 0 || component == 1, "component must be 0 (ux) or 1 (uz)");
  std::vector<double> w;
  int e = mesh_.interpolationWeights(x, z, w);
  if (e < 0) throw Error("probe point is outside the mesh");
  const Element& el = mesh_.elements()[e];
  const int np = mesh_.nodesPerDir();
  const std::vector<double>& field =
      component == 0 ? (velocity ? vx_ : ux_) : (velocity ? vz_ : uz_);
  double val = 0.0;
  for (int i = 0; i < np; ++i)
    for (int j = 0; j < np; ++j) {
      int l = i * np + j;
      val += w[l] * field[el.node[l]];
    }
  return val;
}

std::vector<Trace> Simulation::run() {
  // Initialise accelerations at t=0.
  applyForce(0.0, fx_, fz_);
  computeAcceleration(fx_, fz_, vx_, vz_, ax_, az_);
  t_ = 0.0;
  step_ = 0;

  std::vector<Trace> traces(receivers_.size());
  for (size_t r = 0; r < receivers_.size(); ++r) {
    traces[r].x = receivers_[r].x;
    traces[r].z = receivers_[r].z;
    traces[r].component = receivers_[r].component;
    traces[r].velocity = receivers_[r].velocity;
  }

  // Sample at every step (including t=0). Number of steps to cover tEnd.
  const int nsteps = std::max(1, static_cast<int>(std::ceil(cfg_.tEnd / dt_ - 1e-12)));

  for (int k = 0; k <= nsteps; ++k) {
    const double tt = t_;
    for (size_t r = 0; r < receivers_.size(); ++r) {
      std::vector<double> w;
      int e = mesh_.interpolationWeights(receivers_[r].x, receivers_[r].z, w);
      if (e < 0) throw Error("receiver is outside the mesh");
      const Element& el = mesh_.elements()[e];
      const int np = mesh_.nodesPerDir();
      double val = 0.0;
      const std::vector<double>& field =
          receivers_[r].component == 0 ? (receivers_[r].velocity ? vx_ : ux_)
                                       : (receivers_[r].velocity ? vz_ : uz_);
      for (int i = 0; i < np; ++i)
        for (int j = 0; j < np; ++j) {
          int l = i * np + j;
          val += w[l] * field[el.node[l]];
        }
      traces[r].t.push_back(tt);
      traces[r].y.push_back(val);
    }
    if (k < nsteps) stepOnce();
  }
  return traces;
}

}  // namespace ew

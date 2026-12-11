// Local 2-D shallow-water solver for small drainage channels and forebays.
//
// Finite-volume scheme on a Cartesian grid:
//   * hydrostatic reconstruction (Audusse et al.) of the free surface onto
//     the face bed, which makes the scheme exactly well balanced for a lake
//     at rest over bed steps,
//   * the matching well-balanced bed-slope source,
//   * an HLLC Riemann solver that reproduces the exact dry-front speed, and
//     MUSCL (minmod) reconstruction of the free surface and velocities,
//   * SSP-RK2 time integration,
//   * a conservative draining limiter that guarantees a non-negative depth
//     without clipping water away or moving it between cells,
//   * a velocity bound scaled to the local water depth, which keeps a thin
//     film over a steep face from developing a grid-scale momentum spike
//     (it bounds momentum only, never water).
// Solid cells (an optional mask) act as vertical walls.
//
// The grid is affine: cell (i,j) sits at
//   x = ox + (i+1/2) dx cos(a) - (j+1/2) dy sin(a)
//   y = oy + (i+1/2) dx sin(a) + (j+1/2) dy cos(a)
// All numerics run in logical (i,j) coordinates, so rotating a case by any
// angle reproduces the same solution exactly; a channel can therefore be run
// at an angle without staircasing.
#pragma once

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <vector>

namespace swe2d {

// Thrown for malformed input or invalid simulation state.  `has_location` is
// true when i/j carry a cell index.
class SweError : public std::runtime_error {
 public:
  SweError(const std::string& message, int i = -1, int j = -1)
      : std::runtime_error(message), i(i), j(j),
        has_location(i >= 0 && j >= 0) {}
  int i;
  int j;
  bool has_location;
};

// ---------------------------------------------------------------------------
// Hydrograph and boundary conditions
// ---------------------------------------------------------------------------

// Gate opening over time, linearly interpolated between knots and held
// constant outside the range.  Values are a total discharge (m^3/s) or a
// discharge per unit width (m^2/s), see `per_unit_width`.  A zero discharge
// closes the gate: the boundary becomes a solid wall that leaks nothing.
struct Hydrograph {
  std::vector<double> times;
  std::vector<double> discharge;
  bool per_unit_width = false;

  bool empty() const { return times.empty(); }
  double at(double t) const;
  void validate(const std::string& what) const;
};

enum class BoundaryKind {
  Wall,    // solid, free-slip wall, no mass flux
  // The channel continues past this side.  Water may leave freely (the
  // outgoing state is copied through); it may not be drawn back in, which
  // would be a feedback path that lets the boundary pump water.  Use Inflow
  // or Level when water must enter.
  Open,
  Level,   // fixed free-surface elevation `level`
  Inflow   // prescribed discharge over a gate segment of this side
};

struct BoundaryCondition {
  BoundaryKind kind = BoundaryKind::Wall;
  double level = 0.0;       // Level
  double gate_begin = 0.0;  // Inflow: gate segment along the boundary (m)
  double gate_end = 0.0;
  Hydrograph hydro;         // Inflow

  static BoundaryCondition wall();
  static BoundaryCondition open();
  static BoundaryCondition at_level(double eta);
  static BoundaryCondition inflow(double begin, double end,
                                  const Hydrograph& hydro);
  static BoundaryCondition inflow(double begin, double end,
                                  double constant_discharge,
                                  bool per_unit_width = false);
};

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

struct Config {
  int nx = 0;
  int ny = 0;
  double dx = 1.0;  // cell size in x (m)
  double dy = 1.0;  // cell size in y (m)

  double gravity = 9.81;
  double cfl = 0.4;
  // Depths at or below this value count as dry in reconstruction and in the
  // Riemann solver, and make the output wet flag false.
  double dry_tolerance = 1e-6;
  // Upper bound on the explicit time step, also used when the domain is
  // motionless.  Keeps hydrograph knots resolved.
  double max_dt = 0.25;
  double end_time = 0.0;

  // Grid orientation and origin (see the file comment).
  double angle = 0.0;  // radians, counter-clockwise
  double origin_x = 0.0;
  double origin_y = 0.0;

  // Bed elevation, row-major index j*nx + i.  Required.
  std::vector<double> bed;
  // Initial water depth, same layout.  Empty means all dry.
  std::vector<double> depth;
  // Optional initial velocities, same layout.
  std::vector<double> u;
  std::vector<double> v;
  // Optional solid mask, same layout: 1 marks a wall cell.  Solid cells
  // carry no water.
  std::vector<std::uint8_t> solid;

  BoundaryCondition left;
  BoundaryCondition right;
  BoundaryCondition bottom;
  BoundaryCondition top;
};

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------

struct Diagnostics {
  double time = 0.0;
  double dt = 0.0;
  double volume = 0.0;              // sum h dx dy
  double volume_initial = 0.0;
  double cumulative_inflow = 0.0;   // m^3 entering the domain
  double cumulative_outflow = 0.0;  // m^3 leaving the domain
  // volume - volume_initial - inflow + outflow, recomputed from the state.
  double budget_error = 0.0;
  double max_speed = 0.0;
  double min_depth = 0.0;
  std::size_t wet_cells = 0;
  std::size_t dry_cells = 0;
  std::size_t solid_cells = 0;
  std::size_t steps = 0;
};

// ---------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------

class Simulation {
 public:
  // Takes ownership of the config; the state moves the input arrays.
  explicit Simulation(Config config);

  // Throws SweError for inconsistent configuration.  Called by the
  // constructor; also exposed for tools and tests.
  void validate() const;

  const Config& config() const { return cfg_; }
  int nx() const { return cfg_.nx; }
  int ny() const { return cfg_.ny; }
  double dx() const { return cfg_.dx; }
  double dy() const { return cfg_.dy; }
  double time() const { return time_; }

  const std::vector<double>& bed() const { return z_; }
  const std::vector<double>& depth() const { return h_; }
  const std::vector<double>& momentum_x() const { return hu_; }
  const std::vector<double>& momentum_y() const { return hv_; }
  const std::vector<std::uint8_t>& solid() const { return solid_; }

  std::size_t index(int i, int j) const {
    return static_cast<std::size_t>(j) * cfg_.nx + i;
  }
  // Physical cell-centre coordinates (grid may be rotated).
  double x_at(int i) const;
  double y_at(int j) const;
  void cell_centre(int i, int j, double& x, double& y) const;

  bool is_solid(std::size_t k) const { return solid_[k] != 0; }
  bool wet(std::size_t k) const {
    return solid_[k] == 0 && h_[k] > cfg_.dry_tolerance;
  }
  double eta(std::size_t k) const { return z_[k] + h_[k]; }
  double speed(std::size_t k) const;

  // One explicit step.  Returns false once the stop time (default end_time)
  // is reached.  Positive max_dt / stop_time cap the step; used to land on
  // output times.
  bool step(double max_dt = 0.0, double stop_time = -1.0);
  // Integrate to `target_time` (clipped by end_time).  A positive base_dt
  // caps the step, so output lands on a regular grid.
  void advance_to(double target_time, double base_dt = 0.0);
  // Snapshot of the whole state, e.g. for restarting or for a callback that
  // needs the previous state.
  struct State {
    double time = 0.0;
    std::vector<double> depth, hu, hv;
  };
  State state() const {
    return State{time_, h_, hu_, hv_};
  }
  void restore(const State& s);
  // Integrate to end_time, calling `on_output(sim)` every output_dt (0 means
  // end only).  Throws SweError on invalid state.
  template <typename Fn>
  void run(double output_dt, Fn&& on_output) {
    if (output_dt <= 0.0) {
      advance_to(cfg_.end_time);
      on_output(*this);
      return;
    }
    double next = std::min(output_dt, cfg_.end_time);
    while (true) {
      advance_to(next);
      on_output(*this);
      if (time_ >= cfg_.end_time - 1e-12 * (1.0 + cfg_.end_time)) break;
      next = std::min(time_ + output_dt, cfg_.end_time);
    }
  }

  double compute_stable_dt() const;
  double measure_volume() const;
  // Bytes owned by the solver arrays (for memory-limit checks).
  std::size_t memory_bytes() const;

  // Recompute aggregate diagnostics from the current state.
  void refresh_diagnostics();
  const Diagnostics& diagnostics() const { return diag_; }

  double volume() const { return volume_; }
  double cumulative_inflow() const { return inflow_; }
  double cumulative_outflow() const { return outflow_; }
  double budget_error() const {
    return volume_ - volume_initial_ - inflow_ + outflow_;
  }

 private:
  struct FaceState {
    double eta = 0.0;
    double u = 0.0;
    double v = 0.0;
    double h = 0.0;  // wetted depth at the face, >= 0
  };
  struct Flux {
    double mass = 0.0;  // normal mass flux per unit width, +x / +y positive
    double qx = 0.0;
    double qy = 0.0;
  };

  // State arrays are passed explicitly so the RK stages can read one state
  // and write another without aliasing.
  FaceState extrapolate_x(const double* hs, const double* hus,
                          const double* hvs, int i, int j, int dir) const;
  FaceState extrapolate_y(const double* hs, const double* hus,
                          const double* hvs, int i, int j, int dir) const;

  Flux hll_x(const FaceState& L, const FaceState& R) const;
  Flux hll_y(const FaceState& L, const FaceState& R) const;
  Flux boundary_flux_x(int side, int j, const FaceState& own, double t,
                       double& face_depth) const;
  Flux boundary_flux_y(int side, int i, const FaceState& own, double t,
                       double& face_depth) const;

  // Fill the face flux cache and the reconstructed face depths from the
  // given state at time t.
  void compute_fluxes(const double* hs, const double* hus, const double* hvs,
                      double t);
  // Rate of change of cell (i,j) from the cached fluxes, including the
  // well-balanced hydrostatic correction.
  void cell_residual(std::size_t k, int i, int j, const double* hs,
                     double* rh, double* rhu, double* rhv) const;
  // Scale face fluxes so that no cell is drained below zero.  Conservative:
  // each face flux is scaled once, so both neighbours see the same value.
  void limit_fluxes(const double* hs, double dt);
  // Recompute hloc_ (the deepest water around each cell) from the state.
  void compute_local_depth(const double* hs);
  // Bound every cell's velocity to a generous multiple of the gravity-wave
  // speed of the local water.  Applied in place to (h, hu, hv).
  void limit_velocity(double* hs, double* hus, double* hvs);
  // Wall flux: zero mass, pressure g/2 h^2, no tangential stress.
  Flux wall_x(double h_face) const;
  Flux wall_y(double h_face) const;
  // Boundary volume rates implied by the cached (already limited) fluxes.
  void boundary_rates(double& rate_in, double& rate_out) const;

  double gate_discharge_at(const BoundaryCondition& bc, double t,
                           int gate_cells, double face_length) const;
  int gate_cells_x(int side) const;
  int gate_cells_y(int side) const;
  bool gate_cell_x(int side, int j) const;
  bool gate_cell_y(int side, int i) const;

  const BoundaryCondition& boundary_x(int side) const {
    return side < 0 ? cfg_.left : cfg_.right;
  }
  const BoundaryCondition& boundary_y(int side) const {
    return side < 0 ? cfg_.bottom : cfg_.top;
  }

  std::size_t face_x(int i, int j) const {
    return static_cast<std::size_t>(j) * (cfg_.nx + 1) + i;
  }
  std::size_t face_y(int i, int j) const {
    return static_cast<std::size_t>(j) * cfg_.nx + i;
  }

  Config cfg_;
  std::vector<double> z_, h_, hu_, hv_;
  std::vector<std::uint8_t> solid_;
  // First RK stage: U1 = U + dt R(U).
  std::vector<double> h1_, hu1_, hv1_;

  // Face fluxes: (nx+1)*ny x faces, nx*(ny+1) y faces.  Mass fluxes are kept
  // in double precision because they set the mass budget; momentum fluxes are
  // float, which is ample for momentum transport and halves their footprint.
  std::vector<double> fxm_, fym_;
  std::vector<float> fxqx_, fxqy_, fyqx_, fyqy_;
  // Reconstructed face depths wetted at each face, from each side.
  std::vector<float> hxl_, hxr_;  // x faces: left-cell and right-cell depth
  std::vector<float> hyb_, hyt_;  // y faces: bottom-cell and top-cell depth
  // Scratch: first the outgoing volume of a cell, then its draining factor.
  std::vector<float> theta_;
  // Deepest water among each cell and its four neighbours: the scale used to
  // bound a cell's velocity.
  std::vector<float> hloc_;

  double volume_ = 0.0;
  double volume_initial_ = 0.0;
  double inflow_ = 0.0;
  double outflow_ = 0.0;

  double time_ = 0.0;
  Diagnostics diag_;
};

// ---------------------------------------------------------------------------
// Case files and output
// ---------------------------------------------------------------------------

// Read a key = value case file ('#' comments).  Throws SweError naming the
// offending line.  See README.md for the grammar.
Config load_case(const std::string& path);

// CSV: i,j,x,y,bed,depth,eta,u,v,state  (state: 1 wet, 0 dry, 2 solid).
void write_snapshot_csv(const Simulation& sim, const std::string& path);
// Little-endian: int32 nx, int32 ny, double dx, dy, time, then row-major bed,
// depth, eta, hu, hv (doubles) and one state byte per cell.
void write_snapshot_binary(const Simulation& sim, const std::string& path);
// One row per call: time,dt,volume,volume_initial,inflow,outflow,
// budget_error,min_depth,max_speed,wet_cells,dry_cells,steps.
void append_budget_csv(const Simulation& sim, const std::string& path,
                       bool write_header);

std::string boundary_kind_name(BoundaryKind kind);

}  // namespace swe2d

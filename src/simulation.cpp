#include "swe2d/simulation.hpp"

#include <algorithm>
#include <cmath>
#include <limits>

namespace swe2d {
namespace {

inline bool finite(double x) { return std::isfinite(x); }

// Minmod-limited slope from samples left, centre, right on a uniform grid of
// spacing h.  Zero at local extrema.
inline double minmod_slope(double left, double centre, double right, double h) {
  const double dl = (centre - left) / h;
  const double dr = (right - centre) / h;
  if (dl * dr <= 0.0) return 0.0;
  return (std::fabs(dl) < std::fabs(dr)) ? dl : dr;
}

struct HllResult {
  double mass;
  double qn;
  double qt;
};

// HLLC flux in the normal direction, with dry-bed aware wave speeds.
//
// For a wet/dry interface the right-going (or left-going) wave is estimated
// as u + 2c, the exact speed of the wetting front of a dam break onto a dry
// bed.  Using the acoustic speed c instead would cap the front speed and make
// the flood arrive far too late.  Both-dry faces carry no flux.
//
// L/R carry normal and tangential velocities in the ordering chosen by the
// caller; `dry` is the depth below which a state counts as dry.
HllResult hllc_flux(double g, double dry, double hL, double unL, double utL,
                    double hR, double unR, double utR) {
  HllResult out{0.0, 0.0, 0.0};
  const bool dryL = hL <= dry;
  const bool dryR = hR <= dry;
  if (dryL && dryR) return out;
  if (dryL) {
    hL = 0.0;
    unL = 0.0;
    utL = 0.0;
  }
  if (dryR) {
    hR = 0.0;
    unR = 0.0;
    utR = 0.0;
  }

  const double cL = std::sqrt(g * hL);
  const double cR = std::sqrt(g * hR);
  double sL, sR;
  if (dryR) {
    sL = unL - cL;
    sR = unL + 2.0 * cL;  // wetting front over a dry bed
  } else if (dryL) {
    sL = unR - 2.0 * cR;
    sR = unR + cR;
  } else {
    sL = std::min(unL - cL, unR - cR);
    sR = std::max(unL + cL, unR + cR);
  }

  const double fLm = hL * unL;
  const double fRm = hR * unR;
  const double fLq = hL * unL * unL + 0.5 * g * hL * hL;
  const double fRq = hR * unR * unR + 0.5 * g * hR * hR;
  const double fLt = hL * unL * utL;
  const double fRt = hR * unR * utR;

  if (sL >= 0.0) {
    out.mass = fLm;
    out.qn = fLq;
    out.qt = fLt;
    return out;
  }
  if (sR <= 0.0) {
    out.mass = fRm;
    out.qn = fRq;
    out.qt = fRt;
    return out;
  }

  const double pL = 0.5 * g * hL * hL;
  const double pR = 0.5 * g * hR * hR;
  const double den = hL * (sL - unL) - hR * (sR - unR);
  if (std::fabs(den) < 1e-300) {
    // Degenerate: fall back to the acoustic HLL flux.
    const double d = sR - sL;
    out.mass = (sR * fLm - sL * fRm + sL * sR * (hR - hL)) / d;
    out.qn = (sR * fLq - sL * fRq + sL * sR * (hR * unR - hL * unL)) / d;
    out.qt = (sR * fLt - sL * fRt + sL * sR * (hR * utR - hL * utL)) / d;
    return out;
  }
  const double sStar =
      (pR - pL + hL * unL * (sL - unL) - hR * unR * (sR - unR)) / den;

  if (sStar >= 0.0) {
    const double d = sL - sStar;
    if (std::fabs(d) < 1e-300) {
      out.mass = fLm;
      out.qn = fLq;
      out.qt = fLt;
      return out;
    }
    const double hStar = hL * (sL - unL) / d;
    out.mass = fLm + sL * (hStar - hL);
    out.qn = fLq + sL * (hStar * sStar - hL * unL);
    out.qt = fLt + sL * (hStar * utL - hL * utL);
  } else {
    const double d = sR - sStar;
    if (std::fabs(d) < 1e-300) {
      out.mass = fRm;
      out.qn = fRq;
      out.qt = fRt;
      return out;
    }
    const double hStar = hR * (sR - unR) / d;
    out.mass = fRm + sR * (hStar - hR);
    out.qn = fRq + sR * (hStar * sStar - hR * unR);
    out.qt = fRt + sR * (hStar * utR - hR * utR);
  }
  return out;
}

// Flux at a wet/dry interface from the exact rarefaction solution, sampled at
// the face.  For a left state (hL, uL) against a dry bed the fan has
//     u + 2c = uL + 2cL,   xi = u - c,
// so at xi = 0:  c = u = (uL + 2cL)/3.  This reproduces the exact front speed
// 2cL, which neither HLL nor HLLC does (both under-predict it, delaying the
// flood arrival).  The mass flux is zero once the whole fan runs back into
// the wet cell, i.e. when uL + 2cL <= 0.
//
// Returns the flux with normal/tangential ordering of the caller.  `wet_left`
// says which side is wet.
HllResult dry_bed_flux(double g, bool wet_left, double hw, double unw,
                       double utw) {
  HllResult out{0.0, 0.0, 0.0};
  if (hw <= 0.0) return out;
  const double cw = std::sqrt(g * hw);
  // Waves travel at unw - cw (into the wet cell) and unw + 2cw (front).
  // Convert to the frame where positive points from wet to dry.
  const double tail = (wet_left ? unw + 2.0 * cw : -(unw - 2.0 * cw));
  const double head = (wet_left ? unw - cw : -(unw + cw));
  if (tail <= 0.0) return out;  // the fan runs back into the wet cell
  if (head >= 0.0) {
    // Supersonic outflow: the face sees the undisturbed wet state.
    const double un = wet_left ? unw : -unw;
    const double ut = wet_left ? utw : -utw;
    out.mass = hw * un;
    out.qn = hw * un * un + 0.5 * g * hw * hw;
    out.qt = hw * un * ut;
    return out;
  }
  // Upstream of a critical state the fan is a simple wave and the total head
  // is constant, so the velocity at the face is not the fan value c but
  //     u_face = u_w + 2(c_w - c),   c = c_w/3,
  // whose kinetic energy is consistent with the pressure the wet cell
  // supplies.  Using u = c instead pumps energy into a thin film next to a
  // tall column every step (the mass is negligible but the momentum is not).
  const double c = tail / 3.0;
  const double hs = c * c / g;
  const double uf = tail - 2.0 * c;  // = uw + 2c_w - 2c
  out.mass = hs * uf;
  out.qn = hs * uf * uf + 0.5 * g * hs * hs;
  out.qt = 0.0;
  return out;
}

// Depth at which a prescribed discharge per unit width flows critically.
// A gate discharging into a shallow or dry channel is treated as a critical
// inlet, which bounds the inlet velocity for any hydrograph.
inline double critical_depth(double q, double g) {
  if (!(q > 0.0)) return 0.0;
  return std::cbrt(q * q / g);
}

// Hydrostatic reconstruction onto the face bed: clip the reconstructed free
// surface below by zface, giving a non-negative face depth.
inline void hydrostatic(double zface, double& eta, double& h) {
  if (eta < zface) eta = zface;
  h = eta - zface;
  if (h < 0.0) h = 0.0;
}

}  // namespace

// ---------------------------------------------------------------------------
// Hydrograph / boundary conditions
// ---------------------------------------------------------------------------

double Hydrograph::at(double t) const {
  if (times.empty()) return 0.0;
  if (!finite(t)) return 0.0;
  if (t <= times.front()) return discharge.front();
  if (t >= times.back()) return discharge.back();
  std::size_t k = 1;
  while (k < times.size() && times[k] < t) ++k;
  const double t0 = times[k - 1];
  const double t1 = times[k];
  const double span = t1 - t0;
  if (!(span > 0.0)) return discharge[k - 1];
  const double w = (t - t0) / span;
  return discharge[k - 1] + w * (discharge[k] - discharge[k - 1]);
}

void Hydrograph::validate(const std::string& what) const {
  if (times.size() != discharge.size()) {
    throw SweError(what + ": times and discharge lengths differ");
  }
  if (times.empty()) throw SweError(what + ": empty hydrograph");
  for (std::size_t k = 0; k < times.size(); ++k) {
    if (!finite(times[k]) || !finite(discharge[k])) {
      throw SweError(what + ": non-finite value at knot " + std::to_string(k));
    }
    if (k > 0 && !(times[k] > times[k - 1])) {
      throw SweError(what + ": times must strictly increase (knot " +
                     std::to_string(k) + ")");
    }
    if (discharge[k] < 0.0) {
      throw SweError(what + ": negative discharge at knot " +
                     std::to_string(k));
    }
  }
}

BoundaryCondition BoundaryCondition::wall() { return BoundaryCondition{}; }

BoundaryCondition BoundaryCondition::open() {
  BoundaryCondition bc;
  bc.kind = BoundaryKind::Open;
  return bc;
}

BoundaryCondition BoundaryCondition::at_level(double eta) {
  BoundaryCondition bc;
  bc.kind = BoundaryKind::Level;
  bc.level = eta;
  return bc;
}

BoundaryCondition BoundaryCondition::inflow(double begin, double end,
                                            const Hydrograph& hydro) {
  BoundaryCondition bc;
  bc.kind = BoundaryKind::Inflow;
  bc.gate_begin = std::min(begin, end);
  bc.gate_end = std::max(begin, end);
  bc.hydro = hydro;
  return bc;
}

BoundaryCondition BoundaryCondition::inflow(double begin, double end,
                                            double constant_discharge,
                                            bool per_unit_width) {
  Hydrograph h;
  h.times = {0.0};
  h.discharge = {constant_discharge};
  h.per_unit_width = per_unit_width;
  return inflow(begin, end, h);
}

std::string boundary_kind_name(BoundaryKind kind) {
  switch (kind) {
    case BoundaryKind::Wall: return "wall";
    case BoundaryKind::Open: return "open";
    case BoundaryKind::Level: return "level";
    case BoundaryKind::Inflow: return "inflow";
  }
  return "unknown";
}

// ---------------------------------------------------------------------------
// Construction / validation
// ---------------------------------------------------------------------------

Simulation::Simulation(Config config) : cfg_(std::move(config)) {
  validate();

  const std::size_t n = static_cast<std::size_t>(cfg_.nx) * cfg_.ny;
  z_ = std::move(cfg_.bed);
  h_.assign(n, 0.0);
  hu_.assign(n, 0.0);
  hv_.assign(n, 0.0);
  if (!cfg_.depth.empty()) h_ = std::move(cfg_.depth);
  if (!cfg_.u.empty()) {
    const std::vector<double>& u = cfg_.u;
    for (std::size_t k = 0; k < n; ++k) hu_[k] = u[k] * h_[k];
  }
  if (!cfg_.v.empty()) {
    const std::vector<double>& v = cfg_.v;
    for (std::size_t k = 0; k < n; ++k) hv_[k] = v[k] * h_[k];
  }
  solid_.assign(n, 0);
  if (!cfg_.solid.empty()) solid_ = std::move(cfg_.solid);
  for (std::size_t k = 0; k < n; ++k) {
    if (solid_[k]) {
      // Solid cells are never wet.
      h_[k] = hu_[k] = hv_[k] = 0.0;
    } else if (h_[k] < 0.0) {
      throw SweError("negative initial depth", static_cast<int>(k % cfg_.nx),
                     static_cast<int>(k / cfg_.nx));
    }
  }
  // The solver owns the arrays; drop the config copies.
  cfg_.bed.clear();
  cfg_.bed.shrink_to_fit();
  cfg_.depth.clear();
  cfg_.depth.shrink_to_fit();
  cfg_.u.clear();
  cfg_.u.shrink_to_fit();
  cfg_.v.clear();
  cfg_.v.shrink_to_fit();
  cfg_.solid.clear();
  cfg_.solid.shrink_to_fit();

  const std::size_t nfx = static_cast<std::size_t>(cfg_.nx + 1) * cfg_.ny;
  const std::size_t nfy = static_cast<std::size_t>(cfg_.nx) * (cfg_.ny + 1);
  fxm_.assign(nfx, 0.0);
  fxqx_.assign(nfx, 0.0f);
  fxqy_.assign(nfx, 0.0f);
  fym_.assign(nfy, 0.0);
  fyqx_.assign(nfy, 0.0f);
  fyqy_.assign(nfy, 0.0f);
  hxl_.assign(nfx, 0.0f);
  hxr_.assign(nfx, 0.0f);
  hyb_.assign(nfy, 0.0f);
  hyt_.assign(nfy, 0.0f);
  theta_.assign(n, 1.0f);
  hloc_.assign(n, 0.0f);
  h1_.assign(n, 0.0);
  hu1_.assign(n, 0.0);
  hv1_.assign(n, 0.0);

  volume_ = measure_volume();
  volume_initial_ = volume_;
  refresh_diagnostics();
}

void Simulation::validate() const {
  if (cfg_.nx <= 0 || cfg_.ny <= 0) {
    throw SweError("grid dimensions must be positive");
  }
  const std::size_t n = static_cast<std::size_t>(cfg_.nx) * cfg_.ny;
  if (n > (std::size_t{1} << 32)) throw SweError("grid is too large");
  if (!(cfg_.dx > 0.0) || !(cfg_.dy > 0.0) || !finite(cfg_.dx) ||
      !finite(cfg_.dy)) {
    throw SweError("cell sizes must be positive and finite");
  }
  if (!(cfg_.gravity > 0.0) || !finite(cfg_.gravity)) {
    throw SweError("gravity must be positive and finite");
  }
  if (!(cfg_.cfl > 0.0 && cfg_.cfl <= 1.0) || !finite(cfg_.cfl)) {
    throw SweError("CFL number must lie in (0, 1]");
  }
  if (!(cfg_.dry_tolerance >= 0.0) || !finite(cfg_.dry_tolerance)) {
    throw SweError("dry tolerance must be non-negative and finite");
  }
  if (!(cfg_.max_dt > 0.0) || !finite(cfg_.max_dt)) {
    throw SweError("max_dt must be positive and finite");
  }
  if (!(cfg_.end_time >= 0.0) || !finite(cfg_.end_time)) {
    throw SweError("end_time must be non-negative and finite");
  }
  if (!finite(cfg_.angle) || !finite(cfg_.origin_x) ||
      !finite(cfg_.origin_y)) {
    throw SweError("grid origin and rotation angle must be finite");
  }

  auto check_field = [&](const std::vector<double>& f, const char* name,
                         bool required) {
    if (f.empty()) {
      if (required) {
        throw SweError(std::string(name) + " is missing (expected " +
                       std::to_string(n) + " values)");
      }
      return;
    }
    if (f.size() != n) {
      throw SweError(std::string(name) + " has " + std::to_string(f.size()) +
                     " values, expected " + std::to_string(n));
    }
    for (std::size_t k = 0; k < n; ++k) {
      if (!finite(f[k])) {
        throw SweError(std::string(name) + " is not finite",
                       static_cast<int>(k % cfg_.nx),
                       static_cast<int>(k / cfg_.nx));
      }
    }
  };
  check_field(cfg_.bed, "bed", true);
  check_field(cfg_.depth, "depth", false);
  check_field(cfg_.u, "u", false);
  check_field(cfg_.v, "v", false);
  if (!cfg_.solid.empty() && cfg_.solid.size() != n) {
    throw SweError("solid mask has " + std::to_string(cfg_.solid.size()) +
                   " values, expected " + std::to_string(n));
  }

  const double along_y = cfg_.ny * cfg_.dy;
  const double along_x = cfg_.nx * cfg_.dx;
  auto check_bc = [&](const BoundaryCondition& bc, const char* side,
                      double length) {
    if (bc.kind == BoundaryKind::Level && !finite(bc.level)) {
      throw SweError(std::string(side) + " boundary: level is not finite");
    }
    if (bc.kind == BoundaryKind::Inflow) {
      bc.hydro.validate(std::string(side) + " boundary hydrograph");
      if (!finite(bc.gate_begin) || !finite(bc.gate_end)) {
        throw SweError(std::string(side) + " boundary: gate segment is not "
                       "finite");
      }
      if (!(bc.gate_end > bc.gate_begin)) {
        throw SweError(std::string(side) +
                       " boundary: gate segment has zero length");
      }
      if (bc.gate_begin < 0.0 || bc.gate_end > length) {
        throw SweError(std::string(side) + " boundary: gate segment [" +
                       std::to_string(bc.gate_begin) + ", " +
                       std::to_string(bc.gate_end) +
                       "] lies outside the boundary of length " +
                       std::to_string(length));
      }
    }
  };
  check_bc(cfg_.left, "left", along_y);
  check_bc(cfg_.right, "right", along_y);
  check_bc(cfg_.bottom, "bottom", along_x);
  check_bc(cfg_.top, "top", along_x);
}

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

void Simulation::cell_centre(int i, int j, double& x, double& y) const {
  const double lx = (i + 0.5) * cfg_.dx;
  const double ly = (j + 0.5) * cfg_.dy;
  const double c = std::cos(cfg_.angle);
  const double s = std::sin(cfg_.angle);
  x = cfg_.origin_x + lx * c - ly * s;
  y = cfg_.origin_y + lx * s + ly * c;
}

double Simulation::x_at(int i) const {
  double x, y;
  cell_centre(i, 0, x, y);
  return x;
}

double Simulation::y_at(int j) const {
  double x, y;
  cell_centre(0, j, x, y);
  return y;
}

double Simulation::speed(std::size_t k) const {
  if (is_solid(k) || h_[k] <= cfg_.dry_tolerance) return 0.0;
  const double u = hu_[k] / h_[k];
  const double v = hv_[k] / h_[k];
  return std::sqrt(u * u + v * v);
}

bool Simulation::gate_cell_x(int side, int j) const {
  const BoundaryCondition& bc = boundary_x(side);
  if (bc.kind != BoundaryKind::Inflow) return false;
  const double lo = j * cfg_.dy;
  const double hi = lo + cfg_.dy;
  return hi > bc.gate_begin && lo < bc.gate_end;
}

bool Simulation::gate_cell_y(int side, int i) const {
  const BoundaryCondition& bc = boundary_y(side);
  if (bc.kind != BoundaryKind::Inflow) return false;
  const double lo = i * cfg_.dx;
  const double hi = lo + cfg_.dx;
  return hi > bc.gate_begin && lo < bc.gate_end;
}

int Simulation::gate_cells_x(int side) const {
  if (boundary_x(side).kind != BoundaryKind::Inflow) return 0;
  int n = 0;
  for (int j = 0; j < cfg_.ny; ++j) {
    if (gate_cell_x(side, j)) ++n;
  }
  return n;
}

int Simulation::gate_cells_y(int side) const {
  if (boundary_y(side).kind != BoundaryKind::Inflow) return 0;
  int n = 0;
  for (int i = 0; i < cfg_.nx; ++i) {
    if (gate_cell_y(side, i)) ++n;
  }
  return n;
}

// Discharge per unit width (m^2/s) carried by one open gate face.
// `face_length` is the length of one gate face: dy for x-normal boundaries
// and dx for y-normal boundaries.  A total discharge is spread over the
// discretised gate width, so the volume entering the domain is exactly the
// hydrograph integral whatever the grid alignment.
double Simulation::gate_discharge_at(const BoundaryCondition& bc, double t,
                                     int gate_cells,
                                     double face_length) const {
  if (gate_cells <= 0 || !(face_length > 0.0)) return 0.0;
  const double q = bc.hydro.at(t);
  if (bc.hydro.per_unit_width) return q;
  return q / (gate_cells * face_length);
}

// ---------------------------------------------------------------------------
// Reconstruction
// ---------------------------------------------------------------------------

// Extrapolate cell (i,j) to its left (dir=-1) or right (dir=+1) face.  The
// free surface and velocities get a minmod-limited slope.  Slopes are dropped
// whenever either cell is dry or solid, which keeps the reconstruction
// monotone and keeps a wet cell from being pushed dry by a dry neighbour.
Simulation::FaceState Simulation::extrapolate_x(const double* hs,
                                                const double* hus,
                                                const double* hvs, int i, int j,
                                                int dir) const {
  const std::size_t k = index(i, j);
  const double hi = hs[k];
  const bool wet = solid_[k] == 0 && hi > cfg_.dry_tolerance;
  FaceState s;
  const double eta = z_[k] + hi;
  s.eta = eta;
  s.u = wet ? hus[k] / hi : 0.0;
  s.v = wet ? hvs[k] / hi : 0.0;
  if (!wet) return s;

  const int ii = i + dir;
  if (ii < 0 || ii >= cfg_.nx) return s;  // boundary: first order
  const std::size_t kk = index(ii, j);
  if (solid_[kk] || hs[kk] <= cfg_.dry_tolerance) return s;

  const double etan = z_[kk] + hs[kk];
  const double un = hus[kk] / hs[kk];
  const double vn = hvs[kk] / hs[kk];
  double slope_eta = 0.0, slope_u = 0.0, slope_v = 0.0;
  const int ib = i - dir;
  if (ib >= 0 && ib < cfg_.nx) {
    const std::size_t kb = index(ib, j);
    if (!solid_[kb] && hs[kb] > cfg_.dry_tolerance) {
      slope_eta = minmod_slope(z_[kb] + hs[kb], eta, etan, cfg_.dx);
      slope_u = minmod_slope(hus[kb] / hs[kb], s.u, un, cfg_.dx);
      slope_v = minmod_slope(hvs[kb] / hs[kb], s.v, vn, cfg_.dx);
    }
  } else {
    // Domain boundary: one-sided difference against the neighbour.
    slope_eta = dir * (eta - etan) / cfg_.dx;
    slope_u = dir * (s.u - un) / cfg_.dx;
    slope_v = dir * (s.v - vn) / cfg_.dx;
  }
  s.eta = eta + 0.5 * cfg_.dx * slope_eta;
  s.u = s.u + 0.5 * cfg_.dx * slope_u;
  s.v = s.v + 0.5 * cfg_.dx * slope_v;
  return s;
}

Simulation::FaceState Simulation::extrapolate_y(const double* hs,
                                                const double* hus,
                                                const double* hvs, int i, int j,
                                                int dir) const {
  const std::size_t k = index(i, j);
  const double hi = hs[k];
  const bool wet = solid_[k] == 0 && hi > cfg_.dry_tolerance;
  FaceState s;
  const double eta = z_[k] + hi;
  s.eta = eta;
  s.u = wet ? hus[k] / hi : 0.0;
  s.v = wet ? hvs[k] / hi : 0.0;
  if (!wet) return s;

  const int jj = j + dir;
  if (jj < 0 || jj >= cfg_.ny) return s;
  const std::size_t kk = index(i, jj);
  if (solid_[kk] || hs[kk] <= cfg_.dry_tolerance) return s;

  const double etan = z_[kk] + hs[kk];
  const double un = hus[kk] / hs[kk];
  const double vn = hvs[kk] / hs[kk];
  double slope_eta = 0.0, slope_u = 0.0, slope_v = 0.0;
  const int jb = j - dir;
  if (jb >= 0 && jb < cfg_.ny) {
    const std::size_t kb = index(i, jb);
    if (!solid_[kb] && hs[kb] > cfg_.dry_tolerance) {
      slope_eta = minmod_slope(z_[kb] + hs[kb], eta, etan, cfg_.dy);
      slope_u = minmod_slope(hus[kb] / hs[kb], s.u, un, cfg_.dy);
      slope_v = minmod_slope(hvs[kb] / hs[kb], s.v, vn, cfg_.dy);
    }
  } else {
    slope_eta = dir * (eta - etan) / cfg_.dy;
    slope_u = dir * (s.u - un) / cfg_.dy;
    slope_v = dir * (s.v - vn) / cfg_.dy;
  }
  s.eta = eta + 0.5 * cfg_.dy * slope_eta;
  s.u = s.u + 0.5 * cfg_.dy * slope_u;
  s.v = s.v + 0.5 * cfg_.dy * slope_v;
  return s;
}

// ---------------------------------------------------------------------------
// Riemann solver wrappers
// ---------------------------------------------------------------------------

Simulation::Flux Simulation::hll_x(const FaceState& L,
                                    const FaceState& R) const {
  Flux f;
  const bool dryL = L.h <= cfg_.dry_tolerance;
  const bool dryR = R.h <= cfg_.dry_tolerance;
  if (dryL && dryR) return f;
  HllResult o;
  if (dryR) {
    o = dry_bed_flux(cfg_.gravity, true, L.h, L.u, L.v);
  } else if (dryL) {
    o = dry_bed_flux(cfg_.gravity, false, R.h, R.u, R.v);
  } else {
    o = hllc_flux(cfg_.gravity, cfg_.dry_tolerance, L.h, L.u, L.v, R.h, R.u,
                  R.v);
  }
  f.mass = o.mass;
  f.qx = o.qn;
  f.qy = o.qt;
  return f;
}

Simulation::Flux Simulation::hll_y(const FaceState& L,
                                    const FaceState& R) const {
  Flux f;
  const bool dryL = L.h <= cfg_.dry_tolerance;
  const bool dryR = R.h <= cfg_.dry_tolerance;
  if (dryL && dryR) return f;
  HllResult o;
  if (dryR) {
    o = dry_bed_flux(cfg_.gravity, true, L.h, L.v, L.u);
  } else if (dryL) {
    o = dry_bed_flux(cfg_.gravity, false, R.h, R.v, R.u);
  } else {
    o = hllc_flux(cfg_.gravity, cfg_.dry_tolerance, L.h, L.v, L.u, R.h, R.v,
                  R.u);
  }
  f.mass = o.mass;
  f.qy = o.qn;
  f.qx = o.qt;
  return f;
}

// A solid wall carries pressure only.  HLL with a mirrored velocity does not
// give zero mass flux, so the wall flux is imposed directly.
Simulation::Flux Simulation::wall_x(double h_face) const {
  Flux f;
  f.mass = 0.0;
  f.qx = 0.5 * cfg_.gravity * h_face * h_face;
  f.qy = 0.0;
  return f;
}

Simulation::Flux Simulation::wall_y(double h_face) const {
  Flux f;
  f.mass = 0.0;
  f.qy = 0.5 * cfg_.gravity * h_face * h_face;
  f.qx = 0.0;
  return f;
}

// ---------------------------------------------------------------------------
// Boundary fluxes
// ---------------------------------------------------------------------------

// Boundary fluxes use ghost states and the same HLL solver.  A closed gate
// and cells outside the gate segment are solid walls, so a closed gate leaks
// nothing.  `face_depth` returns the boundary cell's own face depth, used by
// the hydrostatic correction.
Simulation::Flux Simulation::boundary_flux_x(int side, int j,
                                             const FaceState& own, double t,
                                             double& face_depth) const {
  const BoundaryCondition& bc = boundary_x(side);
  const int i = side < 0 ? 0 : cfg_.nx - 1;
  const std::size_t k = index(i, j);
  const double zb = z_[k];

  // A solid cell behind the boundary acts as a wall, whatever the boundary
  // condition says.
  FaceState s = own;
  hydrostatic(zb, s.eta, s.h);
  face_depth = s.h;

  Flux f;
  FaceState ghost;
  switch (bc.kind) {
    case BoundaryKind::Wall:
      return wall_x(s.h);
    case BoundaryKind::Open:
      // Outflow only.  A zero-gradient ghost lets the Riemann solver draw
      // water back in whenever the interior flow turns towards the boundary,
      // which is a feedback path: the inflow raises the level, drives a
      // stronger return flow, and so on.  An "open" side here means "the
      // channel continues": water may leave, not enter.
      if (s.h <= cfg_.dry_tolerance) return Flux{};
      if (s.u >= 0.0) return hll_x(s, s);  // outgoing: transmissive
      return wall_x(s.h);                  // incoming: closed wall
    case BoundaryKind::Level: {
      ghost.eta = bc.level;
      ghost.h = std::max(0.0, bc.level - zb);
      ghost.u = 0.0;
      ghost.v = 0.0;
      if (ghost.h <= cfg_.dry_tolerance && s.h <= cfg_.dry_tolerance) {
        return Flux{};
      }
      return side < 0 ? hll_x(ghost, s) : hll_x(s, ghost);
    }
    case BoundaryKind::Inflow: {
      if (!gate_cell_x(side, j)) return wall_x(s.h);
      const double q =
          gate_discharge_at(bc, t, gate_cells_x(side), cfg_.dy);  // m^2/s
      if (!(q > 0.0)) return wall_x(s.h);  // gate closed: solid wall
      // Prescribed discharge: compute the HLL flux with a ghost state of
      // critical depth carrying q, then impose the mass flux exactly so the
      // hydrograph volume enters the domain to the last digit.
      ghost.h = std::max(s.h, critical_depth(q, cfg_.gravity));
      ghost.eta = zb + ghost.h;
      ghost.v = 0.0;
      ghost.u = side < 0 ? q / ghost.h : -q / ghost.h;
      f = side < 0 ? hll_x(ghost, s) : hll_x(s, ghost);
      f.mass = side < 0 ? q : -q;
      return f;
    }
  }
  return f;
}

Simulation::Flux Simulation::boundary_flux_y(int side, int i,
                                             const FaceState& own, double t,
                                             double& face_depth) const {
  const BoundaryCondition& bc = boundary_y(side);
  const int j = side < 0 ? 0 : cfg_.ny - 1;
  const std::size_t k = index(i, j);
  const double zb = z_[k];

  FaceState s = own;
  hydrostatic(zb, s.eta, s.h);
  face_depth = s.h;

  Flux f;
  FaceState ghost;
  switch (bc.kind) {
    case BoundaryKind::Wall:
      return wall_y(s.h);
    case BoundaryKind::Open:
      if (s.h <= cfg_.dry_tolerance) return Flux{};
      if (s.v >= 0.0) return hll_y(s, s);
      return wall_y(s.h);
    case BoundaryKind::Level: {
      ghost.eta = bc.level;
      ghost.h = std::max(0.0, bc.level - zb);
      ghost.u = 0.0;
      ghost.v = 0.0;
      if (ghost.h <= cfg_.dry_tolerance && s.h <= cfg_.dry_tolerance) {
        return Flux{};
      }
      return side < 0 ? hll_y(ghost, s) : hll_y(s, ghost);
    }
    case BoundaryKind::Inflow: {
      if (!gate_cell_y(side, i)) return wall_y(s.h);
      const double q = gate_discharge_at(bc, t, gate_cells_y(side), cfg_.dx);
      if (!(q > 0.0)) return wall_y(s.h);
      ghost.h = std::max(s.h, critical_depth(q, cfg_.gravity));
      ghost.eta = zb + ghost.h;
      ghost.u = 0.0;
      ghost.v = side < 0 ? q / ghost.h : -q / ghost.h;
      f = side < 0 ? hll_y(ghost, s) : hll_y(s, ghost);
      f.mass = side < 0 ? q : -q;
      return f;
    }
  }
  return f;
}

// ---------------------------------------------------------------------------
// Flux assembly
// ---------------------------------------------------------------------------

// Fills the face-flux cache and the reconstructed face depths from the state
// (hs, hus, hvs) at time t.  The hydrostatic correction applied in the update
// uses these face depths together with the cell's own depth, which makes the
// scheme exactly well balanced for a lake at rest over arbitrary bed steps.
void Simulation::compute_fluxes(const double* hs, const double* hus,
                                const double* hvs, double t) {
  const int nx = cfg_.nx;
  const int ny = cfg_.ny;

  // x faces ------------------------------------------------------------
  for (int j = 0; j < ny; ++j) {
    for (int i = 0; i <= nx; ++i) {
      Flux f;
      double hL = 0.0, hR = 0.0;
      if (i == 0 || i == nx) {
        const int side = i == 0 ? -1 : +1;
        const int ic = i == 0 ? 0 : nx - 1;
        FaceState own = extrapolate_x(hs, hus, hvs, ic, j, side);
        double hown = 0.0;
        f = boundary_flux_x(side, j, own, t, hown);
        hL = hR = hown;  // boundary faces carry no bed step
      } else {
        const std::size_t kl = index(i - 1, j);
        const std::size_t kr = index(i, j);
        FaceState L = extrapolate_x(hs, hus, hvs, i - 1, j, +1);
        FaceState R = extrapolate_x(hs, hus, hvs, i, j, -1);
        if (solid_[kl] && solid_[kr]) {
          f = Flux{};
          hL = hR = 0.0;
        } else if (solid_[kl]) {
          hydrostatic(z_[kr], R.eta, R.h);
          f = wall_x(R.h);
          hR = R.h;
        } else if (solid_[kr]) {
          hydrostatic(z_[kl], L.eta, L.h);
          f = wall_x(L.h);
          hL = L.h;
        } else {
          const double zf = std::max(z_[kl], z_[kr]);
          hydrostatic(zf, L.eta, L.h);
          hydrostatic(zf, R.eta, R.h);
          f = hll_x(L, R);
          hL = L.h;
          hR = R.h;
        }
      }
      const std::size_t fi = face_x(i, j);
      fxm_[fi] = f.mass;
      fxqx_[fi] = static_cast<float>(f.qx);
      fxqy_[fi] = static_cast<float>(f.qy);
      hxl_[fi] = static_cast<float>(hL);
      hxr_[fi] = static_cast<float>(hR);
    }
  }

  // y faces ------------------------------------------------------------
  for (int j = 0; j <= ny; ++j) {
    for (int i = 0; i < nx; ++i) {
      Flux f;
      double hB = 0.0, hT = 0.0;
      if (j == 0 || j == ny) {
        const int side = j == 0 ? -1 : +1;
        const int jc = j == 0 ? 0 : ny - 1;
        FaceState own = extrapolate_y(hs, hus, hvs, i, jc, side);
        double hown = 0.0;
        f = boundary_flux_y(side, i, own, t, hown);
        hB = hT = hown;
      } else {
        const std::size_t kb = index(i, j - 1);
        const std::size_t kt = index(i, j);
        FaceState B = extrapolate_y(hs, hus, hvs, i, j - 1, +1);
        FaceState T = extrapolate_y(hs, hus, hvs, i, j, -1);
        if (solid_[kb] && solid_[kt]) {
          f = Flux{};
          hB = hT = 0.0;
        } else if (solid_[kb]) {
          hydrostatic(z_[kt], T.eta, T.h);
          f = wall_y(T.h);
          hT = T.h;
        } else if (solid_[kt]) {
          hydrostatic(z_[kb], B.eta, B.h);
          f = wall_y(B.h);
          hB = B.h;
        } else {
          const double zf = std::max(z_[kb], z_[kt]);
          hydrostatic(zf, B.eta, B.h);
          hydrostatic(zf, T.eta, T.h);
          f = hll_y(B, T);
          hB = B.h;
          hT = T.h;
        }
      }
      const std::size_t fi = face_y(i, j);
      fym_[fi] = f.mass;
      fyqx_[fi] = static_cast<float>(f.qx);
      fyqy_[fi] = static_cast<float>(f.qy);
      hyb_[fi] = static_cast<float>(hB);
      hyt_[fi] = static_cast<float>(hT);
    }
  }
}

void Simulation::compute_local_depth(const double* hs) {
  const int nx = cfg_.nx;
  const int ny = cfg_.ny;
  const std::size_t n = static_cast<std::size_t>(nx) * ny;
  for (std::size_t k = 0; k < n; ++k) {
    hloc_[k] = solid_[k] ? 0.0f : static_cast<float>(hs[k]);
  }
  for (std::size_t k = 0; k < n; ++k) {
    if (solid_[k]) continue;
    const int i = static_cast<int>(k % nx);
    const int j = static_cast<int>(k / nx);
    float m = hloc_[k];
    if (i > 0 && !solid_[k - 1]) m = std::max(m, hloc_[k - 1]);
    if (i + 1 < nx && !solid_[k + 1]) m = std::max(m, hloc_[k + 1]);
    if (j > 0 && !solid_[k - nx]) m = std::max(m, hloc_[k - nx]);
    if (j + 1 < ny && !solid_[k + nx]) m = std::max(m, hloc_[k + nx]);
    hloc_[k] = m;
  }
}

// A cell that is almost dry can still carry momentum from an earlier step; as
// h shrinks, u = hu/h and the momentum flux h u^2 both blow up even though hu
// stays bounded.  Bound the velocity by a few times the wave speed of the
// deepest water locally.  In ordinary flow the bound is far above
// any physical speed, so it does not alter the solution; it only removes
// grid-scale spikes in thin films.
void Simulation::limit_velocity(double* hs, double* hus, double* hvs) {
  const std::size_t n = static_cast<std::size_t>(cfg_.nx) * cfg_.ny;
  for (std::size_t k = 0; k < n; ++k) {
    if (solid_[k] || hs[k] <= cfg_.dry_tolerance) continue;
    const double hloc = static_cast<double>(hloc_[k]);
    if (!(hloc > 0.0)) continue;
    const double umax = 3.0 * std::sqrt(cfg_.gravity * hloc);
    const double sp = std::hypot(hus[k], hvs[k]) / hs[k];
    if (sp > umax && sp > 0.0) {
      const double s = umax / sp;
      hus[k] *= s;
      hvs[k] *= s;
    }
  }
}

// ---------------------------------------------------------------------------
// Positivity limiter
// ---------------------------------------------------------------------------

// Scale face fluxes so no cell is drained below zero.  Each face flux is
// scaled by the factor of the cell it flows out of, and both neighbours use
// the same scaled value, so the update stays conservative: limiting changes
// the time the water leaves, never its amount.
void Simulation::limit_fluxes(const double* hs, double dt) {
  const int nx = cfg_.nx;
  const int ny = cfg_.ny;
  const std::size_t n = static_cast<std::size_t>(nx) * ny;
  const double inv_dx = 1.0 / cfg_.dx;
  const double inv_dy = 1.0 / cfg_.dy;

  // First pass: accumulated outgoing volume per cell.  `theta_` doubles as
  // scratch (float is ample for a limiter factor).
  std::fill(theta_.begin(), theta_.end(), 0.0f);
  auto add_out = [&](std::size_t k, double flux, double inv) {
    if (flux > 0.0) theta_[k] += static_cast<float>(flux * inv);
  };
  for (int j = 0; j < ny; ++j) {
    for (int i = 0; i < nx; ++i) {
      const std::size_t k = index(i, j);
      add_out(k, -fxm_[face_x(i, j)], inv_dx);
      add_out(k, fxm_[face_x(i + 1, j)], inv_dx);
      add_out(k, -fym_[face_y(i, j)], inv_dy);
      add_out(k, fym_[face_y(i, j + 1)], inv_dy);
    }
  }
  for (std::size_t k = 0; k < n; ++k) {
    if (solid_[k]) {
      theta_[k] = 0.0f;
      continue;
    }
    const double out = static_cast<double>(theta_[k]) * dt;
    theta_[k] = out > 0.0
                    ? static_cast<float>(std::min(1.0, std::max(0.0, hs[k]) /
                                                            out))
                    : 1.0f;
  }

  // Second pass: apply the donor cell's factor to each face.  The donor is
  // the cell the flux flows out of: for face_x(i,j) that is cell i-1 when the
  // flux is positive and cell i when it is negative.  A positive boundary
  // flux on the left side and a negative one on the right side come from
  // outside the domain, where there is nothing to protect: leave them alone.
  for (int j = 0; j < ny; ++j) {
    for (int i = 0; i <= nx; ++i) {
      const std::size_t fi = face_x(i, j);
      const double m = fxm_[fi];
      if (m == 0.0) continue;
      const bool donor_inside = m > 0.0 ? (i > 0) : (i < nx);
      if (!donor_inside) continue;
      const float th = m > 0.0 ? theta_[index(i - 1, j)] : theta_[index(i, j)];
      if (th < 1.0f) {
        fxm_[fi] = m * th;
        fxqx_[fi] = static_cast<float>(fxqx_[fi] * th);
        fxqy_[fi] = static_cast<float>(fxqy_[fi] * th);
      }
    }
  }
  for (int j = 0; j <= ny; ++j) {
    for (int i = 0; i < nx; ++i) {
      const std::size_t fi = face_y(i, j);
      const double m = fym_[fi];
      if (m == 0.0) continue;
      const bool donor_inside = m > 0.0 ? (j > 0) : (j < ny);
      if (!donor_inside) continue;
      const float th = m > 0.0 ? theta_[index(i, j - 1)] : theta_[index(i, j)];
      if (th < 1.0f) {
        fym_[fi] = m * th;
        fyqx_[fi] = static_cast<float>(fyqx_[fi] * th);
        fyqy_[fi] = static_cast<float>(fyqy_[fi] * th);
      }
    }
  }
}

// Boundary volume rates implied by the cached fluxes (after limiting).
void Simulation::boundary_rates(double& rate_in, double& rate_out) const {
  const int nx = cfg_.nx;
  const int ny = cfg_.ny;
  rate_in = 0.0;
  rate_out = 0.0;
  const double len_x = cfg_.dy;  // length of an x-normal boundary face
  const double len_y = cfg_.dx;  // length of a y-normal boundary face
  for (int j = 0; j < ny; ++j) {
    const double ml = fxm_[face_x(0, j)] * len_x;
    const double mr = fxm_[face_x(nx, j)] * len_x;
    (ml >= 0.0 ? rate_in : rate_out) += std::fabs(ml);
    (mr >= 0.0 ? rate_out : rate_in) += std::fabs(mr);
  }
  for (int i = 0; i < nx; ++i) {
    const double mb = fym_[face_y(i, 0)] * len_y;
    const double mt = fym_[face_y(i, ny)] * len_y;
    (mb >= 0.0 ? rate_in : rate_out) += std::fabs(mb);
    (mt >= 0.0 ? rate_out : rate_in) += std::fabs(mt);
  }
}

// Rate of change of cell k from the cached fluxes plus the well-balanced bed
// slope source.  The source is the discrete counterpart of the hydrostatic
// pressure in the face flux:
//     -g/2 * (h_left + h_right) * (z_right - z_left) / dx,
// with h the cell's own reconstructed depth on each face and z the face bed.
// For a lake at rest every term cancels exactly, bed steps included, and for
// moving flow it is the consistent centred slope source.
void Simulation::cell_residual(std::size_t k, int i, int j,
                               const double* hs, double* rh, double* rhu,
                               double* rhv) const {
  const int nx = cfg_.nx;
  const int ny = cfg_.ny;
  const double g = cfg_.gravity;
  const double inv_dx = 1.0 / cfg_.dx;
  const double inv_dy = 1.0 / cfg_.dy;
  const std::size_t fl = face_x(i, j);
  const std::size_t fr = face_x(i + 1, j);
  const std::size_t fb = face_y(i, j);
  const std::size_t ft = face_y(i, j + 1);

  const double zk = z_[k];
  const double zl = i > 0 ? std::max(z_[k - 1], zk) : zk;
  const double zr = i < nx - 1 ? std::max(zk, z_[k + 1]) : zk;
  const double zb = j > 0 ? std::max(z_[k - nx], zk) : zk;
  const double zt = j < ny - 1 ? std::max(zk, z_[k + nx]) : zk;

  const double hl = static_cast<double>(hxr_[fl]);
  const double hr = static_cast<double>(hxl_[fr]);
  const double hb = static_cast<double>(hyt_[fb]);
  const double ht = static_cast<double>(hyb_[ft]);

  // The bed-slope source is limited by the same draining factor as the
  // fluxes: a cell being emptied must not keep gaining momentum from the
  // slope.  (At rest theta = 1, so this does not disturb well-balancing.)
  const double th = static_cast<double>(theta_[k]);
  const double srcx = th * (-g * 0.5 * (hl + hr) * (zr - zl) * inv_dx);
  const double srcy = th * (-g * 0.5 * (hb + ht) * (zt - zb) * inv_dy);

  *rh = (fxm_[fl] - fxm_[fr]) * inv_dx + (fym_[fb] - fym_[ft]) * inv_dy;
  *rhu = (static_cast<double>(fxqx_[fl]) - static_cast<double>(fxqx_[fr])) *
             inv_dx +
         (static_cast<double>(fyqx_[fb]) - static_cast<double>(fyqx_[ft])) *
             inv_dy +
         srcx;
  *rhv = (static_cast<double>(fxqy_[fl]) - static_cast<double>(fxqy_[fr])) *
             inv_dx +
         (static_cast<double>(fyqy_[fb]) - static_cast<double>(fyqy_[ft])) *
             inv_dy +
         srcy;
  (void)hs;
}

// ---------------------------------------------------------------------------
// Time stepping
// ---------------------------------------------------------------------------

double Simulation::compute_stable_dt() const {
  const std::size_t n = static_cast<std::size_t>(cfg_.nx) * cfg_.ny;
  double worst = 0.0;
  for (std::size_t k = 0; k < n; ++k) {
    if (solid_[k] || h_[k] <= cfg_.dry_tolerance) continue;
    const double hk = h_[k];
    const double c = std::sqrt(cfg_.gravity * hk);
    const double un = std::fabs(hu_[k]) / hk;
    const double vn = std::fabs(hv_[k]) / hk;
    worst = std::max(worst, std::max((un + c) / cfg_.dx, (vn + c) / cfg_.dy));
  }
  double dt = cfg_.max_dt;
  if (worst > 0.0) dt = std::min(dt, cfg_.cfl / worst);
  return dt;
}

bool Simulation::step(double max_dt, double stop_time) {
  const double stop = stop_time >= 0.0 ? stop_time : cfg_.end_time;
  if (!(time_ < stop)) return false;

  double dt = compute_stable_dt();
  if (max_dt > 0.0) dt = std::min(dt, max_dt);
  const double remaining = stop - time_;
  if (dt > remaining) dt = remaining;
  if (!(dt > 0.0) || !finite(dt)) {
    throw SweError("time step became non-positive at t=" +
                   std::to_string(time_));
  }

  const int nx = cfg_.nx;
  const int ny = cfg_.ny;

  // --- Stage 1: U1 = U + dt R(U) --------------------------------------
  compute_local_depth(h_.data());
  limit_velocity(h_.data(), hu_.data(), hv_.data());
  compute_fluxes(h_.data(), hu_.data(), hv_.data(), time_);
  limit_fluxes(h_.data(), dt);
  double in1 = 0.0, out1 = 0.0;
  boundary_rates(in1, out1);
  for (int j = 0; j < ny; ++j) {
    for (int i = 0; i < nx; ++i) {
      const std::size_t k = index(i, j);
      if (solid_[k]) {
        h1_[k] = hu1_[k] = hv1_[k] = 0.0;
        continue;
      }
      double rh, rhu, rhv;
      cell_residual(k, i, j, h_.data(), &rh, &rhu, &rhv);
      double hh = h_[k] + dt * rh;
      if (hh < 0.0) {
        hh = 0.0;
      }
      h1_[k] = hh;
      if (hh > cfg_.dry_tolerance) {
        hu1_[k] = hu_[k] + dt * rhu;
        hv1_[k] = hv_[k] + dt * rhv;
      } else {
        hu1_[k] = hv1_[k] = 0.0;
      }
    }
  }

  // --- Stage 2: U2 = U1 + dt R(U1), U^{n+1} = (U + U2)/2 ---------------
  compute_local_depth(h1_.data());
  limit_velocity(h1_.data(), hu1_.data(), hv1_.data());
  compute_fluxes(h1_.data(), hu1_.data(), hv1_.data(), time_ + dt);
  limit_fluxes(h1_.data(), dt);
  double in2 = 0.0, out2 = 0.0;
  boundary_rates(in2, out2);

  double vol = 0.0;
  for (int j = 0; j < ny; ++j) {
    for (int i = 0; i < nx; ++i) {
      const std::size_t k = index(i, j);
      if (solid_[k]) {
        h_[k] = hu_[k] = hv_[k] = 0.0;
        continue;
      }
      double rh, rhu, rhv;
      cell_residual(k, i, j, h1_.data(), &rh, &rhu, &rhv);
      double hnew = 0.5 * (h_[k] + (h1_[k] + dt * rh));
      double hunew = 0.5 * (hu_[k] + (hu1_[k] + dt * rhu));
      double hvnew = 0.5 * (hv_[k] + (hv1_[k] + dt * rhv));
      if (hnew < 0.0) {
        hnew = 0.0;
      }
      if (hnew <= cfg_.dry_tolerance) hunew = hvnew = 0.0;
      h_[k] = hnew;
      hu_[k] = hunew;
      hv_[k] = hvnew;
      vol += hnew;
    }
  }

  // Bound any velocity spike the two stages may have concentrated into a
  // freshly thinned cell; this only trims a grid-scale transient.
  compute_local_depth(h_.data());
  limit_velocity(h_.data(), hu_.data(), hv_.data());

  time_ += dt;
  inflow_ += 0.5 * dt * (in1 + in2);
  outflow_ += 0.5 * dt * (out1 + out2);
  volume_ = vol * cfg_.dx * cfg_.dy;
  diag_.steps += 1;
  diag_.dt = dt;
  refresh_diagnostics();
  return time_ < stop;
}

void Simulation::restore(const State& s) {
  const std::size_t n = static_cast<std::size_t>(cfg_.nx) * cfg_.ny;
  if (s.depth.size() != n || s.hu.size() != n || s.hv.size() != n) {
    throw SweError("restore: state has the wrong number of cells");
  }
  for (std::size_t k = 0; k < n; ++k) {
    if (!finite(s.depth[k]) || !finite(s.hu[k]) || !finite(s.hv[k])) {
      throw SweError("restore: state is not finite",
                     static_cast<int>(k % cfg_.nx),
                     static_cast<int>(k / cfg_.nx));
    }
    if (s.depth[k] < 0.0) {
      throw SweError("restore: negative depth",
                     static_cast<int>(k % cfg_.nx),
                     static_cast<int>(k / cfg_.nx));
    }
  }
  h_ = s.depth;
  hu_ = s.hu;
  hv_ = s.hv;
  for (std::size_t k = 0; k < n; ++k) {
    if (solid_[k]) h_[k] = hu_[k] = hv_[k] = 0.0;
  }
  time_ = s.time;
  volume_ = measure_volume();
  refresh_diagnostics();
}

void Simulation::advance_to(double target_time, double base_dt) {
  const double goal = std::min(target_time, cfg_.end_time);
  while (time_ < goal) {
    const double cap = base_dt > 0.0 ? std::min(base_dt, goal - time_) : 0.0;
    if (!step(cap, goal)) break;
  }
}

double Simulation::measure_volume() const {
  const std::size_t n = static_cast<std::size_t>(cfg_.nx) * cfg_.ny;
  double v = 0.0;
  for (std::size_t k = 0; k < n; ++k) v += h_[k];
  return v * cfg_.dx * cfg_.dy;
}

std::size_t Simulation::memory_bytes() const {
  std::size_t bytes = 0;
  auto add = [&](const auto& v) {
    bytes += v.size() *
             sizeof(typename std::decay_t<decltype(v)>::value_type);
  };
  add(z_);
  add(h_);
  add(hu_);
  add(hv_);
  add(solid_);
  add(h1_);
  add(hu1_);
  add(hv1_);
  add(fxm_);
  add(fxqx_);
  add(fxqy_);
  add(fym_);
  add(fyqx_);
  add(fyqy_);
  add(hxl_);
  add(hxr_);
  add(hyb_);
  add(hyt_);
  add(theta_);
  add(hloc_);
  return bytes;
}

void Simulation::refresh_diagnostics() {
  const std::size_t n = static_cast<std::size_t>(cfg_.nx) * cfg_.ny;
  double minh = std::numeric_limits<double>::infinity();
  double maxs = 0.0;
  std::size_t wet = 0, dry = 0, solid = 0;
  for (std::size_t k = 0; k < n; ++k) {
    if (solid_[k]) {
      ++solid;
      continue;
    }
    if (!finite(h_[k]) || !finite(hu_[k]) || !finite(hv_[k])) {
      throw SweError("non-finite state after update",
                     static_cast<int>(k % cfg_.nx),
                     static_cast<int>(k / cfg_.nx));
    }
    if (h_[k] < 0.0) {
      throw SweError("negative depth after update",
                     static_cast<int>(k % cfg_.nx),
                     static_cast<int>(k / cfg_.nx));
    }
    minh = std::min(minh, h_[k]);
    if (h_[k] > cfg_.dry_tolerance) {
      ++wet;
      maxs = std::max(maxs, speed(k));
    } else {
      ++dry;
    }
  }
  if (!std::isfinite(minh)) minh = 0.0;
  diag_.time = time_;
  diag_.volume = volume_;
  diag_.volume_initial = volume_initial_;
  diag_.cumulative_inflow = inflow_;
  diag_.cumulative_outflow = outflow_;
  diag_.budget_error = budget_error();
  diag_.max_speed = maxs;
  diag_.min_depth = minh;
  diag_.wet_cells = wet;
  diag_.dry_cells = dry;
  diag_.solid_cells = solid;
}

}  // namespace swe2d

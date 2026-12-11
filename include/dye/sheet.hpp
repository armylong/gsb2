#pragma once
// Deforming thin-sheet dye diffusion.
//
// The sheet is described in fixed reference (material) coordinates X on a
// rectangular grid.  A deformation map phi(X,t) takes material points to
// current positions x; its Jacobian F = d phi / d X describes local rotation,
// stretch and shear.  Dye is stored as an amount per unit *reference* area
// (rho), and the physical concentration per unit *current* area is
// c = rho / det(F).  This split is what keeps totals honest while the sheet
// is stretched: the amount in a material cell never changes just because the
// cell area changes, but its concentration does.
//
// The diffusion operator is a conservative finite-volume discretisation of
// Fick's law in current coordinates, expressed in reference coordinates:
//
//   d(rho)/dt = div_X ( D * J * F^-1 F^-T grad_X c ),   c = rho / J
//
// with J = det(F).  Interior face fluxes are computed once per face and
// applied with opposite signs to the two neighbouring cells, so the total
// amount is conserved to round-off for sealed edges.  Edge exchange is
// applied separately and the amounts actually injected/extracted are
// accumulated, so the storage change always equals the net boundary input.

#include <array>
#include <cstddef>
#include <functional>
#include <limits>
#include <memory>
#include <stdexcept>
#include <vector>

#include "dye/math.hpp"

namespace dye {

// ---------------------------------------------------------------------------
// Reference domain
// ---------------------------------------------------------------------------
struct Bounds {
  Vec2 lo{0.0, 0.0};
  Vec2 hi{1.0, 1.0};

  double width() const { return hi.x - lo.x; }
  double height() const { return hi.y - lo.y; }
  double area() const { return width() * height(); }
};

// ---------------------------------------------------------------------------
// Deformation of the sheet.
//
// Implementations must return an orientation-preserving map (det F > 0) at
// every reference point and time.  The solver checks this and throws
// std::runtime_error if the sheet folds.
// ---------------------------------------------------------------------------
class Deformation {
 public:
  virtual ~Deformation() = default;

  // Current position of material point X at time t.
  virtual Vec2 map(Vec2 X, double t) const = 0;

  // Jacobian F = d map / d X at material point X and time t.
  virtual Mat2 gradient(Vec2 X, double t) const = 0;
};

// Rigid or affine motion:
//   phi(X,t) = center + F(t) * (X - center) + translation(t)
// which covers rotation, uniform stretch and uniform shear.
class AffineDeformation final : public Deformation {
 public:
  using GradientFn = std::function<Mat2(double)>;
  using TranslationFn = std::function<Vec2(double)>;

  explicit AffineDeformation(Vec2 center, GradientFn gradient,
                             TranslationFn translation = nullptr);

  Vec2 map(Vec2 X, double t) const override;
  Mat2 gradient(Vec2 X, double t) const override;

 private:
  Vec2 center_;
  GradientFn gradient_;
  TranslationFn translation_;
};

// Convenience wrapper for an arbitrary analytic map.  The Jacobian is
// evaluated with central differences; prefer a hand-written Deformation when
// the exact derivative is available.
class AnalyticDeformation final : public Deformation {
 public:
  using MapFn = std::function<Vec2(Vec2, double)>;

  explicit AnalyticDeformation(MapFn map, double fdStep = 1.0e-6);

  Vec2 map(Vec2 X, double t) const override;
  Mat2 gradient(Vec2 X, double t) const override;

 private:
  MapFn map_;
  double fdStep_;
};

class IdentityDeformation final : public Deformation {
 public:
  Vec2 map(Vec2 X, double) const override { return X; }
  Mat2 gradient(Vec2, double) const override { return Mat2::identity(); }
};

// ---------------------------------------------------------------------------
// Edge conditions
// ---------------------------------------------------------------------------
enum class Edge : std::size_t { Left = 0, Right = 1, Bottom = 2, Top = 3 };

// Lengths and rates below are measured per unit *current* edge length, which
// is the physical edge seen on the table.
struct EdgeCondition {
  enum class Type { Sealed, Flux, Bath };

  Type type = Type::Sealed;

  // Flux type: amount of dye per unit current edge length per unit time,
  // positive into the sheet, negative out of it.  Negative outflow is capped
  // so that a cell is never driven below zero.
  double flux = 0.0;

  // Bath type: flux = transfer * (bath - c_inside) per unit current edge
  // length per unit time.  Outflow is capped the same way.
  double bath = 0.0;
  double transfer = 0.0;

  static EdgeCondition sealed() { return {}; }
  static EdgeCondition influx(double rate) {
    EdgeCondition e;
    e.type = Type::Flux;
    e.flux = rate;
    return e;
  }
  static EdgeCondition bathExchange(double bathConcentration, double transferRate) {
    EdgeCondition e;
    e.type = Type::Bath;
    e.bath = bathConcentration;
    e.transfer = transferRate;
    return e;
  }
};

// ---------------------------------------------------------------------------
// Simulation configuration
// ---------------------------------------------------------------------------
struct Options {
  int nx = 64;
  int ny = 64;
  Bounds reference;

  // Macro time grid used for sampling.  The actual integration adapts its
  // substep size to a diffusive CFL limit, independently of the sample times
  // that are requested.  The grid is t0, t0+dt, ... up to the requested end
  // time, so the same run always produces the same states.
  double t0 = 0.0;
  double dt = 1.0 / 64.0;

  // Diffusive CFL safety factor for the explicit substepping.
  double cfl = 0.4;

  // Dye diffusivity in current-area units.  May be overridden by
  // Simulation::setDiffusivity.
  double diffusivity = 0.01;

  // Edge conditions, indexed by Edge.
  std::array<EdgeCondition, 4> edges{EdgeCondition::sealed(),
                                     EdgeCondition::sealed(),
                                     EdgeCondition::sealed(),
                                     EdgeCondition::sealed()};

  // Store the full concentration and area fields at every sample.
  bool storeFields = true;
};

// ---------------------------------------------------------------------------
// Sampling results
// ---------------------------------------------------------------------------
struct Sample {
  double t = 0.0;

  // Dye amount per unit reference area integrated over the reference domain.
  // This is the conserved "storage".
  double totalDye = 0.0;

  // Integral of the current-area concentration over the current sheet.  For
  // a consistent metric this equals totalDye, and it is computed from the
  // reported concentration and current cell areas so the two readings can be
  // compared independently.
  double totalByCurrentArea = 0.0;

  double sheetArea = 0.0;
  double initialDye = 0.0;

  double minConcentration = 0.0;
  double maxConcentration = 0.0;

  // Cumulative amounts that actually entered / left through the edges,
  // both reported as non-negative magnitudes.
  double cumulativeInput = 0.0;
  double cumulativeOutput = 0.0;

  double netBoundaryInput() const { return cumulativeInput - cumulativeOutput; }
  double storageChange() const { return totalDye - initialDye; }

  // storageChange() - netBoundaryInput(); should be at round-off level.
  double massBalanceError() const { return storageChange() - netBoundaryInput(); }

  // Concentration read at fixed material points (given in reference
  // coordinates) and at fixed table probes (given in current coordinates).
  // Table entries are NaN when the probe is not covered by the sheet.
  std::vector<double> materialProbeConcentration;
  std::vector<double> tableProbeConcentration;

  // Full fields, row-major with index i + nx*j.  Empty when Options::storeFields
  // is false.
  std::vector<double> cellConcentration;
  std::vector<double> cellJacobian;
  std::vector<double> cellCurrentArea;
  double referenceCellArea = 0.0;
};

struct RunResult {
  double t0 = 0.0;
  double tEnd = 0.0;
  double initialDye = 0.0;
  double minJacobian = 0.0;
  long long substeps = 0;
  std::vector<Sample> samples;
};

// ---------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------
class Simulation {
 public:
  Simulation(Options options, std::shared_ptr<const Deformation> deformation);

  void setInitialConcentration(std::function<double(Vec2)> concentration);
  void setDiffusivity(double diffusivity);
  void setDiffusivity(std::function<double(double)> diffusivity);
  void setEdgeCondition(Edge edge, EdgeCondition condition);

  // Probes are evaluated at every requested sample time.
  void addMaterialProbe(Vec2 referencePoint);
  void addTableProbe(Vec2 currentPoint);

  const Options& options() const;
  const Deformation& deformation() const;

  // Integrates from options().t0 to tEnd and returns one Sample per requested
  // time (in the same order as the request).  If sampleTimes is empty only
  // tEnd is sampled.  Requesting extra intermediate times never changes the
  // result at a time that is common to two runs.
  RunResult run(double tEnd, const std::vector<double>& sampleTimes = {}) const;

  // Convenience overload with one sample time.
  RunResult run(double tEnd, double sampleTime) const;

  // Value used by concentrationAtTablePoint when the point is off the sheet.
  static double offSheetValue() { return std::numeric_limits<double>::quiet_NaN(); }

 private:
  struct Impl;
  std::shared_ptr<Impl> impl_;
};

}  // namespace dye

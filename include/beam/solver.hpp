// Unilateral-contact Euler-Bernoulli beam solver.
//
// Sign conventions (deliberately documented so every result can be checked):
//   * x runs 0..L along the beam; v(x) is transverse displacement, upward +.
//   * Point loads P and distributed loads q are upward positive; a downward
//     load is negative.
//   * M(x) = EI(x) v''(x), sagging positive.
//   * A support surface sits at elevation h and may only push: v(x) >= h.
//   * Reaction R (upward positive) is >= 0; separated samples have R = 0 and
//     gap g = v - h >= 0; contact samples have g = 0 and R >= 0.
//   * Elastic supports of stiffness k deliver R = k (h - v) while in contact,
//     i.e. the surface they present to the beam is at h - R/k.
//   * A "free" end is accepted by the parser but rejected by the solver: the
//     beam needs at least one vertical bearing to be statically stable.
#pragma once

#include <string>
#include <vector>

namespace beam {

enum class Boundary { Simple, Clamped, Free };
enum class SupportKind { Rigid, Elastic };

struct Section {
  double a = 0.0;
  double b = 0.0;
  double EI = 0.0;
};

struct PointLoad {
  double x = 0.0;
  double P = 0.0;  // upward positive
};

struct DistLoad {
  double a = 0.0;
  double b = 0.0;
  double q0 = 0.0;  // upward positive at a
  double q1 = 0.0;  // upward positive at b
};

struct Support {
  // Point support: a single station. Strip support: continuous elastic
  // foundation over [a,b] sampled on the beam mesh (elastic only).
  bool isStrip = false;
  double x = 0.0;
  double a = 0.0;
  double b = 0.0;
  double h = 0.0;            // surface elevation
  SupportKind kind = SupportKind::Rigid;
  double k = 0.0;            // stiffness: N/m (point) or N/m^2 (strip)
};

struct Probe {
  std::string name;
  double x = 0.0;
};

struct Problem {
  double L = 0.0;
  std::vector<Section> sections;
  Boundary leftEnd = Boundary::Simple;
  Boundary rightEnd = Boundary::Simple;
  std::vector<PointLoad> pointLoads;
  std::vector<DistLoad> distLoads;
  std::vector<Support> supports;
  std::vector<Probe> probes;
  double meshSize = 0.01;
};

struct Check {
  std::string name;
  bool passed = false;
  double value = 0.0;     // residual or relative measure
  double tolerance = 0.0; // allowed magnitude
};

struct ProbeResult {
  std::string name;
  double x = 0.0;
  double v = 0.0;
  double theta = 0.0;
  double M = 0.0;
};

struct SupportResult {
  int index = 0;
  bool isStrip = false;
  double x = 0.0;        // station (strip midpoint)
  double h = 0.0;
  double reaction = 0.0; // total upward reaction
  int sampleCount = 0;
  int activeCount = 0;
  double activeFraction = 0.0;
  double penetration = 0.0;     // max(v - h), positive means violation
  double maxOpenGap = 0.0;      // largest gap among separated samples
  double maxContactGap = 0.0;   // largest |gap| among contact samples
};

struct Solution {
  bool ok = false;
  std::string message;
  int iterations = 0;

  double totalAppliedLoad = 0.0;  // signed sum, upward positive
  double totalReaction = 0.0;     // ends + supports, upward positive
  double leftEndReaction = 0.0;
  double rightEndReaction = 0.0;
  double leftEndMoment = 0.0;     // nodal moment residual, sagging positive
  double rightEndMoment = 0.0;

  std::vector<ProbeResult> probes;
  std::vector<SupportResult> supports;
  std::vector<Check> checks;

  std::vector<double> nodes;
  std::vector<double> deflection;
  std::vector<double> moment;
};

Solution solve(const Problem& pb);

// Independent reference implementation (Hermite beam finite elements with a
// penalty-free active-set contact solve). Different discretisation from the
// production flexibility solver; used for cross-checking in tests.
Solution solveReference(const Problem& pb);

// Helper: sum of |loads|, used to scale acceptance tolerances.
double absoluteLoadSum(const Problem& pb);

}  // namespace beam

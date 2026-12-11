// Independent reference solver: Hermite beam finite elements + unilateral
// contact solved as a convex QP on the discrete compliance matrix.
//
// This discretisation is deliberately different from the production
// flexibility (Green's-function) solver in flex.cpp: it approximates v and v'
// with cubic Hermite polynomials on a mesh, so agreement between the two is a
// meaningful cross-check rather than a tautology.
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>
#include <utility>
#include <vector>

#include "beam/solver.hpp"
#include "band.hpp"
#include "compliance.hpp"

namespace beam {
namespace {

constexpr double kGaussX[4] = {-0.8611363115940526, -0.3399810435848563, 0.3399810435848563,
                               0.8611363115940526};
constexpr double kGaussW[4] = {0.3478548451374538, 0.6521451548625461, 0.6521451548625461,
                               0.3478548451374538};

struct Shape {
  double N[4];
  double dN[4];
  double dN2[4];
  double le;
};

Shape shapeAt(double x1, double x2, double x) {
  Shape sh;
  sh.le = x2 - x1;
  const double s = (x - x1) / sh.le;
  sh.N[0] = 1 - 3 * s * s + 2 * s * s * s;
  sh.N[1] = sh.le * (s - 2 * s * s + s * s * s);
  sh.N[2] = 3 * s * s - 2 * s * s * s;
  sh.N[3] = sh.le * (-s * s + s * s * s);
  sh.dN[0] = (-6 * s + 6 * s * s) / sh.le;
  sh.dN[1] = 1 - 4 * s + 3 * s * s;
  sh.dN[2] = (6 * s - 6 * s * s) / sh.le;
  sh.dN[3] = -2 * s + 3 * s * s;
  sh.dN2[0] = (-6 + 12 * s) / (sh.le * sh.le);
  sh.dN2[1] = (-4 + 6 * s) / sh.le;
  sh.dN2[2] = (6 - 12 * s) / (sh.le * sh.le);
  sh.dN2[3] = (-2 + 6 * s) / sh.le;
  return sh;
}

std::vector<double> buildNodes(const Problem& pb) {
  std::vector<double> cuts = {0.0, pb.L};
  for (const auto& s : pb.sections) { cuts.push_back(s.a); cuts.push_back(s.b); }
  for (const auto& p : pb.pointLoads) cuts.push_back(p.x);
  for (const auto& d : pb.distLoads) { cuts.push_back(d.a); cuts.push_back(d.b); }
  for (const auto& s : pb.supports) {
    if (s.isStrip) { cuts.push_back(s.a); cuts.push_back(s.b); }
    else cuts.push_back(s.x);
  }
  for (const auto& p : pb.probes) cuts.push_back(p.x);
  std::sort(cuts.begin(), cuts.end());
  cuts.erase(std::unique(cuts.begin(), cuts.end(),
                         [](double a, double b) { return std::abs(a - b) <= 1e-12; }),
             cuts.end());
  cuts.front() = 0.0;
  cuts.back() = pb.L;
  std::vector<double> nodes;
  for (std::size_t i = 0; i + 1 < cuts.size(); ++i) {
    const double a = cuts[i], b = cuts[i + 1];
    if (b - a <= 1e-13) continue;
    const int k = std::max(1, static_cast<int>(std::ceil((b - a) / pb.meshSize - 1e-9)));
    for (int j = 0; j < k; ++j) nodes.push_back(a + (b - a) * j / k);
  }
  nodes.push_back(pb.L);
  return nodes;
}

struct ContactSample {
  int support = -1;
  double x = 0.0;
  double h = 0.0;
  SupportKind kind = SupportKind::Rigid;
  double K = 0.0;
  int node = 0;
  bool isStrip = false;
};

class FemModel {
 public:
  FemModel(const Problem& pb, std::vector<double> nodes)
      : pb_(pb), nodes_(std::move(nodes)), n_(static_cast<int>(nodes_.size())) {
    const int nd = 2 * n_;
    K_ = BandMatrix(nd, 3);
    f_.assign(nd, 0.0);
    for (int e = 0; e + 1 < n_; ++e) {
      const double le = nodes_[e + 1] - nodes_[e];
      const double c = EI(0.5 * (nodes_[e] + nodes_[e + 1])) / (le * le * le);
      const double ke[4][4] = {{12, 6 * le, -12, 6 * le},
                               {6 * le, 4 * le * le, -6 * le, 2 * le * le},
                               {-12, -6 * le, 12, -6 * le},
                               {6 * le, 2 * le * le, -6 * le, 4 * le * le}};
      const int d[4] = {2 * e, 2 * e + 1, 2 * e + 2, 2 * e + 3};
      for (int i = 0; i < 4; ++i)
        for (int j = 0; j <= i; ++j) K_.add(d[i], d[j], c * ke[i][j]);
    }
    for (const auto& p : pb_.pointLoads) {
      const int e = elemAt(p.x);
      const Shape sh = shapeAt(nodes_[e], nodes_[e + 1], p.x);
      for (int i = 0; i < 4; ++i) f_[2 * e + i] += p.P * sh.N[i];
    }
    for (const auto& dl : pb_.distLoads) {
      for (int e = 0; e + 1 < n_; ++e) {
        const double lo = std::max(dl.a, nodes_[e]), hi = std::min(dl.b, nodes_[e + 1]);
        if (hi <= lo + 1e-15) continue;
        const double c = 0.5 * (lo + hi), hh = 0.5 * (hi - lo);
        for (int g = 0; g < 4; ++g) {
          const double x = c + hh * kGaussX[g];
          const double q = (dl.b > dl.a) ? dl.q0 + (dl.q1 - dl.q0) * (x - dl.a) / (dl.b - dl.a)
                                         : dl.q0;
          const Shape sh = shapeAt(nodes_[e], nodes_[e + 1], x);
          for (int i = 0; i < 4; ++i) f_[2 * e + i] += q * sh.N[i] * hh * kGaussW[g];
        }
      }
    }
    isFixed_.assign(nd, 0);
    if (pb_.leftEnd == Boundary::Simple || pb_.leftEnd == Boundary::Clamped) isFixed_[0] = 1;
    if (pb_.leftEnd == Boundary::Clamped) isFixed_[1] = 1;
    if (pb_.rightEnd == Boundary::Simple || pb_.rightEnd == Boundary::Clamped)
      isFixed_[2 * (n_ - 1)] = 1;
    if (pb_.rightEnd == Boundary::Clamped) isFixed_[2 * (n_ - 1) + 1] = 1;
    free_.clear();
    freeIndex_.assign(nd, -1);
    for (int d = 0; d < nd; ++d) {
      if (!isFixed_[d]) {
        freeIndex_[d] = static_cast<int>(free_.size());
        free_.push_back(d);
      }
    }
    freeCount_ = static_cast<int>(free_.size());
    int bw = 0;
    for (int i = 0; i < freeCount_; ++i)
      for (int j = 0; j <= i; ++j)
        if (K_.get(free_[i], free_[j]) != 0.0) bw = std::max(bw, i - j);
    freeBandwidth_ = std::min(bw, std::max(0, freeCount_ - 1));
  }

  int n() const { return n_; }
  const std::vector<double>& nodes() const { return nodes_; }
  int dofCount() const { return 2 * n_; }
  const std::vector<double>& baseLoad() const { return f_; }
  bool isFixed(int d) const { return isFixed_[d] != 0; }
  int freeIndex(int d) const { return freeIndex_[d]; }
  double stiffness(int i, int j) const { return K_.get(i, j); }

  double EI(double x) const {
    for (const auto& s : pb_.sections)
      if (x >= s.a - 1e-12 && x <= s.b + 1e-12) return s.EI;
    return pb_.sections.back().EI;
  }

  int elemAt(double x) const {
    if (x <= nodes_.front()) return 0;
    if (x >= nodes_.back()) return n_ - 2;
    int lo = 0, hi = n_ - 2;
    while (lo < hi) {
      int mid = (lo + hi + 1) / 2;
      if (nodes_[mid] <= x + 1e-12) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
  int nodeAt(double x) const {
    const int e = elemAt(x);
    return (std::abs(nodes_[e + 1] - x) < std::abs(nodes_[e] - x)) ? e + 1 : e;
  }

  // Solve with the given diagonal additions on free dofs (sparse pairs).
  std::vector<double> solve(const std::vector<double>& rhsFull,
                            const std::vector<std::pair<int, double>>& diagAdd = {}) const {
    BandMatrix Kff(freeCount_, freeBandwidth_);
    std::vector<double> dScale(freeCount_);
    for (int i = 0; i < freeCount_; ++i) dScale[i] = dofScale(free_[i]);
    for (int i = 0; i < freeCount_; ++i) {
      for (int j = std::max(0, i - freeBandwidth_); j <= i; ++j) {
        const double v = K_.get(free_[i], free_[j]);
        if (v != 0.0) Kff.add(i, j, v / (dScale[i] * dScale[j]));
      }
      Kff.add(i, i, 0.0);
    }
    for (const auto& p : diagAdd) {
      const int fi = freeIndex_[p.first];
      if (fi >= 0) Kff.add(fi, fi, p.second / (dScale[fi] * dScale[fi]));
    }
    Kff.factor();
    std::vector<double> b(freeCount_);
    for (int i = 0; i < freeCount_; ++i) b[i] = rhsFull[free_[i]] / dScale[i];
    std::vector<double> z = Kff.solve(b);
    std::vector<double> u(dofCount(), 0.0);
    for (int i = 0; i < freeCount_; ++i) u[free_[i]] = z[i] / dScale[i];
    return u;
  }

  double v(const std::vector<double>& u, double x) const {
    const int e = elemAt(x);
    const Shape sh = shapeAt(nodes_[e], nodes_[e + 1], x);
    double s = 0.0;
    for (int i = 0; i < 4; ++i) s += sh.N[i] * u[2 * e + i];
    return s;
  }
  double slope(const std::vector<double>& u, double x) const {
    const int e = elemAt(x);
    const Shape sh = shapeAt(nodes_[e], nodes_[e + 1], x);
    double s = 0.0;
    for (int i = 0; i < 4; ++i) s += sh.dN[i] * u[2 * e + i];
    return s;
  }
  double M(const std::vector<double>& u, double x) const {
    const int e = elemAt(x);
    const Shape sh = shapeAt(nodes_[e], nodes_[e + 1], x);
    double s = 0.0;
    for (int i = 0; i < 4; ++i) s += sh.dN2[i] * u[2 * e + i];
    return EI(0.5 * (nodes_[e] + nodes_[e + 1])) * s;
  }

 private:
  double dofScale(int dof) const {
    if (dof % 2 == 0) return 1.0;
    int node = dof / 2;
    int e = (node == 0) ? 0 : node - 1;
    if (node == n_ - 1) e = n_ - 2;
    e = std::max(0, std::min(n_ - 2, e));
    return 1.0 / (nodes_[e + 1] - nodes_[e]);
  }

  const Problem& pb_;
  std::vector<double> nodes_;
  int n_ = 0;
  int freeCount_ = 0;
  int freeBandwidth_ = 0;
  BandMatrix K_{1, 3};
  std::vector<double> f_;
  std::vector<char> isFixed_;
  std::vector<int> free_;
  std::vector<int> freeIndex_;
};

bool buildSamples(const Problem& pb, const FemModel& model, std::vector<ContactSample>& samples,
                  std::string& err) {
  for (int si = 0; si < static_cast<int>(pb.supports.size()); ++si) {
    const auto& sp = pb.supports[si];
    if (!sp.isStrip) {
      if (sp.x < -1e-12 || sp.x > pb.L + 1e-12) { err = "support station outside beam"; return false; }
      if (sp.kind == SupportKind::Elastic && !(sp.k > 0.0)) {
        err = "elastic point support requires k > 0";
        return false;
      }
      ContactSample s;
      s.support = si;
      s.x = sp.x;
      s.h = sp.h;
      s.kind = sp.kind;
      s.K = sp.kind == SupportKind::Elastic ? sp.k : 0.0;
      s.node = model.nodeAt(sp.x);
      s.x = model.nodes()[s.node];
      samples.push_back(s);
      continue;
    }
    if (!(sp.b > sp.a) || sp.a < -1e-12 || sp.b > pb.L + 1e-12) {
      err = "strip support must lie within the beam";
      return false;
    }
    if (sp.kind != SupportKind::Elastic || !(sp.k > 0.0)) {
      err = "strip supports must be elastic with k > 0";
      return false;
    }
    std::vector<int> idx;
    for (int i = 0; i < model.n(); ++i) {
      const double xn = model.nodes()[i];
      if (xn >= sp.a - 1e-12 && xn <= sp.b + 1e-12) idx.push_back(i);
    }
    for (std::size_t j = 0; j < idx.size(); ++j) {
      const int i = idx[j];
      const double left = model.nodes()[i] - (j > 0 ? model.nodes()[idx[j - 1]] : sp.a);
      const double right =
          (j + 1 < idx.size() ? model.nodes()[idx[j + 1]] : sp.b) - model.nodes()[i];
      ContactSample s;
      s.support = si;
      s.x = model.nodes()[i];
      s.h = sp.h;
      s.kind = SupportKind::Elastic;
      s.K = sp.k * 0.5 * (left + right);
      s.node = i;
      s.isStrip = true;
      samples.push_back(s);
    }
  }
  return true;
}

}  // namespace

Solution solveReference(const Problem& pb) {
  Solution out;
  if (!(pb.L > 0.0)) { out.message = "beam length must be positive"; return out; }
  if (pb.sections.empty()) { out.message = "at least one section is required"; return out; }
  for (const auto& s : pb.sections) {
    if (!(s.b > s.a)) { out.message = "section must satisfy b > a"; return out; }
    if (!(s.EI > 0.0)) { out.message = "section EI must be positive"; return out; }
  }
  if (!(pb.meshSize > 0.0)) { out.message = "mesh size must be positive"; return out; }

  FemModel model(pb, buildNodes(pb));
  std::vector<ContactSample> samples;
  std::string err;
  if (!buildSamples(pb, model, samples, err)) { out.message = err; return out; }
  const int m = static_cast<int>(samples.size());

  const auto& base = model.baseLoad();
  std::vector<double> u0 = model.solve(base);
  std::vector<double> w0(m, 0.0);
  for (int i = 0; i < m; ++i) w0[i] = model.v(u0, samples[i].x);

  // Compliance matrix on the contact samples.
  std::vector<std::vector<double>> C(m, std::vector<double>(m, 0.0));
  for (int j = 0; j < m; ++j) {
    std::vector<double> rhs(base.size(), 0.0);
    rhs[2 * samples[j].node] = 1.0;
    std::vector<double> uj = model.solve(rhs);
    for (int i = 0; i < m; ++i) C[i][j] = model.v(uj, samples[i].x);
  }
  std::vector<double> e(m, 0.0);
  for (int i = 0; i < m; ++i) {
    e[i] = samples[i].h - w0[i];
    if (samples[i].kind == SupportKind::Elastic) {
      if (!(samples[i].K > 0.0)) { out.message = "elastic support stiffness must be positive"; return out; }
      C[i][i] += 1.0 / samples[i].K;
    }
  }

  std::vector<double> R;
  bool converged = false;
  if (!solveContactQP(C, e, R, out.iterations, converged)) {
    out.message = "singular contact system in FE reference";
    return out;
  }
  if (!converged) { out.message = "contact QP iteration limit in FE reference"; return out; }

  // Field with contact forces applied.
  std::vector<double> fext = base;
  for (int i = 0; i < m; ++i) fext[2 * samples[i].node] += R[i];
  std::vector<double> u = model.solve(fext);

  // Output stations.
  out.nodes = model.nodes();
  out.deflection.resize(out.nodes.size());
  out.moment.resize(out.nodes.size());
  for (std::size_t i = 0; i < out.nodes.size(); ++i) {
    out.deflection[i] = model.v(u, out.nodes[i]);
    out.moment[i] = model.M(u, out.nodes[i]);
  }
  for (const auto& pr : pb.probes) {
    ProbeResult r;
    r.name = pr.name;
    r.x = pr.x;
    r.v = model.v(u, pr.x);
    r.theta = model.slope(u, pr.x);
    r.M = model.M(u, pr.x);
    out.probes.push_back(r);
  }

  // Reactions.
  out.supports.assign(pb.supports.size(), SupportResult{});
  for (std::size_t si = 0; si < pb.supports.size(); ++si) {
    const auto& sp = pb.supports[si];
    auto& sr = out.supports[si];
    sr.index = static_cast<int>(si);
    sr.isStrip = sp.isStrip;
    sr.x = sp.isStrip ? 0.5 * (sp.a + sp.b) : sp.x;
    sr.h = sp.h;
  }
  for (int i = 0; i < m; ++i) {
    auto& sr = out.supports[samples[i].support];
    sr.reaction += R[i];
    ++sr.sampleCount;
    const double v = model.v(u, samples[i].x);
    const double hEff = (samples[i].kind == SupportKind::Elastic && samples[i].K > 0.0)
                            ? samples[i].h - R[i] / samples[i].K
                            : samples[i].h;
    const double gap = v - hEff;
    sr.penetration = std::max(sr.penetration, gap);
    if (R[i] > 0.0) {
      ++sr.activeCount;
      sr.maxContactGap = std::max(sr.maxContactGap, std::abs(gap));
    } else {
      sr.maxOpenGap = std::max(sr.maxOpenGap, gap);
    }
  }
  for (auto& sr : out.supports)
    sr.activeFraction =
        sr.sampleCount ? static_cast<double>(sr.activeCount) / sr.sampleCount : 0.0;

  // Nodal residual at fixed dofs gives the end-bearing reactions.
  const int nd = model.dofCount();
  double leftV = 0.0, rightV = 0.0, leftM = 0.0, rightM = 0.0;
  for (int d = 0; d < nd; ++d) {
    if (!model.isFixed(d)) continue;
    double ku = 0.0;
    for (int j = std::max(0, d - 3); j <= std::min(nd - 1, d + 3); ++j)
      ku += model.stiffness(d, j) * u[j];
    const double res = ku - fext[d];
    if (d <= 1) { if (d % 2 == 0) leftV += res; else leftM += res; }
    if (d >= nd - 2) { if (d % 2 == 0) rightV += res; else rightM += res; }
  }
  out.leftEndReaction = leftV;
  out.rightEndReaction = rightV;
  out.leftEndMoment = leftM;
  out.rightEndMoment = rightM;
  out.totalAppliedLoad = 0.0;
  for (const auto& p : pb.pointLoads) out.totalAppliedLoad += p.P;
  for (const auto& d : pb.distLoads) out.totalAppliedLoad += 0.5 * (d.q0 + d.q1) * (d.b - d.a);
  out.totalReaction = leftV + rightV;
  for (const auto& sr : out.supports) out.totalReaction += sr.reaction;

  out.ok = true;
  out.message = "ok";
  return out;
}

double absoluteLoadSum(const Problem& pb) {
  double s = 0.0;
  for (const auto& p : pb.pointLoads) s += std::abs(p.P);
  for (const auto& d : pb.distLoads) s += std::abs(0.5 * (d.q0 + d.q1) * (d.b - d.a));
  return s;
}

}  // namespace beam

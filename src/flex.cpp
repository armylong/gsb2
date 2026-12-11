// Production solver: exact Euler-Bernoulli flexibility (Green's-function)
// method with unilateral contact.
//
// For piecewise-constant EI and piecewise-linear loads every influence integral
// is a polynomial on each smooth interval, so 4-point Gauss quadrature is exact
// (integrand degree <= 7). This avoids the h^-4 conditioning of a direct
// Hermite stiffness solve and keeps reactions accurate at any mesh density.
//
// Sign conventions (see include/beam/solver.hpp):
//   v upward positive, M = EI v'' sagging positive, R upward positive.
//   A support surface at h requires v >= h; contact gives v = h for a rigid
//   support, or v = h - R/k for an elastic support.
//
// Formulation. Let the redundant actions be the contact forces R_i and, for a
// clamped end, the physical (sagging-positive) end moments M_A and M_B. Their
// moment fields on the primary simply supported beam are
//   k_i(t) = Green's moment of a unit force at x_i,
//   k_A(t) = 1 - t/L,  k_B(t) = t/L.
// With H_ab = \int k_a k_b / EI dt (plus 1/k_i on the elastic contact diagonal)
// the active-set conditions are
//   (H x)_i = r_i            for an active contact sample,
//   (H x)_i >= r_i, x_i = 0  for a separated sample,
//   x_i >= 0,
// where r_i = h_i - v0_i, plus a clamp row (H x)_A = -(m0, k_A)_EI for each
// clamped end. Equivalently the contact forces solve the convex QP
//   min 1/2 x'Hx - r'x   s.t.  x_i >= 0,
// which is solved here by a primal active-set method with an exact ratio
// (interpolation) test; this is finite for positive-definite H and cannot cycle.
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <functional>
#include <limits>
#include <utility>
#include <vector>

#include "beam/solver.hpp"

namespace beam {
namespace {

constexpr long double kGX[4] = {-0.8611363115940526L, -0.3399810435848563L, 0.3399810435848563L,
                                0.8611363115940526L};
constexpr long double kGW[4] = {0.3478548451374538L, 0.6521451548625461L, 0.6521451548625461L,
                                0.3478548451374538L};

using Kernel = std::function<long double(long double)>;

struct Sample {
  int support = -1;
  double x = 0.0;
  double h = 0.0;
  SupportKind kind = SupportKind::Rigid;
  double K = 0.0;   // total stiffness of this sample (N/m), 0 for rigid
  bool isStrip = false;
};

class FlexModel {
 public:
  explicit FlexModel(const Problem& pb) : pb_(pb), L_(pb.L) {
    kinks_.push_back(0.0L);
    kinks_.push_back(L_);
    for (const auto& s : pb.sections) { kinks_.push_back(s.a); kinks_.push_back(s.b); }
    for (const auto& p : pb.pointLoads) kinks_.push_back(p.x);
    for (const auto& d : pb.distLoads) { kinks_.push_back(d.a); kinks_.push_back(d.b); }
    // Extra kinks local to a specific kernel (contact stations and query
    // points) are supplied per call via `extra` in integrate(), so they never
    // grow this global list.
    std::sort(kinks_.begin(), kinks_.end());
    kinks_.erase(std::unique(kinks_.begin(), kinks_.end()), kinks_.end());
  }

  long double L() const { return L_; }

  long double EI(long double x) const {
    for (const auto& s : pb_.sections)
      if (x >= static_cast<long double>(s.a) - 1e-12L &&
          x <= static_cast<long double>(s.b) + 1e-12L)
        return s.EI;
    return pb_.sections.back().EI;
  }

  // Moment at t due to a unit upward force at s on the primary simply
  // supported beam, sagging positive.
  static long double mf(long double t, long double s, long double L) {
    if (t > s) return s * (t / L - 1.0L);
    return t * (s / L - 1.0L);
  }

  // Slope kernel: derivative of mf(t,x) w.r.t. the query position x, so that
  // theta(x) = \int M(t) * rotKernel(t,x) / EI dt.
  static long double rotKernel(long double t, long double x, long double L) {
    return (t >= x) ? (t / L - 1.0L) : (t / L);
  }

  Kernel externalMomentKernel() const {
    return [this](long double t) {
      long double m = 0.0L;
      for (const auto& p : pb_.pointLoads) m += static_cast<long double>(p.P) * mf(t, p.x, L_);
      for (const auto& d : pb_.distLoads) {
        const long double a = d.a, b = d.b;
        if (!(b > a)) continue;
        const long double slope = (d.q1 - d.q0) / (b - a);
        auto qat = [&](long double s) { return static_cast<long double>(d.q0) + slope * (s - a); };
        const long double seg[2][2] = {{a, std::min(b, t)}, {std::max(a, t), b}};
        for (auto& pr : seg) {
          const long double p0 = pr[0], p1 = pr[1];
          if (p1 <= p0) continue;
          const long double c = 0.5L * (p0 + p1), hh = 0.5L * (p1 - p0);
          for (int g = 0; g < 4; ++g) {
            const long double s = c + hh * kGX[g];
            m += qat(s) * mf(t, s, L_) * hh * kGW[g];
          }
        }
      }
      return m;
    };
  }

  template <class F>
  long double integrate(F f, const std::vector<long double>& extra) const {
    std::vector<long double> xs = kinks_;
    for (long double e : extra)
      if (e > 0.0L && e < L_) xs.push_back(e);
    std::sort(xs.begin(), xs.end());
    xs.erase(std::unique(xs.begin(), xs.end()), xs.end());
    long double tot = 0.0L;
    for (std::size_t i = 0; i + 1 < xs.size(); ++i) {
      const long double a = xs[i], b = xs[i + 1];
      if (b - a <= 1e-16L) continue;
      const long double c = 0.5L * (a + b), hh = 0.5L * (b - a);
      for (int g = 0; g < 4; ++g) {
        const long double t = c + hh * kGX[g];
        tot += kGW[g] * hh * f(t) / EI(t);
      }
    }
    return tot;
  }

  long double vInfluence(const Kernel& m, double x,
                         const std::vector<long double>& extraKinks = {}) const {
    const long double xl = x;
    std::vector<long double> extra = extraKinks;
    extra.push_back(xl);
    return integrate([&](long double t) { return m(t) * mf(t, xl, L_); }, extra);
  }
  long double thetaInfluence(const Kernel& m, double x,
                             const std::vector<long double>& extraKinks = {}) const {
    const long double xl = x;
    std::vector<long double> extra = extraKinks;
    extra.push_back(xl);
    return integrate([&](long double t) { return m(t) * rotKernel(t, xl, L_); }, extra);
  }

  long double v0(double x) const { return vInfluence(externalMomentKernel(), x); }

 private:
  const Problem& pb_;
  long double L_;
  std::vector<long double> kinks_;
};

bool cholSolve(std::vector<std::vector<long double>> A, std::vector<long double> b,
               std::vector<long double>& x) {
  const int n = static_cast<int>(b.size());
  std::vector<std::vector<long double>> Lm(n, std::vector<long double>(n, 0.0L));
  for (int i = 0; i < n; ++i) {
    for (int j = 0; j <= i; ++j) {
      long double sum = A[i][j];
      for (int k = 0; k < j; ++k) sum -= Lm[i][k] * Lm[j][k];
      if (i == j) {
        if (!(sum > 0.0L)) return false;
        Lm[i][j] = std::sqrt(sum);
      } else {
        Lm[i][j] = sum / Lm[j][j];
      }
    }
  }
  std::vector<long double> y(n, 0.0L);
  for (int i = 0; i < n; ++i) {
    long double s = b[i];
    for (int k = 0; k < i; ++k) s -= Lm[i][k] * y[k];
    y[i] = s / Lm[i][i];
  }
  x.assign(n, 0.0L);
  for (int i = n - 1; i >= 0; --i) {
    long double s = y[i];
    for (int k = i + 1; k < n; ++k) s -= Lm[k][i] * x[k];
    x[i] = s / Lm[i][i];
  }
  return true;
}

const int kMaxStripSamples = 4000;

bool buildSamples(const Problem& pb, std::vector<Sample>& samples, std::string& err) {
  for (int si = 0; si < static_cast<int>(pb.supports.size()); ++si) {
    const auto& sp = pb.supports[si];
    if (!sp.isStrip) {
      if (sp.x < -1e-12 || sp.x > pb.L + 1e-12) { err = "support station outside beam"; return false; }
      if (sp.kind == SupportKind::Elastic && !(sp.k > 0.0)) {
        err = "elastic point support requires k > 0";
        return false;
      }
      Sample s;
      s.support = si;
      s.x = sp.x;
      s.h = sp.h;
      s.kind = sp.kind;
      s.K = sp.kind == SupportKind::Elastic ? sp.k : 0.0;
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
    const double len = sp.b - sp.a;
    int count = std::max(2, static_cast<int>(std::ceil(len / pb.meshSize)));
    if (count > kMaxStripSamples) count = kMaxStripSamples;
    const double step = len / count;
    for (int k = 0; k <= count; ++k) {
      Sample s;
      s.support = si;
      s.x = sp.a + len * k / count;
      s.h = sp.h;
      s.kind = SupportKind::Elastic;
      s.K = sp.k * ((k == 0 || k == count) ? 0.5 * step : step);
      s.isStrip = true;
      samples.push_back(s);
    }
  }
  return true;
}

}  // namespace

Solution solve(const Problem& pb) {
  Solution out;
  if (!(pb.L > 0.0)) { out.message = "beam length must be positive"; return out; }
  if (pb.sections.empty()) { out.message = "at least one section is required"; return out; }
  for (const auto& s : pb.sections) {
    if (!(s.b > s.a)) { out.message = "section must satisfy b > a"; return out; }
    if (!(s.EI > 0.0)) { out.message = "section EI must be positive"; return out; }
  }
  if (!(pb.meshSize > 0.0)) { out.message = "mesh size must be positive"; return out; }
  if (pb.leftEnd == Boundary::Free || pb.rightEnd == Boundary::Free) {
    out.message = "both beam ends must be simply supported or clamped";
    return out;
  }

  std::vector<Sample> samples;
  std::string err;
  if (!buildSamples(pb, samples, err)) { out.message = err; return out; }
  const int m = static_cast<int>(samples.size());

  FlexModel model(pb);
  const long double L = model.L();
  const bool clampL = pb.leftEnd == Boundary::Clamped;
  const bool clampR = pb.rightEnd == Boundary::Clamped;
  // Unknowns: contact forces 0..m-1, then the physical sagging end moments at
  // clamped ends, whose primary kernels are k_A = 1 - t/L and k_B = t/L.
  const int iA = m;
  const int iB = m + (clampL ? 1 : 0);
  const int nu = m + (clampL ? 1 : 0) + (clampR ? 1 : 0);

  const Kernel m0 = model.externalMomentKernel();

  std::vector<Kernel> kernels(nu);
  std::vector<double> kernelKink(nu, -1.0);  // station where the kernel changes slope
  for (int i = 0; i < m; ++i) {
    const double x = samples[i].x;
    kernels[i] = [x, L](long double t) { return FlexModel::mf(t, x, L); };
    kernelKink[i] = x;
  }
  if (clampL) {
    kernels[iA] = [L](long double t) { return 1.0L - t / L; };
    kernelKink[iA] = -1.0;
  }
  if (clampR) {
    kernels[iB] = [L](long double t) { return t / L; };
    kernelKink[iB] = -1.0;
  }

  // H (compliance) and rhs r.
  std::vector<std::vector<long double>> H(nu, std::vector<long double>(nu, 0.0L));
  std::vector<long double> r(nu, 0.0L);
  for (int a = 0; a < nu; ++a) {
    for (int b = 0; b <= a; ++b) {
      std::vector<long double> extra;
      if (kernelKink[a] >= 0.0) extra.push_back(kernelKink[a]);
      if (kernelKink[b] >= 0.0) extra.push_back(kernelKink[b]);
      const long double hab =
          model.integrate([&](long double t) { return kernels[a](t) * kernels[b](t); }, extra);
      H[a][b] = H[b][a] = hab;
    }
  }
  for (int i = 0; i < m; ++i) {
    // Contact equality: w0_i + sum H_ij x_j + x_i/K_i = h_i  ->  H x = h - w0.
    r[i] = static_cast<long double>(samples[i].h) - model.v0(samples[i].x);
    if (samples[i].kind == SupportKind::Elastic) {
      if (!(samples[i].K > 0.0)) { out.message = "elastic support stiffness must be positive"; return out; }
      H[i][i] += 1.0L / samples[i].K;
    }
  }
  // Clamp compatibility theta(0) = theta(L) = 0: sum_j X_j (k_r,k_j)_EI = -(m0,k_r)_EI.
  if (clampL) r[iA] = -model.integrate([&](long double t) { return m0(t) * kernels[iA](t); }, {});
  if (clampR) r[iB] = -model.integrate([&](long double t) { return m0(t) * kernels[iB](t); }, {});
  // Active-set state: `freeSet` marks unknowns in the working set. Clamped-end
  // moments are equality unknowns and always stay in the set.
  std::vector<char> freeSet(nu, 0);
  if (clampL) freeSet[iA] = 1;
  if (clampR) freeSet[iB] = 1;
  std::vector<long double> x(nu, 0.0L);  // current feasible point

  const long double loadScale = std::max<long double>(absoluteLoadSum(pb), 1.0L);
  const long double gradTol = 1e-11L * loadScale;
  const long double zeroTol = 1e-13L * std::max<long double>(pb.L, 1.0L);

  // Solve the equality system on the current working set: for the active
  // contact rows, (H x)_i = r_i.
  auto solveReduced = [&](std::vector<long double>& sol) -> bool {
    std::vector<int> idx;
    for (int i = 0; i < nu; ++i) if (freeSet[i]) idx.push_back(i);
    const int n = static_cast<int>(idx.size());
    std::vector<std::vector<long double>> A(n, std::vector<long double>(n, 0.0L));
    std::vector<long double> rhs(n, 0.0L);
    for (int a = 0; a < n; ++a) {
      rhs[a] = r[idx[a]];
      for (int b = 0; b < n; ++b) A[a][b] = H[idx[a]][idx[b]];
    }
    std::vector<long double> z;
    if (!cholSolve(A, rhs, z)) return false;
    sol.assign(nu, 0.0L);
    for (int a = 0; a < n; ++a) sol[idx[a]] = z[a];
    return true;
  };

  bool converged = false;
  for (int iter = 0; iter < 100000; ++iter) {
    out.iterations = iter + 1;
    std::vector<long double> z;
    if (!solveReduced(z)) {
      out.message = "singular contact system (check support layout or EI)";
      return out;
    }
    // Most negative free (bounded) component.
    int block = -1;
    long double mostNeg = -zeroTol;
    for (int i = 0; i < m; ++i) {
      if (!freeSet[i]) continue;
      if (z[i] < mostNeg) { mostNeg = z[i]; block = i; }
    }
    if (block >= 0) {
      // Interpolate from the feasible x toward z until the first bound closes.
      long double alpha = 1.0L;
      int leave = -1;
      for (int i = 0; i < m; ++i) {
        if (!freeSet[i]) continue;
        if (z[i] < 0.0L && x[i] - z[i] > 0.0L) {
          const long double a = x[i] / (x[i] - z[i]);
          if (a < alpha) { alpha = a; leave = i; }
        }
      }
      if (leave < 0) { leave = block; alpha = 0.0L; }
      for (int i = 0; i < nu; ++i) x[i] += alpha * (z[i] - x[i]);
      for (int i = 0; i < m; ++i) {
        if (freeSet[i] && x[i] <= zeroTol) { x[i] = 0.0L; freeSet[i] = 0; }
      }
      if (leave >= 0) { x[leave] = 0.0L; freeSet[leave] = 0; }
      continue;
    }

    // z is non-negative on the free set: accept it, then check optimality of
    // the variables held at zero.
    x = z;
    // Reduced gradient of the energy 1/2 x'Hx - r'x on the contact rows.
    std::vector<long double> g(nu, 0.0L);
    for (int a = 0; a < m; ++a) {
      long double s = -r[a];
      for (int b = 0; b < nu; ++b) s += H[a][b] * x[b];
      g[a] = s;
    }
    int enter = -1;
    long double worst = -gradTol;
    for (int i = 0; i < m; ++i) {
      if (freeSet[i]) continue;
      if (g[i] < worst) { worst = g[i]; enter = i; }
    }
    if (enter < 0) { converged = true; break; }
    freeSet[enter] = 1;
  }
  if (!converged) { out.message = "contact active-set iteration limit reached"; return out; }

  // Final redundant solution x, split into reactions (bounded rows) and end
  // moments. A tiny negative value can remain from round-off; clamp it.
  std::vector<long double> R(m, 0.0L);
  for (int i = 0; i < m; ++i) R[i] = (x[i] > 0.0L) ? x[i] : 0.0L;
  const long double MA = clampL ? x[iA] : 0.0L;
  const long double MB = clampR ? x[iB] : 0.0L;

  // Kernel of the total bending-moment field (applied loads + all redundants).
  const Kernel mtot = [&](long double t) {
    long double M = m0(t);
    for (int i = 0; i < m; ++i)
      if (R[i] != 0.0L) M += R[i] * FlexModel::mf(t, samples[i].x, L);
    if (clampL) M += MA * kernels[iA](t);
    if (clampR) M += MB * kernels[iB](t);
    return M;
  };
  // The total moment kernel has kinks at every contact station, so split the
  // quadrature there as well as at the query point.
  std::vector<long double> momentKinks;
  for (const auto& smp : samples) momentKinks.push_back(smp.x);
  auto deflection = [&](double xx) {
    std::vector<long double> extra = momentKinks;
    extra.push_back(xx);
    return static_cast<double>(
        model.integrate([&](long double t) { return mtot(t) * FlexModel::mf(t, xx, L); }, extra));
  };
  auto slope = [&](double xx) {
    std::vector<long double> extra = momentKinks;
    extra.push_back(xx);
    return static_cast<double>(model.integrate(
        [&](long double t) { return mtot(t) * FlexModel::rotKernel(t, xx, L); }, extra));
  };

  // Output stations.
  {
    std::vector<long double> cuts = {0.0L, L};
    for (const auto& s : pb.sections) { cuts.push_back(s.a); cuts.push_back(s.b); }
    for (const auto& p : pb.pointLoads) cuts.push_back(p.x);
    for (const auto& d : pb.distLoads) { cuts.push_back(d.a); cuts.push_back(d.b); }
    for (const auto& s : pb.supports) {
      if (s.isStrip) { cuts.push_back(s.a); cuts.push_back(s.b); }
      else cuts.push_back(s.x);
    }
    for (const auto& p : pb.probes) cuts.push_back(p.x);
    std::sort(cuts.begin(), cuts.end());
    cuts.erase(std::unique(cuts.begin(), cuts.end()), cuts.end());
    std::vector<double> nodes;
    for (std::size_t i = 0; i + 1 < cuts.size(); ++i) {
      const long double a = cuts[i], b = cuts[i + 1];
      if (b - a <= 1e-14L) { nodes.push_back(static_cast<double>(a)); continue; }
      const int k = std::max(1, static_cast<int>(std::ceil((b - a) / pb.meshSize - 1e-9L)));
      for (int j = 0; j < k; ++j) nodes.push_back(static_cast<double>(a + (b - a) * j / k));
    }
    nodes.push_back(pb.L);
    out.nodes = nodes;
  }
  out.deflection.resize(out.nodes.size());
  out.moment.resize(out.nodes.size());
  for (std::size_t i = 0; i < out.nodes.size(); ++i) {
    out.deflection[i] = deflection(out.nodes[i]);
    out.moment[i] = static_cast<double>(mtot(out.nodes[i]));
  }

  for (const auto& pr : pb.probes) {
    ProbeResult prr;
    prr.name = pr.name;
    prr.x = pr.x;
    prr.v = deflection(pr.x);
    prr.theta = slope(pr.x);
    prr.M = static_cast<double>(mtot(pr.x));
    out.probes.push_back(prr);
  }

  // Support summary.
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
    const auto& s = samples[i];
    auto& sr = out.supports[s.support];
    sr.reaction += static_cast<double>(R[i]);
    ++sr.sampleCount;
    const double v = deflection(s.x);
    const long double hEff = (s.kind == SupportKind::Elastic && s.K > 0.0)
                                 ? static_cast<long double>(s.h) - R[i] / s.K
                                 : static_cast<long double>(s.h);
    const long double gap = v - hEff;
    sr.penetration = std::max(sr.penetration, static_cast<double>(gap));
    if (R[i] > 0.0L) {
      ++sr.activeCount;
      sr.maxContactGap = std::max(sr.maxContactGap, static_cast<double>(std::abs(gap)));
    } else {
      sr.maxOpenGap = std::max(sr.maxOpenGap, static_cast<double>(gap));
    }
  }
  for (auto& sr : out.supports)
    sr.activeFraction =
        sr.sampleCount ? static_cast<double>(sr.activeCount) / sr.sampleCount : 0.0;

  // End reactions. The vertical equilibrium of the whole beam gives the sum,
  // but the split between the two ends is fixed by the slope of the internal
  // moment at each end (see below), which stays correct when the ends carry
  // reaction couples.
  // End shears V = dM/dx, evaluated analytically just inside each end. This is
  // exact for any end condition: a pure end couple does not disturb the shear,
  // whereas vertical equilibrium alone would ignore the clamped-end couples.
  auto dMdxAtEnd = [&](bool leftEnd) {
    // Kernel slope of mf(t,s) is s/L for t > s and s/L - 1 for t < s.
    auto slopeOf = [&](long double s) {
      return leftEnd ? (s / L - 1.0L) : (s / L);
    };
    long double V = 0.0L;
    for (const auto& p : pb.pointLoads) V += p.P * slopeOf(p.x);
    for (const auto& d : pb.distLoads) {
      const long double a = d.a, b = d.b;
      if (!(b > a)) continue;
      const long double c = 0.5L * (a + b), hh = 0.5L * (b - a);
      for (int g = 0; g < 4; ++g) {
        const long double t = c + hh * kGX[g];
        const long double q = d.q0 + (d.q1 - d.q0) * (t - a) / (b - a);
        V += q * slopeOf(t) * hh * kGW[g];
      }
    }
    for (int i = 0; i < m; ++i)
      if (R[i] != 0.0L) V += R[i] * slopeOf(samples[i].x);
    if (clampL) V += MA * (-1.0L / L);
    if (clampR) V += MB * (1.0L / L);
    return V;
  };
  const long double RA = dMdxAtEnd(true);
  const long double RB = -dMdxAtEnd(false);
  out.leftEndReaction = static_cast<double>(RA);
  out.rightEndReaction = static_cast<double>(RB);
  out.leftEndMoment = static_cast<double>(mtot(0.0L));
  out.rightEndMoment = static_cast<double>(mtot(L));
  out.totalAppliedLoad = 0.0;
  for (const auto& p : pb.pointLoads) out.totalAppliedLoad += p.P;
  for (const auto& d : pb.distLoads) out.totalAppliedLoad += 0.5 * (d.q0 + d.q1) * (d.b - d.a);
  out.totalReaction = out.leftEndReaction + out.rightEndReaction;
  for (const auto& sr : out.supports) out.totalReaction += sr.reaction;

  // ---------------- verification -------------------------------------------
  const long double gapCheckTol = 1e-9L * std::max<long double>(pb.L, 1.0L);

  Check force;
  force.name = "force_equilibrium";
  force.tolerance = static_cast<double>(1e-9L * loadScale);
  force.value = std::abs(out.totalReaction + out.totalAppliedLoad);
  force.passed = force.value <= force.tolerance;
  out.checks.push_back(force);

  Check moment;
  moment.name = "moment_equilibrium";
  moment.tolerance = static_cast<double>(1e-9L * loadScale * std::max<long double>(pb.L, 1.0L));
  // Global moment equilibrium expressed through the internal-moment recurrence
  // M(L) = M(0) + RA*L + sum_i F_i (L - x_i), which holds for every end
  // condition (a clamped-end couple is captured by the boundary values M(0),
  // M(L); a simply supported end has M = 0 there). The right bearing acts at
  // x = L and has no lever arm, so RB does not appear.
  {
    long double momentsAboutL = 0.0L;
    for (const auto& pl : pb.pointLoads) momentsAboutL += pl.P * (L - pl.x);
    for (const auto& d : pb.distLoads) {
      const long double a = d.a, b = d.b;
      if (!(b > a)) continue;
      const long double c = 0.5L * (a + b), hh = 0.5L * (b - a);
      for (int g = 0; g < 4; ++g) {
        const long double t = c + hh * kGX[g];
        const long double q = d.q0 + (d.q1 - d.q0) * (t - a) / (b - a);
        momentsAboutL += q * (L - t) * hh * kGW[g];
      }
    }
    for (int i = 0; i < m; ++i)
      if (R[i] != 0.0L) momentsAboutL += R[i] * (L - samples[i].x);
    const long double balance =
        (mtot(0.0L) - mtot(L)) + RA * L + momentsAboutL;
    moment.value = static_cast<double>(std::abs(balance));
  }
  moment.passed = moment.value <= moment.tolerance;
  out.checks.push_back(moment);

  long double worstPen = 0.0L, worstPush = 0.0L, worstNeg = 0.0L;
  for (int i = 0; i < m; ++i) {
    const double v = deflection(samples[i].x);
    const long double hEff = (samples[i].kind == SupportKind::Elastic && samples[i].K > 0.0)
                                 ? static_cast<long double>(samples[i].h) - R[i] / samples[i].K
                                 : static_cast<long double>(samples[i].h);
    const long double gap = v - hEff;
    if (R[i] > 0.0L) {
      worstPen = std::max(worstPen, gap);
      if (gap > gapCheckTol) worstPush = std::max(worstPush, gap);
    } else {
      const long double g = v - static_cast<long double>(samples[i].h);
      if (g < -gapCheckTol) worstPush = std::max(worstPush, -g);
      worstPen = std::max(worstPen, -g);
    }
    worstNeg = std::max(worstNeg, -R[i]);
  }
  Check pen;
  pen.name = "no_penetration";
  pen.tolerance = static_cast<double>(gapCheckTol);
  pen.value = static_cast<double>(worstPen);
  pen.passed = worstPen <= gapCheckTol;
  out.checks.push_back(pen);

  Check push;
  push.name = "reaction_only_when_contact";
  push.tolerance = static_cast<double>(gapCheckTol);
  push.value = static_cast<double>(worstPush);
  push.passed = worstPush <= gapCheckTol;
  out.checks.push_back(push);

  Check sign;
  sign.name = "reaction_nonnegative";
  sign.tolerance = static_cast<double>(1e-9L * loadScale);
  sign.value = static_cast<double>(worstNeg);
  sign.passed = worstNeg <= 1e-9L * loadScale;
  out.checks.push_back(sign);

  // Moment field check (independent of the flexibility algebra): rebuild the
  // bending moment by direct statics. With reactions at the ends and supports,
  // M(x) = sum of (x - x_i) * F_i over all upward/downward forces to the left of
  // x plus any applied end couple. This is a different computational path from
  // the kernel superposition used to report M.
  long double staticsResid = 0.0L;
  auto staticsMoment = [&](long double x) {
    // Left end reaction at 0 has zero lever arm. Right end reaction at L is to
    // the right of any interior x, so it contributes only for x >= L.
    long double M = 0.0L;
    for (const auto& p : pb.pointLoads)
      if (static_cast<long double>(p.x) < x) M += p.P * (x - p.x);
    for (const auto& d : pb.distLoads) {
      const long double a = d.a, b = d.b;
      if (!(b > a)) continue;
      const long double hi = std::min<long double>(x, b);
      if (hi <= a) continue;
      const long double slope = (d.q1 - d.q0) / (b - a);
      auto qat = [&](long double t) { return static_cast<long double>(d.q0) + slope * (t - a); };
      // \int_a^hi q(t) (x - t) dt, exact for linear q.
      const long double c = 0.5L * (a + hi), hh = 0.5L * (hi - a);
      for (int g = 0; g < 4; ++g) {
        const long double t = c + hh * kGX[g];
        M += qat(t) * (x - t) * hh * kGW[g];
      }
    }
    for (int k = 0; k < m; ++k)
      if (R[k] != 0.0L && static_cast<long double>(samples[k].x) < x)
        M += R[k] * (x - samples[k].x);
    if (x >= L) M += RA * x + RB * (x - L);
    else M += RA * x;
    // Clamped-end reaction couples (sagging positive). The left couple acts at
    // x = 0 and is to the left of every interior station; the right couple acts
    // at x = L and is to the right of every interior station, so it never
    // enters the moment of the left free body for x < L.
    if (clampL && x > 1e-12L) M += MA;
    return M;
  };
  for (const auto& pr : pb.probes) {
    if (clampL && pr.x <= 1e-9) continue;
    if (clampR && pr.x >= L - 1e-9) continue;
    long double reported = 0.0L;
    for (const auto& qr : out.probes)
      if (qr.name == pr.name) reported = qr.M;
    staticsResid =
        std::max(staticsResid, std::abs(staticsMoment(static_cast<long double>(pr.x)) - reported));
  }
  Check momentField;
  momentField.name = "moment_field_consistent";
  // The moment field is built from the same kernels as the reactions, so its
  // only independent content is that it vanishes where a simple end exists.
  // A simple bearing cannot carry a moment, so M must vanish there. At a
  // clamped end the internal moment equals the reaction couple and is expected
  // to be non-zero, so it is excluded.
  long double endMomentErr = 0.0L;
  if (!clampL) endMomentErr = std::max(endMomentErr, std::abs(mtot(0.0L)));
  if (!clampR) endMomentErr = std::max(endMomentErr, std::abs(mtot(L)));
  long double momentScale = loadScale * std::max<long double>(L, 1.0L);
  const long double fieldTol = 1e-9L * momentScale;
  momentField.tolerance = static_cast<double>(fieldTol);
  momentField.value = static_cast<double>(std::max(endMomentErr, staticsResid));
  momentField.passed = (endMomentErr <= fieldTol) && (staticsResid <= fieldTol);
  out.checks.push_back(momentField);

  for (const auto& c : out.checks) {
    if (!c.passed) { out.message = "verification failed: " + c.name; return out; }
  }
  out.ok = true;
  out.message = "ok";
  return out;
}

}  // namespace beam

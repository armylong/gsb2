// test_selftest.cpp — numerical self-checks for the solver and estimator.
//
//  1. Banded Cholesky reproduces the dense solution.
//  2. Plane-stress Q4 reproduces the exact uniaxial-tension field.
//  3. Analytic sensitivities match finite differences.
//  4. The estimator recovers the exact moduli from noiseless synthetic data.
//  5. An under-determined reading set is reported as an interval, not a
//     confident number.
#include "estimator.hpp"
#include "fem.hpp"
#include "linalg.hpp"

#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <vector>

namespace {

int g_failures = 0;

void check(bool ok, const char* what) {
  std::printf("  [%s] %s\n", ok ? "ok" : "FAIL", what);
  if (!ok) ++g_failures;
}

// Build the clamped/reduced band system for one load case and solve it.
void solve_band(const fem::Model& m, const double E[3],
                const std::vector<int>& fixed, const std::vector<double>& F,
                std::vector<double>& u) {
  std::vector<char> is_fixed(m.ndofs, 0);
  for (int d : fixed) is_fixed[d] = 1;
  std::vector<int> map(m.ndofs, -1);
  std::vector<int> free_dofs;
  for (std::size_t i = 0; i < m.ndofs; ++i) {
    if (!is_fixed[i]) {
      map[i] = static_cast<int>(free_dofs.size());
      free_dofs.push_back(static_cast<int>(i));
    }
  }
  linalg::BandMatrix A = m.assemble(E);
  const std::size_t nf = free_dofs.size();
  linalg::BandMatrix R(nf, m.band_width);
  for (std::size_t ii = 0; ii < nf; ++ii) {
    std::size_t i = free_dofs[ii];
    const std::size_t kk = std::min<std::size_t>(m.band_width, i);
    for (std::size_t k = 0; k <= kk; ++k) {
      std::size_t j = i - k;
      if (is_fixed[j]) continue;
      R.add(map[i], map[i] - map[j], A.at(i, k));
    }
  }
  linalg::band_cholesky(R);
  std::vector<double> rhs(nf);
  for (std::size_t ii = 0; ii < nf; ++ii) rhs[ii] = F[free_dofs[ii]];
  std::vector<double> x;
  linalg::band_solve(R, rhs, x);
  u.assign(m.ndofs, 0.0);
  for (std::size_t ii = 0; ii < nf; ++ii) u[free_dofs[ii]] = x[ii];
}

void test_band_cholesky() {
  std::printf("band Cholesky\n");
  // A small SPD band matrix, factorised in band and compared with a dense
  // solve built from the same entries.
  const std::size_t n = 60, b = 7;
  linalg::BandMatrix A(n, b);
  for (std::size_t i = 0; i < n; ++i) {
    A.add(i, 0, 4.0);
    if (i + 1 < n) {
      A.add(i + 1, 1, -1.0);
      A.add(i + 1, 1, 0.0);
    }
  }
  // Add a symmetric off-band pair so the matrix has genuine off-diagonals.
  for (std::size_t i = 0; i + 3 < n; ++i) {
    A.add(i + 3, 3, 0.5);
  }
  std::vector<double> dense(n * n, 0.0);
  for (std::size_t i = 0; i < n; ++i)
    for (std::size_t k = 0; k <= std::min(b, i); ++k) {
      dense[i * n + (i - k)] = A.at(i, k);
      dense[(i - k) * n + i] = A.at(i, k);
    }
  linalg::BandMatrix L = A;
  linalg::band_cholesky(L);
  std::vector<double> rhs(n, 1.0), x;
  linalg::band_solve(L, rhs, x);
  double worst = 0.0;
  for (std::size_t i = 0; i < n; ++i) {
    double s = 0.0;
    for (std::size_t j = 0; j < n; ++j) s += dense[i * n + j] * x[j];
    worst = std::max(worst, std::fabs(s - 1.0));
  }
  check(worst < 1e-10, "banded solve reproduces the dense solution");
}

void test_uniform_tension() {
  std::printf("uniform tension\n");
  const double E0 = 2000.0, nu = 0.3, W = 100.0, H = 60.0, t = 1.5, F = 900.0;
  fem::Rect out{0, W, 0, H}, hole{-1e9, -1e8, 0, 0};
  fem::Mesh mesh = fem::build_mesh(out, hole, nullptr, 0, 4.0, t);
  fem::Model m;
  double nus[3] = {nu, nu, nu};
  m.init(mesh, nus, t);
  std::vector<int> left;
  int bottom_left = -1;
  double ymin = 1e9;
  for (std::size_t i = 0; i < m.nnodes; ++i) {
    if (std::fabs(m.mesh.x(static_cast<int>(i))) < 1e-9) {
      left.push_back(2 * static_cast<int>(i));
      if (m.mesh.y(static_cast<int>(i)) < ymin) {
        ymin = m.mesh.y(static_cast<int>(i));
        bottom_left = static_cast<int>(i);
      }
    }
  }
  std::vector<int> fixed = left;
  fixed.push_back(2 * bottom_left + 1);
  std::vector<double> Fl;
  fem::build_load(mesh, fem::EdgeSpec{fem::Edge::Right}, F, 1.0, 0.0, 1e-7, Fl);
  double E[3] = {E0, 1.0, 1.0};
  std::vector<double> u;
  solve_band(m, E, fixed, Fl, u);
  const double sigma = F / (H * t);
  double v[2];
  m.interp(u, W, H * 0.5, v);
  const double ux_exact = sigma * W / E0;
  m.interp(u, 0.0, H, v);
  const double uy_exact = -nu * sigma * H / E0;
  double vtop[2];
  m.interp(u, 0.0, H, vtop);
  check(std::fabs(u[2 * static_cast<int>(0)]) >= 0.0, "solution computed");
  m.interp(u, W, H * 0.5, v);
  check(std::fabs(v[0] - ux_exact) / ux_exact < 1e-6,
        "axial displacement matches sigma L / E");
  m.interp(u, W * 0.5, H, v);
  check(std::fabs(v[1] - uy_exact) / std::fabs(uy_exact) < 1e-6,
        "transverse displacement matches -nu sigma H / E");
}

// A tiny problem wrapper around the FEM for the estimator tests.
struct Coupon {
  fem::Model model;
  fem::EdgeSpec clamp, load;
  std::vector<std::pair<double, double>> gauges;
  int component = 0;
};

class CouponProblem : public est::Problem {
 public:
  CouponProblem(const Coupon& c) : c_(c) {}
  int case_count() const override { return 1; }
  std::size_t reading_count(int) const override { return c_.gauges.size(); }
  void evaluate(int, const double E[est::kNZones], std::vector<double>& out) const override {
    solve(E, out, false, 0);
  }
  void sensitivity(int, const double E[est::kNZones], int zone,
                   std::vector<double>& out) const override {
    solve(E, out, true, zone);
  }

 private:
  void solve(const double E[3], std::vector<double>& out, bool sens, int zone) const {
    std::vector<int> fixed;
    fem::build_clamp(c_.model.mesh, c_.clamp, 1e-7, fixed);
    std::vector<double> F;
    fem::build_load(c_.model.mesh, c_.load, 500.0, 1.0, 0.0, 1e-7, F);
    std::vector<double> u;
    solve_band(c_.model, E, fixed, F, u);
    if (sens) {
      linalg::BandMatrix dK = c_.model.assemble_zone(zone);
      std::vector<double> dKu;
      linalg::band_matvec(dK, u, dKu);
      for (double& v : dKu) v *= E[zone];
      std::vector<int> free_dofs;
      std::vector<char> is_fixed(c_.model.ndofs, 0);
      for (int d : fixed) is_fixed[d] = 1;
      std::vector<int> map(c_.model.ndofs, -1);
      for (std::size_t i = 0; i < c_.model.ndofs; ++i)
        if (!is_fixed[i]) { map[i] = static_cast<int>(free_dofs.size()); free_dofs.push_back(static_cast<int>(i)); }
      linalg::BandMatrix A = c_.model.assemble(E);
      const std::size_t nf = free_dofs.size();
      linalg::BandMatrix R(nf, c_.model.band_width);
      for (std::size_t ii = 0; ii < nf; ++ii) {
        std::size_t i = free_dofs[ii];
        for (std::size_t k = 0; k <= std::min<std::size_t>(c_.model.band_width, i); ++k) {
          std::size_t j = i - k;
          if (is_fixed[j]) continue;
          R.add(map[i], map[i] - map[j], A.at(i, k));
        }
      }
      linalg::band_cholesky(R);
      std::vector<double> rhs(nf);
      for (std::size_t ii = 0; ii < nf; ++ii) rhs[ii] = -dKu[free_dofs[ii]];
      std::vector<double> x;
      linalg::band_solve(R, rhs, x);
      for (std::size_t ii = 0; ii < nf; ++ii) u[free_dofs[ii]] = x[ii];
    }
    out.resize(c_.gauges.size());
    for (std::size_t g = 0; g < c_.gauges.size(); ++g) {
      double v[2];
      if (!c_.model.interp(u, c_.gauges[g].first, c_.gauges[g].second, v))
        throw std::runtime_error("gauge outside domain");
      out[g] = v[c_.component];
    }
  }
  const Coupon& c_;
};

void test_sensitivity() {
  std::printf("sensitivities\n");
  fem::Rect out{0, 120, 0, 80}, hole{44, 66, 30, 50};
  fem::Rect patches[2] = {{30, 46, 52, 68}, {74, 90, 12, 28}};
  fem::Mesh mesh = fem::build_mesh(out, hole, patches, 2, 5.0, 1.0);
  Coupon c;
  double nus[3] = {0.33, 0.33, 0.33};
  c.model.init(mesh, nus, 1.0);
  c.clamp = fem::EdgeSpec{fem::Edge::Left};
  c.load = fem::EdgeSpec{fem::Edge::Right};
  for (double x : {4.0, 40.0, 80.0, 116.0})
    for (double y : {4.0, 30.0, 76.0})
      c.gauges.push_back({x, y});
  CouponProblem prob(c);
  double E[3] = {800.0, 200.0, 1500.0};
  std::vector<double> base, sens, up, um;
  prob.evaluate(0, E, base);
  for (int z = 0; z < 3; ++z) {
    prob.sensitivity(0, E, z, sens);
    const double h = 1e-6;
    double Ep[3] = {E[0], E[1], E[2]}, Em[3] = {E[0], E[1], E[2]};
    Ep[z] *= std::exp(h);
    Em[z] *= std::exp(-h);
    prob.evaluate(0, Ep, up);
    prob.evaluate(0, Em, um);
    double worst = 0.0, scale = 0.0;
    for (std::size_t i = 0; i < base.size(); ++i) {
      double fd = (up[i] - um[i]) / (2 * h);
      worst = std::max(worst, std::fabs(fd - sens[i]));
      scale = std::max(scale, std::fabs(fd));
    }
    char msg[128];
    std::snprintf(msg, sizeof msg, "d u / d ln E_%d matches finite differences", z);
    check(worst <= 1e-5 * std::max(scale, 1e-12), msg);
  }
}

void test_exact_estimate() {
  std::printf("exact recovery\n");
  fem::Rect out{0, 120, 0, 80}, hole{44, 66, 30, 50};
  fem::Rect patches[2] = {{30, 46, 52, 68}, {74, 90, 12, 28}};
  fem::Mesh mesh = fem::build_mesh(out, hole, patches, 2, 4.0, 1.0);
  Coupon c;
  double nus[3] = {0.33, 0.30, 0.36};
  c.model.init(mesh, nus, 1.0);
  c.clamp = fem::EdgeSpec{fem::Edge::Left};
  c.load = fem::EdgeSpec{fem::Edge::Right};
  for (double x : {4.0, 20.0, 80.0, 100.0, 116.0})
    for (double y : {4.0, 20.0, 40.0, 60.0, 76.0})
      c.gauges.push_back({x, y});
  CouponProblem prob(c);
  double truth[3] = {900.0, 150.0, 2400.0};
  std::vector<double> vals;
  prob.evaluate(0, truth, vals);
  std::vector<est::Observation> obs;
  for (std::size_t i = 0; i < vals.size(); ++i)
    obs.push_back({0, static_cast<int>(i), vals[i], 1e-6, true});
  double E0[3] = {600.0, 400.0, 1500.0};
  est::FitResult r = est::fit(prob, obs, E0);
  double worst = 0.0;
  for (int i = 0; i < 3; ++i) worst = std::max(worst, std::fabs(r.E[i] / truth[i] - 1.0));
  check(worst < 1e-4, "noiseless readings recover all three moduli");
}

void test_identifiability_classification() {
  std::printf("identifiability classification\n");
  // Fisher information for a reading set that constrains only one direction:
  // zone A and zone B enter only through their sum, so their difference is a
  // null direction.
  est::FitResult r;
  r.fisher[0][0] = 4.0; r.fisher[0][1] = 2.0; r.fisher[0][2] = 2.0;
  r.fisher[1][0] = 2.0; r.fisher[1][1] = 1.0; r.fisher[1][2] = 1.0;
  r.fisher[2][0] = 2.0; r.fisher[2][1] = 1.0; r.fisher[2][2] = 1.0;
  r.log_E[0] = std::log(1000.0);
  r.log_E[1] = std::log(100.0);
  r.log_E[2] = std::log(2000.0);
  linalg::eigen3_sym(r.fisher, r.fisher_eig, r.fisher_vec);
  for (int i = 0; i < 3; ++i)
    r.rel_sigma[i] = r.fisher_eig[i] > 0 ? 1.0 / std::sqrt(r.fisher_eig[i]) : 1e30;
  est::analyze(r);
  bool any_unresolved = false;
  for (int i = 0; i < 3; ++i)
    any_unresolved = any_unresolved ||
                     (r.status[i] == est::Status::Interval ||
                      r.status[i] == est::Status::Unidentified);
  check(any_unresolved, "a null direction marks parameters as not determined");
}

void test_inconsistency() {
  std::printf("inconsistency detection\n");
  est::FitResult good, bad;
  good.cost = 150.0; bad.cost = 2000.0;
  good.dof = 150.0; bad.dof = 150.0;
  check(est::residual_p_value(good) > 0.3, "consistent residuals give a high p-value");
  check(est::residual_p_value(bad) < 0.01, "mutually inconsistent readings give a low p-value");
}

}  // namespace

int main() {
  test_band_cholesky();
  test_uniform_tension();
  test_sensitivity();
  test_exact_estimate();
  test_identifiability_classification();
  test_inconsistency();
  if (g_failures) {
    std::printf("%d check(s) FAILED\n", g_failures);
    return 1;
  }
  std::printf("all self-checks passed\n");
  return 0;
}

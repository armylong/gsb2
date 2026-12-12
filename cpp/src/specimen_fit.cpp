// specimen_fit.cpp — identify zone stiffnesses of a perforated, patch-repaired
// plastic coupon from a small set of extensometer readings.
//
// Usage:
//   specimen_fit fit    <input.json> <output.json> [--verbose]
//   specimen_fit check  <input.json> <result.json>      (self-check)
//
// See README.md for the input schema and the meaning of each output block.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

#include "estimator.hpp"
#include "fem.hpp"
#include "json.hpp"
#include "readings_stream.hpp"
#include "linalg.hpp"

namespace {

// ------------------------------------------------------------------------- //
// input record
// ------------------------------------------------------------------------- //
struct Case {
  std::string id;
  fem::EdgeSpec clamp;
  fem::EdgeSpec load;
  double force = 0.0;
  double dir[2] = {1.0, 0.0};
  int component = 0;                 // 0 = ux, 1 = uy (reading component)
};

struct Reading {
  int case_index = 0;
  double x = 0.0, y = 0.0;
  int component = 0;
  double value = 0.0;
  double sigma = 0.0;   // 0 -> treated as "no stated uncertainty"
  bool held_out = false;
  bool has_reference = false;
  double reference = 0.0;
};

// Compact record for a held-out ("accept") reading.  Only what the acceptance
// report needs, so a hundred thousand verification points stay small.
struct AcceptReading {
  int case_index = 0;
  int component = 0;
  float x = 0.0f, y = 0.0f;
  float reference = 0.0f;
};

struct Input {
  fem::Rect outline;
  fem::Rect hole;
  fem::Rect patches[2];
  int npatches = 0;
  double thickness = 1.0;
  double nu[3] = {0.33, 0.33, 0.33};
  std::vector<Case> cases;
  std::vector<Reading> readings;            // estimator inputs only
  std::vector<AcceptReading> accept;        // held-out verification points
  double mesh_target = 2.0;
  bool have_truth = false;
  double truth[3] = {0, 0, 0};
  bool has_initial = false;
  double initial[3] = {1000.0, 1000.0, 1000.0};
};

fem::Rect rect_from_json(const json::Value& v) {
  fem::Rect r;
  if (v.is_array() && v.as_array().size() == 4) {
    const auto& a = v.as_array();
    r.x0 = a[0].as_number();
    r.x1 = a[1].as_number();
    r.y0 = a[2].as_number();
    r.y1 = a[3].as_number();
  } else if (v.is_object()) {
    r.x0 = v.num_or("xmin", 0);
    r.x1 = v.num_or("xmax", 0);
    r.y0 = v.num_or("ymin", 0);
    r.y1 = v.num_or("ymax", 0);
  } else {
    throw std::runtime_error("rectangle must be [xmin,xmax,ymin,ymax]");
  }
  if (!(r.x1 > r.x0) || !(r.y1 > r.y0))
    throw std::runtime_error("rectangle has non-positive extent");
  return r;
}

fem::Edge edge_from_string(const std::string& s) {
  if (s == "left") return fem::Edge::Left;
  if (s == "right") return fem::Edge::Right;
  if (s == "bottom") return fem::Edge::Bottom;
  if (s == "top") return fem::Edge::Top;
  throw std::runtime_error("unknown edge: " + s);
}

fem::EdgeSpec edge_spec_from_json(const json::Value& v) {
  fem::EdgeSpec spec;
  if (v.is_string()) {
    spec.edge = edge_from_string(v.as_string());
  } else {
    spec.edge = edge_from_string(v.str_or("edge", "left"));
    if (v.has("segment")) {
      const auto& seg = v.at("segment").as_array();
      if (seg.size() != 2) throw std::runtime_error("edge segment needs two values");
      spec.has_segment = true;
      spec.seg_lo = seg[0].as_number();
      spec.seg_hi = seg[1].as_number();
      if (spec.seg_hi < spec.seg_lo) std::swap(spec.seg_lo, spec.seg_hi);
    }
  }
  return spec;
}

Input parse_input(const json::Value& doc, const std::string& in_path) {
  Input in;
  in.outline = rect_from_json(doc.at("outline"));
  in.hole = rect_from_json(doc.at("hole").is_object() ? doc.at("hole").at("rect")
                                                      : doc.at("hole"));
  const json::Value& patches = doc.at("patches");
  if (!patches.is_array() || patches.as_array().size() != 2)
    throw std::runtime_error("exactly two patches are required");
  for (int i = 0; i < 2; ++i) {
    const auto& p = patches.as_array()[i];
    in.patches[i] = rect_from_json(p.is_object() ? p.at("rect") : p);
  }
  in.npatches = 2;
  in.thickness = doc.num_or("thickness", 1.0);
  if (!(in.thickness > 0.0)) throw std::runtime_error("thickness must be positive");
  const json::Value& nus = doc.at("poisson");
  if (!nus.is_array() || nus.as_array().size() != 3)
    throw std::runtime_error("poisson must have three values");
  for (int i = 0; i < 3; ++i) {
    in.nu[i] = nus.as_array()[i].as_number();
    if (!(in.nu[i] > -1.0 && in.nu[i] < 0.5))
      throw std::runtime_error("poisson ratio out of range");
  }
  if (doc.has("mesh_target")) in.mesh_target = doc.at("mesh_target").as_number();
  if (doc.has("initial_modulus")) {
    const json::Value& im = doc.at("initial_modulus");
    if (im.is_array() && im.as_array().size() == 3) {
      in.has_initial = true;
      for (int i = 0; i < 3; ++i) in.initial[i] = im.as_array()[i].as_number();
    } else if (im.is_object()) {
      in.has_initial = true;
      in.initial[0] = im.num_or("base", 1000.0);
      in.initial[1] = im.num_or("patch_a", 1000.0);
      in.initial[2] = im.num_or("patch_b", 1000.0);
    }
  }
  if (doc.has("true_modulus")) {
    const auto& t = doc.at("true_modulus");
    in.have_truth = true;
    in.truth[0] = t.num_or("base", t.at("base").as_number());
    in.truth[1] = t.at("patch_a").as_number();
    in.truth[2] = t.at("patch_b").as_number();
  }
  const json::Value& cases = doc.at("cases");
  if (!cases.is_array()) throw std::runtime_error("cases must be an array");
  int cid = 0;
  for (const auto& c : cases.as_array()) {
    Case k;
    k.id = c.str_or("id", "case" + std::to_string(cid));
    k.clamp = edge_spec_from_json(c.at("clamp"));
    k.load = edge_spec_from_json(c.at("load"));
    k.force = c.at("load").num_or("force", c.num_or("force", 0.0));
    if (c.has("direction")) {
      const auto& d = c.at("direction").as_array();
      k.dir[0] = d[0].as_number();
      k.dir[1] = d[1].as_number();
    } else {
      // Default: pull perpendicular to the loaded edge, outwards.
      switch (k.load.edge) {
        case fem::Edge::Right: k.dir[0] = 1.0; k.dir[1] = 0.0; break;
        case fem::Edge::Left: k.dir[0] = -1.0; k.dir[1] = 0.0; break;
        case fem::Edge::Top: k.dir[0] = 0.0; k.dir[1] = 1.0; break;
        case fem::Edge::Bottom: k.dir[0] = 0.0; k.dir[1] = -1.0; break;
      }
    }
    if (c.has("component")) {
      const std::string& cs = c.at("component").as_string();
      k.component = (cs == "ux" || cs == "x" || cs == "0") ? 0 : 1;
    } else if (std::fabs(k.dir[0]) >= std::fabs(k.dir[1])) {
      k.component = 0;
    } else {
      k.component = 1;
    }
    in.cases.push_back(k);
    ++cid;
  }
  if (in.cases.empty()) throw std::runtime_error("no load cases");

  // Readings may number in the hundreds of thousands; stream the array
  // instead of building a DOM for it.
  {
    json::ReadingsStream stream(in_path, "readings");
    std::string obj;
    while (stream.next(obj)) {
      Reading rd;
      std::string v;
      if (!json::field_raw(obj, "case", v))
        throw std::runtime_error("reading has no case");
      int idx = -1;
      for (std::size_t i = 0; i < in.cases.size(); ++i)
        if (in.cases[i].id == v) idx = static_cast<int>(i);
      if (idx < 0) throw std::runtime_error("reading references unknown case: " + v);
      rd.case_index = idx;
      std::string px, py;
      if (json::field_raw(obj, "x", px) && json::field_raw(obj, "y", py)) {
        rd.x = json::raw_to_double(px);
        rd.y = json::raw_to_double(py);
      } else if (json::field_raw(obj, "point", v)) {
        std::size_t comma = v.find(',');
        if (comma == std::string::npos) throw std::runtime_error("bad point array");
        rd.x = json::raw_to_double(v.substr(0, comma));
        rd.y = json::raw_to_double(v.substr(comma + 1));
      } else {
        throw std::runtime_error("reading has no point");
      }
      if (!json::field_raw(obj, "component", v))
        v = in.cases[idx].component == 0 ? "ux" : "uy";
      rd.component = (v == "ux" || v == "x" || v == "0") ? 0 : 1;
      if (rd.component != in.cases[idx].component)
        throw std::runtime_error("reading component disagrees with its case");
      if (!json::field_raw(obj, "value", v))
        throw std::runtime_error("reading has no value");
      rd.value = json::raw_to_double(v);
      if (json::field_raw(obj, "sigma", v)) {
        rd.sigma = json::raw_to_double(v);
      } else if (json::field_raw(obj, "sigma_rel", v)) {
        rd.sigma = std::fabs(rd.value) * json::raw_to_double(v);
      }
      if (!(rd.sigma > 0.0)) throw std::runtime_error("reading sigma must be positive");
      if (!json::field_raw(obj, "use", v)) v = "estimate";
      rd.held_out = (v == "accept" || v == "holdout" || v == "validation");
      if (json::field_raw(obj, "reference", v)) {
        rd.has_reference = true;
        rd.reference = json::raw_to_double(v);
      }
      if (rd.held_out) {
        AcceptReading a;
        a.case_index = rd.case_index;
        a.component = rd.component;
        a.x = static_cast<float>(rd.x);
        a.y = static_cast<float>(rd.y);
        a.reference = static_cast<float>(rd.has_reference ? rd.reference : rd.value);
        in.accept.push_back(a);
      } else {
        in.readings.push_back(rd);
      }
    }
  }
  return in;
}

// ------------------------------------------------------------------------- //
// problem wrapper around the FEM model
// ------------------------------------------------------------------------- //
class CouponProblem : public est::Problem {
 public:
  CouponProblem(const fem::Model& model, const std::vector<Case>& cases,
                const std::vector<Reading>& readings)
      : m_(model), cases_(cases) {
    double tol = 1e-7 * std::max({std::fabs(m_.mesh.outline_x1),
                                  std::fabs(m_.mesh.outline_y1), 1.0});
    ctxs_.resize(cases_.size());
    readings_.resize(cases_.size());
    for (std::size_t c = 0; c < cases_.size(); ++c) {
      Ctx& ctx = ctxs_[c];
      fem::build_clamp(m_.mesh, cases_[c].clamp, tol, ctx.fixed);
      fem::build_load(m_.mesh, cases_[c].load, cases_[c].force, cases_[c].dir[0],
                      cases_[c].dir[1], tol, ctx.F);
      ctx.isfixed.assign(m_.ndofs, 0);
      for (int d : ctx.fixed) ctx.isfixed[d] = 1;
      ctx.map.assign(m_.ndofs, -1);
      for (std::size_t i = 0; i < m_.ndofs; ++i) {
        if (!ctx.isfixed[i]) {
          ctx.map[i] = static_cast<int>(ctx.free.size());
          ctx.free.push_back(i);
        }
      }
      // Order the readings that belong to this case.
      for (std::size_t r = 0; r < readings.size(); ++r) {
        if (static_cast<std::size_t>(readings[r].case_index) == c)
          readings_[c].push_back(static_cast<int>(r));
      }
      // A case may legitimately have no estimation readings (fully held out);
      // it is still solved so its displacement field and reaction are reported.
      cache_.emplace_back();
    }
  }

  // The estimator iterates over the cases that carry estimation readings.
  int case_count() const override {
    int n = 0;
    for (const auto& r : readings_) if (!r.empty()) ++n;
    return n;
  }

  // Estimator index for a physical case, or -1 when it has no readings.
  int estimator_case(int pc) const {
    int k = 0;
    for (std::size_t i = 0; i < readings_.size(); ++i) {
      if (i == static_cast<std::size_t>(pc)) return readings_[i].empty() ? -1 : k;
      if (!readings_[i].empty()) ++k;
    }
    return -1;
  }

  // Map an estimator case index (0..case_count-1) to the physical case.
  int physical_case(int c) const {
    int k = 0;
    for (std::size_t i = 0; i < readings_.size(); ++i)
      if (!readings_[i].empty() && k++ == c) return static_cast<int>(i);
    throw std::runtime_error("estimator case index out of range");
  }

  std::size_t reading_count(int c) const override {
    return readings_[static_cast<std::size_t>(c)].size();
  }

  void evaluate(int c, const double E[est::kNZones],
                std::vector<double>& out) const override {
    const int pc = physical_case(c);
    ensure(pc, E);
    gather_readings(pc, cache_[pc].u, out);
  }

  void sensitivity(int c, const double E[est::kNZones], int zone,
                   std::vector<double>& out) const override {
    const int pc = physical_case(c);
    ensure(pc, E);
    const Ctx& ctx = ctxs_[pc];
    const Cache& cc = cache_[pc];
    linalg::BandMatrix dK = m_.assemble_zone(zone);
    std::vector<double> dKu;
    linalg::band_matvec(dK, cc.u, dKu);
    // dK/d ln E_zone = E_zone * K_zone
    for (double& v : dKu) v *= E[zone];
    std::vector<double> rhs(ctx.free.size());
    for (std::size_t ii = 0; ii < ctx.free.size(); ++ii) rhs[ii] = -dKu[ctx.free[ii]];
    std::vector<double> x;
    linalg::band_solve(cc.R, rhs, x);
    std::vector<double> du(m_.ndofs, 0.0);
    for (std::size_t ii = 0; ii < ctx.free.size(); ++ii) du[ctx.free[ii]] = x[ii];
    gather_readings(pc, du, out);
  }

  // Number of physical load cases (including fully held-out ones).
  int physical_case_count() const { return static_cast<int>(cases_.size()); }

  // Solve all physical cases at the given moduli (used for the final report).
  void solve_all(const double E[est::kNZones]) const {
    for (int c = 0; c < physical_case_count(); ++c) ensure(c, E);
  }

  // Nodal displacement of a case at the last solve.
  const std::vector<double>& displacement(int c) const { return cache_[c].u; }

  // Reaction at the clamped edge of a case: K u - F restricted to fixed dofs.
  void reaction(int c, const double E[est::kNZones], double out[3]) const {
    ensure(c, E);
    const Ctx& ctx = ctxs_[c];
    std::vector<double> Ku;
    linalg::BandMatrix A = m_.assemble(E);
    linalg::band_matvec(A, cache_[c].u, Ku);
    double fx = 0, fy = 0;
    for (int d : ctx.fixed) {
      double v = Ku[d] - ctx.F[d];
      if (d % 2 == 0) fx += v; else fy += v;
    }
    out[0] = fx;
    out[1] = fy;
    out[2] = std::sqrt(fx * fx + fy * fy);
  }

  // Interpolate an arbitrary field for reporting; returns false outside.
  bool interp(const std::vector<double>& u, double x, double y, double v[2]) const {
    return m_.interp(u, x, y, v);
  }

  const fem::Model& model() const { return m_; }
  const std::vector<Case>& cases() const { return cases_; }
  void set_readings_raw(const std::vector<Reading>& r) { readings_raw_ = r; }

 private:
  struct Ctx {
    std::vector<int> fixed;
    std::vector<char> isfixed;
    std::vector<int> free;
    std::vector<int> map;
    std::vector<double> F;
  };
  struct Cache {
    bool valid = false;
    double E[3] = {0, 0, 0};
    linalg::BandMatrix R;
    std::vector<double> u;
  };

  void ensure(int c, const double E[est::kNZones]) const {
    Cache& cc = cache_[static_cast<std::size_t>(c)];
    if (cc.valid && cc.E[0] == E[0] && cc.E[1] == E[1] && cc.E[2] == E[2]) return;
    const Ctx& ctx = ctxs_[static_cast<std::size_t>(c)];
    linalg::BandMatrix A = m_.assemble(E);
    const std::size_t nf = ctx.free.size();
    const std::size_t b = m_.band_width;
    cc.R = linalg::BandMatrix(nf, b);
    for (std::size_t ii = 0; ii < nf; ++ii) {
      std::size_t i = ctx.free[ii];
      const std::size_t k1 = std::min<std::size_t>(b, i);
      for (std::size_t k = 0; k <= k1; ++k) {
        std::size_t j = i - k;
        if (ctx.isfixed[j]) continue;
        cc.R.add(ctx.map[i], ctx.map[i] - ctx.map[j], A.at(i, k));
      }
    }
    linalg::band_cholesky(cc.R);
    std::vector<double> rhs(nf);
    for (std::size_t ii = 0; ii < nf; ++ii) rhs[ii] = ctx.F[ctx.free[ii]];
    std::vector<double> x;
    linalg::band_solve(cc.R, rhs, x);
    cc.u.assign(m_.ndofs, 0.0);
    for (std::size_t ii = 0; ii < nf; ++ii) cc.u[ctx.free[ii]] = x[ii];
    for (int i = 0; i < 3; ++i) cc.E[i] = E[i];
    cc.valid = true;
  }

  void gather_readings(int c, const std::vector<double>& u,
                       std::vector<double>& out) const {
    const auto& idx = readings_[static_cast<std::size_t>(c)];
    out.assign(idx.size(), 0.0);
    double v[2];
    for (std::size_t k = 0; k < idx.size(); ++k) {
      const Reading& rd = readings_raw_[static_cast<std::size_t>(idx[k])];
      if (!m_.interp(u, rd.x, rd.y, v))
        throw std::runtime_error("reading point lies outside the meshed domain");
      out[k] = v[rd.component];
    }
  }

  const fem::Model& m_;
  const std::vector<Case>& cases_;
  std::vector<Ctx> ctxs_;
  std::vector<std::vector<int>> readings_;
  mutable std::vector<Cache> cache_;
  std::vector<Reading> readings_raw_;
};

// ------------------------------------------------------------------------- //
// reporting
// ------------------------------------------------------------------------- //
const char* status_name(est::Status s) {
  switch (s) {
    case est::Status::Determined: return "determined";
    case est::Status::Interval: return "interval";
    case est::Status::Unidentified: return "unidentified";
  }
  return "?";
}

json::Value make_fit_json(const est::FitResult& r) {
  json::Value out(json::Object{});
  json::Value E(json::Array{});
  json::Value lo(json::Array{});
  json::Value hi(json::Array{});
  json::Value st(json::Array{});
  json::Value sig(json::Array{});
  static const char* names[3] = {"base", "patch_a", "patch_b"};
  for (int i = 0; i < 3; ++i) {
    E.push(json::Value(r.E[i]));
    lo.push(json::Value(std::exp(r.log_lo[i])));
    hi.push(json::Value(std::exp(r.log_hi[i])));
    st.push(json::Value(std::string(status_name(r.status[i]))));
    sig.push(json::Value(r.rel_sigma[i]));
  }
  out.set("modulus", E);
  out.set("modulus_interval_lo", lo);
  out.set("modulus_interval_hi", hi);
  out.set("relative_sigma", sig);
  out.set("status", st);
  json::Value order(json::Array{});
  for (int i = 0; i < 3; ++i) order.push(json::Value(std::string(names[i])));
  out.set("names", order);
  out.set("converged", json::Value(r.converged));
  out.set("iterations", json::Value(r.iterations));
  out.set("cost", json::Value(r.cost));
  out.set("active_readings", json::Value(static_cast<double>(r.n_active)));
  out.set("dof", json::Value(r.dof));
  out.set("rms_weighted", json::Value(r.rms_weighted));
  out.set("residual_p_value", json::Value(est::residual_p_value(r)));
  json::Value eig(json::Array{});
  for (int i = 0; i < 3; ++i) eig.push(json::Value(r.fisher_eig[i]));
  out.set("fisher_eigenvalues", eig);
  // Relative uncertainties of each individual parameter (log space).
  return out;
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 3) {
    std::fprintf(stderr,
                 "usage: %s fit <input.json> <output.json> [--verbose]\n"
                 "       %s check <input.json> <result.json>\n",
                 argv[0], argv[0]);
    return 2;
  }
  const std::string mode = argv[1];
  const std::string in_path = argv[2];
  const std::string out_path = argc >= 4 ? argv[3] : "";
  bool verbose = false;
  for (int i = 3; i < argc; ++i)
    if (std::strcmp(argv[i], "--verbose") == 0) verbose = true;

  try {
    // Only the record head (everything before the readings array) is parsed
    // as a DOM; the readings array is streamed separately.  This keeps peak
    // memory independent of the number of verification points.
    std::string head = json::read_head_before_array(in_path, "readings");
    head += "]}";  // close the truncated array and the enclosing object
    // "accept_points" mirrors the held-out readings and may be enormous; it is
    // redundant with the readings array, so blank it before parsing the DOM.
    json::blank_array_in_text(head, "accept_points");
    json::Value doc = json::parse(head);
    Input in = parse_input(doc, in_path);
    doc = json::Value();

    fem::Mesh mesh =
        fem::build_mesh(in.outline, in.hole, in.patches, in.npatches,
                        in.mesh_target, in.thickness);
    if (mode == "eval") {
      // Diagnostic: evaluate the forward model at the recorded true moduli
      // and print model minus measured for every "estimate" reading.
      if (!in.have_truth) throw std::runtime_error("eval needs true_modulus");
      fem::Model em;
      em.init(mesh, in.nu, in.thickness);
      CouponProblem pe(em, in.cases, in.readings);
      pe.set_readings_raw(in.readings);
      pe.solve_all(in.truth);
      double worst = 0.0;
      for (const Reading& r : in.readings) {
        if (r.held_out) continue;
        double v[2];
        pe.interp(pe.displacement(r.case_index), r.x, r.y, v);
        worst = std::max(worst, std::fabs(v[r.component] - r.value));
      }
      std::printf("eval: worst |model - reading| at true E = %.6e\n", worst);
      return 0;
    }
    fem::Model model;
    model.init(mesh, in.nu, in.thickness);

    CouponProblem prob(model, in.cases, in.readings);
    prob.set_readings_raw(in.readings);

    // Build observations from the "estimate" readings.  Each reading's slot
    // within its own case is its rank among that case's readings.
    std::vector<int> slot_of(in.readings.size(), -1);
    std::vector<int> next_slot(in.cases.size(), 0);
    for (std::size_t i = 0; i < in.readings.size(); ++i)
      slot_of[i] = next_slot[in.readings[i].case_index]++;
    std::vector<est::Observation> obs;
    for (std::size_t i = 0; i < in.readings.size(); ++i) {
      const Reading& rd = in.readings[i];
      est::Observation o;
      o.case_id = prob.estimator_case(rd.case_index);
      o.reading_id = slot_of[i];
      o.value = rd.value;
      o.sigma = rd.sigma;
      o.active = !rd.held_out;
      obs.push_back(o);
    }

    // Initial guess.  The record may carry starting values; otherwise start
    // all three zones at the same modulus and let the iteration separate them.
    double E0[3];
    if (in.has_initial) {
      for (int i = 0; i < 3; ++i) E0[i] = in.initial[i];
    } else {
      E0[0] = E0[1] = E0[2] = 1000.0;
    }
    est::FitOptions opt;
    opt.verbose = verbose;
    est::FitResult fit = est::fit(prob, obs, E0, opt);
    est::analyze(fit);

    // Per-direction identifiability: refit using only the readings of each
    // pulling direction.  This is what documents "one direction cannot
    // separate the two patches, the other can".
    struct DirectionReport {
      std::string label;
      std::vector<int> cases;
      est::FitResult result;
      bool ok = false;
    };
    std::vector<DirectionReport> directions;
    {
      // Group cases by the primary axis of their applied load.
      std::map<std::string, std::vector<int>> groups;
      std::vector<std::string> order;
      for (int c = 0; c < prob.physical_case_count(); ++c) {
        const Case& k = in.cases[c];
        std::string key = std::fabs(k.dir[0]) >= std::fabs(k.dir[1]) ? "x" : "y";
        if (!groups.count(key)) order.push_back(key);
        groups[key].push_back(c);
      }
      for (const std::string& key : order) {
        DirectionReport dr;
        dr.label = key;
        dr.cases = groups[key];
        std::vector<est::Observation> sub;
        for (const est::Observation& o : obs) {
          bool keep = false;
          for (int c : dr.cases)
            keep = keep || (o.case_id == prob.estimator_case(c));
          if (keep) sub.push_back(o);
        }
        bool active = false;
        for (const est::Observation& o : sub) active = active || o.active;
        if (active) {
          try {
            // Start the per-direction refit at the joint solution: it is
            // already close, and this only documents what the direction alone
            // can resolve.
            dr.result = est::fit(prob, sub, fit.E, opt);
            est::analyze(dr.result);
            dr.ok = true;
          } catch (const std::exception&) {
            dr.ok = false;
          }
        }
        directions.push_back(dr);
      }
    }

    // Final solve at the fitted moduli.
    prob.solve_all(fit.E);

    json::Value out(json::Object{});
    out.set("schema", json::Value(std::string("specimen-fit-result/1")));
    out.set("input", json::Value(std::string(in_path)));
    out.set("mesh", json::Value(json::Object{}));
    {
      json::Value m(json::Object{});
      m.set("nodes", json::Value(static_cast<double>(model.nnodes)));
      m.set("elements", json::Value(static_cast<double>(mesh.elems.size())));
      m.set("band_width", json::Value(static_cast<double>(model.band_width)));
      m.set("target", json::Value(in.mesh_target));
      out.set("mesh", m);
    }
    out.set("fit", make_fit_json(fit));

    // Per-case results.  Estimate readings are embedded for auditability.
    // Held-out ("accept") readings are not duplicated into the result: their
    // model error is summarised here, and the checker recomputes each point
    // from the record itself, so a hundred thousand verification coordinates
    // never have to sit in memory at once.
    struct CaseSummary {
      double peak = 0.0;
      std::size_t n_accept = 0;
      double accept_ss = 0.0;      // sum of squared model-minus-reference
      double accept_max = 0.0;
      double accept_peak = 0.0;    // peak |reference| over accept points
    };
    std::vector<CaseSummary> summaries(prob.physical_case_count());
    // Peak of the model displacement over the estimate readings.
    for (int c = 0; c < prob.physical_case_count(); ++c) {
      for (const Reading& r : in.readings) {
        if (r.case_index != c) continue;
        double v[2];
        if (!prob.interp(prob.displacement(c), r.x, r.y, v))
          throw std::runtime_error("reading point outside mesh during report");
        summaries[c].peak = std::max(summaries[c].peak, std::fabs(v[r.component]));
      }
    }
    // Score the held-out points against the fitted solution.
    for (const AcceptReading& a : in.accept) {
      double v[2];
      if (!prob.interp(prob.displacement(a.case_index), a.x, a.y, v))
        throw std::runtime_error("accept point outside mesh during report");
      CaseSummary& s = summaries[a.case_index];
      double e = v[a.component] - a.reference;
      s.accept_ss += e * e;
      s.accept_max = std::max(s.accept_max, std::fabs(e));
      s.accept_peak = std::max(s.accept_peak, std::fabs(static_cast<double>(a.reference)));
      ++s.n_accept;
    }

    json::Value cases(json::Array{});
    for (int c = 0; c < prob.physical_case_count(); ++c) {
      json::Value cj(json::Object{});
      cj.set("id", json::Value(in.cases[c].id));
      double R[3];
      prob.reaction(c, fit.E, R);
      json::Value rj(json::Array{});
      rj.push(json::Value(R[0]));
      rj.push(json::Value(R[1]));
      cj.set("reaction", rj);
      cj.set("reaction_magnitude", json::Value(R[2]));
      cj.set("applied_force", json::Value(in.cases[c].force));
      double applied[2] = {in.cases[c].force * in.cases[c].dir[0],
                           in.cases[c].force * in.cases[c].dir[1]};
      const double dnorm = std::hypot(in.cases[c].dir[0], in.cases[c].dir[1]);
      applied[0] /= dnorm;
      applied[1] /= dnorm;
      double imbalance[2] = {R[0] + applied[0], R[1] + applied[1]};
      json::Value ij(json::Array{});
      ij.push(json::Value(imbalance[0]));
      ij.push(json::Value(imbalance[1]));
      cj.set("residual_force", ij);
      cj.set("displacement_peak", json::Value(summaries[c].peak));
      // Estimate readings: model, measurement, residual (small by definition).
      json::Value disps(json::Array{});
      for (const Reading& r : in.readings) {
        if (r.case_index != c) continue;
        double v[2];
        prob.interp(prob.displacement(c), r.x, r.y, v);
        json::Value dj(json::Object{});
        dj.set("point", json::Value(json::Array{json::Value(r.x), json::Value(r.y)}));
        dj.set("component", json::Value(std::string(r.component == 0 ? "ux" : "uy")));
        dj.set("model", json::Value(v[r.component]));
        dj.set("value", json::Value(r.value));
        dj.set("sigma", json::Value(r.sigma));
        dj.set("residual", json::Value(v[r.component] - r.value));
        disps.push(dj);
      }
      cj.set("estimate_readings", disps);
      if (summaries[c].n_accept) {
        const CaseSummary& s = summaries[c];
        cj.set("accept_points", json::Value(static_cast<double>(s.n_accept)));
        cj.set("accept_rms", json::Value(std::sqrt(s.accept_ss / s.n_accept)));
        cj.set("accept_max_abs", json::Value(s.accept_max));
        cj.set("accept_peak", json::Value(s.accept_peak));
        double denom = std::max(s.peak, s.accept_peak);
        cj.set("accept_rms_over_peak",
               json::Value(denom > 0 ? std::sqrt(s.accept_ss / s.n_accept) / denom : 0.0));
      }
      cases.push(cj);
    }
    out.set("cases", cases);

    // Report what each single pulling direction can resolve on its own.
    {
      json::Value djarr(json::Array{});
      for (const DirectionReport& dr : directions) {
        json::Value dj(json::Object{});
        dj.set("direction", json::Value(dr.label));
        json::Value ids(json::Array{});
        for (int c : dr.cases) ids.push(json::Value(in.cases[c].id));
        dj.set("cases", ids);
        json::Value rj(json::Object{});
        if (dr.ok) {
          rj = make_fit_json(dr.result);
          rj.set("ok", json::Value(true));
        } else {
          rj.set("ok", json::Value(false));
        }
        dj.set("fit", rj);
        // Convenience summary: worst marginal relative uncertainty per zone.
        if (dr.ok) {
          double worst = 0.0;
          for (int i = 0; i < 3; ++i) {
            double v = dr.result.rel_sigma[i];
            if (std::isfinite(v)) worst = std::max(worst, v);
            else worst = std::numeric_limits<double>::infinity();
          }
          dj.set("worst_relative_sigma", json::Value(worst));
        }
        djarr.push(dj);
      }
      out.set("per_direction", djarr);
    }

    if (in.have_truth) {
      json::Value t(json::Object{});
      json::Value ta(json::Array{});
      json::Value te(json::Array{});
      for (int i = 0; i < 3; ++i) {
        ta.push(json::Value(in.truth[i]));
        te.push(json::Value(fit.E[i] / in.truth[i] - 1.0));
      }
      t.set("modulus", ta);
      t.set("relative_error", te);
      out.set("true_modulus", t);
    }

    if (mode == "check") {
      // Acceptance summary over every reporting case.
      double worst_rms = 0.0;
      double worst_imbalance = 0.0;
      std::size_t total_accept = 0, total_estimate = 0;
      for (const auto& c : out.at("cases").as_array()) {
        if (c.has("accept_points"))
          total_accept += static_cast<std::size_t>(c.at("accept_points").as_number());
        total_estimate += c.at("estimate_readings").as_array().size();
      }
      for (const auto& c : out.at("cases").as_array()) {
        if (c.has("accept_rms_over_peak"))
          worst_rms = std::max(worst_rms, c.at("accept_rms_over_peak").as_number());
        double f = c.at("applied_force").as_number();
        double r = std::hypot(c.at("residual_force").as_array()[0].as_number(),
                              c.at("residual_force").as_array()[1].as_number());
        if (f > 0) worst_imbalance = std::max(worst_imbalance, r / std::fabs(f));
      }
      out.set("check", json::Value(json::Object{}));
      json::Value ck(json::Object{});
      ck.set("accept_rms_over_peak", json::Value(worst_rms));
      ck.set("reaction_imbalance_over_force", json::Value(worst_imbalance));
      double max_rel = 0.0;
      if (in.have_truth)
        for (int i = 0; i < 3; ++i)
          max_rel = std::max(max_rel, std::fabs(fit.E[i] / in.truth[i] - 1.0));
      ck.set("max_relative_modulus_error", json::Value(max_rel));
      // Requirement: each stiffness recovered to within 2% on the noiseless set.
      bool modulus_ok = !in.have_truth || max_rel <= 0.02;
      ck.set("modulus_within_two_percent", json::Value(modulus_ok));
      ck.set("estimate_readings", json::Value(static_cast<double>(total_estimate)));
      ck.set("accept_readings", json::Value(static_cast<double>(total_accept)));
      json::Value pass(json::Array{});
      pass.push(json::Value(worst_rms <= 0.02));
      pass.push(json::Value(worst_imbalance <= 1e-3));
      if (in.have_truth) pass.push(json::Value(modulus_ok));
      ck.set("pass", pass);
      // Documentation of the degeneracy: on at least one pulling direction the
      // patches stay poorly separated, while the other resolves them.
      json::Value dirsum(json::Array{});
      for (const DirectionReport& dr : directions) {
        if (!dr.ok) continue;
        json::Value dj(json::Object{});
        dj.set("direction", json::Value(dr.label));
        json::Value sig(json::Array{});
        for (int i = 0; i < 3; ++i) sig.push(json::Value(dr.result.rel_sigma[i]));
        dj.set("relative_sigma", sig);
        dirsum.push(dj);
      }
      ck.set("per_direction_uncertainty", dirsum);
      out.set("check", ck);
      json::write_file(out_path, out.dump(1) + "\n");
      std::printf("check: accept rms/peak %.4f, reaction imbalance/force %.2e, "
                  "max modulus error %.3f%%\n", worst_rms, worst_imbalance,
                  max_rel * 100);
      bool all = worst_rms <= 0.02 && worst_imbalance <= 1e-3 && modulus_ok;
      return all ? 0 : 1;
    }

    json::write_file(out_path, out.dump(1) + "\n");
    std::printf("fit: E = %.6g %.6g %.6g  (status: %s %s %s)\n", fit.E[0],
                fit.E[1], fit.E[2], status_name(fit.status[0]),
                status_name(fit.status[1]), status_name(fit.status[2]));
    return 0;
  } catch (const std::exception& e) {
    std::fprintf(stderr, "error: %s\n", e.what());
    return 2;
  }
}

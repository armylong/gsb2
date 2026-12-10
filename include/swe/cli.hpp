#pragma once
// Shared command-line options, metric helpers and JSON reporting for the
// scenario drivers (1D/2D) and the unit test binary.
#include "common.hpp"
#include "solver1d.hpp"
#include "solver2d.hpp"
#include "analytic.hpp"
#include "io.hpp"

#include <cmath>
#include <cstdio>
#include <map>
#include <sstream>
#include <string>
#include <vector>

namespace swe {

struct Options {
  std::string cmd;
  int nx = 0;   // 0 -> scenario default
  int ny = 0;
  double T = -1.0;          // scenario-specific default when < 0
  double cfl = 0.45;
  std::string limiter = "vanleer";
  std::string riemann = "hll";
  std::string out;          // output directory (may be empty)
  std::string caseName = "all";
  bool quick = false;
};

// Minimal argv parser:  swe <command> [--nx 400] [--T 2] [--out dir] ...
inline Options parseArgs(int argc, char** argv) {
  Options o;
  if (argc > 1) o.cmd = argv[1];
  for (int i = 2; i < argc; ++i) {
    std::string a = argv[i];
    auto valueOrNext = [&]() -> std::string {
      const auto eq = a.find('=');
      if (eq != std::string::npos) return a.substr(eq + 1);
      if (i + 1 < argc) return std::string(argv[++i]);
      return "";
    };
    if (a.rfind("--nx", 0) == 0) o.nx = std::stoi(valueOrNext());
    else if (a.rfind("--ny", 0) == 0) o.ny = std::stoi(valueOrNext());
    else if (a.rfind("--T", 0) == 0) o.T = std::stod(valueOrNext());
    else if (a.rfind("--cfl", 0) == 0) o.cfl = std::stod(valueOrNext());
    else if (a.rfind("--limiter", 0) == 0) o.limiter = valueOrNext();
    else if (a.rfind("--riemann", 0) == 0) o.riemann = valueOrNext();
    else if (a.rfind("--out", 0) == 0) o.out = valueOrNext();
    else if (a.rfind("--case", 0) == 0) o.caseName = valueOrNext();
    else if (a == "--quick") o.quick = true;
  }
  return o;
}

// Resolution helper: explicit CLI value wins, otherwise the scenario default;
// --quick caps everything to a small smoke resolution.
inline int resN(int requested, int def, bool quick) {
  if (quick) return requested > 0 ? std::min(requested, 48) : 40;
  return requested > 0 ? requested : def;
}

// Tiny JSON object builder for the single machine-readable result line.
struct Json {
  std::ostringstream ss;
  bool first = true;
  void key(const std::string& k) {
    if (!first) ss << ',';
    first = false;
    ss << '"' << k << "\":";
  }
  void num(const std::string& k, double v, int prec = 6) {
    key(k);
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%.*g", prec, v);
    ss << buf;
  }
  void boolean(const std::string& k, bool v) { key(k); ss << (v ? "true" : "false"); }
  void str(const std::string& k, const std::string& v) {
    key(k); ss << '"' << v << '"';
  }
  std::string str() const { return ss.str(); }
};

inline void emitResult(const std::string& scenario, const Json& j) {
  std::printf("JSON_RESULT {\"scenario\":\"%s\",%s}\n", scenario.c_str(),
               j.str().c_str());
  std::fflush(stdout);
}

// Relative L1 and L2 errors of h (and optionally q) against an exact sampler.
struct ProfileError { double l1hRel = 0, l2hRel = 0, l1qRel = 0; };

template <class Exact1D>
inline ProfileError profileError1D(const Solver1D& s, double T,
                                    const Exact1D& exact) {
  double e1h = 0, n1h = 0, e2h = 0, n2h = 0, e1q = 0, n1q = 0;
  const auto& x = s.x();
  for (int i = 0; i < s.config().N; ++i) {
    double he = 0, ue = 0;
    exact.state(x[i], T, he, ue);
    const double qe = he * ue;
    const double eh = s.h()[i] - he;
    const double eq = s.q()[i] - qe;
    e1h += std::abs(eh); n1h += std::abs(he);
    e2h += eh * eh; n2h += he * he;
    e1q += std::abs(eq); n1q += std::abs(qe);
  }
  ProfileError pe;
  pe.l1hRel = e1h / std::max(n1h, 1e-30);
  pe.l2hRel = std::sqrt(e2h / std::max(n2h, 1e-30));
  pe.l1qRel = e1q / std::max(n1q, 1e-30);
  return pe;
}

// Track the x-position of a fixed depth threshold by linear interpolation
// between cell centres (sub-cell accuracy). Returns -1 if not found.
inline double crossingX1D(const Solver1D& s, double hTol) {
  const auto& x = s.x();
  const auto& h = s.h();
  int last = -1;
  for (int i = 0; i < s.config().N; ++i) if (h[i] > hTol) last = i;
  if (last < 0 || last + 1 >= s.config().N) return -1.0;
  // Descending crossing between `last` (h>tol) and last+1 (h<=tol).
  const double h0 = h[last], h1 = h[last + 1];
  if (std::abs(h1 - h0) < 1e-30) return x[last];
  const double frac = (hTol - h0) / (h1 - h0); // in [0,1]
  return x[last] + frac * (x[last + 1] - x[last]);
}

// Linear least-squares slope of y vs t (used for front-speed tracking).
inline double fitSlope(const std::vector<double>& t,
                       const std::vector<double>& y) {
  const size_t n = t.size();
  if (n < 2) return 0.0;
  double st = 0, sy = 0, stt = 0, sty = 0;
  for (size_t i = 0; i < n; ++i) { st += t[i]; sy += y[i]; stt += t[i] * t[i]; sty += t[i] * y[i]; }
  const double den = double(n) * stt - st * st;
  if (std::abs(den) < 1e-30) return 0.0;
  return (double(n) * sty - st * sy) / den;
}

inline void ensureOutDir(const Options& o) {
  if (!o.out.empty()) {
    std::string cmd = "mkdir -p '" + o.out + "'";
    std::system(cmd.c_str());
  }
}

} // namespace swe

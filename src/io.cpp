#include "swe2d/simulation.hpp"

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <sstream>

namespace swe2d {
namespace {

std::string strip(const std::string& s) {
  std::size_t b = 0, e = s.size();
  while (b < e && std::isspace(static_cast<unsigned char>(s[b]))) ++b;
  while (e > b && std::isspace(static_cast<unsigned char>(s[e - 1]))) --e;
  return s.substr(b, e - b);
}

std::string lower(std::string s) {
  for (char& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  return s;
}

double parse_double(const std::string& text, const std::string& where) {
  errno = 0;
  char* end = nullptr;
  const double v = std::strtod(text.c_str(), &end);
  if (end == text.c_str() || errno == ERANGE) {
    throw SweError(where + ": '" + text + "' is not a number");
  }
  // Allow a trailing unit suffix such as "1.5m" or "3s".
  while (*end != '\0') {
    const char c = static_cast<char>(std::tolower(static_cast<unsigned char>(*end)));
    if (c != 'm' && c != 's' && c != ' ' && c != 'd' && c != 'e' && c != 'g') {
      throw SweError(where + ": '" + text + "' is not a number");
    }
    ++end;
  }
  if (!std::isfinite(v)) {
    throw SweError(where + ": '" + text + "' is not finite");
  }
  return v;
}

int parse_int(const std::string& text, const std::string& where) {
  errno = 0;
  char* end = nullptr;
  const long v = std::strtol(text.c_str(), &end, 10);
  if (end == text.c_str() || *end != '\0' || errno == ERANGE) {
    throw SweError(where + ": '" + text + "' is not an integer");
  }
  return static_cast<int>(v);
}

std::vector<std::string> split(const std::string& s, char sep) {
  std::vector<std::string> out;
  std::string cur;
  std::istringstream in(s);
  while (std::getline(in, cur, sep)) out.push_back(strip(cur));
  if (!s.empty() && s.back() == sep) out.push_back("");
  return out;
}

// Parse a comma-separated list without materialising one std::string per
// element: a million-cell case has a million values and per-element strings
// would cost more memory than the whole solver.  `reserve_hint` presizes the
// output when the caller knows the expected count.
std::vector<double> parse_list(const std::string& text, const std::string& where,
                               std::size_t reserve_hint = 0) {
  std::vector<double> out;
  out.reserve(reserve_hint);
  const char* p = text.c_str();
  while (*p) {
    while (*p == ' ' || *p == '\t' || *p == ',') ++p;
    if (!*p) break;
    char* end = nullptr;
    errno = 0;
    const double v = std::strtod(p, &end);
    if (end == p || errno == ERANGE) {
      throw SweError(where + ": '" + std::string(p, std::min<std::size_t>(
                                           std::strlen(p), 32)) +
                     "...' is not a number");
    }
    while (*end == ' ' || *end == '\t') ++end;
    if (*end != ',' && *end != '\0') {
      throw SweError(where + ": unexpected text after a value");
    }
    out.push_back(v);
    p = end;
  }
  return out;
}

std::vector<std::uint8_t> parse_mask_list(const std::string& text,
                                          const std::string& where,
                                          std::size_t reserve_hint = 0) {
  std::vector<std::uint8_t> out;
  out.reserve(reserve_hint);
  const char* p = text.c_str();
  while (*p) {
    while (*p == ' ' || *p == '\t' || *p == ',') ++p;
    if (!*p) break;
    char* end = nullptr;
    const long v = std::strtol(p, &end, 10);
    if (end == p || (*end != ',' && *end != '\0' && *end != ' ' && *end != '\t')) {
      throw SweError(where + ": solid flag must be 0, 1 or 2");
    }
    if (v != 0 && v != 1 && v != 2) {
      throw SweError(where + ": solid flag must be 0, 1 or 2");
    }
    out.push_back(static_cast<std::uint8_t>(v));
    p = end;
  }
  return out;
}

std::vector<double> read_doubles(const std::string& path, std::size_t n,
                                 const std::string& what) {
  std::ifstream in(path, std::ios::binary);
  if (!in) {
    throw SweError("cannot open " + what + " file '" + path + "'");
  }
  std::vector<double> v(n);
  in.read(reinterpret_cast<char*>(v.data()),
          static_cast<std::streamsize>(n * sizeof(double)));
  if (!in || static_cast<std::size_t>(in.gcount()) != n * sizeof(double)) {
    throw SweError(what + " file '" + path + "' holds " +
                   std::to_string(in.gcount() / sizeof(double)) +
                   " values, expected " + std::to_string(n));
  }
  // Reject trailing data: usually a wrong grid size.
  char extra;
  if (in.read(&extra, 1)) {
    throw SweError(what + " file '" + path + "' has more than " +
                   std::to_string(n) + " values");
  }
  return v;
}

std::vector<std::uint8_t> read_mask(const std::string& path, std::size_t n,
                                    const std::string& what) {
  std::ifstream in(path, std::ios::binary);
  if (!in) throw SweError("cannot open " + what + " file '" + path + "'");
  std::vector<std::uint8_t> v(n);
  in.read(reinterpret_cast<char*>(v.data()), static_cast<std::streamsize>(n));
  if (!in || static_cast<std::size_t>(in.gcount()) != n) {
    throw SweError(what + " file '" + path + "' holds " +
                   std::to_string(in.gcount()) + " bytes, expected " +
                   std::to_string(n));
  }
  return v;
}

Hydrograph parse_hydrograph(const std::string& text, bool per_unit_width,
                            const std::string& where) {
  Hydrograph h;
  h.per_unit_width = per_unit_width;
  for (const std::string& knot : split(text, ',')) {
    if (knot.empty()) continue;
    const auto pair = split(knot, ':');
    if (pair.size() != 2) {
      throw SweError(where + ": hydrograph knot '" + knot +
                     "' must be t:q");
    }
    h.times.push_back(parse_double(pair[0], where));
    h.discharge.push_back(parse_double(pair[1], where));
  }
  if (!h.times.empty()) {
    try {
      h.validate(where);
    } catch (const SweError& e) {
      throw SweError(where + ": " + e.what());
    }
  }
  return h;
}

}  // namespace

// ---------------------------------------------------------------------------
// Case files
// ---------------------------------------------------------------------------

Config load_case(const std::string& path) {
  std::ifstream in(path);
  if (!in) throw SweError("cannot open case file '" + path + "'");

  Config cfg;
  std::string line;
  int lineno = 0;
  // Expected cell count, used to presize value vectors as soon as it is known.
  std::size_t reserve = 0;

  std::vector<double> bed_values, depth_values, u_values, v_values;
  std::vector<std::uint8_t> solid_values;
  std::string bed_file, depth_file, u_file, v_file, solid_file;

  struct Gate {
    std::string kind;      // raw kind text
    std::string level;
    std::string gate;
    std::string q;
    std::string hydro;
    bool per_width = false;
  };
  Gate gates[4];  // left, right, bottom, top

  while (std::getline(in, line)) {
    ++lineno;
    const std::size_t hash = line.find('#');
    if (hash != std::string::npos) line = line.substr(0, hash);
    line = strip(line);
    if (line.empty()) continue;
    const std::size_t eq = line.find('=');
    if (eq == std::string::npos) {
      throw SweError("case file line " + std::to_string(lineno) +
                     ": expected key = value, got '" + line + "'");
    }
    const std::string key = lower(strip(line.substr(0, eq)));
    const std::string value = strip(line.substr(eq + 1));
    const std::string where =
        "case file line " + std::to_string(lineno) + " (" + key + ")";

    if (key == "nx") {
      cfg.nx = parse_int(value, where);
      if (cfg.nx > 0 && cfg.ny > 0) {
        reserve = static_cast<std::size_t>(cfg.nx) * cfg.ny;
      }
    }
    else if (key == "ny") {
      cfg.ny = parse_int(value, where);
      if (cfg.nx > 0 && cfg.ny > 0) {
        reserve = static_cast<std::size_t>(cfg.nx) * cfg.ny;
      }
    }
    else if (key == "dx") cfg.dx = parse_double(value, where);
    else if (key == "dy") cfg.dy = parse_double(value, where);
    else if (key == "gravity" || key == "g") cfg.gravity = parse_double(value, where);
    else if (key == "cfl") cfg.cfl = parse_double(value, where);
    else if (key == "dry_tolerance") cfg.dry_tolerance = parse_double(value, where);
    else if (key == "max_dt") cfg.max_dt = parse_double(value, where);
    else if (key == "end_time") cfg.end_time = parse_double(value, where);
    else if (key == "angle_deg") {
      cfg.angle = parse_double(value, where) * 3.14159265358979323846 / 180.0;
    } else if (key == "angle_rad") {
      cfg.angle = parse_double(value, where);
    } else if (key == "origin_x") cfg.origin_x = parse_double(value, where);
    else if (key == "origin_y") cfg.origin_y = parse_double(value, where);
    else if (key == "bed_values") bed_values = parse_list(value, where, reserve);
    else if (key == "depth_values") depth_values = parse_list(value, where, reserve);
    else if (key == "u_values") u_values = parse_list(value, where, reserve);
    else if (key == "v_values") v_values = parse_list(value, where, reserve);
    else if (key == "solid_values") {
      solid_values = parse_mask_list(value, where, reserve);
    }
    else if (key == "bed_file" || key == "bed") bed_file = value;
    else if (key == "depth_file") depth_file = value;
    else if (key == "u_file") u_file = value;
    else if (key == "v_file") v_file = value;
    else if (key == "solid_file") solid_file = value;
    else {
      // Boundary keys: <side>_kind, <side>_level, <side>_gate, <side>_q,
      // <side>_q_per_width, <side>_hydro.
      bool matched = false;
      for (int s = 0; s < 4; ++s) {
        static const char* names[4] = {"left", "right", "bottom", "top"};
        const std::string prefix = std::string(names[s]) + "_";
        if (key.rfind(prefix, 0) != 0) continue;
        const std::string sub = key.substr(prefix.size());
        Gate& g = gates[s];
        if (sub == "kind") g.kind = lower(value);
        else if (sub == "level") g.level = value;
        else if (sub == "gate") g.gate = value;
        else if (sub == "q") g.q = value;
        else if (sub == "q_per_width") {
          g.q = value;
          g.per_width = true;
        } else if (sub == "hydro") g.hydro = value;
        else {
          throw SweError(where + ": unknown boundary key '" + key + "'");
        }
        matched = true;
        break;
      }
      if (!matched) {
        throw SweError("case file line " + std::to_string(lineno) +
                       ": unknown key '" + key + "'");
      }
    }
  }

  // Grid size must be known before resolving vector data.
  if (cfg.nx <= 0 || cfg.ny <= 0) {
    throw SweError("case file '" + path +
                   "' must set positive nx and ny");
  }
  const std::size_t n = static_cast<std::size_t>(cfg.nx) * cfg.ny;

  auto resolve = [&](std::vector<double>& inline_values,
                     const std::string& file, const char* name,
                     bool required) {
    if (!inline_values.empty() && !file.empty()) {
      throw SweError(std::string(name) + ": give either values or a file");
    }
    if (!file.empty()) {
      inline_values = read_doubles(file, n, name);
    }
    if (inline_values.empty()) {
      if (required) throw SweError(std::string(name) + " is missing");
      return;
    }
    if (inline_values.size() != n) {
      throw SweError(std::string(name) + " has " +
                     std::to_string(inline_values.size()) + " values, "
                     "expected " + std::to_string(n));
    }
  };
  resolve(bed_values, bed_file, "bed", true);
  resolve(depth_values, depth_file, "depth", false);
  resolve(u_values, u_file, "u", false);
  resolve(v_values, v_file, "v", false);
  if (!solid_values.empty() && !solid_file.empty()) {
    throw SweError("solid: give either values or a file");
  }
  if (!solid_file.empty()) solid_values = read_mask(solid_file, n, "solid");
  if (!solid_values.empty() && solid_values.size() != n) {
    throw SweError("solid has " + std::to_string(solid_values.size()) +
                   " values, expected " + std::to_string(n));
  }
  cfg.bed = std::move(bed_values);
  cfg.depth = std::move(depth_values);
  cfg.u = std::move(u_values);
  cfg.v = std::move(v_values);
  cfg.solid = std::move(solid_values);

  auto build_bc = [&](const Gate& g, const char* side_name,
                      BoundaryCondition& bc) {
    if (g.kind.empty()) {
      bc = BoundaryCondition::wall();
      return;
    }
    const std::string where = std::string(side_name) + " boundary";
    if (g.kind == "wall") {
      bc = BoundaryCondition::wall();
    } else if (g.kind == "open") {
      bc = BoundaryCondition::open();
    } else if (g.kind == "level") {
      if (strip(g.level).empty()) {
        throw SweError(where + " (level): missing " + side_name + "_level");
      }
      bc = BoundaryCondition::at_level(parse_double(g.level, where));
    } else if (g.kind == "inflow") {
      const auto seg = split(g.gate, ' ');
      if (seg.size() != 2) {
        throw SweError(where + " (inflow): " + side_name +
                       "_gate must be 'begin end' in metres");
      }
      Hydrograph hydro;
      if (!strip(g.hydro).empty()) {
        hydro = parse_hydrograph(g.hydro, g.per_width, where);
      } else if (!strip(g.q).empty()) {
        hydro.times = {0.0};
        hydro.discharge = {parse_double(g.q, where)};
        hydro.per_unit_width = g.per_width;
      } else {
        throw SweError(where + " (inflow): give " + side_name + "_q, " +
                       side_name + "_q_per_width or " + side_name +
                       "_hydro");
      }
      bc = BoundaryCondition::inflow(parse_double(seg[0], where),
                                     parse_double(seg[1], where), hydro);
    } else {
      throw SweError(where + ": unknown kind '" + g.kind +
                     "' (wall, open, level, inflow)");
    }
  };
  build_bc(gates[0], "left", cfg.left);
  build_bc(gates[1], "right", cfg.right);
  build_bc(gates[2], "bottom", cfg.bottom);
  build_bc(gates[3], "top", cfg.top);

  return cfg;
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

void write_snapshot_csv(const Simulation& sim, const std::string& path) {
  std::ofstream out(path);
  if (!out) throw SweError("cannot write snapshot '" + path + "'");
  out << "i,j,x,y,bed,depth,eta,u,v,state\n";
  out.setf(std::ios::fmtflags(0), std::ios::floatfield);
  out.precision(12);
  for (int j = 0; j < sim.ny(); ++j) {
    for (int i = 0; i < sim.nx(); ++i) {
      const std::size_t k = sim.index(i, j);
      double x = 0.0, y = 0.0;
      sim.cell_centre(i, j, x, y);
      const double h = sim.depth()[k];
      const int state = sim.is_solid(k) ? 2 : (sim.wet(k) ? 1 : 0);
      const double u = state == 1 ? sim.momentum_x()[k] / h : 0.0;
      const double v = state == 1 ? sim.momentum_y()[k] / h : 0.0;
      out << i << ',' << j << ',' << x << ',' << y << ','
          << sim.bed()[k] << ',' << h << ',' << sim.eta(k) << ',' << u << ','
          << v << ',' << state << '\n';
    }
  }
  if (!out) throw SweError("failed while writing snapshot '" + path + "'");
}

void write_snapshot_binary(const Simulation& sim, const std::string& path) {
  std::ofstream out(path, std::ios::binary);
  if (!out) throw SweError("cannot write snapshot '" + path + "'");
  const std::int32_t nx = sim.nx(), ny = sim.ny();
  const double dx = sim.dx(), dy = sim.dy(), t = sim.time();
  out.write(reinterpret_cast<const char*>(&nx), sizeof(nx));
  out.write(reinterpret_cast<const char*>(&ny), sizeof(ny));
  out.write(reinterpret_cast<const char*>(&dx), sizeof(dx));
  out.write(reinterpret_cast<const char*>(&dy), sizeof(dy));
  out.write(reinterpret_cast<const char*>(&t), sizeof(t));
  const std::size_t n = sim.depth().size();
  std::vector<double> eta(n), u(n), v(n);
  std::vector<std::uint8_t> state(n);
  for (std::size_t k = 0; k < n; ++k) {
    eta[k] = sim.eta(k);
    if (sim.wet(k)) {
      u[k] = sim.momentum_x()[k] / sim.depth()[k];
      v[k] = sim.momentum_y()[k] / sim.depth()[k];
    }
    state[k] = sim.is_solid(k) ? 2 : (sim.wet(k) ? 1 : 0);
  }
  out.write(reinterpret_cast<const char*>(sim.bed().data()),
            static_cast<std::streamsize>(n * sizeof(double)));
  out.write(reinterpret_cast<const char*>(sim.depth().data()),
            static_cast<std::streamsize>(n * sizeof(double)));
  out.write(reinterpret_cast<const char*>(eta.data()),
            static_cast<std::streamsize>(n * sizeof(double)));
  out.write(reinterpret_cast<const char*>(u.data()),
            static_cast<std::streamsize>(n * sizeof(double)));
  out.write(reinterpret_cast<const char*>(v.data()),
            static_cast<std::streamsize>(n * sizeof(double)));
  out.write(reinterpret_cast<const char*>(state.data()),
            static_cast<std::streamsize>(n));
  if (!out) throw SweError("failed while writing snapshot '" + path + "'");
}

void append_budget_csv(const Simulation& sim, const std::string& path,
                       bool write_header) {
  const bool fresh = [&] {
    std::ifstream in(path);
    return !in || in.peek() == std::ifstream::traits_type::eof();
  }();
  std::ofstream out(path, std::ios::app);
  if (!out) throw SweError("cannot append to budget file '" + path + "'");
  if (write_header && fresh) {
    out << "time,dt,volume,volume_initial,inflow,outflow,budget_error,"
           "min_depth,max_speed,wet_cells,dry_cells,steps\n";
  }
  const Diagnostics& d = sim.diagnostics();
  out.precision(17);
  out << d.time << ',' << d.dt << ',' << d.volume << ',' << d.volume_initial
      << ',' << d.cumulative_inflow << ',' << d.cumulative_outflow << ','
      << d.budget_error << ',' << d.min_depth << ',' << d.max_speed << ','
      << d.wet_cells << ',' << d.dry_cells << ',' << d.steps << '\n';
}

}  // namespace swe2d

#include "plate_core.hpp"
#include "mesh.hpp"
#include "numerics.hpp"

#include <Eigen/Sparse>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#if defined(__APPLE__)
#include <sys/resource.h>
#else
#include <sys/resource.h>
#endif

namespace plate {

namespace fs = std::filesystem;
using num::QuadPoint;

namespace {

constexpr double PI = 3.14159265358979323846;

double jnum(const Json &j, const std::string &key, double fallback) {
  if (j.is_object() && j.contains(key) && j[key].is_number()) return j[key].get<double>();
  return fallback;
}

std::string jstr(const Json &j, const std::string &key, const std::string &fallback) {
  if (j.is_object() && j.contains(key) && j[key].is_string()) return j[key].get<std::string>();
  return fallback;
}

Vec2 jvec2(const Json &j, const std::string &key, Vec2 fallback) {
  if (j.is_object() && j.contains(key) && j[key].is_array() && j[key].size() >= 2) {
    return {j[key][0].get<double>(), j[key][1].get<double>()};
  }
  return fallback;
}

std::string lower(std::string s) {
  std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return std::tolower(c); });
  return s;
}

std::string join_path(const std::string &dir, const std::string &name) {
  if (name.empty()) return dir;
  if (fs::path(name).is_absolute()) return name;
  return (fs::path(dir) / name).string();
}

void write_json_atomic(const std::string &path, const Json &j) {
  fs::path p(path);
  if (p.has_parent_path()) fs::create_directories(p.parent_path());
  std::ofstream out(path, std::ios::trunc);
  if (!out) throw std::runtime_error("cannot write " + path);
  out << j.dump(2) << '\n';
}

Json read_json_file(const std::string &path) {
  std::ifstream in(path);
  if (!in) throw std::runtime_error("cannot open input file: " + path);
  Json j;
  in >> j;
  return j;
}

int peak_rss_bytes() {
  struct rusage ru {};
  if (getrusage(RUSAGE_SELF, &ru) != 0) return 0;
#if defined(__APPLE__)
  return static_cast<int>(ru.ru_maxrss); // macOS reports bytes
#else
  return static_cast<int>(ru.ru_maxrss * 1024LL); // Linux reports KiB
#endif
}

Region parse_region(const Json &j) {
  Region r;
  r.name = jstr(j, "name", "region");
  std::string shape = lower(jstr(j, "shape", j.contains("points") ? "polygon" : "rectangle"));
  if (j.contains("material") && j["material"].is_string()) r.material = j["material"].get<std::string>();

  if (shape == "polygon" || (j.contains("points") && j["points"].is_array() &&
                             j["points"].size() >= 3 && !j.contains("x0"))) {
    r.is_rect = false;
    for (const auto &p : j["points"]) {
      if (p.is_array() && p.size() >= 2) r.polygon.push_back({p[0].get<double>(), p[1].get<double>()});
    }
    return r;
  }

  r.is_rect = true;
  if (j.contains("bounds") && j["bounds"].is_array() && j["bounds"].size() >= 4) {
    r.x0 = j["bounds"][0].get<double>();
    r.y0 = j["bounds"][1].get<double>();
    r.x1 = j["bounds"][2].get<double>();
    r.y1 = j["bounds"][3].get<double>();
  } else if (j.contains("rect") && j["rect"].is_array() && j["rect"].size() >= 4) {
    r.x0 = j["rect"][0].get<double>();
    r.y0 = j["rect"][1].get<double>();
    r.x1 = j["rect"][2].get<double>();
    r.y1 = j["rect"][3].get<double>();
  } else {
    r.x0 = jnum(j, "x0", jnum(j, "xmin", 0.0));
    r.y0 = jnum(j, "y0", jnum(j, "ymin", 0.0));
    r.x1 = jnum(j, "x1", jnum(j, "xmax", 1.0));
    r.y1 = jnum(j, "y1", jnum(j, "ymax", 1.0));
  }
  if (r.x0 > r.x1) std::swap(r.x0, r.x1);
  if (r.y0 > r.y1) std::swap(r.y0, r.y1);
  return r;
}

OrthotropicMaterial::Ply parse_ply(const Json &j) {
  OrthotropicMaterial::Ply p;
  p.thickness = jnum(j, "thickness", jnum(j, "h", 0.01));
  double e = jnum(j, "E", 1.0e9);
  p.e1 = jnum(j, "E1", e);
  p.e2 = jnum(j, "E2", p.e1);
  double nu = jnum(j, "nu", jnum(j, "nu12", 0.3));
  p.nu12 = jnum(j, "nu12", nu);
  p.g12 = jnum(j, "G12", p.e1 / (2.0 * (1.0 + p.nu12)));
  p.angle_deg = jnum(j, "angle_deg", jnum(j, "angle", 0.0));
  return p;
}

OrthotropicMaterial parse_material(const std::string &name, const Json &j) {
  OrthotropicMaterial m;
  m.name = name;
  if (j.contains("D") && j["D"].is_array() && j["D"].size() == 6) {
    m.has_d = true;
    // D order is [D11,D12,D22,D16,D26,D66] -> symmetric row-major 3x3.
    double d11 = j["D"][0].get<double>();
    double d12 = j["D"][1].get<double>();
    double d22 = j["D"][2].get<double>();
    double d16 = j["D"][3].get<double>();
    double d26 = j["D"][4].get<double>();
    double d66 = j["D"][5].get<double>();
    m.d = {d11, d12, d16, d12, d22, d26, d16, d26, d66};
  }
  m.angle_deg = jnum(j, "angle_deg", jnum(j, "angle", 0.0));
  m.thickness = jnum(j, "thickness", jnum(j, "h", 0.01));
  double e = jnum(j, "E", 1.0e9);
  m.e1 = jnum(j, "E1", e);
  m.e2 = jnum(j, "E2", m.e1);
  m.nu12 = jnum(j, "nu12", jnum(j, "nu", 0.3));
  m.g12 = jnum(j, "G12", m.e1 / (2.0 * (1.0 + m.nu12)));

  const Json *ply_array = nullptr;
  if (j.contains("plies") && j["plies"].is_array()) ply_array = &j["plies"];
  else if (j.contains("layup") && j["layup"].is_array()) ply_array = &j["layup"];
  if (ply_array) {
    for (const auto &pj : *ply_array) m.plies.push_back(parse_ply(pj));
  }
  m.symmetric_pairs = j.value("symmetric_pairs", false);
  if (m.symmetric_pairs && m.plies.empty() && j.contains("symmetric_layup")) {
    for (const auto &pj : j["symmetric_layup"]) m.plies.push_back(parse_ply(pj));
  }
  return m;
}

Load parse_load(const Json &j, const std::map<std::string, Region> &named_regions) {
  Load l;
  l.id = jstr(j, "id", "load");
  std::string type = lower(jstr(j, "type", "uniform"));
  l.pressure = jnum(j, "pressure", jnum(j, "q", 0.0));
  l.force = jnum(j, "force", jnum(j, "F", 0.0));
  l.point = jvec2(j, "point", l.point);
  l.amplitude = jnum(j, "amplitude", jnum(j, "q0", 1.0));
  l.waves = jnum(j, "waves", 2.0);
  l.wave_x = jnum(j, "wave_x", 1.0);
  l.wave_y = jnum(j, "wave_y", 1.0);

  if (type == "point" || type == "concentrated") {
    l.type = Load::Type::Point;
    if (j.contains("x")) l.point[0] = jnum(j, "x", l.point[0]);
    if (j.contains("y")) l.point[1] = jnum(j, "y", l.point[1]);
    if (l.force == 0.0 && j.contains("magnitude")) l.force = jnum(j, "magnitude", 0.0);
  } else if (type == "sinusoidal" || type == "sin") {
    l.type = Load::Type::Sinusoidal;
    if (l.amplitude == 1.0 && j.contains("q0")) l.amplitude = j["q0"].get<double>();
  } else if (type == "cosine_x" || type == "cosx" || type == "cosine") {
    l.type = Load::Type::CosineX;
  } else {
    l.type = Load::Type::UniformRegion;
    if (j.contains("region_id") && j["region_id"].is_string()) {
      auto it = named_regions.find(j["region_id"].get<std::string>());
      if (it == named_regions.end()) throw std::runtime_error("unknown load region: " + j["region_id"].get<std::string>());
      l.region = it->second;
    } else if (j.contains("region")) {
      l.region = parse_region(j["region"]);
    } else {
      l.region = parse_region(j);
    }
  }
  return l;
}

BoundarySegment parse_boundary(const Json &j) {
  BoundarySegment b;
  b.edge = lower(jstr(j, "edge", "bottom"));
  b.u0 = jnum(j, "u0", jnum(j, "from", 0.0));
  b.u1 = jnum(j, "u1", jnum(j, "to", 1.0));
  std::string k = lower(jstr(j, "type", jstr(j, "bc", "free")));
  if (k.find("clamp") != std::string::npos || k.find("fixed") != std::string::npos ||
      k.find("press") != std::string::npos || k.find("压紧") != std::string::npos)
    b.kind = "clamped";
  else if (k.find("simple") != std::string::npos || k.find("support") != std::string::npos ||
           k.find("pin") != std::string::npos || k.find("touch") != std::string::npos ||
           k.find("托") != std::string::npos)
    b.kind = "simple";
  else
    b.kind = "free";
  return b;
}

Model parse_model(const Json &root) {
  Model m;
  m.name = root.value("name", "composite-plate");
  const Json &geo = root.contains("geometry") && root["geometry"].is_object() ? root["geometry"] : root;
  m.mesh.lx = jnum(geo, "width", jnum(geo, "Lx", 1.0));
  m.mesh.ly = jnum(geo, "height", jnum(geo, "Ly", 1.0));
  Vec2 origin = jvec2(geo, "origin", {0.0, 0.0});
  m.mesh.ox = origin[0];
  m.mesh.oy = origin[1];

  int default_nx = 48, default_ny = 48;
  if (root.contains("mesh") && root["mesh"].is_object()) {
    default_nx = static_cast<int>(jnum(root["mesh"], "nx", root.value("mesh_nx", 48)));
    default_ny = static_cast<int>(jnum(root["mesh"], "ny", root.value("mesh_ny", 48)));
  } else {
    default_nx = static_cast<int>(root.value("mesh_nx", 48));
    default_ny = static_cast<int>(root.value("mesh_ny", 48));
  }
  m.mesh_nx = default_nx;
  m.mesh_ny = default_ny;
  m.mesh.nx = default_nx;
  m.mesh.ny = default_ny;
  m.tolerance = jnum(root, "balance_tolerance", 1e-10);

  if (root.contains("materials") && root["materials"].is_object()) {
    for (auto it = root["materials"].begin(); it != root["materials"].end(); ++it)
      m.materials.push_back(parse_material(it.key(), it.value()));
  } else if (root.contains("material") && root["material"].is_object()) {
    m.materials.push_back(parse_material("default", root["material"]));
  }
  if (m.materials.empty()) m.materials.push_back(OrthotropicMaterial{});

  if (root.contains("material_regions") && root["material_regions"].is_array()) {
    for (const auto &rj : root["material_regions"]) {
      Region r = parse_region(rj);
      m.regions.push_back(r);
    }
  }

  std::map<std::string, Region> named_regions;
  if (root.contains("load_regions") && root["load_regions"].is_object()) {
    for (auto it = root["load_regions"].begin(); it != root["load_regions"].end(); ++it)
      named_regions[it.key()] = parse_region(it.value());
  }

  if (root.contains("loads") && root["loads"].is_array())
    for (const auto &lj : root["loads"]) m.loads.push_back(parse_load(lj, named_regions));

  if (root.contains("boundary") && root["boundary"].is_array())
    for (const auto &bj : root["boundary"]) m.boundary.push_back(parse_boundary(bj));

  if (root.contains("output") && root["output"].is_object()) {
    const Json &o = root["output"];
    m.output.directory = jstr(o, "directory", "");
    m.output.deflection_csv = jstr(o, "deflection_csv", "deflection.csv");
    m.output.reactions_csv = jstr(o, "reactions_csv", "reactions.csv");
    m.output.interface_csv = jstr(o, "interface_probes_csv", "interface_probes.csv");
    m.output.summary_json = jstr(o, "summary_json", "summary.json");
    m.output.write_slopes = o.value("write_slopes", true);
    m.output.interface_check = o.value("interface_check", true);
    m.output.interface_samples = static_cast<int>(jnum(o, "interface_samples", 201));
    if (o.contains("grid") && o["grid"].is_object()) {
      m.output.nx = static_cast<int>(jnum(o["grid"], "nx", 101));
      m.output.ny = static_cast<int>(jnum(o["grid"], "ny", 101));
    }
    if (o.contains("points") && o["points"].is_array()) {
      m.output.use_grid = false;
      for (const auto &p : o["points"])
        if (p.is_array() && p.size() >= 2) m.output.points.push_back({p[0].get<double>(), p[1].get<double>()});
    }
  }

  if (root.contains("seam") && root["seam"].is_object()) {
    const Json &sj = root["seam"];
    m.mesh.seam.present = true;
    if (sj.contains("points") && sj["points"].is_array() && sj["points"].size() >= 2) {
      m.mesh.seam.a = {sj["points"][0][0].get<double>(), sj["points"][0][1].get<double>()};
      m.mesh.seam.b = {sj["points"][1][0].get<double>(), sj["points"][1][1].get<double>()};
    } else {
      m.mesh.seam.a = jvec2(sj, "a", m.mesh.seam.a);
      m.mesh.seam.b = jvec2(sj, "b", m.mesh.seam.b);
    }
    std::string pos_name = jstr(sj, "material_positive", jstr(sj, "material_left", ""));
    std::string neg_name = jstr(sj, "material_negative", jstr(sj, "material_right", ""));
    if (!pos_name.empty()) m.mesh.seam.positiveMaterial = m.material_index(pos_name);
    if (!neg_name.empty()) m.mesh.seam.negativeMaterial = m.material_index(neg_name);
  }
  return m;
}

struct Constraint {
  int dof = -1;
  int node = -1;
  int component = 0; // 0=w, 1=theta_x, 2=theta_y
  bool gauge = false;
  std::string bc = "free";
};

std::vector<Constraint> collect_physical_constraints(const Model &m) {
  std::vector<Constraint> out;
  const Mesh &mesh = m.mesh;
  const double etol = 1e-8 * std::max({1.0, mesh.lx, mesh.ly});
  for (int nid = 0; nid < mesh.node_count(); ++nid) {
    double x = mesh.nodes[nid].x, y = mesh.nodes[nid].y;
    bool fix_w = false, fix_tx = false, fix_ty = false;
    std::string w_bc = "simple";
    auto consider = [&](const std::string &edge, double u) {
      for (const auto &b : m.boundary) {
        if (b.edge != edge) continue;
        if (u < b.u0 - 1e-9 || u > b.u1 + 1e-9) continue;
        if (b.kind == "clamped") {
          fix_w = fix_tx = fix_ty = true;
          w_bc = "clamped";
        } else if (b.kind == "simple") {
          fix_w = true;
          if (w_bc != "clamped") w_bc = "simple";
        }
      }
    };
    if (std::abs(y - mesh.oy) <= etol) consider("bottom", (x - mesh.ox) / mesh.lx);
    if (std::abs(y - (mesh.oy + mesh.ly)) <= etol) consider("top", (x - mesh.ox) / mesh.lx);
    if (std::abs(x - mesh.ox) <= etol) consider("left", (y - mesh.oy) / mesh.ly);
    if (std::abs(x - (mesh.ox + mesh.lx)) <= etol) consider("right", (y - mesh.oy) / mesh.ly);

    if (fix_w) out.push_back({3 * nid, nid, 0, false, w_bc});
    if (fix_tx) out.push_back({3 * nid + 1, nid, 1, false, "clamped"});
    if (fix_ty) out.push_back({3 * nid + 2, nid, 2, false, "clamped"});
  }
  return out;
}

std::array<double, 3> rigid_row(const Mesh &mesh, const Constraint &c) {
  const Node &n = mesh.nodes[c.node];
  if (c.component == 0) return {1.0, n.x, n.y};
  if (c.component == 1) return {0.0, 0.0, 1.0}; // theta_x = b
  return {0.0, -1.0, 0.0};                       // theta_y = -a
}

int rigid_rank(std::vector<std::array<double, 3>> rows) {
  int rank = 0;
  for (int col = 0; col < 3; ++col) {
    int pivot = -1;
    double best = 0.0;
    for (int r = rank; r < static_cast<int>(rows.size()); ++r) {
      if (std::abs(rows[r][col]) > best) {
        best = std::abs(rows[r][col]);
        pivot = r;
      }
    }
    double scale = 0.0;
    for (auto &row : rows) scale = std::max(scale, std::abs(row[col]));
    if (pivot < 0 || best <= 1e-12 * std::max(1.0, scale)) continue;
    std::swap(rows[rank], rows[pivot]);
    double piv = rows[rank][col];
    for (int k = col; k < 3; ++k) rows[rank][k] /= piv;
    for (int r = 0; r < static_cast<int>(rows.size()); ++r) {
      if (r == rank) continue;
      double factor = rows[r][col];
      if (std::abs(factor) < 1e-30) continue;
      for (int k = col; k < 3; ++k) rows[r][k] -= factor * rows[rank][k];
    }
    ++rank;
  }
  return rank;
}

std::vector<Constraint> add_gauge_constraints(const Model &m,
                                             std::vector<Constraint> physical) {
  std::vector<Constraint> all = physical;
  std::vector<std::array<double, 3>> rows;
  for (const auto &c : all) rows.push_back(rigid_row(m.mesh, c));
  int current_rank = rigid_rank(rows);
  if (current_rank >= 3) return all;

  std::vector<char> fixed(m.mesh.dof_count(), false);
  for (const auto &c : all) fixed[c.dof] = true;
  for (int nid = 0; nid < m.mesh.node_count() && current_rank < 3; ++nid) {
    for (int comp = 0; comp < 3 && current_rank < 3; ++comp) {
      int dof = 3 * nid + comp;
      if (fixed[dof]) continue;
      Constraint cand{dof, nid, comp, true, "gauge"};
      std::vector<std::array<double, 3>> trial = rows;
      trial.push_back(rigid_row(m.mesh, cand));
      int new_rank = rigid_rank(trial);
      if (new_rank <= current_rank) continue;
      rows.swap(trial);
      current_rank = new_rank;
      all.push_back(cand);
      fixed[dof] = true;
    }
  }
  if (current_rank < 3) throw std::runtime_error("could not remove rigid-body modes");
  return all;
}

BalanceReport compute_balance(const Model &m) {
  BalanceReport b;
  const Mesh &mesh = m.mesh;
  auto sin_int = [](double L, double w) {
    if (std::abs(w) < 1e-12) return L;
    return L * (1.0 - std::cos(w * PI)) / (w * PI);
  };
  auto x_sin_int = [](double L, double w) {
    if (std::abs(w) < 1e-12) return L * L / 2.0;
    return -L * L * std::cos(w * PI) / (w * PI);
  };
  auto cos_int = [](double L, double w) {
    if (std::abs(w) < 1e-12) return L;
    return L * (std::sin(w * PI) / (w * PI));
  };
  auto x_cos_int = [](double L, double w) {
    if (std::abs(w) < 1e-12) return L * L / 2.0;
    return L * L * (std::cos(w * PI) - 1.0) / (w * w * PI * PI);
  };

  for (const Load &l : m.loads) {
    if (l.type == Load::Type::UniformRegion) {
      double q = l.pressure;
      double A = l.region.area();
      Vec2 c = l.region.centroid();
      double Q = q * A;
      b.external_force += Q;
      b.external_mx += c[1] * Q;
      b.external_my += -c[0] * Q;
      b.abs_force_sum += std::abs(q) * A;
    } else if (l.type == Load::Type::Point) {
      double Q = l.force;
      b.external_force += Q;
      b.external_mx += l.point[1] * Q;
      b.external_my += -l.point[0] * Q;
      b.abs_force_sum += std::abs(Q);
    } else if (l.type == Load::Type::Sinusoidal) {
      double A = l.amplitude;
      double isx = sin_int(mesh.lx, l.wave_x);
      double isy = sin_int(mesh.ly, l.wave_y);
      double ix = x_sin_int(mesh.lx, l.wave_x);
      double iy = x_sin_int(mesh.ly, l.wave_y);
      double Q = A * isx * isy;
      b.external_force += Q;
      b.external_mx += A * (mesh.oy * isx * isy + isx * iy);
      b.external_my += -A * (mesh.ox * isx * isy + ix * isy);
      // Accurate absolute-density integral for normalization.
      double absq = 0.0;
      const int N = 96;
      for (int i = 0; i < N; ++i)
        for (int j = 0; j < N; ++j) {
          double x = mesh.ox + (i + 0.5) * mesh.lx / N;
          double y = mesh.oy + (j + 0.5) * mesh.ly / N;
          double q = A * std::sin(l.wave_x * PI * (x - mesh.ox) / mesh.lx) *
                     std::sin(l.wave_y * PI * (y - mesh.oy) / mesh.ly);
          absq += std::abs(q) * mesh.lx * mesh.ly / (N * N);
        }
      b.abs_force_sum += absq;
    } else {
      double A = l.amplitude;
      double ix = cos_int(mesh.lx, l.waves);
      double xix = x_cos_int(mesh.lx, l.waves);
      double Q = A * ix * mesh.ly;
      b.external_force += Q;
      b.external_mx += A * (mesh.oy * ix * mesh.ly + ix * mesh.ly * mesh.ly / 2.0);
      b.external_my += -A * (mesh.ox * ix * mesh.ly + xix * mesh.ly);
      double absq = 0.0;
      const int N = 96;
      for (int i = 0; i < N; ++i) {
        double x = mesh.ox + (i + 0.5) * mesh.lx / N;
        double q = A * std::cos(l.waves * PI * (x - mesh.ox) / mesh.lx);
        absq += std::abs(q) * mesh.lx * mesh.ly / (N * N);
      }
      b.abs_force_sum += absq;
    }
  }
  return b;
}

std::vector<Vec2> clip_polygon_line(const std::vector<Vec2> &poly, double A, double B,
                                  double C) {
  auto value = [&](const Vec2 &p) { return A * p[0] + B * p[1] + C; };
  auto inside = [&](const Vec2 &p) { return value(p) >= -1e-12; };
  std::vector<Vec2> out;
  if (poly.empty()) return out;
  Vec2 S = poly.back();
  double vs = value(S);
  bool sin = inside(S);
  for (const Vec2 &E : poly) {
    double ve = value(E);
    bool ein = inside(E);
    if (ein) {
      if (!sin) {
        double t = vs / (vs - ve);
        out.push_back({S[0] + t * (E[0] - S[0]), S[1] + t * (E[1] - S[1])});
      }
      out.push_back(E);
    } else if (sin) {
      double t = vs / (vs - ve);
      out.push_back({S[0] + t * (E[0] - S[0]), S[1] + t * (E[1] - S[1])});
    }
    S = E;
    vs = ve;
    sin = ein;
  }
  return out;
}

std::vector<Vec2> clip_triangle_region(const std::array<Vec2, 3> &tp, const Region &r) {
  std::vector<Vec2> poly = {tp[0], tp[1], tp[2]};
  if (r.is_rect) {
    double x0 = std::min(r.x0, r.x1), x1 = std::max(r.x0, r.x1);
    double y0 = std::min(r.y0, r.y1), y1 = std::max(r.y0, r.y1);
    poly = clip_polygon_line(poly, 1, 0, -x0);
    poly = clip_polygon_line(poly, -1, 0, x1);
    poly = clip_polygon_line(poly, 0, 1, -y0);
    poly = clip_polygon_line(poly, 0, -1, y1);
  } else {
    for (size_t i = 0; i < r.polygon.size(); ++i) {
      const Vec2 &a = r.polygon[i];
      const Vec2 &b = r.polygon[(i + 1) % r.polygon.size()];
      double dx = b[0] - a[0], dy = b[1] - a[1];
      // Interior is left of a->b for a CCW polygon.
      poly = clip_polygon_line(poly, -dy, dx, dy * a[0] - dx * a[1]);
      if (poly.empty()) break;
    }
  }
  return poly;
}

void add_region_load_to_f(const Load &l, const Triangle &t,
                          const std::array<Vec2, 3> &p, const num::WMap &wmap,
                          Eigen::VectorXd &f) {
  std::vector<Vec2> clipped = clip_triangle_region(p, l.region);
  if (clipped.size() < 3) return;
  if (polygon_area(clipped) < 1e-20) return;
  std::array<int, 9> g{};
  for (int a = 0; a < 3; ++a)
    for (int k = 0; k < 3; ++k) g[3 * a + k] = 3 * t.v[a] + k;

  for (size_t k = 1; k + 1 < clipped.size(); ++k) {
    std::array<Vec2, 3> q = {clipped[0], clipped[k], clipped[k + 1]};
    double jac = (q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) -
                 (q[1][1] - q[0][1]) * (q[2][0] - q[0][0]);
    jac = std::abs(jac);
    for (const QuadPoint &qp : num::triangle_quadrature_7()) {
      double x = q[0][0] + qp.xi * (q[1][0] - q[0][0]) + qp.eta * (q[2][0] - q[0][0]);
      double y = q[0][1] + qp.xi * (q[1][1] - q[0][1]) + qp.eta * (q[2][1] - q[0][1]);
      double xi, eta;
      if (!num::barycentric(p, x, y, xi, eta)) continue;
      Eigen::Vector<double, 9> W = wmap.shape(xi, eta);
      double factor = jac * qp.weight * l.pressure;
      for (int j = 0; j < 9; ++j) f[g[j]] += factor * W(j);
    }
  }
}

void assemble_loads(const Model &m, const std::vector<num::WMap> &wmaps,
                    Eigen::VectorXd &f) {
  for (const Load &l : m.loads) {
    if (l.type == Load::Type::Point) {
      int nearest = -1;
      double best = 1e-7 * std::max({1.0, m.mesh.lx, m.mesh.ly});
      for (int nid = 0; nid < m.mesh.node_count(); ++nid) {
        double d = std::hypot(m.mesh.nodes[nid].x - l.point[0],
                              m.mesh.nodes[nid].y - l.point[1]);
        if (d < best) { best = d; nearest = nid; }
      }
      if (nearest >= 0) {
        f[3 * nearest] += l.force;
      } else {
        double xi, eta;
        int tid = locate_triangle(m.mesh, l.point[0], l.point[1], xi, eta);
        if (tid < 0) throw std::runtime_error("point load lies outside plate");
        const Triangle &t = m.mesh.triangles[tid];
        Eigen::Vector<double, 9> W = wmaps[tid].shape(xi, eta);
        for (int j = 0; j < 9; ++j) f[3 * t.v[j / 3] + j % 3] += l.force * W(j);
      }
      continue;
    }

    for (int tid = 0; tid < static_cast<int>(m.mesh.triangles.size()); ++tid) {
      const Triangle &t = m.mesh.triangles[tid];
      std::array<Vec2, 3> p = {{{m.mesh.nodes[t.v[0]].x, m.mesh.nodes[t.v[0]].y},
                               {m.mesh.nodes[t.v[1]].x, m.mesh.nodes[t.v[1]].y},
                               {m.mesh.nodes[t.v[2]].x, m.mesh.nodes[t.v[2]].y}}};
      if (l.type == Load::Type::UniformRegion) {
        add_region_load_to_f(l, t, p, wmaps[tid], f);
      } else {
        const auto &rule = num::triangle_quadrature_7();
        double jac = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) -
                    (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]);
        for (const QuadPoint &qp : rule) {
          double x = p[0][0] + qp.xi * (p[1][0] - p[0][0]) + qp.eta * (p[2][0] - p[0][0]);
          double y = p[0][1] + qp.xi * (p[1][1] - p[0][1]) + qp.eta * (p[2][1] - p[0][1]);
          double q = 0.0;
          if (l.type == Load::Type::Sinusoidal) {
            q = l.amplitude * std::sin(l.wave_x * PI * (x - m.mesh.ox) / m.mesh.lx) *
                std::sin(l.wave_y * PI * (y - m.mesh.oy) / m.mesh.ly);
          } else {
            q = l.amplitude * std::cos(l.waves * PI * (x - m.mesh.ox) / m.mesh.lx);
          }
          Eigen::Vector<double, 9> W = wmaps[tid].shape(qp.xi, qp.eta);
          double factor = jac * qp.weight * q;
          for (int j = 0; j < 9; ++j) f[3 * t.v[j / 3] + j % 3] += factor * W(j);
        }
      }
    }
  }
}

struct LinearSolution {
  Eigen::VectorXd u;
  Eigen::VectorXd reaction;
  double energy = 0.0;
  double solve_seconds = 0.0;
  double free_residual_max = 0.0;
  double reduced_residual_norm = 0.0;
};

LinearSolution solve_linear_system(const Model &m, const std::vector<Constraint> &all,
                                   const Eigen::VectorXd &f) {
  int nd = m.mesh.dof_count();
  std::vector<num::Triplet> trips;
  trips.reserve(static_cast<size_t>(m.mesh.triangles.size()) * 81);
  for (const Triangle &t : m.mesh.triangles) {
    std::array<Vec2, 3> p = {{{m.mesh.nodes[t.v[0]].x, m.mesh.nodes[t.v[0]].y},
                             {m.mesh.nodes[t.v[1]].x, m.mesh.nodes[t.v[1]].y},
                             {m.mesh.nodes[t.v[2]].x, m.mesh.nodes[t.v[2]].y}}};
    Mat3 D = m.global_D_for_triangle(t);
    num::Matrix9 Kl = num::dkt_stiffness(p, D);
    for (int a = 0; a < 3; ++a)
      for (int ka = 0; ka < 3; ++ka) {
        int gd1 = 3 * t.v[a] + ka;
        int ld1 = 3 * a + ka;
        for (int b = 0; b < 3; ++b)
          for (int kb = 0; kb < 3; ++kb) {
            int gd2 = 3 * t.v[b] + kb;
            int ld2 = 3 * b + kb;
            trips.push_back(num::Triplet(gd1, gd2, Kl(ld1, ld2)));
          }
      }
  }

  num::SparseMatrix Kfull(nd, nd);
  Kfull.setFromTriplets(trips.begin(), trips.end());
  Kfull.makeCompressed();

  std::vector<int> compact(nd, -1);
  int nfree = 0;
  std::vector<char> fixed(nd, false);
  for (const Constraint &c : all) fixed[c.dof] = true;
  for (int d = 0; d < nd; ++d)
    if (!fixed[d]) compact[d] = nfree++;

  std::vector<num::Triplet> red_trips;
  red_trips.reserve(Kfull.nonZeros());
  for (int outer = 0; outer < Kfull.outerSize(); ++outer)
    for (num::SparseMatrix::InnerIterator it(Kfull, outer); it; ++it) {
      int r = compact[it.row()], c = compact[it.col()];
      if (r >= 0 && c >= 0) red_trips.push_back(num::Triplet(r, c, it.value()));
    }
  num::SparseMatrix Kred(nfree, nfree);
  Kred.setFromTriplets(red_trips.begin(), red_trips.end());
  Kred.makeCompressed();

  Eigen::VectorXd fred(nfree);
  for (int d = 0; d < nd; ++d)
    if (compact[d] >= 0) fred[compact[d]] = f[d];

  Eigen::VectorXd diag(nfree);
  for (int i = 0; i < nfree; ++i) {
    double v = Kred.coeff(i, i);
    if (!std::isfinite(v) || v <= 0.0)
      throw std::runtime_error("reduced stiffness is not positive definite at DOF " + std::to_string(i));
    diag[i] = v;
  }
  Eigen::VectorXd scale(nfree);
  for (int i = 0; i < nfree; ++i) scale[i] = 1.0 / std::sqrt(diag[i]);

  std::vector<num::Triplet> scaled_trips;
  scaled_trips.reserve(Kred.nonZeros());
  for (int outer = 0; outer < Kred.outerSize(); ++outer)
    for (num::SparseMatrix::InnerIterator it(Kred, outer); it; ++it)
      scaled_trips.push_back(num::Triplet(it.row(), it.col(),
                                          it.value() * scale[it.row()] * scale[it.col()]));
  num::SparseMatrix Ks(nfree, nfree);
  Ks.setFromTriplets(scaled_trips.begin(), scaled_trips.end());
  Ks.makeCompressed();
  Eigen::VectorXd fs = fred.cwiseProduct(scale);

  auto t0 = std::chrono::steady_clock::now();
  Eigen::SimplicialLDLT<num::SparseMatrix> solver;
  solver.compute(Ks);
  if (solver.info() != Eigen::Success)
    throw std::runtime_error("sparse Cholesky factorization failed");
  Eigen::VectorXd xs = solver.solve(fs);
  if (solver.info() != Eigen::Success)
    throw std::runtime_error("sparse linear solve failed");
  auto t1 = std::chrono::steady_clock::now();

  LinearSolution sol;
  sol.solve_seconds = std::chrono::duration<double>(t1 - t0).count();
  sol.u = Eigen::VectorXd::Zero(nd);
  Eigen::VectorXd ufree = xs.cwiseProduct(scale);
  for (int d = 0; d < nd; ++d)
    if (compact[d] >= 0) sol.u[d] = ufree[compact[d]];

  Eigen::VectorXd Ku = Kfull * sol.u;
  sol.reaction = Ku - f;
  sol.energy = 0.5 * sol.u.dot(Ku);
  Eigen::VectorXd red_residual(nfree);
  for (int d = 0; d < nd; ++d)
    if (compact[d] >= 0) red_residual[compact[d]] = sol.reaction[d];
  sol.reduced_residual_norm = red_residual.norm();
  sol.free_residual_max = red_residual.lpNorm<Eigen::Infinity>();
  return sol;
}

double evaluate_w(const Model &m, const std::vector<num::WMap> &wmaps,
                  const Eigen::VectorXd &u, double x, double y, double &wx, double &wy) {
  double xi, eta;
  int tid = locate_triangle(m.mesh, x, y, xi, eta);
  if (tid < 0) throw std::runtime_error("evaluation point outside plate");
  const Triangle &t = m.mesh.triangles[tid];
  std::array<Vec2, 3> p = {{{m.mesh.nodes[t.v[0]].x, m.mesh.nodes[t.v[0]].y},
                           {m.mesh.nodes[t.v[1]].x, m.mesh.nodes[t.v[1]].y},
                           {m.mesh.nodes[t.v[2]].x, m.mesh.nodes[t.v[2]].y}}};
  Eigen::VectorXd ul(9);
  for (int a = 0; a < 3; ++a)
    for (int k = 0; k < 3; ++k) ul[3 * a + k] = u[3 * t.v[a] + k];
  double w;
  wmaps[tid].value_gradient(xi, eta, p, ul, w, wx, wy);
  return w;
}

Json write_deflection_csv(const Model &m, const std::vector<num::WMap> &wmaps,
                          const Eigen::VectorXd &u, const std::string &path,
                          double &max_abs_w, double &center_w) {
  std::ofstream out(path, std::ios::trunc);
  if (!out) throw std::runtime_error("cannot write deflection CSV: " + path);
  out << std::setprecision(12) << std::defaultfloat;
  if (m.output.write_slopes) out << "x,y,w,slope_x,slope_y\n";
  else out << "x,y,w\n";

  long long rows = 0;
  max_abs_w = 0.0;
  auto emit = [&](double x, double y) {
    double wx, wy;
    double w = evaluate_w(m, wmaps, u, x, y, wx, wy);
    max_abs_w = std::max(max_abs_w, std::abs(w));
    out << x << ',' << y << ',' << w;
    if (m.output.write_slopes) out << ',' << wx << ',' << wy;
    out << '\n';
    ++rows;
  };

  if (!m.output.use_grid) {
    for (const Vec2 &p : m.output.points) emit(p[0], p[1]);
  } else {
    for (int j = 0; j < m.output.ny; ++j) {
      double y = m.mesh.oy + (m.output.ny == 1 ? 0.0 : j * m.mesh.ly / (m.output.ny - 1));
      for (int i = 0; i < m.output.nx; ++i) {
        double x = m.mesh.ox + (m.output.nx == 1 ? 0.0 : i * m.mesh.lx / (m.output.nx - 1));
        emit(x, y);
      }
    }
  }
  double cx = m.mesh.ox + m.mesh.lx / 2.0;
  double cy = m.mesh.oy + m.mesh.ly / 2.0;
  double cwx, cwy;
  center_w = evaluate_w(m, wmaps, u, cx, cy, cwx, cwy);
  Json meta;
  meta["rows"] = rows;
  meta["max_abs_deflection"] = max_abs_w;
  meta["center_deflection"] = center_w;
  return meta;
}

void write_reactions_csv(const std::vector<Constraint> &physical,
                         const Mesh &mesh, const Eigen::VectorXd &reaction,
                         const std::string &path) {
  std::ofstream out(path, std::ios::trunc);
  if (!out) throw std::runtime_error("cannot write reactions CSV: " + path);
  out << std::setprecision(12) << std::defaultfloat;
  out << "node_id,x,y,dof,component,bc_type,reaction_value\n";
  const char *comp[] = {"w", "theta_x", "theta_y"};
  for (const Constraint &c : physical) {
    const Node &n = mesh.nodes[c.node];
    out << c.node << ',' << n.x << ',' << n.y << ',' << c.dof << ','
        << comp[c.component] << ',' << c.bc << ',' << reaction[c.dof] << '\n';
  }
}

Json write_interface_probes(const Model &m, const std::vector<num::WMap> &wmaps,
                            const Eigen::VectorXd &u, const std::string &path) {
  Json stats;
  std::vector<SeamEdgeInfo> edges = find_seam_edges(m.mesh);
  stats["seam_edges"] = static_cast<int>(edges.size());
  if (!m.mesh.seam.present || edges.empty()) {
    stats["checked"] = false;
    stats["reason"] = "no conforming seam edges found";
    return stats;
  }

  std::ofstream out(path, std::ios::trunc);
  if (!out) throw std::runtime_error("cannot write interface probes: " + path);
  out << std::setprecision(12) << std::defaultfloat;
  out << "edge_id,s,x,y,w_a,w_b,slope_x_a,slope_x_b,slope_y_a,slope_y_b,"
         "abs_dw,abs_dsx,abs_dsy\n";

  double max_dw = 0, max_dsx = 0, max_dsy = 0, wscale = 1, sscale = 1;
  int samples_per_edge = 5;
  int edge_id = 0;
  for (const SeamEdgeInfo &e : edges) {
    const Node &na = m.mesh.nodes[e.node_a];
    const Node &nb = m.mesh.nodes[e.node_b];
    for (int k = 0; k < samples_per_edge; ++k) {
      double t = k / (samples_per_edge - 1);
      double x = na.x + t * (nb.x - na.x);
      double y = na.y + t * (nb.y - na.y);
      auto side_values = [&](int tid) {
        const Triangle &tr = m.mesh.triangles[tid];
        std::array<Vec2, 3> p = {{{m.mesh.nodes[tr.v[0]].x, m.mesh.nodes[tr.v[0]].y},
                                 {m.mesh.nodes[tr.v[1]].x, m.mesh.nodes[tr.v[1]].y},
                                 {m.mesh.nodes[tr.v[2]].x, m.mesh.nodes[tr.v[2]].y}}};
        double xi, eta;
        num::barycentric(p, x, y, xi, eta);
        Eigen::VectorXd ul(9);
        for (int a = 0; a < 3; ++a)
          for (int q = 0; q < 3; ++q) ul[3 * a + q] = u[3 * tr.v[a] + q];
        double w = wmaps[tid].value(xi, eta, ul);
        num::Vector9 Hx, Hy;
        num::dkt_rotation_shapes(p, xi, eta, Hx, Hy);
        double bx = Hx.dot(ul), by = Hy.dot(ul);
        return std::array<double, 5>{w, -bx, -by, xi, eta};
      };
      auto a = side_values(e.tri_a);
      auto b = side_values(e.tri_b);
      double dw = std::abs(a[0] - b[0]);
      double dsx = std::abs(a[1] - b[1]);
      double dsy = std::abs(a[2] - b[2]);
      max_dw = std::max(max_dw, dw);
      max_dsx = std::max(max_dsx, dsx);
      max_dsy = std::max(max_dsy, dsy);
      wscale = std::max(wscale, std::max(std::abs(a[0]), std::abs(b[0])));
      sscale = std::max(sscale, std::max({std::abs(a[1]), std::abs(a[2]),
                                          std::abs(b[1]), std::abs(b[2])}));
      out << edge_id << ',' << t << ',' << x << ',' << y << ','
          << a[0] << ',' << b[0] << ',' << a[1] << ',' << b[1] << ','
          << a[2] << ',' << b[2] << ',' << dw << ',' << dsx << ',' << dsy << '\n';
    }
    ++edge_id;
  }
  double slope_err = std::max(max_dsx, max_dsy);
  stats["checked"] = true;
  stats["samples"] = edge_id * samples_per_edge;
  stats["max_deflection_mismatch"] = max_dw;
  stats["max_slope_x_mismatch"] = max_dsx;
  stats["max_slope_y_mismatch"] = max_dsy;
  stats["max_slope_mismatch"] = slope_err;
  stats["relative_deflection_mismatch"] = max_dw / wscale;
  stats["relative_slope_mismatch"] = slope_err / sscale;
  stats["passed"] = stats["relative_deflection_mismatch"] <= 1e-8 &&
                    stats["relative_slope_mismatch"] <= 1e-8;
  return stats;
}

} // namespace

int Model::material_index(const std::string &name) const {
  for (int i = 0; i < static_cast<int>(materials.size()); ++i)
    if (materials[i].name == name) return i;
  throw std::runtime_error("unknown material name: " + name);
}

Mat3 Model::global_D_for_triangle(const Triangle &t) const {
  if (t.material < 0 || t.material >= static_cast<int>(materials.size()))
    throw std::runtime_error("triangle has no material");
  const OrthotropicMaterial &m = materials[t.material];
  if (m.has_d) return num::transform_D(m.d, m.angle_deg);
  return num::laminate_D(m);
}

std::vector<int> Model::physical_fixed_dofs() const {
  auto cs = collect_physical_constraints(*this);
  std::vector<int> dofs;
  dofs.reserve(cs.size());
  for (const auto &c : cs) dofs.push_back(c.dof);
  return dofs;
}

Json solve_model_file(const std::string &input_path, const SolveOptions &options) {
  Json root = read_json_file(input_path);
  Model model = parse_model(root);
  fs::path inp(input_path);
  std::string outdir = options.output_dir;
  if (outdir.empty()) outdir = model.output.directory;
  if (outdir.empty()) outdir = (fs::path("plate_output") / inp.stem()).string();

  auto t_start = std::chrono::steady_clock::now();
  fs::create_directories(outdir);

  build_rect_mesh(model.mesh);
  for (Triangle &t : model.mesh.triangles) {
    double cx = 0, cy = 0;
    for (int v : t.v) { cx += model.mesh.nodes[v].x; cy += model.mesh.nodes[v].y; }
    cx /= 3.0; cy /= 3.0;
    int mat = -1;
    for (const Region &r : model.regions) {
      if (r.contains(cx, cy)) { mat = model.material_index(r.material); break; }
    }
    if (mat < 0 && model.mesh.seam.present) {
      Vec2 d = {model.mesh.seam.b[0] - model.mesh.seam.a[0],
                model.mesh.seam.b[1] - model.mesh.seam.a[1]};
      double side = d[0] * (cy - model.mesh.seam.a[1]) - d[1] * (cx - model.mesh.seam.a[0]);
      mat = side >= 0 ? model.mesh.seam.positiveMaterial : model.mesh.seam.negativeMaterial;
    }
    if (mat < 0) mat = 0;
    t.material = mat;
  }

  BalanceReport balance = compute_balance(model);
  std::vector<Constraint> physical = collect_physical_constraints(model);
  if (physical.empty()) {
    double force_scale = std::max(1.0, balance.abs_force_sum);
    double moment_scale = std::max({1.0, std::abs(balance.external_mx),
                                    std::abs(balance.external_my)});
    if (std::abs(balance.external_force) > 1e-8 * force_scale ||
        std::abs(balance.external_mx) > 1e-8 * moment_scale ||
        std::abs(balance.external_my) > 1e-8 * moment_scale) {
      std::ostringstream os;
      os << "NO_STATIC_SOLUTION: four free edges require balanced resultant force and moment; "
         << "Fz=" << balance.external_force << ", abs load sum=" << balance.abs_force_sum
         << ", Mx=" << balance.external_mx << ", My=" << balance.external_my << '.';
      Json err;
      err["status"] = "no_static_solution";
      err["message"] = os.str();
      err["balance"] = {
          {"external_force", balance.external_force},
          {"external_moment_x", balance.external_mx},
          {"external_moment_y", balance.external_my},
          {"abs_force_sum", balance.abs_force_sum}};
      write_json_atomic(join_path(outdir, model.output.summary_json), err);
      throw std::runtime_error(os.str());
    }
  }

  std::vector<Constraint> all_constraints = add_gauge_constraints(model, physical);
  int gauge_count = static_cast<int>(all_constraints.size() - physical.size());

  std::vector<num::WMap> wmaps(model.mesh.triangles.size());
  for (int tid = 0; tid < static_cast<int>(model.mesh.triangles.size()); ++tid) {
    const Triangle &t = model.mesh.triangles[tid];
    std::array<Vec2, 3> p = {{{model.mesh.nodes[t.v[0]].x, model.mesh.nodes[t.v[0]].y},
                             {model.mesh.nodes[t.v[1]].x, model.mesh.nodes[t.v[1]].y},
                             {model.mesh.nodes[t.v[2]].x, model.mesh.nodes[t.v[2]].y}}};
    wmaps[tid].build(p);
  }

  Eigen::VectorXd f = Eigen::VectorXd::Zero(model.mesh.dof_count());
  assemble_loads(model, wmaps, f);
  LinearSolution sol = solve_linear_system(model, all_constraints, f);

  for (const Constraint &c : physical) {
    const Node &n = model.mesh.nodes[c.node];
    double val = sol.reaction[c.dof];
    if (c.component == 0) {
      balance.reaction_force += val;
      balance.reaction_mx += n.y * val;
      balance.reaction_my += -n.x * val;
    } else if (c.component == 1) {
      balance.reaction_mx += val;
    } else {
      balance.reaction_my += val;
    }
  }
  balance.force_residual = balance.external_force + balance.reaction_force;
  balance.moment_residual_x = balance.external_mx + balance.reaction_mx;
  balance.moment_residual_y = balance.external_my + balance.reaction_my;
  balance.force_relative_error =
      std::abs(balance.force_residual) / std::max(balance.abs_force_sum, 1e-30);

  std::string def_path = join_path(outdir, model.output.deflection_csv);
  std::string react_path = join_path(outdir, model.output.reactions_csv);
  std::string iface_path = join_path(outdir, model.output.interface_csv);
  double max_abs_w = 0, center_w = 0;
  Json def_meta = write_deflection_csv(model, wmaps, sol.u, def_path, max_abs_w, center_w);
  write_reactions_csv(physical, model.mesh, sol.reaction, react_path);
  Json iface = Json::object();
  if (model.output.interface_check)
    iface = write_interface_probes(model, wmaps, sol.u, iface_path);

  auto t_end = std::chrono::steady_clock::now();
  double seconds = std::chrono::duration<double>(t_end - t_start).count();

  Json summary;
  double rr_c = 0, rr_a = 0, rr_b = 0, ff_c = 0, ff_a = 0, ff_b = 0;
  for (int nid = 0; nid < model.mesh.node_count(); ++nid) {
    double x = model.mesh.nodes[nid].x, y = model.mesh.nodes[nid].y;
    rr_c += sol.reaction[3 * nid];
    rr_a += x * sol.reaction[3 * nid] - sol.reaction[3 * nid + 2];
    rr_b += y * sol.reaction[3 * nid] + sol.reaction[3 * nid + 1];
    ff_c += f[3 * nid];
    ff_a += x * f[3 * nid] - f[3 * nid + 2];
    ff_b += y * f[3 * nid] + f[3 * nid + 1];
  }
  summary["status"] = "ok";
  summary["name"] = model.name;
  summary["input"] = input_path;
  summary["wall_seconds"] = seconds;
  summary["solve_seconds"] = sol.solve_seconds;
  summary["peak_rss_bytes"] = peak_rss_bytes();
  summary["mesh"] = {
      {"nodes", model.mesh.node_count()},
      {"triangles", static_cast<int>(model.mesh.triangles.size())},
      {"dofs", model.mesh.dof_count()},
      {"grid_cells", model.mesh.nx * model.mesh.ny},
      {"physical_constrained_dofs", static_cast<int>(physical.size())},
      {"gauge_constrained_dofs", gauge_count}};
  summary["diagnostics"] = {
      {"free_residual_max", sol.free_residual_max},
      {"reduced_residual_norm", sol.reduced_residual_norm},
      {"reaction_rigid_projection_c", rr_c},
      {"reaction_rigid_projection_a", rr_a},
      {"reaction_rigid_projection_b", rr_b},
      {"load_rigid_projection_c", ff_c},
      {"load_rigid_projection_a", ff_a},
      {"load_rigid_projection_b", ff_b},
      {"combined_rigid_projection_a", ff_a + rr_a},
      {"combined_rigid_projection_b", ff_b + rr_b}};
  summary["resultant"] = {
      {"external_force_w", balance.external_force},
      {"external_moment_x", balance.external_mx},
      {"external_moment_y", balance.external_my},
      {"external_force_abs_sum", balance.abs_force_sum},
      {"support_force_w", balance.reaction_force},
      {"support_moment_x", balance.reaction_mx},
      {"support_moment_y", balance.reaction_my},
      {"force_residual", balance.force_residual},
      {"moment_residual_x", balance.moment_residual_x},
      {"moment_residual_y", balance.moment_residual_y},
      {"force_relative_error", balance.force_relative_error},
      {"meets_1e-3_force_balance", balance.force_relative_error <= 1e-3}};
  summary["energy"] = {{"strain_energy", sol.energy}, {"mode", "Kirchhoff DKT"}};
  summary["deflection"] = def_meta;
  summary["interface"] = iface;
  summary["outputs"] = {
      {"deflection_csv", def_path},
      {"reactions_csv", react_path},
      {"interface_probes_csv", iface_path},
      {"summary_json", join_path(outdir, model.output.summary_json)}};
  write_json_atomic(join_path(outdir, model.output.summary_json), summary);

  std::cout << "Solved '" << model.name << "': " << model.mesh.node_count()
            << " nodes, " << model.mesh.triangles.size() << " elements, "
            << def_meta["rows"].get<long long>() << " output rows\n";
  std::cout << "  center w = " << center_w << "\n";
  std::cout << "  strain energy = " << sol.energy << "\n";
  std::cout << "  force balance relative error = " << balance.force_relative_error << "\n";
  if (iface.contains("checked") && iface["checked"].get<bool>()) {
    std::cout << "  interface max relative deflection/slope mismatch = "
              << iface.value("relative_deflection_mismatch", 0.0) << " / "
              << iface.value("relative_slope_mismatch", 0.0) << "\n";
  }
  std::cout << "  outputs in " << outdir << "\n";
  return summary;
}

Json run_reciprocity_file(const std::string &input_path, const std::string &output_dir) {
  Json root = read_json_file(input_path);
  Model base = parse_model(root);
  if (!root.contains("reciprocity") || !root["reciprocity"].is_object())
    throw std::runtime_error("input has no reciprocity section");
  const Json &rj = root["reciprocity"];
  ReciprocitySpec spec;
  spec.enabled = true;
  spec.region_a = rj.contains("region_a") ? parse_region(rj["region_a"]) : base.regions.at(0);
  spec.region_b = rj.contains("region_b") ? parse_region(rj["region_b"]) : base.regions.at(1);
  spec.total_force = jnum(rj, "total_force", 1.0);
  spec.tolerance = jnum(rj, "tolerance", 1e-3);
  spec.output_json = jstr(rj, "output_json", "reciprocity.json");

  auto run_case = [&](const Region &measure_region, const Region &load_region,
                      const std::string &case_dir) {
    Model m = base;
    m.loads.clear();
    Load l;
    l.id = "reciprocity_load";
    l.type = Load::Type::UniformRegion;
    l.region = load_region;
    l.pressure = spec.total_force / load_region.area();
    m.loads.push_back(l);
    m.output.use_grid = false;
    m.output.points.clear();
    m.output.interface_check = false;
    fs::create_directories(case_dir);

    build_rect_mesh(m.mesh);
    for (Triangle &t : m.mesh.triangles) {
      double cx = 0, cy = 0;
      for (int v : t.v) { cx += m.mesh.nodes[v].x; cy += m.mesh.nodes[v].y; }
      cx /= 3; cy /= 3;
      int mat = 0;
      for (const Region &r : m.regions)
        if (r.contains(cx, cy)) { mat = m.material_index(r.material); break; }
      if (mat == 0 && m.mesh.seam.present) {
        Vec2 d = {m.mesh.seam.b[0] - m.mesh.seam.a[0],
                  m.mesh.seam.b[1] - m.mesh.seam.a[1]};
        double side = d[0] * (cy - m.mesh.seam.a[1]) - d[1] * (cx - m.mesh.seam.a[0]);
        mat = side >= 0 ? m.mesh.seam.positiveMaterial : m.mesh.seam.negativeMaterial;
      }
      t.material = mat;
    }
    std::vector<Constraint> physical = collect_physical_constraints(m);
    std::vector<Constraint> all = add_gauge_constraints(m, physical);
    std::vector<num::WMap> wmaps(m.mesh.triangles.size());
    for (int tid = 0; tid < (int)m.mesh.triangles.size(); ++tid) {
      const Triangle &t = m.mesh.triangles[tid];
      std::array<Vec2,3> p = {{{m.mesh.nodes[t.v[0]].x,m.mesh.nodes[t.v[0]].y},
                              {m.mesh.nodes[t.v[1]].x,m.mesh.nodes[t.v[1]].y},
                              {m.mesh.nodes[t.v[2]].x,m.mesh.nodes[t.v[2]].y}}};
      wmaps[tid].build(p);
    }
    Eigen::VectorXd f = Eigen::VectorXd::Zero(m.mesh.dof_count());
    assemble_loads(m, wmaps, f);
    LinearSolution sol = solve_linear_system(m, all, f);

    double integral = 0, area = 0;
    for (int tid = 0; tid < (int)m.mesh.triangles.size(); ++tid) {
      const Triangle &t = m.mesh.triangles[tid];
      std::array<Vec2,3> p = {{{m.mesh.nodes[t.v[0]].x,m.mesh.nodes[t.v[0]].y},
                              {m.mesh.nodes[t.v[1]].x,m.mesh.nodes[t.v[1]].y},
                              {m.mesh.nodes[t.v[2]].x,m.mesh.nodes[t.v[2]].y}}};
      std::vector<Vec2> clipped = clip_triangle_region(p, measure_region);
      if (clipped.size() < 3) continue;
      for (size_t k = 1; k + 1 < clipped.size(); ++k) {
        std::array<Vec2,3> q = {clipped[0], clipped[k], clipped[k+1]};
        double jac = std::abs((q[1][0]-q[0][0])*(q[2][1]-q[0][1]) -
                              (q[1][1]-q[0][1])*(q[2][0]-q[0][0]));
        for (const QuadPoint &qp : num::triangle_quadrature_7()) {
          double x=q[0][0]+qp.xi*(q[1][0]-q[0][0])+qp.eta*(q[2][0]-q[0][0]);
          double y=q[0][1]+qp.xi*(q[1][1]-q[0][1])+qp.eta*(q[2][1]-q[0][1]);
          double xi,eta; if(!num::barycentric(p,x,y,xi,eta)) continue;
          Eigen::VectorXd ul(9);
          for(int a=0;a<3;++a) for(int qq=0;qq<3;++qq)
            ul[3*a+qq]=sol.u[3*t.v[a]+qq];
          double w=wmaps[tid].value(xi,eta,ul);
          integral += jac*qp.weight*w;
          area += jac*qp.weight;
        }
      }
    }
    return std::pair<double,double>{integral / area, area};
  };

  fs::create_directories(output_dir);
  auto [reading_b_under_a, area_b] = run_case(spec.region_b, spec.region_a,
                                              join_path(output_dir, "case_load_a_measure_b"));
  auto [reading_a_under_b, area_a] = run_case(spec.region_a, spec.region_b,
                                              join_path(output_dir, "case_load_b_measure_a"));
  double diff = std::abs(reading_b_under_a - reading_a_under_b);
  double scale = std::max(std::abs(reading_b_under_a), std::abs(reading_a_under_b));
  double rel = scale > 1e-30 ? diff / scale : 0.0;
  Json out;
  out["status"] = rel <= spec.tolerance ? "pass" : "fail";
  out["total_force"] = spec.total_force;
  out["region_a_area"] = spec.region_a.area();
  out["region_b_area"] = spec.region_b.area();
  out["reading_region_b_when_load_a"] = reading_b_under_a;
  out["reading_region_a_when_load_b"] = reading_a_under_b;
  out["absolute_difference"] = diff;
  out["relative_difference"] = rel;
  out["tolerance"] = spec.tolerance;
  out["criterion"] = "|w_B(A)-w_A(B)| <= tol * max(|w_B(A)|,|w_A(B)|)";
  write_json_atomic(join_path(output_dir, spec.output_json), out);
  std::cout << "Reciprocity readings: " << reading_b_under_a << " vs " << reading_a_under_b
            << " relative difference " << rel << " (tol " << spec.tolerance << ")\n";
  if (rel > spec.tolerance) throw std::runtime_error("reciprocity check failed");
  return out;
}

} // namespace plate

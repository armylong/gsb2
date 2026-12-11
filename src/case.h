// case.h - input case definition and a small dependency-free parser.
//
// The case file is line oriented:
//   key = value
//   [material:name]      permeability = <m^2>
//   [region:name]        material = <material name>
//                        type = box | halfplane | circle | polygon
//                        box:       x0 y0 x1 y1
//                        halfplane: a b c   (region where a*x + b*y + c >= 0)
//                        circle:    cx cy r
//                        polygon:   points = "x,y; x,y; ..."
//
// All geometry is expressed in the experiment/lab coordinate frame. The
// structured grid is a Cartesian grid whose i-axis is rotated by angle_deg;
// rotating the *whole* sample means transforming angle/origin AND every
// region (scripts/rotate_case.py does that).
#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

namespace vf {

struct Vec2 {
  double x = 0.0, y = 0.0;
  Vec2() = default;
  Vec2(double x_, double y_) : x(x_), y(y_) {}
  Vec2 operator+(const Vec2& o) const { return {x + o.x, y + o.y}; }
  Vec2 operator-(const Vec2& o) const { return {x - o.x, y - o.y}; }
  Vec2 operator*(double s) const { return {x * s, y * s}; }
};

inline double dot(const Vec2& a, const Vec2& b) { return a.x * b.x + a.y * b.y; }

enum class BCKind { Wall, Pressure, Flux };
// Side indices: 0 = xmin (i=0), 1 = xmax (i=nx), 2 = ymin (j=0), 3 = ymax (j=ny)
inline const char* sideName(int s) {
  static const char* n[4] = {"xmin", "xmax", "ymin", "ymax"};
  return n[s];
}

struct Material {
  std::string name;
  double k = 1.0;  // permeability [m^2]
};

struct Region {
  enum Type { Box, HalfPlane, Circle, Polygon } type = Box;
  std::string matName;
  int mat = 0;
  // Box:      p[0..3] = x0,y0,x1,y1
  // HalfPlane:p[0..2] = a,b,c
  // Circle:   p[0..2] = cx,cy,r
  double p[6] = {0, 0, 0, 0, 0, 0};
  std::vector<Vec2> poly;

  bool contains(double x, double y) const {
    switch (type) {
      case Box:
        return x >= std::min(p[0], p[2]) && x <= std::max(p[0], p[2]) &&
               y >= std::min(p[1], p[3]) && y <= std::max(p[1], p[3]);
      case HalfPlane:
        return p[0] * x + p[1] * y + p[2] >= 0.0;
      case Circle: {
        double dx = x - p[0], dy = y - p[1];
        return dx * dx + dy * dy <= p[2] * p[2];
      }
      case Polygon: {
        // ray casting
        bool inside = false;
        int m = (int)poly.size();
        for (int i = 0, j = m - 1; i < m; j = i++) {
          const Vec2& a = poly[j];
          const Vec2& b = poly[i];
          bool crossing = ((a.y > y) != (b.y > y));
          if (crossing) {
            double xint = a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y);
            if (x < xint) inside = !inside;
          }
        }
        return inside;
      }
    }
    return false;
  }
};

struct Case {
  std::string path;
  std::string title = "vapor transport case";
  std::string outDir = "results/run";

  // Grid placement in lab coordinates: node (0,0) = origin; i-axis direction
  // is angleDeg (CCW from +x); j-axis is +90 deg from it.
  double originX = 0.0, originY = 0.0;
  double angleDeg = 0.0;

  // Logical sample size and resolution; cell sizes dx = Lx/nx, dy = Ly/ny.
  double Lx = 1.0, Ly = 1.0;
  int nx = 40, ny = 20;

  double thickness = 1.0;  // out-of-plane thickness [m] (2D -> 3D rates)
  double mu = 1.0;          // dynamic viscosity [Pa s]
  double rho = 1.0;         // vapor density [kg/m^3] for mass flow

  std::array<BCKind, 4> bcKind{BCKind::Pressure, BCKind::Pressure,
                               BCKind::Wall, BCKind::Wall};
  std::array<double, 4> bcVal{1.0, 0.0, 0.0, 0.0};  // Pa for pressure; m/s for flux

  std::vector<Material> mats;
  std::string defaultMatName;
  int defaultMat = 0;
  std::vector<Region> regions;

  // CLI overrides (0 = keep file value)
  int nxOverride = 0, nyOverride = 0;
};

// ---------------------------------------------------------------- parser

inline std::string trimStr(const std::string& s) {
  size_t a = s.find_first_not_of(" \t\r\n");
  if (a == std::string::npos) return "";
  size_t b = s.find_last_not_of(" \t\r\n");
  return s.substr(a, b - a + 1);
}

inline std::vector<std::string> tokenizeWS(const std::string& s) {
  std::vector<std::string> out;
  std::istringstream iss(s);
  std::string tok;
  while (iss >> tok) out.push_back(tok);
  return out;
}

inline double parseDouble(const std::string& s) {
  std::string t = trimStr(s);
  if (t.empty()) throw std::runtime_error("expected numeric value, got empty");
  try {
    return std::stod(t);
  } catch (...) {
    throw std::runtime_error("cannot parse number '" + t + "'");
  }
}

inline int parseInt(const std::string& s) { return (int)std::lround(parseDouble(s)); }

inline std::vector<Vec2> parsePoints(const std::string& s) {
  std::vector<Vec2> pts;
  std::stringstream ss(s);
  std::string item;
  while (std::getline(ss, item, ';')) {
    item = trimStr(item);
    if (item.empty()) continue;
    auto comma = item.find(',');
    if (comma == std::string::npos)
      throw std::runtime_error("polygon point must be 'x,y': " + item);
    double x = parseDouble(item.substr(0, comma));
    double y = parseDouble(item.substr(comma + 1));
    pts.push_back({x, y});
  }
  if (pts.size() < 3) throw std::runtime_error("polygon needs at least 3 points");
  return pts;
}

inline void applyBC(Case& c, int side, const std::string& val) {
  auto tok = tokenizeWS(val);
  if (tok.empty()) throw std::runtime_error("empty boundary condition for " +
                                            std::string(sideName(side)));
  std::string kind = tok[0];
  std::transform(kind.begin(), kind.end(), kind.begin(),
                 [](unsigned char ch) { return (char)std::tolower(ch); });
  if (kind == "wall" || kind == "none" || kind == "no_flow" || kind == "noflow") {
    c.bcKind[side] = BCKind::Wall;
    c.bcVal[side] = 0.0;
  } else if (kind == "pressure" || kind == "p" || kind == "dirichlet" ||
             kind == "fixed") {
    if (tok.size() < 2)
      throw std::runtime_error("pressure BC needs a value: bc_" +
                               std::string(sideName(side)));
    c.bcKind[side] = BCKind::Pressure;
    c.bcVal[side] = parseDouble(tok[1]);
  } else if (kind == "flux" || kind == "neumann" || kind == "q") {
    if (tok.size() < 2)
      throw std::runtime_error("flux BC needs a value [m/s outward]: bc_" +
                               std::string(sideName(side)));
    c.bcKind[side] = BCKind::Flux;
    c.bcVal[side] = parseDouble(tok[1]);
  } else {
    throw std::runtime_error("unknown boundary kind '" + kind +
                             "' (expected wall|pressure|flux)");
  }
}

inline Case parseCaseFile(const std::string& path) {
  std::ifstream in(path);
  if (!in) throw std::runtime_error("cannot open case file: " + path);
  Case c;
  c.path = path;
  c.mats.push_back(Material{"mat0", 1.0});  // fallback material

  std::string line;
  std::string section = "top";
  std::string sectionName;
  int curMat = -1;
  Region* curRegion = nullptr;
  int lineNo = 0;

  auto fail = [&](const std::string& msg) {
    throw std::runtime_error(path + ":" + std::to_string(lineNo) + ": " + msg);
  };

  while (std::getline(in, line)) {
    ++lineNo;
    // strip comments
    size_t hash = line.find('#');
    if (hash != std::string::npos) line = line.substr(0, hash);
    std::string t = trimStr(line);
    if (t.empty()) continue;

    if (t.front() == '[' && t.back() == ']') {
      std::string hdr = trimStr(t.substr(1, t.size() - 2));
      auto colon = hdr.find(':');
      if (colon == std::string::npos)
        fail("section must be [material:name] or [region:name], got [" + hdr + "]");
      section = trimStr(hdr.substr(0, colon));
      sectionName = trimStr(hdr.substr(colon + 1));
      curRegion = nullptr;
      curMat = -1;
      if (section == "material") {
        c.mats.push_back(Material{sectionName, 1.0});
        curMat = (int)c.mats.size() - 1;
      } else if (section == "region") {
        Region r;
        r.matName = sectionName;  // replaced by explicit material= if given
        c.regions.push_back(r);
        curRegion = &c.regions.back();
      } else {
        fail("unknown section [" + section + "]");
      }
      continue;
    }

    auto eq = t.find('=');
    if (eq == std::string::npos) fail("expected key = value: " + t);
    std::string key = trimStr(t.substr(0, eq));
    std::string val = trimStr(t.substr(eq + 1));
    std::string keyL = key;
    std::transform(keyL.begin(), keyL.end(), keyL.begin(),
                   [](unsigned char ch) { return (char)std::tolower(ch); });

    if (section == "material" && curMat >= 0) {
      if (keyL == "permeability" || keyL == "k")
        c.mats[curMat].k = parseDouble(val);
      else if (keyL == "default_material")
        c.defaultMatName = val;  // top-level key allowed after material blocks
      else
        fail("unknown material key '" + key + "'");
      continue;
    }

    if (section == "region" && curRegion) {
      if (keyL == "material") {
        curRegion->matName = val;
      } else if (keyL == "type") {
        std::string ty = val;
        std::transform(ty.begin(), ty.end(), ty.begin(),
                       [](unsigned char ch) { return (char)std::tolower(ch); });
        if (ty == "box") curRegion->type = Region::Box;
        else if (ty == "halfplane" || ty == "half_plane")
          curRegion->type = Region::HalfPlane;
        else if (ty == "circle") curRegion->type = Region::Circle;
        else if (ty == "polygon" || ty == "poly")
          curRegion->type = Region::Polygon;
        else fail("unknown region type '" + val + "'");
      } else if (keyL == "x0") curRegion->p[0] = parseDouble(val);
      else if (keyL == "y0") curRegion->p[1] = parseDouble(val);
      else if (keyL == "x1") curRegion->p[2] = parseDouble(val);
      else if (keyL == "y1") curRegion->p[3] = parseDouble(val);
      else if (keyL == "a") curRegion->p[0] = parseDouble(val);
      else if (keyL == "b") curRegion->p[1] = parseDouble(val);
      else if (keyL == "c") curRegion->p[2] = parseDouble(val);
      else if (keyL == "cx") curRegion->p[0] = parseDouble(val);
      else if (keyL == "cy") curRegion->p[1] = parseDouble(val);
      else if (keyL == "r" || keyL == "radius") curRegion->p[2] = parseDouble(val);
      else if (keyL == "points") curRegion->poly = parsePoints(val);
      else fail("unknown region key '" + key + "'");
      continue;
    }

    // top-level keys
    if (keyL == "title") {
      if (val.size() >= 2 && val.front() == '"' && val.back() == '"')
        val = val.substr(1, val.size() - 2);
      c.title = val;
    } else if (keyL == "output_dir" || keyL == "out") {
      c.outDir = val;
    } else if (keyL == "origin_x") c.originX = parseDouble(val);
    else if (keyL == "origin_y") c.originY = parseDouble(val);
    else if (keyL == "angle_deg" || keyL == "angle") c.angleDeg = parseDouble(val);
    else if (keyL == "length_x" || keyL == "lx") c.Lx = parseDouble(val);
    else if (keyL == "length_y" || keyL == "ly") c.Ly = parseDouble(val);
    else if (keyL == "nx") c.nx = parseInt(val);
    else if (keyL == "ny") c.ny = parseInt(val);
    else if (keyL == "thickness") c.thickness = parseDouble(val);
    else if (keyL == "viscosity" || keyL == "mu") c.mu = parseDouble(val);
    else if (keyL == "density" || keyL == "rho") c.rho = parseDouble(val);
    else if (keyL == "default_material") c.defaultMatName = val;
    else if (keyL.rfind("bc_", 0) == 0) {
      std::string side = keyL.substr(3);
      int s = -1;
      if (side == "xmin" || side == "x0" || side == "left" || side == "west") s = 0;
      else if (side == "xmax" || side == "x1" || side == "right" || side == "east") s = 1;
      else if (side == "ymin" || side == "y0" || side == "bottom" || side == "south") s = 2;
      else if (side == "ymax" || side == "y1" || side == "top" || side == "north") s = 3;
      else fail("unknown boundary side '" + key + "'");
      applyBC(c, s, val);
    } else {
      std::cerr << "warning: ignoring unknown key '" << key << "' in " << path
                << ":" << lineNo << "\n";
    }
  }

  if (c.nx <= 0 || c.ny <= 0) throw std::runtime_error("nx,ny must be positive");
  if (c.Lx <= 0 || c.Ly <= 0) throw std::runtime_error("length_x,length_y must be positive");
  if (c.mu <= 0) throw std::runtime_error("viscosity must be positive");

  // resolve material names
  auto matIndex = [&](const std::string& name) -> int {
    for (int i = 0; i < (int)c.mats.size(); ++i)
      if (c.mats[i].name == name) return i;
    return -1;
  };
  if (!c.defaultMatName.empty()) {
    int m = matIndex(c.defaultMatName);
    if (m < 0) throw std::runtime_error("default_material '" + c.defaultMatName +
                                         "' is not declared");
    c.defaultMat = m;
  } else {
    // first declared material (other than the implicit mat0 if a real one exists)
    c.defaultMat = c.mats.size() > 1 ? 1 : 0;
  }
  for (auto& r : c.regions) {
    int m = matIndex(r.matName);
    if (m < 0)
      throw std::runtime_error("region references unknown material '" + r.matName + "'");
    r.mat = m;
  }
  bool hasPressure = false;
  for (auto k : c.bcKind)
    if (k == BCKind::Pressure) hasPressure = true;
  if (!hasPressure)
    throw std::runtime_error("at least one pressure boundary is required (problem "
                             "would be singular)");
  return c;
}

}  // namespace vf

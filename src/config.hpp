#pragma once

#include <string>
#include <vector>
#include <array>
#include <complex>
#include <stdexcept>

namespace mem {

struct Rect {
  double x0 = 0, y0 = 0, x1 = 0, y1 = 0;

  double width() const { return x1 - x0; }
  double height() const { return y1 - y0; }
  double area() const { return width() * height(); }
  bool contains(double x, double y, double eps = 1e-9) const {
    return x >= x0 - eps && x <= x1 + eps && y >= y0 - eps && y <= y1 + eps;
  }
  bool valid() const { return x1 > x0 && y1 > y0; }
};

// Per-patch membrane parameters.
// Harmonic convention: w(x,y,t) = Re{ W(x,y) e^{-i omega t} }.
//   mu * w_tt - div(T grad w) + c*w_t = q
// with loss factor eta modeled as T_eff = T*(1 - i*eta).
struct Material {
  double tx = 1000.0;     // tension in x direction [N/m]
  double ty = 1000.0;     // tension in y direction [N/m]
  double mu = 1.0;        // surface mass density [kg/m^2]
  double eta = 0.0;       // dimensionless loss factor
  double cvisc = 0.0;     // viscous damping coefficient [kg/(m^2*s)]
};

struct Patch {
  std::string id;
  Rect rect;
  Material mat;
};

// A straight clamp segment. axis 0: vertical line x=at, y in [from,to].
// axis 1: horizontal line y=at, x in [from,to].
struct ClampSeg {
  int axis = 0;
  double at = 0, from = 0, to = 0;
};

struct ClampRect {
  Rect rect;
};

enum class LoadKind { Point, Rect };

struct Load {
  LoadKind kind = LoadKind::Point;
  double x = 0, y = 0;          // point-load location
  Rect rect;                    // rectangular distributed-load region
  double amplitude = 1.0;        // point force [N] or pressure [Pa]
  double phaseDeg = 0.0;        // complex coefficient phase [deg]
};

struct LoadCase {
  std::string id;
  std::vector<Load> loads;
};

struct SweepEntry {
  double fHz = 0.0;
  std::vector<LoadCase> cases;
};

struct Probe {
  std::string id;
  double x = 0, y = 0;
};

struct PairReading {
  std::string id;
  Probe a;
  Probe b;
};

struct Config {
  std::string path;
  std::string name = "membrane-case";

  std::vector<Patch> patches;

  bool clampOuter = true;                 // clamp union outer boundary
  std::vector<ClampSeg> clampSegs;        // extra / partial clamp segments
  std::vector<ClampRect> clampRects;      // extra clamp rectangles

  double targetH = 0.01;                 // target element size [m]
  double pivotResidualWarn = 1e-7;        // residual above this -> frequency failed

  std::vector<SweepEntry> entries;
  std::vector<Probe> probes;
  std::vector<PairReading> pairs;

  std::string outDir;
  bool strict = false;                    // nonzero exit if any frequency fails
};

// Thrown for any invalid input file / schema.
class ConfigError : public std::runtime_error {
 public:
  explicit ConfigError(const std::string& msg) : std::runtime_error(msg) {}
};

Config loadConfigFile(const std::string& path);
Config parseConfigText(const std::string& text, const std::string& label);

// Convert a phase in degrees to the complex force coefficient multiplier.
std::complex<double> phaseMultiplier(double phaseDeg);

}  // namespace mem

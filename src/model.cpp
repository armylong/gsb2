#include "ew/model.h"

#include <algorithm>
#include <cmath>

#include "ew/common.h"

namespace ew {

MaterialFn homogeneousModel(double rho, double vp, double vs) {
  return [rho, vp, vs](double, double) {
    Material m;
    m.rho = rho;
    m.vp = vp;
    m.vs = vs;
    refreshMaterial(m);
    return m;
  };
}

MaterialFn gradientModel(double rho_top, double rho_bot, double vp_top, double vp_bot,
                         double vs_top, double vs_bot, double depth) {
  require(depth > 0.0, "gradient model depth must be positive");
  return [=](double, double z) {
    double t = std::min(1.0, std::max(0.0, z / depth));
    Material m;
    m.rho = rho_top + (rho_bot - rho_top) * t;
    m.vp = vp_top + (vp_bot - vp_top) * t;
    m.vs = vs_top + (vs_bot - vs_top) * t;
    refreshMaterial(m);
    return m;
  };
}

MaterialFn layercakeModel() {
  return [](double, double z) {
    Material m;
    if (z < 0.5) {
      m.rho = 1.0;
      m.vp = 2.0;
      m.vs = 1.0;
    } else {
      m.rho = 1.6;
      m.vp = 2.6;
      m.vs = 1.3;
    }
    refreshMaterial(m);
    return m;
  };
}

Material sampleMaterial(const MaterialFn& fn, double x, double z, const std::string& where) {
  Material m = fn(x, z);
  require(std::isfinite(m.rho) && std::isfinite(m.vp) && std::isfinite(m.vs),
          "non-finite material parameters at (" + fmt("%.6g", x) + ", " + fmt("%.6g", z) +
              ") in " + where);
  require(m.rho > 0.0, "density must be positive at (" + fmt("%.6g", x) + ", " +
                           fmt("%.6g", z) + ") in " + where);
  require(m.vp > 0.0 && m.vs > 0.0, "wave speeds must be positive at " + where);
  require(m.vs < m.vp, "S-wave speed must be below P-wave speed at " + where);
  refreshMaterial(m);
  return m;
}

}  // namespace ew

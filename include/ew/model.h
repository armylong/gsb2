#pragma once
// Continuous medium description: density, Lamé parameters and (optional)
// attenuation-free elastic moduli, supplied as analytic functions or from an
// analytic recipe.  The solver samples these at GLL collocation points and
// handles element-wise parameter variation exactly through the
// quadrature-weighted weak form.
#include <functional>
#include <string>
#include <vector>

namespace ew {

// Material parameters at a single point (2D: x = horizontal, z = vertical,
// z positive downward).
struct Material {
  double rho = 1.0;  // density
  double vp = 1.0;   // P-wave speed
  double vs = 1.0;   // S-wave speed
  // derived quantities are cached and refreshed by `refresh()`.
  double mu = 1.0;      // shear modulus = rho * vs^2
  double lambda = 0.0;  // first Lamé parameter = rho*(vp^2 - 2 vs^2)
};

inline void refreshMaterial(Material& m) {
  m.mu = m.rho * m.vs * m.vs;
  m.lambda = m.rho * (m.vp * m.vp - 2.0 * m.vs * m.vs);
}

// A spatially varying 2D medium: (x,z) -> material.
using MaterialFn = std::function<Material(double x, double z)>;

// Built-in homogeneous / layered / smooth-gradient models used by the apps and
// tests.
MaterialFn homogeneousModel(double rho, double vp, double vs);
MaterialFn gradientModel(double rho_top, double rho_bot, double vp_top, double vp_bot,
                         double vs_top, double vs_bot, double depth);
MaterialFn layercakeModel();  // two half-spaces separated at z = 0.5

// Sample a model at (x,z), validate positivity and physical consistency.
Material sampleMaterial(const MaterialFn& fn, double x, double z, const std::string& where);

}  // namespace ew

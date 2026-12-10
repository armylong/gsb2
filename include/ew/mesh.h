#pragma once
// Rectilinear spectral-element mesh for the 2D elastic wave equation.
//
// The physical domain is a tensor product of 1D element partitions; every
// element is an axis-aligned rectangle.  On a tensor-product GLL element the
// reference-to-physical map has a diagonal, constant Jacobian, so the metric
// terms are per-element constants.  This keeps the discrete operator exactly
// summation-by-parts (the property that gives discrete energy conservation) and
// makes the per-point arithmetic cheap.
//
// Every element carries its own (degree+1)^2 GLL nodes.  Node coordinates are
// shared across element faces, but material parameters are stored per element
// and per GLL point.  Hence a density/modulus jump may sit on any element face
// and is represented exactly, while a smooth medium is sampled at all GLL
// points (needed for spectral convergence).
#include <vector>

#include "ew/gll.h"
#include "ew/model.h"

namespace ew {

// Graded absorbing layer ("sponge") around the physical region.
//
// A smooth-in-space viscous damping d(x) is added to the momentum equation:
//   rho u_tt + d rho u_t = div sigma .
// The layer's damping profile ramps quadratically (or to any power) from zero
// at the interior interface to d_max at the outer edge, with the profile
// normalised so the one-way optical depth integral is `depth`, i.e. a wave
// crossing the layer is attenuated by exp(-depth).  Because the term is strictly
// dissipative it removes energy only; unlike an unmodified PML on heterogeneous
// elastic media it cannot generate late-time growth, which guarantees the
// long-run stability requirement.
struct AbsorbSpec {
  bool enabled = false;
  double width_x = 0.0;   // requested thickness of left/right layers
  double width_z = 0.0;   // requested thickness of top/bottom layers
  bool left = true, right = true, top = true, bottom = true;
  int power = 2;          // profile exponent g(s) = (s/L)^power
  double depth = 8.0;     // one-way optical depth at the outer edge
};

struct MeshConfig {
  double x0 = 0.0, x1 = 1.0;   // physical region
  double z0 = 0.0, z1 = 1.0;
  int nx = 1, nz = 1;          // elements across the physical region
  int degree = 4;              // GLL polynomial degree (nodes per dir = degree+1)
  bool periodic_x = false, periodic_z = false;
  // When true the outermost non-periodic faces carry a rigid (u = 0) boundary
  // condition instead of the natural traction-free one.  Used only to expose a
  // reflecting wall for absorption comparisons; production runs leave it off.
  bool rigid_boundary = false;
  MaterialFn material;
};

struct Element {
  double xa = 0.0, za = 0.0;    // lower corner of the element (min x, min z)
  double hx = 0.0, hz = 0.0;    // physical size
  double ax = 0.0, az = 0.0;    // d(xi)/dx = 2/hx, d(zeta)/dz = 2/hz
  double jac = 0.0;             // hx*hz/4
  std::vector<int> node;        // nloc global node ids, node[i*(p)+j]
};

class Mesh {
 public:
  Mesh(const MeshConfig& cfg, const AbsorbSpec& absorb);

  const GLLRule& gll() const { return gll_; }
  int degree() const { return cfg_.degree; }
  int nodesPerDir() const { return cfg_.degree + 1; }
  int nloc() const { return nloc_; }
  int numNodes() const { return nnx_ * nnz_; }
  int nxNodes() const { return nnx_; }
  int nzNodes() const { return nnz_; }
  const std::vector<Element>& elements() const { return elems_; }

  const std::vector<double>& xcoord() const { return xc_; }
  const std::vector<double>& zcoord() const { return zc_; }
  double xMin() const { return xlo_; }
  double xMax() const { return xhi_; }
  double zMin() const { return zlo_; }
  double zMax() const { return zhi_; }
  bool periodicX() const { return cfg_.periodic_x; }
  bool periodicZ() const { return cfg_.periodic_z; }

  std::size_t nodeIndex(int ix, int iz) const {
    return static_cast<std::size_t>(ix) * static_cast<std::size_t>(nnz_) +
           static_cast<std::size_t>(iz);
  }

  // Element-local material fields, index = e*nloc + l.
  double rho(int e, int l) const { return rho_[static_cast<std::size_t>(e) * nloc_ + l]; }
  double mu(int e, int l) const { return mu_[static_cast<std::size_t>(e) * nloc_ + l]; }
  double lambda(int e, int l) const { return lambda_[static_cast<std::size_t>(e) * nloc_ + l]; }
  double vp(int e, int l) const { return vp_[static_cast<std::size_t>(e) * nloc_ + l]; }
  double vs(int e, int l) const { return vs_[static_cast<std::size_t>(e) * nloc_ + l]; }

  const std::vector<double>& mass() const { return mass_; }
  const std::vector<double>& damping() const { return damp_; }
  // Nodes constrained by a rigid boundary (u = 0); empty unless requested.
  const std::vector<int>& rigidNodes() const { return rigid_nodes_; }
  bool rigidBoundary() const { return cfg_.rigid_boundary; }

  double vpMax() const { return vp_max_; }
  double vpMin() const { return vp_min_; }
  double hMin() const { return hmin_; }
  double dmax() const { return dmax_; }
  // Bound on largest eigenvalue of M^{-1}K (units 1/time^2); dt < 2/omega.
  double omegaMax2() const { return omega2_; }
  double lap1d() const { return lap1d_; }

  int findElement(double x, double z) const;
  // Element-local interpolation weights at (x,z). Returns element id or -1.
  // `dwx`, `dwz` (optional) receive physical x/z derivatives of the basis.
  int interpolationWeights(double x, double z, std::vector<double>& w,
                           std::vector<double>* dwx = nullptr,
                           std::vector<double>* dwz = nullptr) const;
  std::size_t nearestNode(double x, double z) const;

  bool hasSponge() const { return absorb_.enabled; }

 private:
  void sampleMaterials();
  void assembleMass();
  void setDamping();
  void buildRigidBoundary();
  void computeSpectralBound();

  MeshConfig cfg_;
  AbsorbSpec absorb_;
  GLLRule gll_;
  int nloc_ = 0;
  int nnx_ = 0, nnz_ = 0;
  std::vector<Element> elems_;
  std::vector<double> xc_, zc_;
  std::vector<double> rho_, mu_, lambda_, vp_, vs_;
  std::vector<double> mass_, damp_;
  std::vector<int> rigid_nodes_;
  double vp_max_ = 0.0, vp_min_ = 1e300, hmin_ = 1e300, dmax_ = 0.0, omega2_ = 0.0, lap1d_ = 0.0;
  int ne_x_ = 0, ne_z_ = 0;
  double xlo_ = 0.0, xhi_ = 0.0, zlo_ = 0.0, zhi_ = 0.0;
};

}  // namespace ew

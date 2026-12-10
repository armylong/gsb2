#pragma once
// Spectral-element operator for the 2D elastic wave equation.
//
// Weak form (no test functions -> nodal GLL basis, lumped mass):
//
//     a = M^{-1} ( -K u + f )
//
// where the stiffness-by-node product K u is evaluated in the standard
// spectral-element way:  per element, compute the strain and stress at every
// GLL point, then test against the (derivative of the) basis functions and
// sum into the global acceleration.  All element contributions use the
// symmetric form of the stiffness, which makes K = K^T exactly, so the
// discrete energy 1/2 v^T M v + 1/2 u^T K u is conserved by the symplectic
// time integrator.
#include <vector>

#include "ew/mesh.h"

namespace ew {

class Operator {
 public:
  explicit Operator(const Mesh& mesh);

  // out = M^{-1}(K u + f), with K the interior elastic stiffness and f a
  // force vector (in force units).
  void acceleration(const std::vector<double>& ux, const std::vector<double>& uz,
                    const std::vector<double>& fx, const std::vector<double>& fz,
                    std::vector<double>& outx, std::vector<double>& outz) const;

  // out = M^{-1}(K u)
  void applyStiffness(const std::vector<double>& ux, const std::vector<double>& uz,
                      std::vector<double>& outx, std::vector<double>& outz) const;

  // u^T K u  (twice the elastic potential energy).
  double potentialEnergy(const std::vector<double>& ux, const std::vector<double>& uz) const;

  // Per-element elastic potential energy (for diagnostics).
  std::vector<double> elementEnergy(const std::vector<double>& ux,
                                    const std::vector<double>& uz) const;

  int nloc() const { return nloc_; }

 private:
  // Core kernel: for every element compute strain/stress at each GLL point
  // and contract with the test-function gradients.  When `kf` is true, adds
  // `fx/fz` to the accumulated force before applying M^{-1}.  When
  // `elemEnergy` is non-null it receives the per-element potential energy.
  void kernel(const std::vector<double>& ux, const std::vector<double>& uz,
              const std::vector<double>* fx, const std::vector<double>* fz,
              std::vector<double>& outx, std::vector<double>& outz,
              std::vector<double>* elemEnergy) const;

  const Mesh& mesh_;
  const GLLRule& gll_;
  int np_ = 0, nloc_ = 0;
};

}  // namespace ew

#pragma once

#include "config.hpp"
#include "mesh.hpp"

#include <Eigen/Sparse>
#include <Eigen/Dense>

#include <complex>
#include <vector>
#include <string>

namespace mem {

using Cplx = std::complex<double>;
using SpMatrixC = Eigen::SparseMatrix<Cplx>;
using MatrixXC = Eigen::MatrixXcd;

// Per-active-cell cached Q4 data, corner order matches Mesh::q4At:
// 0:(i,j) 1:(i+1,j) 2:(i+1,j+1) 3:(i,j+1).
struct CellElem {
  int patch = -1;
  int corners[4] = {0, 0, 0, 0};  // flat grid node ids
  int dof[4] = {-1, -1, -1, -1}; // equation ids, -1 = clamped
  double Ke[4][4] = {};           // stiffness (tx/ty integrated)
  double Mi[4][4] = {};           // integral of N_a N_b dA (unit density)
  double eta = 0.0;
  double mu = 0.0;
  double cvisc = 0.0;
};

std::vector<CellElem> buildCellElems(const Config& cfg, const Mesh& m);

struct SolveOutcome {
  bool ok = false;
  std::string status = "solve_failed";
  std::string message;
  double relResidual = 0.0;
  MatrixXC X;  // nDof x nCases complex displacements
};

// Assembles A(omega) and builds load RHS per sweep entry, then solves the
// complex sparse system with Eigen SparseLU. One solver object caches the
// cell data; the symbolic factorization is repeated per frequency because the
// matrix values change (pattern is identical).
class FrequencySolver {
 public:
  FrequencySolver(const Config& cfg, const Mesh& mesh,
                  std::vector<CellElem> elems);

  int nDof() const { return nDof_; }
  const Mesh& mesh() const { return mesh_; }
  const Config& config() const { return cfg_; }
  const std::vector<CellElem>& elems() const { return elems_; }

  SpMatrixC assembleA(double fHz) const;
  MatrixXC buildRHS(const SweepEntry& entry) const;
  SolveOutcome solveEntry(const SweepEntry& entry) const;
  SolveOutcome solveRHS(double fHz, const MatrixXC& rhs) const;

 private:
  Config cfg_;
  Mesh mesh_;
  std::vector<CellElem> elems_;
  int nDof_;
};

// Exact double-sine Navier series for a uniformly loaded, fully clamped
// rectangular membrane with regional (here uniform) complex damping.
// Convention matches the FEM: A = T(1-i eta) lambda - mu omega^2 - i c omega.
Cplx navierUniform(double W, double H, double tx, double ty, double mu,
                   double eta, double cvisc, double pressure, double fHz,
                   double x, double y, int oddMax = 81);

// First analytic clamped-membrane frequency [Hz] for isotropic tension.
double navierF11(double W, double H, double T, double mu);

}  // namespace mem

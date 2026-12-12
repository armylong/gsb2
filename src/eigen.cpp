#include "eigen.hpp"
#include "config.hpp"
#include "mesh.hpp"
#include "fem.hpp"

#include <Eigen/Sparse>
#include <Eigen/SparseLU>
#include <Eigen/Dense>
#include <Eigen/Eigenvalues>

#include <algorithm>
#include <cmath>
#include <iomanip>
#include <iostream>
#include <random>
#include <vector>

#ifndef M_PI
#define M_PI 3.14159265358979323846264338327950288
#endif

namespace mem {

int runEigen(const std::string& configPath, int modes) {
  Config cfg = loadConfigFile(configPath);
  Mesh mesh = buildMesh(cfg);
  std::vector<CellElem> elems = buildCellElems(cfg, mesh);
  const int N = mesh.nDof;

  using SpMat = Eigen::SparseMatrix<double>;
  std::vector<Eigen::Triplet<double>> tk, tm;
  tk.reserve(elems.size() * 16);
  tm.reserve(elems.size() * 16);
  for (const CellElem& e : elems) {
    for (int a = 0; a < 4; ++a) {
      if (e.dof[a] < 0) continue;
      for (int b = 0; b < 4; ++b) {
        if (e.dof[b] < 0) continue;
        tk.emplace_back(e.dof[a], e.dof[b], e.Ke[a][b]);
        tm.emplace_back(e.dof[a], e.dof[b], e.mu * e.Mi[a][b]);
      }
    }
  }
  SpMat K(N, N), M(N, N);
  K.setFromTriplets(tk.begin(), tk.end()); K.makeCompressed();
  M.setFromTriplets(tm.begin(), tm.end()); M.makeCompressed();

  Eigen::SparseLU<SpMat> klu;
  klu.compute(K);
  if (klu.info() != Eigen::Success) {
    std::cerr << "eigen: stiffness factorization failed (is the membrane clamped?)\n";
    return 1;
  }

  int p = std::min(N, std::max(modes + 3, 8));
  Eigen::MatrixXd V(N, p);
  std::mt19937 rng(20261212u);
  std::normal_distribution<double> nd(0.0, 1.0);
  for (int j = 0; j < p; ++j)
    for (int i = 0; i < N; ++i) V(i, j) = nd(rng);

  const int iters = 160;
  for (int it = 0; it < iters; ++it) {
    Eigen::MatrixXd MV = M * V;
    Eigen::MatrixXd Y = klu.solve(MV);
    Eigen::MatrixXd MY = M * Y;
    Eigen::MatrixXd G = Y.transpose() * MY;  // Y^T M Y
    Eigen::LLT<Eigen::MatrixXd> llt(G);
    if (llt.info() != Eigen::Success) {
      G += Eigen::MatrixXd::Identity(p, p) * (1e-12 * std::max(1.0, G.trace() / p));
      llt.compute(G);
    }
    Eigen::MatrixXd L = llt.matrixL();
    Eigen::MatrixXd Lt = L.transpose();
    Eigen::MatrixXd C =
        Lt.triangularView<Eigen::Upper>().solve(
            Eigen::MatrixXd::Identity(p, p));
    V = Y * C;  // V^T M V = I
  }

  Eigen::MatrixXd KV = K * V;
  Eigen::MatrixXd H = V.transpose() * KV;
  Eigen::SelfAdjointEigenSolver<Eigen::MatrixXd> es(H);
  Eigen::VectorXd lam = es.eigenvalues();

  std::cout << "Eigenmodes of '" << cfg.name << "'  (nDof=" << N
            << ", cells=" << mesh.nActiveCells << ", subspace p=" << p
            << ", iters=" << iters << ")\n";
  std::cout << "  rank  lambda [rad^2/s^2]   f [Hz]\n";
  int shown = 0;
  double prevF = 0.0;
  for (int i = 0; i < p && shown < modes; ++i) {
    double l = lam(i);
    if (l <= 0 || !std::isfinite(l)) continue;
    double f = std::sqrt(l) / (2.0 * M_PI);
    std::cout << "  " << std::setw(4) << shown + 1 << "  "
              << std::scientific << std::setprecision(6) << l
              << std::fixed << std::setprecision(4) << std::setw(10) << f;
    if (shown > 0 && f - prevF < 5.0)
      std::cout << "   (split from previous: " << std::fixed
                << std::setprecision(3) << (f - prevF) << " Hz)";
    std::cout << "\n";
    prevF = f;
    ++shown;
  }
  return 0;
}

}  // namespace mem

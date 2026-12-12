#include "fem.hpp"

#include <Eigen/SparseLU>

#include <cmath>
#include <stdexcept>

#ifndef M_PI
#define M_PI 3.14159265358979323846264338327950288
#endif

namespace mem {

namespace {

constexpr double SQRT3_INV = 0.5773502691896257645;

// Q4 shape functions and derivatives at reference point (xi,eta).
void q4Shape(double xi, double eta, double N[4],
             double dNxi[4], double dNet[4]) {
  static const double S[4] = {-1.0, +1.0, +1.0, -1.0};
  static const double T[4] = {-1.0, -1.0, +1.0, +1.0};
  for (int k = 0; k < 4; ++k) {
    double s = S[k], t = T[k];
    N[k] = 0.25 * (1.0 + s * xi) * (1.0 + t * eta);
    dNxi[k] = 0.25 * s * (1.0 + t * eta);
    dNet[k] = 0.25 * t * (1.0 + s * xi);
  }
}

}  // namespace

std::vector<CellElem> buildCellElems(const Config& cfg, const Mesh& m) {
  std::vector<CellElem> out;
  out.reserve(m.nActiveCells);

  static const int di[4] = {0, 1, 1, 0};
  static const int dj[4] = {0, 0, 1, 1};
  const double gp[2] = {-SQRT3_INV, +SQRT3_INV};

  for (int j = 0; j < m.nY - 1; ++j) {
    for (int i = 0; i < m.nX - 1; ++i) {
      int cid = m.cellId(i, j);
      if (!m.cellActive[cid]) continue;
      int pi = m.cellPatch[cid];
      const Patch& p = cfg.patches[pi];

      CellElem e;
      e.patch = pi;
      e.eta = p.mat.eta;
      e.mu = p.mat.mu;
      e.cvisc = p.mat.cvisc;

      double hx = m.xs[i + 1] - m.xs[i];
      double hy = m.ys[j + 1] - m.ys[j];
      double detJ = hx * hy / 4.0;

      for (int k = 0; k < 4; ++k) {
        int nid = m.nodeId(i + di[k], j + dj[k]);
        e.corners[k] = nid;
        e.dof[k] = m.nodeDof[nid];
      }

      for (int ga = 0; ga < 2; ++ga) {
        for (int gb = 0; gb < 2; ++gb) {
          double xi = gp[ga], eta = gp[gb];
          double N[4], dNxi[4], dNet[4];
          q4Shape(xi, eta, N, dNxi, dNet);
          double dNdx[4], dNdy[4];
          for (int k = 0; k < 4; ++k) {
            dNdx[k] = dNxi[k] * 2.0 / hx;
            dNdy[k] = dNet[k] * 2.0 / hy;
          }
          for (int a = 0; a < 4; ++a) {
            for (int b = 0; b < 4; ++b) {
              e.Ke[a][b] += detJ * (p.mat.tx * dNdx[a] * dNdx[b] +
                                    p.mat.ty * dNdy[a] * dNdy[b]);
              e.Mi[a][b] += detJ * N[a] * N[b];
            }
          }
        }
      }
      out.push_back(e);
    }
  }
  return out;
}

FrequencySolver::FrequencySolver(const Config& cfg, const Mesh& mesh,
                                 std::vector<CellElem> elems)
    : cfg_(cfg), mesh_(mesh), elems_(std::move(elems)), nDof_(mesh.nDof) {}

SpMatrixC FrequencySolver::assembleA(double fHz) const {
  const double omega = 2.0 * M_PI * fHz;
  std::vector<Eigen::Triplet<Cplx>> trips;
  trips.reserve(elems_.size() * 16);

  for (const CellElem& e : elems_) {
    for (int a = 0; a < 4; ++a) {
      if (e.dof[a] < 0) continue;
      for (int b = 0; b < 4; ++b) {
        if (e.dof[b] < 0) continue;
        double kReal = e.Ke[a][b];
        double kLoss = e.eta * e.Ke[a][b];
        double mTerm = e.mu * omega * omega * e.Mi[a][b];
        double cTerm = e.cvisc * omega * e.Mi[a][b];
        Cplx val(kReal - mTerm, -kLoss - cTerm);
        trips.emplace_back(e.dof[a], e.dof[b], val);
      }
    }
  }
  SpMatrixC A(nDof_, nDof_);
  A.setFromTriplets(trips.begin(), trips.end());
  A.makeCompressed();
  return A;
}

MatrixXC FrequencySolver::buildRHS(const SweepEntry& entry) const {
  int nc = static_cast<int>(entry.cases.size());
  MatrixXC rhs(nDof_, nc);
  rhs.setZero();

  for (int c = 0; c < nc; ++c) {
    const LoadCase& lc = entry.cases[c];
    for (const Load& L : lc.loads) {
      Cplx coef = Cplx(L.amplitude, 0.0) * phaseMultiplier(L.phaseDeg);
      if (L.kind == LoadKind::Point) {
        int ci, cj;
        if (!mesh_.locate(L.x, L.y, ci, cj))
          throw std::runtime_error(
              "point load ('" + lc.id + "') at (" + std::to_string(L.x) + "," +
              std::to_string(L.y) + ") is outside the membrane");
        double N[4], dNdx[4], dNdy[4];
        mesh_.q4At(ci, cj, L.x, L.y, N, dNdx, dNdy);
        static const int di[4] = {0, 1, 1, 0};
        static const int dj[4] = {0, 0, 1, 1};
        for (int k = 0; k < 4; ++k) {
          int dof = mesh_.nodeDof[mesh_.nodeId(ci + di[k], cj + dj[k])];
          if (dof >= 0) rhs(dof, c) += coef * N[k];
        }
      } else {
        // Exact consistent nodal load via analytic overlap integration.
        for (int j = 0; j < mesh_.nY - 1; ++j) {
          for (int i = 0; i < mesh_.nX - 1; ++i) {
            if (!mesh_.activeCell(i, j)) continue;
            double intN[4];
            if (!integrateQ4Overlap(mesh_, i, j, L.rect, intN)) continue;
            static const int di[4] = {0, 1, 1, 0};
            static const int dj[4] = {0, 0, 1, 1};
            for (int k = 0; k < 4; ++k) {
              int dof = mesh_.nodeDof[mesh_.nodeId(i + di[k], j + dj[k])];
              if (dof >= 0) rhs(dof, c) += coef * intN[k];
            }
          }
        }
      }
    }
  }
  return rhs;
}

SolveOutcome FrequencySolver::solveRHS(double fHz, const MatrixXC& rhs) const {
  SolveOutcome out;
  if (rhs.rows() != nDof_) {
    out.message = "RHS row count does not match DOF count";
    return out;
  }
  SpMatrixC A = assembleA(fHz);
  Eigen::SparseLU<SpMatrixC> lu;
  lu.compute(A);
  if (lu.info() != Eigen::Success) {
    out.status = "factorization_failed";
    out.message = "Eigen SparseLU factorization reported a numerical issue "
                   "(matrix singular or too ill-conditioned)";
    return out;
  }
  MatrixXC X = lu.solve(rhs);
  if (!X.allFinite()) {
    out.status = "nonfinite_solution";
    out.message = "solution contains NaN/Inf";
    return out;
  }
  MatrixXC residual = A * X - rhs;
  double rnorm = residual.norm();
  double bnorm = rhs.norm();
  out.relResidual = rnorm / std::max(bnorm, 1e-300);
  if (out.relResidual > cfg_.pivotResidualWarn) {
    out.status = "residual_too_large";
    out.message = "relative residual " + std::to_string(out.relResidual) +
                  " exceeds threshold " + std::to_string(cfg_.pivotResidualWarn);
    return out;
  }
  out.ok = true;
  out.status = "ok";
  out.X = std::move(X);
  return out;
}

SolveOutcome FrequencySolver::solveEntry(const SweepEntry& entry) const {
  MatrixXC rhs = buildRHS(entry);
  return solveRHS(entry.fHz, rhs);
}

Cplx navierUniform(double W, double H, double tx, double ty, double mu,
                   double eta, double cvisc, double pressure, double fHz,
                   double x, double y, int oddMax) {
  const double omega = 2.0 * M_PI * fHz;
  Cplx sum(0.0, 0.0);
  for (int m = 1; m <= oddMax; m += 2) {
    for (int n = 1; n <= oddMax; n += 2) {
      double km = m * M_PI / W;
      double kn = n * M_PI / H;
      double lambda = tx * km * km + ty * kn * kn;
      Cplx D = Cplx(lambda - mu * omega * omega,
                    -eta * lambda - cvisc * omega);
      double qmn = 16.0 * pressure / (M_PI * M_PI * m * n);
      double shape = std::sin(m * M_PI * x / W) * std::sin(n * M_PI * y / H);
      sum += Cplx(qmn * shape, 0.0) / D;
    }
  }
  return sum;
}

double navierF11(double W, double H, double T, double mu) {
  double c = std::sqrt(T / mu);
  return 0.5 * c * std::sqrt(1.0 / (W * W) + 1.0 / (H * H));
}

}  // namespace mem

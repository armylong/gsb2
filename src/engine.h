// engine.h - cell-centered finite volume Darcy solver.
//
// Discretization (steady, isotropic scalar mobility lambda = k/mu):
//
//     div( lambda grad p ) = 0
//
// Structured Cartesian grid in a rotated frame. Every face transmissibility is
// built from the *true physical geometry* (edge length, thickness and the two
// cell-center-to-face distances along the face normal), never from global
// x/y index differences. Material jumps use the harmonic series formula
//
//     T_f = A_f / ( d1/lambda1 + d2/lambda2 )
//
// which is flux-continuous across the interface and reduces to the exact 1D
// series conductance. All coefficients T_f >= 0, so the assembled matrix is
// an M-matrix (SPD after Dirichlet elimination); a direct banded Cholesky
// solve gives the discrete maximum principle and machine-level conservation.
#pragma once

#include "case.h"

#include <algorithm>
#include <cmath>
#include <map>
#include <stdexcept>
#include <string>
#include <vector>

namespace vf {

struct Face {
  int axis = 0;            // 0: face plane normal to the i-axis (eu); 1: normal to j-axis (ev)
  int kind = 0;             // 0 interior, 1 domain boundary
  int side = -1;           // boundary side 0..3
  int c1 = -1, c2 = -1;    // adjacent cells; c2 == -1 for boundary
  Vec2 center;             // face center in lab coords [m]
  Vec2 normal;             // oriented unit normal (c1->c2 for interior; outward for boundary)
  Vec2 edgeDir;            // unit vector along the face edge
  double edgeLen = 0.0;    // face edge length in the 2D plane [m]
  double area = 0.0;       // edgeLen * thickness [m^2]
  double d1 = 0.0, d2 = 0.0;  // cell-center -> face distances for c1/c2 [m]
  double T = 0.0;          // transmissibility [m^3/(Pa s)]
  double q = 0.0;          // solved volumetric flow along `normal` [m^3/s]
  int mat1 = -1, mat2 = -1;
  bool materialInterface = false;
};

struct Grid {
  int nx = 0, ny = 0, n = 0;
  double dx = 0.0, dy = 0.0;  // cell edge lengths along i/j [m]
  double thickness = 1.0;
  Vec2 origin;                // lab position of node (0,0)
  Vec2 eu{1, 0}, ev{0, 1};    // rotated grid axes (unit)
  double angleRad = 0.0;
  std::vector<Vec2> center;   // cell centers in lab coords, id = j*nx+i
  std::vector<Vec2> local;    // cell centers in sample frame ((i+1/2)dx, (j+1/2)dy)
  std::vector<int> mat;       // material id per cell
  std::vector<double> lambda; // k/mu per cell
  std::vector<Face> faces;
};

struct InterfaceReport {
  int matA = 0, matB = 0;
  std::string nameA, nameB;
  int faceCount = 0;
  double length = 0.0;  // total interface edge length [m]
  double qNet = 0.0;    // net volumetric flow A -> B [m^3/s]
  double qAbs = 0.0;    // sum |q_f| [m^3/s]
};

struct ZoneReport {
  int mat = 0;
  std::string name;
  double k = 0.0;
  int cells = 0;
  double area = 0.0;
  std::array<double, 4> sideOut{0, 0, 0, 0};  // outward Q per boundary side
  double boundaryOut = 0.0;
  double interfaceOut = 0.0;
  double closure = 0.0;  // boundaryOut + interfaceOut (== sum of cell balances)
};

struct Metrics {
  double qIn = 0.0;    // total flow entering through all boundary faces [m^3/s]
  double qOut = 0.0;   // total flow leaving [m^3/s]
  double boundarySum = 0.0;  // sum of outward boundary Q (= qOut - qIn)
  double imbAbs = 0.0;
  double imbRel = 0.0;       // |qIn - qOut| / qIn
  double maxCellBalance = 0.0;
  double maxCellBalanceRel = 0.0;
  double pmin = 0.0, pmax = 0.0;
  double pLo = 0.0, pHi = 0.0;
  double boundViol = 0.0;     // Pa, max overshoot outside Dirichlet range
  double boundViolRel = 0.0; // normalized by pressure span
  bool hasPressureRange = false;
  std::vector<InterfaceReport> interfaces;
  std::vector<ZoneReport> zones;
};

struct Solution {
  Case c;
  Grid g;
  std::vector<double> p;
  std::vector<double> cellBalance;
  Metrics m;
};

// ---------------------------------------------------------------- grid build

inline Grid buildGrid(const Case& c) {
  Grid g;
  g.nx = c.nx;
  g.ny = c.ny;
  g.n = c.nx * c.ny;
  g.dx = c.Lx / c.nx;
  g.dy = c.Ly / c.ny;
  g.thickness = c.thickness;
  g.angleRad = c.angleDeg * M_PI / 180.0;
  double ca = std::cos(g.angleRad), sa = std::sin(g.angleRad);
  g.eu = {ca, sa};
  g.ev = {-sa, ca};  // +90 deg rotation of eu
  g.origin = {c.originX, c.originY};

  g.center.resize(g.n);
  g.local.resize(g.n);
  g.mat.resize(g.n);
  g.lambda.resize(g.n);

  auto nodePos = [&](int i, int j) -> Vec2 {
    return g.origin + g.eu * (i * g.dx) + g.ev * (j * g.dy);
  };

  for (int j = 0; j < g.ny; ++j) {
    for (int i = 0; i < g.nx; ++i) {
      int id = j * g.nx + i;
      Vec2 loc{(i + 0.5) * g.dx, (j + 0.5) * g.dy};
      g.local[id] = loc;
      g.center[id] = nodePos(i, j) + g.eu * (0.5 * g.dx) + g.ev * (0.5 * g.dy);
      double x = g.center[id].x, y = g.center[id].y;
      int m = c.defaultMat;
      for (const Region& r : c.regions) {
        if (r.contains(x, y)) { m = r.mat; break; }
      }
      g.mat[id] = m;
      g.lambda[id] = c.mats[m].k / c.mu;
    }
  }

  auto addFace = [&](Face f) {
    f.mat1 = g.mat[f.c1];
    f.mat2 = (f.c2 >= 0 ? g.mat[f.c2] : f.mat1);
    f.materialInterface = (f.c2 >= 0 && f.mat1 != f.mat2);
    if (f.area <= 0) f.area = f.edgeLen * g.thickness;
    if (f.kind == 0) {
      f.T = f.area / (f.d1 / g.lambda[f.c1] + f.d2 / g.lambda[f.c2]);
    } else {
      int s = f.side;
      if (c.bcKind[s] == BCKind::Pressure)
        f.T = f.area / (f.d1 / g.lambda[f.c1]);
      else
        f.T = 0.0;  // wall or prescribed-flux: no Dirichlet coupling
    }
    g.faces.push_back(f);
  };

  // interior x-faces (normal +eu), c1 = (i,j), c2 = (i+1,j)
  for (int j = 0; j < g.ny; ++j) {
    for (int i = 0; i < g.nx - 1; ++i) {
      Face f;
      f.axis = 0; f.kind = 0;
      f.c1 = j * g.nx + i;
      f.c2 = j * g.nx + i + 1;
      f.normal = g.eu; f.edgeDir = g.ev;
      f.edgeLen = g.dy;
      f.center = nodePos(i + 1, j) + g.ev * (0.5 * g.dy);
      f.d1 = f.d2 = 0.5 * g.dx;
      addFace(f);
    }
  }
  // interior y-faces (normal +ev), c1 = (i,j), c2 = (i,j+1)
  for (int j = 0; j < g.ny - 1; ++j) {
    for (int i = 0; i < g.nx; ++i) {
      Face f;
      f.axis = 1; f.kind = 0;
      f.c1 = j * g.nx + i;
      f.c2 = (j + 1) * g.nx + i;
      f.normal = g.ev; f.edgeDir = g.eu;
      f.edgeLen = g.dx;
      f.center = nodePos(i, j + 1) + g.eu * (0.5 * g.dx);
      f.d1 = f.d2 = 0.5 * g.dy;
      addFace(f);
    }
  }
  // boundary faces, outward orientation
  for (int j = 0; j < g.ny; ++j) {
    // side 0: xmin
    {
      Face f; f.axis = 0; f.kind = 1; f.side = 0;
      f.c1 = j * g.nx; f.c2 = -1;
      f.normal = g.eu * (-1.0); f.edgeDir = g.ev; f.edgeLen = g.dy;
      f.center = nodePos(0, j) + g.ev * (0.5 * g.dy);
      f.d1 = 0.5 * g.dx;
      addFace(f);
    }
    // side 1: xmax
    {
      Face f; f.axis = 0; f.kind = 1; f.side = 1;
      f.c1 = j * g.nx + (g.nx - 1); f.c2 = -1;
      f.normal = g.eu; f.edgeDir = g.ev; f.edgeLen = g.dy;
      f.center = nodePos(g.nx, j) + g.ev * (0.5 * g.dy);
      f.d1 = 0.5 * g.dx;
      addFace(f);
    }
  }
  for (int i = 0; i < g.nx; ++i) {
    // side 2: ymin
    {
      Face f; f.axis = 1; f.kind = 1; f.side = 2;
      f.c1 = i; f.c2 = -1;
      f.normal = g.ev * (-1.0); f.edgeDir = g.eu; f.edgeLen = g.dx;
      f.center = nodePos(i, 0) + g.eu * (0.5 * g.dx);
      f.d1 = 0.5 * g.dy;
      addFace(f);
    }
    // side 3: ymax
    {
      Face f; f.axis = 1; f.kind = 1; f.side = 3;
      f.c1 = (g.ny - 1) * g.nx + i; f.c2 = -1;
      f.normal = g.ev; f.edgeDir = g.eu; f.edgeLen = g.dx;
      f.center = nodePos(i, g.ny) + g.eu * (0.5 * g.dx);
      f.d1 = 0.5 * g.dy;
      addFace(f);
    }
  }
  return g;
}

// ------------------------------------------------------- banded Cholesky solve

// Symmetric positive definite banded matrix with lower bandwidth bw (= nx for
// id = j*nx+i). Lower triangle stored row-wise:
//   B[i*(bw+1) + (i-j)] = A[i,j],  max(0,i-bw) <= j <= i.
// In-place Cholesky A = L L^T, then two triangular solves.
inline std::vector<double> bandedCholeskySolve(const std::vector<double>& A,
                                               int n, int bw,
                                               const std::vector<double>& b) {
  const int s = bw + 1;
  std::vector<double> L = A;  // overwritten with factor
  for (int i = 0; i < n; ++i) {
    double* row = L.data() + (size_t)i * s;
    int j0 = std::max(0, i - bw);
    for (int j = j0; j <= i; ++j) {
      double sij = row[i - j];
      // L[i,k] is stored/non-zero only for k >= i-bw; since i >= j this
      // bound also covers L[j,k]'s band (k >= j-bw).
      int k0 = std::max(0, i - bw);
      for (int k = k0; k < j; ++k) {
        double Lik = L[(size_t)i * s + (i - k)];
        double Ljk = L[(size_t)j * s + (j - k)];
        sij -= Lik * Ljk;
      }
      if (i == j) {
        if (!(sij > 0.0) || !std::isfinite(sij))
          throw std::runtime_error("Cholesky pivot non-positive: matrix is not SPD "
                                   "(check boundary conditions / materials)");
        row[0] = std::sqrt(sij);
      } else {
        row[i - j] = sij / L[(size_t)j * s];  // L[j,j] at offset 0
      }
    }
  }
  // forward solve L y = b
  std::vector<double> y(n), x(n);
  for (int i = 0; i < n; ++i) {
    double v = b[i];
    int j0 = std::max(0, i - bw);
    for (int j = j0; j < i; ++j)
      v -= L[(size_t)i * s + (i - j)] * y[j];
    y[i] = v / L[(size_t)i * s];
  }
  // backward solve L^T x = y
  for (int i = n - 1; i >= 0; --i) {
    double v = y[i];
    int j1 = std::min(n - 1, i + bw);
    for (int j = i + 1; j <= j1; ++j)
      v -= L[(size_t)j * s + (j - i)] * x[j];
    x[i] = v / L[(size_t)i * s];
  }
  return x;
}

// ---------------------------------------------------------------- full run

inline Solution runSimulation(const Case& c) {
  Solution sol;
  sol.c = c;
  sol.g = buildGrid(c);
  Grid& g = sol.g;
  int n = g.n, bw = g.nx, stride = bw + 1;

  std::vector<double> A((size_t)n * stride, 0.0);
  std::vector<double> b(n, 0.0);

  auto addDiag = [&](int cell, double v) { A[(size_t)cell * stride + 0] += v; };
  auto addLower = [&](int row, int col, double v) {
    // only lower entries (row >= col) are stored; matrix is symmetric
    if (row < col) std::swap(row, col);
    int d = row - col;
    if (d > bw) throw std::runtime_error("internal error: bandwidth exceeded");
    A[(size_t)row * stride + d] += v;
  };

  for (const Face& f : g.faces) {
    if (f.kind == 0) {
      addDiag(f.c1, f.T);
      addDiag(f.c2, f.T);
      addLower(f.c2, f.c1, -f.T);
    } else {
      int cell = f.c1;
      if (c.bcKind[f.side] == BCKind::Pressure) {
        addDiag(cell, f.T);
        b[cell] += f.T * c.bcVal[f.side];
      } else if (c.bcKind[f.side] == BCKind::Flux) {
        double qb = c.bcVal[f.side] * f.area;  // outward volumetric Q
        b[cell] -= qb;
      }
      // wall: nothing
    }
  }

  sol.p = bandedCholeskySolve(A, n, bw, b);

  // ---- face fluxes and per-cell balances
  sol.cellBalance.assign(n, 0.0);
  for (Face& f : g.faces) {
    if (f.kind == 0) {
      f.q = f.T * (sol.p[f.c1] - sol.p[f.c2]);
      sol.cellBalance[f.c1] += f.q;   // q is outward from c1 along normal
      sol.cellBalance[f.c2] -= f.q;   // and inward/outward opposite for c2
    } else {
      int cell = f.c1;
      if (c.bcKind[f.side] == BCKind::Pressure)
        f.q = f.T * (sol.p[cell] - c.bcVal[f.side]);  // outward
      else if (c.bcKind[f.side] == BCKind::Flux)
        f.q = c.bcVal[f.side] * f.area;               // outward
      else
        f.q = 0.0;
      sol.cellBalance[cell] += f.q;
    }
  }

  // ---- metrics
  Metrics& m = sol.m;
  m.pmin = *std::min_element(sol.p.begin(), sol.p.end());
  m.pmax = *std::max_element(sol.p.begin(), sol.p.end());
  for (int s = 0; s < 4; ++s)
    if (c.bcKind[s] == BCKind::Pressure) {
      if (!m.hasPressureRange) { m.pLo = m.pHi = c.bcVal[s]; m.hasPressureRange = true; }
      m.pLo = std::min(m.pLo, c.bcVal[s]);
      m.pHi = std::max(m.pHi, c.bcVal[s]);
    }
  if (m.hasPressureRange) {
    m.boundViol = std::max(0.0, std::max(m.pLo - m.pmin, m.pmax - m.pHi));
    double span = m.pHi - m.pLo;
    m.boundViolRel = span > 0 ? m.boundViol / span : 0.0;
  }

  std::array<double, 4> sideQ{0, 0, 0, 0};
  for (const Face& f : g.faces) {
    if (f.kind != 1) continue;
    sideQ[f.side] += f.q;
    m.boundarySum += f.q;
    if (f.q < 0) m.qIn += -f.q;
    else m.qOut += f.q;
  }
  m.imbAbs = std::abs(m.qIn - m.qOut);
  m.imbRel = m.qIn > 0 ? m.imbAbs / m.qIn : 0.0;
  for (double v : sol.cellBalance) m.maxCellBalance = std::max(m.maxCellBalance, std::abs(v));
  m.maxCellBalanceRel = m.qIn > 0 ? m.maxCellBalance / m.qIn : 0.0;

  // material-interface aggregates, oriented from lower material id to higher
  std::map<std::pair<int, int>, InterfaceReport> ifMap;
  for (const Face& f : g.faces) {
    if (!f.materialInterface) continue;
    int a = std::min(f.mat1, f.mat2), bb = std::max(f.mat1, f.mat2);
    auto key = std::make_pair(a, bb);
    InterfaceReport& r = ifMap[key];
    if (r.faceCount == 0) {
      r.matA = a; r.matB = bb;
      r.nameA = c.mats[a].name; r.nameB = c.mats[bb].name;
    }
    r.faceCount++;
    r.length += f.edgeLen;
    double qab;
    if (f.mat1 == a && f.mat2 == bb) qab = f.q;       // canonical c1->c2 is a->b
    else qab = -f.q;                                   // c1 is b
    r.qNet += qab;
    r.qAbs += std::abs(f.q);
  }
  for (auto& kv : ifMap) m.interfaces.push_back(kv.second);

  // per-zone budgets
  std::map<int, ZoneReport> zMap;
  for (int id = 0; id < n; ++id) {
    int mm = g.mat[id];
    ZoneReport& z = zMap[mm];
    if (z.cells == 0) { z.mat = mm; z.name = c.mats[mm].name; z.k = c.mats[mm].k; }
    z.cells++;
    z.area += g.dx * g.dy;
    z.closure += sol.cellBalance[id];
  }
  for (const Face& f : g.faces) {
    if (f.kind == 1) {
      ZoneReport& z = zMap[f.mat1];
      z.sideOut[f.side] += f.q;
      z.boundaryOut += f.q;
    } else if (f.materialInterface) {
      // outward-from-zone flux for each side's material
      ZoneReport& za = zMap[f.mat1];
      ZoneReport& zb = zMap[f.mat2];
      za.interfaceOut += f.q;    // q is c1 -> c2, outward for zone mat1
      zb.interfaceOut += -f.q;   // and opposite for zone mat2
    }
  }
  for (auto& kv : zMap) m.zones.push_back(kv.second);

  return sol;
}

}  // namespace vf

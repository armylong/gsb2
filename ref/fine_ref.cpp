// Independent fine-grid reference solver for membrane-solver verification.
//
// Numerics deliberately differ from the production Q4 FEM (src/fem.cpp):
//   - node-centred finite-volume / 5-point finite-difference stencil on a
//     uniform fine grid, with control-volume area hx*hy;
//   - conservative face conductances with harmonic-mean effective tension at
//     material interfaces;
//   - lumped (control-volume) inertia/damping;
//   - own grid/mask/boundary classification; Eigen SparseLU only as the linear
//     solver (the production binary uses the same library but a different
//     discretization and assembly path).
//
// It reads the same JSON config schema (via src/config.cpp + src/json.hpp)
// and writes a results CSV with the same columns as `membrane-solver solve`,
// plus a per-frequency/case field-maximum CSV.
//
// Usage:
//   membrane-ref --config case.json --h 0.004 --out ref_results.csv \
//                [--max-out ref_max.csv]
#include "config.hpp"
#include "json.hpp"

#include <Eigen/Sparse>
#include <Eigen/SparseLU>
#include <Eigen/Dense>

#include <algorithm>
#include <cmath>
#include <complex>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <limits>
#include <string>
#include <vector>

#ifndef M_PI
#define M_PI 3.14159265358979323846264338327950288
#endif

using namespace mem;
using Cplx = std::complex<double>;
using SpMatrixC = Eigen::SparseMatrix<Cplx>;
using MatrixXC = Eigen::MatrixXcd;

namespace {

std::string fmtNum(double v) {
  if (!std::isfinite(v)) return "nan";
  char buf[32];
  std::snprintf(buf, sizeof(buf), "%.17g", v);
  return buf;
}

struct RefGrid {
  double x0 = 0, y0 = 0;
  int nx = 0, ny = 0;          // cell counts; lines = nx+1, ny+1
  double hx = 1, hy = 1;
  std::vector<unsigned char> cellActive;
  std::vector<int> cellPatch;
  std::vector<int> nodeDof;    // (nx+1)*(ny+1), -1 clamped/unused
  std::vector<int> nodePatch;  // material patch at node
  int nDof = 0;

  int nXn() const { return nx + 1; }
  int nYn() const { return ny + 1; }
  int nid(int i, int j) const { return j * nXn() + i; }
  int cid(int i, int j) const { return j * nx + i; }
  double x(int i) const { return x0 + i * hx; }
  double y(int j) const { return y0 + j * hy; }

  int patchAt(double px, double py, const Config& cfg) const {
    int hit = -1;
    for (int k = 0; k < (int)cfg.patches.size(); ++k)
      if (cfg.patches[k].rect.contains(px, py, 1e-9)) hit = k;
    return hit;
  }

  bool isClampedBySegment(double px, double py, const ClampSeg& s) const {
    double tol = 1e-7 * std::max(1.0, std::max(std::fabs(s.at),
                                                std::max(std::fabs(s.from),
                                                         std::fabs(s.to))));
    if (s.axis == 0)
      return std::fabs(px - s.at) <= tol && py >= s.from - tol && py <= s.to + tol;
    return std::fabs(py - s.at) <= tol && px >= s.from - tol && px <= s.to + tol;
  }
};

RefGrid buildRefGrid(const Config& cfg, double hTarget) {
  RefGrid g;
  double xmin = std::numeric_limits<double>::infinity();
  double xmax = -std::numeric_limits<double>::infinity();
  double ymin = xmin, ymax = xmax;
  for (const Patch& p : cfg.patches) {
    xmin = std::min(xmin, p.rect.x0); xmax = std::max(xmax, p.rect.x1);
    ymin = std::min(ymin, p.rect.y0); ymax = std::max(ymax, p.rect.y1);
  }
  g.x0 = xmin; g.y0 = ymin;
  g.nx = std::max(1, (int)std::lround((xmax - xmin) / hTarget));
  g.ny = std::max(1, (int)std::lround((ymax - ymin) / hTarget));
  g.hx = (xmax - xmin) / g.nx;
  g.hy = (ymax - ymin) / g.ny;

  // Alignment report (the verification samples are designed on the h lattice).
  auto checkLine = [&](double edge, const char* axis) {
    bool isX = axis[0] == 'x';
    double base = isX ? g.x0 : g.y0;
    double h = isX ? g.hx : g.hy;
    int kmax = isX ? g.nx : g.ny;
    double kd = std::lround((edge - base) / h);
    double onGrid = isX ? g.x(std::max(0, std::min(kmax, (int)kd)))
                        : g.y(std::max(0, std::min(kmax, (int)kd)));
    if (std::fabs(edge - onGrid) > 1e-6)
      std::cerr << "membrane-ref warning: patch " << axis << "-edge " << fmtNum(edge)
                << " not on ref grid (h=" << fmtNum(h) << ")\n";
  };
  for (const Patch& p : cfg.patches) {
    checkLine(p.rect.x0, "x"); checkLine(p.rect.x1, "x");
    checkLine(p.rect.y0, "y"); checkLine(p.rect.y1, "y");
  }

  g.cellActive.assign(g.nx * g.ny, 0);
  g.cellPatch.assign(g.nx * g.ny, -1);
  for (int j = 0; j < g.ny; ++j) {
    double cy = 0.5 * (g.y(j) + g.y(j + 1));
    for (int i = 0; i < g.nx; ++i) {
      double cx = 0.5 * (g.x(i) + g.x(i + 1));
      int pi = g.patchAt(cx, cy, cfg);
      if (pi >= 0) {
        g.cellActive[g.cid(i, j)] = 1;
        g.cellPatch[g.cid(i, j)] = pi;
      }
    }
  }

  int nn = g.nXn() * g.nYn();
  std::vector<unsigned char> used(nn, 0), clamped(nn, 0);
  auto cellOn = [&](int i, int j) -> bool {
    return i >= 0 && j >= 0 && i < g.nx && j < g.ny &&
           g.cellActive[g.cid(i, j)] != 0;
  };
  for (int j = 0; j < g.ny; ++j) {
    for (int i = 0; i < g.nx; ++i) {
      if (!g.cellActive[g.cid(i, j)]) continue;
      used[g.nid(i, j)] = 1; used[g.nid(i + 1, j)] = 1;
      used[g.nid(i + 1, j + 1)] = 1; used[g.nid(i, j + 1)] = 1;
      if (!cellOn(i - 1, j)) {
        clamped[g.nid(i, j)] = 1; clamped[g.nid(i, j + 1)] = 1;
      }
      if (!cellOn(i + 1, j)) {
        clamped[g.nid(i + 1, j)] = 1; clamped[g.nid(i + 1, j + 1)] = 1;
      }
      if (!cellOn(i, j - 1)) {
        clamped[g.nid(i, j)] = 1; clamped[g.nid(i + 1, j)] = 1;
      }
      if (!cellOn(i, j + 1)) {
        clamped[g.nid(i, j + 1)] = 1; clamped[g.nid(i + 1, j + 1)] = 1;
      }
    }
  }

  for (int j = 0; j < g.nYn(); ++j) {
    for (int i = 0; i < g.nXn(); ++i) {
      double px = g.x(i), py = g.y(j);
      for (const ClampSeg& s : cfg.clampSegs)
        if (g.isClampedBySegment(px, py, s)) clamped[g.nid(i, j)] = 1;
      for (const ClampRect& cr : cfg.clampRects)
        if (cr.rect.contains(px, py, 1e-7)) clamped[g.nid(i, j)] = 1;
    }
  }

  g.nodeDof.assign(nn, -1);
  g.nodePatch.assign(nn, -1);
  for (int j = 0; j < g.nYn(); ++j) {
    for (int i = 0; i < g.nXn(); ++i) {
      int id = g.nid(i, j);
      if (!used[id]) continue;
      g.nodePatch[id] = g.patchAt(g.x(i), g.y(j), cfg);
      if (!clamped[id]) g.nodeDof[id] = g.nDof++;
    }
  }
  if (g.nDof == 0) throw std::runtime_error("ref grid has no free DOFs");
  return g;
}

Cplx nodeTension(const RefGrid& g, int nid, int dirAxis, const Config& cfg) {
  int pi = g.nodePatch[nid];
  if (pi < 0) pi = 0;
  const Material& m = cfg.patches[pi].mat;
  double T = dirAxis == 0 ? m.tx : m.ty;  // dirAxis 0: x-face (gradient x)
  return Cplx(T, -m.eta * T);
}

Cplx harmonicMean(Cplx a, Cplx b) {
  Cplx d = a + b;
  if (std::abs(d) < 1e-300) return Cplx(0, 0);
  return Cplx(2.0, 0.0) * a * b / d;
}

SpMatrixC assembleRefA(const RefGrid& g, const Config& cfg, double fHz) {
  const double omega = 2.0 * M_PI * fHz;
  const double Av = g.hx * g.hy;
  std::vector<Eigen::Triplet<Cplx>> trips;
  trips.reserve(static_cast<size_t>(g.nDof) * 9);

  for (int j = 0; j < g.nYn(); ++j) {
    for (int i = 0; i < g.nXn(); ++i) {
      int nid = g.nid(i, j);
      int dn = g.nodeDof[nid];
      if (dn < 0) continue;  // clamped or unused

      int pi = g.nodePatch[nid] >= 0 ? g.nodePatch[nid] : 0;
      const Material& m = cfg.patches[pi].mat;

      // Control-volume inertia / damping (lumped).
      Cplx diag(-m.mu * omega * omega * Av, -m.cvisc * omega * Av);
      auto addDiag = [&](Cplx v) { diag += v; };

      // Four faces: (di,dj,axis,distance factor)
      struct Face { int di, dj, axis; double lenOverH; };
      Face faces[4] = {
          {-1, 0, 0, g.hy / g.hx}, {+1, 0, 0, g.hy / g.hx},
          {0, -1, 1, g.hx / g.hy}, {0, +1, 1, g.hx / g.hy}};

      for (const Face& f : faces) {
        int ni = i + f.di, nj = j + f.dj;
        int nbNid = (ni >= 0 && ni < g.nXn() && nj >= 0 && nj < g.nYn())
                        ? g.nid(ni, nj) : -1;
        if (nbNid >= 0 && g.nodePatch[nbNid] >= 0) {
          Cplx Ta = nodeTension(g, nid, f.axis, cfg);
          Cplx Tb = nodeTension(g, nbNid, f.axis, cfg);
          Cplx Th = harmonicMean(Ta, Tb);
          Cplx gface = Th * f.lenOverH;  // conductance [N/m]
          int dnb = g.nodeDof[nbNid];
          if (dnb >= 0) {
            trips.emplace_back(dn, dnb, -gface);
            addDiag(gface);
          } else {
            // Neighbour is a clamped boundary node (W=0): contributes diagonal.
            addDiag(gface);
          }
        } else {
          // Outside the domain: treat as Dirichlet zero with own coefficient.
          Cplx Ta = nodeTension(g, nid, f.axis, cfg);
          addDiag(Ta * f.lenOverH);
        }
      }
      trips.emplace_back(dn, dn, diag);
    }
  }
  SpMatrixC A(g.nDof, g.nDof);
  A.setFromTriplets(trips.begin(), trips.end());
  A.makeCompressed();
  return A;
}

// Bilinear weights of a point in the uniform grid cell containing it.
bool pointWeights(const RefGrid& g, double x, double y,
                  int& ci, int& cj, double N[4]) {
  if (x < g.x0 - 1e-9 || x > g.x(g.nx) + 1e-9 ||
      y < g.y0 - 1e-9 || y > g.y(g.ny) + 1e-9)
    return false;
  double fx = (x - g.x0) / g.hx;
  double fy = (y - g.y0) / g.hy;
  ci = std::max(0, std::min(g.nx - 1, (int)std::floor(fx)));
  cj = std::max(0, std::min(g.ny - 1, (int)std::floor(fy)));
  double xi = std::max(0.0, std::min(1.0, fx - ci));
  double eta = std::max(0.0, std::min(1.0, fy - cj));
  N[0] = (1 - xi) * (1 - eta);
  N[1] = xi * (1 - eta);
  N[2] = xi * eta;
  N[3] = (1 - xi) * eta;
  return true;
}

Cplx interpRef(const RefGrid& g, const Cplx* u, double x, double y) {
  int ci, cj; double N[4];
  if (!pointWeights(g, x, y, ci, cj, N))
    throw std::runtime_error("ref: point outside grid");
  static const int di[4] = {0, 1, 1, 0};
  static const int dj[4] = {0, 0, 1, 1};
  Cplx w = 0;
  for (int k = 0; k < 4; ++k) {
    int dof = g.nodeDof[g.nid(ci + di[k], cj + dj[k])];
    if (dof >= 0) w += N[k] * u[dof];
  }
  return w;
}

MatrixXC buildRefRHS(const RefGrid& g, const SweepEntry& e) {
  int nc = (int)e.cases.size();
  MatrixXC rhs(g.nDof, nc);
  rhs.setZero();
  for (int c = 0; c < nc; ++c) {
    for (const Load& L : e.cases[c].loads) {
      Cplx coef = Cplx(L.amplitude, 0) * phaseMultiplier(L.phaseDeg);
      if (L.kind == LoadKind::Point) {
        int ci, cj; double N[4];
        if (!pointWeights(g, L.x, L.y, ci, cj, N))
          throw std::runtime_error("ref point load outside grid");
        static const int di[4] = {0, 1, 1, 0};
        static const int dj[4] = {0, 0, 1, 1};
        for (int k = 0; k < 4; ++k) {
          int dof = g.nodeDof[g.nid(ci + di[k], cj + dj[k])];
          if (dof >= 0) rhs(dof, c) += coef * N[k];
        }
      } else {
        // Exact consistent nodal load: integrate the four bilinear shape
        // functions over the overlap of every uniform grid cell with the
        // load rectangle (avoids the ~h-boundary node over-count of a naive
        // "p*h^2 per node" lumping).
        for (int j = 0; j < g.ny; ++j) {
          for (int i = 0; i < g.nx; ++i) {
            double ox0 = std::max(L.rect.x0, g.x(i));
            double ox1 = std::min(L.rect.x1, g.x(i + 1));
            double oy0 = std::max(L.rect.y0, g.y(j));
            double oy1 = std::min(L.rect.y1, g.y(j + 1));
            if (ox1 <= ox0 || oy1 <= oy0) continue;
            double xa = 2 * (ox0 - (g.x(i) + g.x(i + 1)) / 2) / g.hx;
            double xb = 2 * (ox1 - (g.x(i) + g.x(i + 1)) / 2) / g.hx;
            double ya = 2 * (oy0 - (g.y(j) + g.y(j + 1)) / 2) / g.hy;
            double yb = 2 * (oy1 - (g.y(j) + g.y(j + 1)) / 2) / g.hy;
            double Ix0 = (g.hx / 2) * (xb - xa);
            double Ix1 = (g.hx / 2) * 0.5 * (xb * xb - xa * xa);
            double Iy0 = (g.hy / 2) * (yb - ya);
            double Iy1 = (g.hy / 2) * 0.5 * (yb * yb - ya * ya);
            static const double SS[4] = {-1, +1, +1, -1};
            static const double TT[4] = {-1, -1, +1, +1};
            static const int di[4] = {0, 1, 1, 0};
            static const int dj[4] = {0, 0, 1, 1};
            for (int k = 0; k < 4; ++k) {
              double intN = 0.25 * (Ix0 + SS[k] * Ix1) * (Iy0 + TT[k] * Iy1);
              int dof = g.nodeDof[g.nid(i + di[k], j + dj[k])];
              if (dof >= 0) rhs(dof, c) += coef * intN;
            }
          }
        }
      }
    }
  }
  return rhs;
}

}  // namespace

int main(int argc, char** argv) {
  std::string configPath, outPath, maxPath;
  double h = -1.0;
  for (int i = 1; i < argc; ++i) {
    std::string a = argv[i];
    auto next = [&]() -> std::string { return (i + 1 < argc) ? argv[++i] : ""; };
    if (a == "--config") configPath = next();
    else if (a == "--h") h = std::stod(next());
    else if (a == "--out") outPath = next();
    else if (a == "--max-out") maxPath = next();
    else if (a == "--help" || a == "-h") {
      std::cout << "membrane-ref --config <json> --h <grid spacing> --out <csv> "
                   "[--max-out <csv>]\n";
      return 0;
    } else if (!a.empty() && a[0] != '-') {
      if (configPath.empty()) configPath = a;
      else if (outPath.empty()) outPath = a;
    } else {
      std::cerr << "membrane-ref: unknown argument '" << a << "'\n";
      return 2;
    }
  }
  if (configPath.empty() || h <= 0 || outPath.empty()) {
    std::cerr << "usage: membrane-ref --config case.json --h 0.004 --out ref.csv\n";
    return 2;
  }

  try {
    Config cfg = loadConfigFile(configPath);
    RefGrid g = buildRefGrid(cfg, h);
    std::cout << "membrane-ref: grid " << g.nXn() << "x" << g.nYn()
              << " nodes, hx=" << fmtNum(g.hx) << " hy=" << fmtNum(g.hy)
              << ", nDof=" << g.nDof << "\n";

    std::ofstream out(outPath, std::ios::binary | std::ios::trunc);
    if (!out) throw std::runtime_error("cannot write " + outPath);
    out << "freq_hz,case_id,probe_id,x,y,re,im,amp,phase_deg\n";
    std::ofstream maxOut;
    if (!maxPath.empty()) {
      maxOut.open(maxPath, std::ios::binary | std::ios::trunc);
      maxOut << "freq_hz,case_id,max_amp\n";
    }

    for (const SweepEntry& e : cfg.entries) {
      SpMatrixC A = assembleRefA(g, cfg, e.fHz);
      MatrixXC rhs = buildRefRHS(g, e);
      Eigen::SparseLU<SpMatrixC> lu;
      lu.compute(A);
      if (lu.info() != Eigen::Success) {
        std::cerr << "membrane-ref: f=" << e.fHz << " factorization failed\n";
        continue;
      }
      MatrixXC X = lu.solve(rhs);
      if (!X.allFinite()) {
        std::cerr << "membrane-ref: f=" << e.fHz << " non-finite solution\n";
        continue;
      }
      int nc = (int)e.cases.size();
      for (int c = 0; c < nc; ++c) {
        const Cplx* u = X.data() + (Eigen::Index)c * g.nDof;
        const std::string& cid = e.cases[c].id;
        double maxA = 0.0;
        for (int d = 0; d < g.nDof; ++d) maxA = std::max(maxA, std::abs(u[d]));
        if (maxOut) maxOut << fmtNum(e.fHz) << ',' << cid << ',' << fmtNum(maxA) << '\n';
        for (const Probe& p : cfg.probes) {
          Cplx w = interpRef(g, u, p.x, p.y);
          double ph = std::atan2(w.imag(), w.real()) * 180.0 / M_PI;
          out << fmtNum(e.fHz) << ',' << cid << ',' << p.id << ','
              << fmtNum(p.x) << ',' << fmtNum(p.y) << ','
              << fmtNum(w.real()) << ',' << fmtNum(w.imag()) << ','
              << fmtNum(std::abs(w)) << ',' << fmtNum(ph) << '\n';
        }
      }
      out.flush();
      std::cout << "  ref f=" << fmtNum(e.fHz) << " Hz ok (" << nc
                << " cases)\n" << std::flush;
    }
    std::cout << "membrane-ref: wrote " << outPath << "\n";
    return 0;
  } catch (const std::exception& ex) {
    std::cerr << "membrane-ref ERROR: " << ex.what() << "\n";
    return 1;
  }
}

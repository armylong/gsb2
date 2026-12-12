#include "mesh.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace mem {

namespace {

std::vector<double> sortedUniqueLines(std::vector<double> v, double mergeTol) {
  std::sort(v.begin(), v.end());
  std::vector<double> out;
  for (double x : v) {
    if (!std::isfinite(x)) continue;
    if (out.empty()) { out.push_back(x); continue; }
    // Snap near-coincident lines (e.g. independent subdivision grids of
    // overlapping patches) so they cannot create sliver cells. The tolerance
    // is far below any engineering feature scale relevant to the 0.5% target.
    if (std::fabs(x - out.back()) > mergeTol) out.push_back(x);
  }
  return out;
}

double coordTol(double a, double b) {
  return 1e-7 * std::max(1.0, std::max(std::fabs(a), std::fabs(b)));
}

}  // namespace

Mesh buildMesh(const Config& cfg) {
  if (cfg.patches.empty()) throw ConfigError("cannot build mesh: no patches");

  Mesh m;
  std::vector<double> X, Y;

  auto addRectLines = [&](const Rect& r) {
    X.push_back(r.x0); X.push_back(r.x1);
    Y.push_back(r.y0); Y.push_back(r.y1);
  };

  for (const Patch& p : cfg.patches) addRectLines(p.rect);

  // Clamp segment endpoints / line coordinates must become grid lines so that
  // short partial supports are never lost between nodes.
  for (const ClampSeg& s : cfg.clampSegs) {
    if (s.axis == 0) {  // vertical line x = at, y in [from,to]
      X.push_back(s.at);
      Y.push_back(s.from); Y.push_back(s.to);
    } else {             // horizontal line y = at, x in [from,to]
      Y.push_back(s.at);
      X.push_back(s.from); X.push_back(s.to);
    }
  }
  for (const ClampRect& cr : cfg.clampRects) addRectLines(cr.rect);

  // Refine each patch with equal subdivisions no larger than targetH.
  for (const Patch& p : cfg.patches) {
    int ncx = std::max(1, static_cast<int>(std::ceil(p.rect.width() / cfg.targetH - 1e-12)));
    int ncy = std::max(1, static_cast<int>(std::ceil(p.rect.height() / cfg.targetH - 1e-12)));
    for (int k = 1; k < ncx; ++k)
      X.push_back(p.rect.x0 + p.rect.width() * k / ncx);
    for (int k = 1; k < ncy; ++k)
      Y.push_back(p.rect.y0 + p.rect.height() * k / ncy);
  }

  // Merge tolerance scales with the domain span; it snaps only numerically
  // near-duplicate subdivision lines (e.g. overlapping patches refined with
  // different counts) so sliver cells cannot inflate the mesh. At metre scale
  // this is ~1e-5 m, far below the 0.5% accuracy target.
  double xmin = std::numeric_limits<double>::infinity();
  double xmax = -std::numeric_limits<double>::infinity();
  double ymin = xmin, ymax = xmax;
  for (const Patch& p : cfg.patches) {
    xmin = std::min(xmin, p.rect.x0); xmax = std::max(xmax, p.rect.x1);
    ymin = std::min(ymin, p.rect.y0); ymax = std::max(ymax, p.rect.y1);
  }
  double mergeTol = 1e-5 * std::max(xmax - xmin, ymax - ymin);
  if (!(mergeTol > 0)) mergeTol = 1e-9;
  m.xs = sortedUniqueLines(X, mergeTol);
  m.ys = sortedUniqueLines(Y, mergeTol);
  m.nX = static_cast<int>(m.xs.size());
  m.nY = static_cast<int>(m.ys.size());
  if (m.nX < 2 || m.nY < 2)
    throw ConfigError("mesh grid degenerated: need at least two lines per axis");

  int nCellsX = m.nX - 1, nCellsY = m.nY - 1;
  m.cellActive.assign(nCellsX * nCellsY, 0);
  m.cellPatch.assign(nCellsX * nCellsY, -1);

  m.hMin = std::numeric_limits<double>::infinity();
  m.hMax = 0.0;

  for (int j = 0; j < nCellsY; ++j) {
    double cy = 0.5 * (m.ys[j] + m.ys[j + 1]);
    for (int i = 0; i < nCellsX; ++i) {
      double cx = 0.5 * (m.xs[i] + m.xs[i + 1]);
      int hit = -1;
      for (int k = 0; k < static_cast<int>(cfg.patches.size()); ++k) {
        if (cfg.patches[k].rect.contains(cx, cy, 1e-12)) hit = k;  // later wins on overlap
      }
      if (hit >= 0) {
        int id = m.cellId(i, j);
        m.cellActive[id] = 1;
        m.cellPatch[id] = hit;
        ++m.nActiveCells;
        double hx = m.xs[i + 1] - m.xs[i];
        double hy = m.ys[j + 1] - m.ys[j];
        m.hMin = std::min(m.hMin, std::min(hx, hy));
        m.hMax = std::max(m.hMax, std::max(hx, hy));
      }
    }
  }
  if (m.nActiveCells == 0)
    throw ConfigError("mesh contains no active cells: patches do not cover grid");

  int nNodes = m.nX * m.nY;
  std::vector<unsigned char> used(nNodes, 0);
  for (int j = 0; j < nCellsY; ++j) {
    for (int i = 0; i < nCellsX; ++i) {
      if (!m.activeCell(i, j)) continue;
      used[m.nodeId(i, j)] = 1;
      used[m.nodeId(i + 1, j)] = 1;
      used[m.nodeId(i + 1, j + 1)] = 1;
      used[m.nodeId(i, j + 1)] = 1;
    }
  }

  std::vector<unsigned char> clamped(nNodes, 0);

  // Default: clamp every node on the outer boundary of the active union.
  if (cfg.clampOuter) {
    for (int j = 0; j < nCellsY; ++j) {
      for (int i = 0; i < nCellsX; ++i) {
        if (!m.activeCell(i, j)) continue;
        if (!m.activeCell(i - 1, j)) {
          clamped[m.nodeId(i, j)] = 1;
          clamped[m.nodeId(i, j + 1)] = 1;
        }
        if (!m.activeCell(i + 1, j)) {
          clamped[m.nodeId(i + 1, j)] = 1;
          clamped[m.nodeId(i + 1, j + 1)] = 1;
        }
        if (!m.activeCell(i, j - 1)) {
          clamped[m.nodeId(i, j)] = 1;
          clamped[m.nodeId(i + 1, j)] = 1;
        }
        if (!m.activeCell(i, j + 1)) {
          clamped[m.nodeId(i, j + 1)] = 1;
          clamped[m.nodeId(i + 1, j + 1)] = 1;
        }
      }
    }
  }

  // Explicit partial clamp segments (coordinates were inserted as grid lines).
  for (const ClampSeg& s : cfg.clampSegs) {
    for (int j = 0; j < m.nY; ++j) {
      for (int i = 0; i < m.nX; ++i) {
        double x = m.xs[i], y = m.ys[j];
        bool on = false;
        if (s.axis == 0) {
          on = std::fabs(x - s.at) <= coordTol(x, s.at) &&
               y >= s.from - coordTol(y, s.from) &&
               y <= s.to + coordTol(y, s.to);
        } else {
          on = std::fabs(y - s.at) <= coordTol(y, s.at) &&
               x >= s.from - coordTol(x, s.from) &&
               x <= s.to + coordTol(x, s.to);
        }
        if (on) clamped[m.nodeId(i, j)] = 1;
      }
    }
  }
  for (const ClampRect& cr : cfg.clampRects) {
    for (int j = 0; j < m.nY; ++j) {
      for (int i = 0; i < m.nX; ++i) {
        if (cr.rect.contains(m.xs[i], m.ys[j], 1e-7))
          clamped[m.nodeId(i, j)] = 1;
      }
    }
  }

  m.nodeSerial.assign(nNodes, -1);
  m.nodeDof.assign(nNodes, -1);
  int serial = 0;
  for (int id = 0; id < nNodes; ++id) {
    if (used[id]) m.nodeSerial[id] = serial++;
  }
  m.nUsedNodes = serial;

  for (int j = 0; j < m.nY; ++j) {
    for (int i = 0; i < m.nX; ++i) {
      int id = m.nodeId(i, j);
      if (used[id] && !clamped[id]) {
        m.nodeDof[id] = m.nDof++;
        m.dofX.push_back(m.xs[i]);
        m.dofY.push_back(m.ys[j]);
      } else if (used[id] && clamped[id]) {
        ++m.nClampedNodes;
      }
    }
  }

  if (m.nDof == 0)
    throw ConfigError("mesh has no free degrees of freedom: everything is clamped");
  return m;
}

bool Mesh::locate(double x, double y, int& ci, int& cj, double tol) const {
  if (xs.size() < 2 || ys.size() < 2) return false;
  auto interval = [&](const std::vector<double>& L, double v) -> int {
    if (v < L.front() - tol || v > L.back() + tol) return -1;
    size_t k = static_cast<size_t>(
        std::upper_bound(L.begin(), L.end(), v + 1e-12) - L.begin());
    if (k == 0) return 0;
    int idx = static_cast<int>(k) - 1;
    return std::min(idx, static_cast<int>(L.size()) - 2);
  };
  int i0 = interval(xs, x);
  int j0 = interval(ys, y);
  if (i0 < 0 || j0 < 0) return false;
  for (int dj = -1; dj <= 1; ++dj) {
    for (int di = -1; di <= 1; ++di) {
      int i = i0 + di, j = j0 + dj;
      if (!activeCell(i, j)) continue;
      if (x >= xs[i] - tol && x <= xs[i + 1] + tol &&
          y >= ys[j] - tol && y <= ys[j + 1] + tol) {
        ci = i; cj = j;
        return true;
      }
    }
  }
  return false;
}

void Mesh::q4At(int ci, int cj, double x, double y,
                 double N[4], double dNdx[4], double dNdy[4]) const {
  double hx = xs[ci + 1] - xs[ci];
  double hy = ys[cj + 1] - ys[cj];
  double xc = 0.5 * (xs[ci] + xs[ci + 1]);
  double yc = 0.5 * (ys[cj] + ys[cj + 1]);
  double xi = 2.0 * (x - xc) / hx;
  double eta = 2.0 * (y - yc) / hy;
  xi = std::max(-1.0 - 1e-9, std::min(1.0 + 1e-9, xi));
  eta = std::max(-1.0 - 1e-9, std::min(1.0 + 1e-9, eta));

  static const double S[4] = {-1, +1, +1, -1};
  static const double T[4] = {-1, -1, +1, +1};
  for (int k = 0; k < 4; ++k) {
    double sk = S[k], tk = T[k];
    N[k] = 0.25 * (1.0 + sk * xi) * (1.0 + tk * eta);
    dNdx[k] = (0.25 * sk * (1.0 + tk * eta)) * (2.0 / hx);
    dNdy[k] = (0.25 * tk * (1.0 + sk * xi)) * (2.0 / hy);
  }
}

std::complex<double> Mesh::interpolate(const std::complex<double>* u,
                                        double x, double y) const {
  int ci, cj;
  if (!locate(x, y, ci, cj))
    throw std::runtime_error("probe/query point (" + std::to_string(x) + "," +
                             std::to_string(y) + ") is outside the membrane");
  double N[4], dNdx[4], dNdy[4];
  q4At(ci, cj, x, y, N, dNdx, dNdy);
  static const int di[4] = {0, 1, 1, 0};
  static const int dj[4] = {0, 0, 1, 1};
  std::complex<double> w = 0;
  for (int k = 0; k < 4; ++k) {
    int nid = nodeId(ci + di[k], cj + dj[k]);
    int dof = nodeDof[nid];
    if (dof >= 0) w += N[k] * u[dof];
  }
  return w;
}

bool integrateQ4Overlap(const Mesh& m, int ci, int cj, const Rect& R,
                         double intN[4]) {
  double ox0 = std::max(R.x0, m.xs[ci]);
  double ox1 = std::min(R.x1, m.xs[ci + 1]);
  double oy0 = std::max(R.y0, m.ys[cj]);
  double oy1 = std::min(R.y1, m.ys[cj + 1]);
  if (ox1 <= ox0 || oy1 <= oy0) return false;

  double hx = m.xs[ci + 1] - m.xs[ci];
  double hy = m.ys[cj + 1] - m.ys[cj];
  double xc = 0.5 * (m.xs[ci] + m.xs[ci + 1]);
  double yc = 0.5 * (m.ys[cj] + m.ys[cj + 1]);
  double xa = 2.0 * (ox0 - xc) / hx, xb = 2.0 * (ox1 - xc) / hx;
  double ya = 2.0 * (oy0 - yc) / hy, yb = 2.0 * (oy1 - yc) / hy;

  double Ix0 = (hx / 2.0) * (xb - xa);
  double Ix1 = (hx / 2.0) * 0.5 * (xb * xb - xa * xa);
  double Iy0 = (hy / 2.0) * (yb - ya);
  double Iy1 = (hy / 2.0) * 0.5 * (yb * yb - ya * ya);

  static const double S[4] = {-1, +1, +1, -1};
  static const double T[4] = {-1, -1, +1, +1};
  for (int k = 0; k < 4; ++k) {
    double ix = Ix0 + S[k] * Ix1;
    double iy = Iy0 + T[k] * Iy1;
    intN[k] = 0.25 * ix * iy;  // N_k = 1/4 * (1+s xi)(1+t eta)
  }
  return true;
}

}  // namespace mem

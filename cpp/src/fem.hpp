// fem.hpp — plane-stress Q4 finite element model on a tensor grid that
// conforms to the specimen outline, one rectangular hole and two rectangular
// patch zones.
//
// Geometry convention: rectangles are (xmin, xmax, ymin, ymax).
// Stiffness per zone is linear in its own Young's modulus:
//     K(E_base, E_A, E_B) = E_base*K0 + E_A*K1 + E_B*K2
// where each Ki is assembled with unit modulus.
#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <stdexcept>
#include <vector>

#include "linalg.hpp"

#include <array>

namespace fem {

struct Rect {
  double x0 = 0, x1 = 0, y0 = 0, y1 = 0;
};

struct Quadrature {
  double g = 0.0;
  double w = 1.0;
};

// 2x2 Gauss rule on the reference square [-1,1]^2.
inline const Quadrature* gauss2() {
  static const Quadrature q[4] = {
      {-0.5 / std::sqrt(3.0), 1.0}, {0.5 / std::sqrt(3.0), 1.0},
      {-0.5 / std::sqrt(3.0), 1.0}, {0.5 / std::sqrt(3.0), 1.0}};
  return q;
}

// Bilinear shape function derivatives dN/dxi, dN/deta at (xi, eta).
// Node order: (0,0), (1,0), (1,1), (0,1) -> [ll, lr, ur, ul].
inline void shape_deriv(double xi, double eta, double dN[2][4]) {
  dN[0][0] = -0.25 * (1.0 - eta);
  dN[0][1] = 0.25 * (1.0 - eta);
  dN[0][2] = 0.25 * (1.0 + eta);
  dN[0][3] = -0.25 * (1.0 + eta);
  dN[1][0] = -0.25 * (1.0 - xi);
  dN[1][1] = -0.25 * (1.0 + xi);
  dN[1][2] = 0.25 * (1.0 + xi);
  dN[1][3] = 0.25 * (1.0 - xi);
}

struct Mesh {
  double outline_x0 = 0, outline_x1 = 0, outline_y0 = 0, outline_y1 = 0;
  double thickness = 1.0;
  std::vector<double> xg, yg;                       // grid lines
  std::vector<double> coords;                       // 2 per node
  std::vector<std::array<int, 4>> elems;            // node ids
  std::vector<int> zones;                           // 0 base, 1 patch A, 2 patch B
  std::vector<int> emap;                            // (i,j) -> element id or -1

  std::size_t nnodes() const { return coords.size() / 2; }
  std::size_t ndofs() const { return 2 * nnodes(); }
  int nx() const { return static_cast<int>(xg.size()) - 1; }
  int ny() const { return static_cast<int>(yg.size()) - 1; }
  double x(int i) const { return coords[2 * i]; }
  double y(int i) const { return coords[2 * i + 1]; }
  int elem_at(int i, int j) const {
    return emap[static_cast<std::size_t>(j) * nx() + i];
  }
};

// Build a tensor mesh, refining every grid interval to at most `target`.
inline Mesh build_mesh(const Rect& outline, const Rect& hole,
                       const Rect* patches, int npatches, double target,
                       double thickness) {
  Mesh m;
  m.outline_x0 = outline.x0;
  m.outline_x1 = outline.x1;
  m.outline_y0 = outline.y0;
  m.outline_y1 = outline.y1;
  m.thickness = thickness;

  std::vector<double> xs = {outline.x0, outline.x1, hole.x0, hole.x1};
  std::vector<double> ys = {outline.y0, outline.y1, hole.y0, hole.y1};
  for (int p = 0; p < npatches; ++p) {
    xs.push_back(patches[p].x0);
    xs.push_back(patches[p].x1);
    ys.push_back(patches[p].y0);
    ys.push_back(patches[p].y1);
  }
  auto refine = [target](std::vector<double> v, double lo, double hi) {
    std::vector<double> keep;
    for (double d : v)
      if (d >= lo - 1e-9 && d <= hi + 1e-9) keep.push_back(d);
    std::sort(keep.begin(), keep.end());
    keep.erase(std::unique(keep.begin(), keep.end()), keep.end());
    std::vector<double> out;
    out.push_back(keep.front());
    for (std::size_t i = 0; i + 1 < keep.size(); ++i) {
      double a = keep[i], b = keep[i + 1];
      int n = std::max(1, static_cast<int>(std::ceil((b - a) / target - 1e-9)));
      for (int k = 1; k <= n; ++k) out.push_back(a + (b - a) * k / n);
    }
    return out;
  };
  m.xg = refine(xs, outline.x0, outline.x1);
  m.yg = refine(ys, outline.y0, outline.y1);
  const int nx = m.nx(), ny = m.ny();

  std::vector<char> cell_ok(static_cast<std::size_t>(nx) * ny, 1);
  std::vector<int> cell_zone(static_cast<std::size_t>(nx) * ny, 0);
  for (int i = 0; i < nx; ++i) {
    double xc = 0.5 * (m.xg[i] + m.xg[i + 1]);
    for (int j = 0; j < ny; ++j) {
      double yc = 0.5 * (m.yg[j] + m.yg[j + 1]);
      std::size_t c = static_cast<std::size_t>(j) * nx + i;
      if (hole.x0 < xc && xc < hole.x1 && hole.y0 < yc && yc < hole.y1) {
        cell_ok[c] = 0;
        continue;
      }
      for (int p = 0; p < npatches; ++p) {
        if (patches[p].x0 < xc && xc < patches[p].x1 && patches[p].y0 < yc &&
            yc < patches[p].y1) {
          cell_zone[c] = p + 1;
        }
      }
    }
  }

  // Row-major node numbering (j outer, i inner) keeps the stiffness banded.
  std::vector<int> nmap(static_cast<std::size_t>(nx + 1) * (ny + 1), -1);
  for (int j = 0; j < ny; ++j) {
    for (int i = 0; i < nx; ++i) {
      std::size_t c = static_cast<std::size_t>(j) * nx + i;
      if (!cell_ok[c]) continue;
      int nodes[4] = {j * (nx + 1) + i, j * (nx + 1) + i + 1,
                      (j + 1) * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i};
      for (int k = 0; k < 4; ++k) {
        int key = nodes[k];
        if (nmap[key] < 0) {
          nmap[key] = static_cast<int>(m.coords.size() / 2);
          m.coords.push_back(m.xg[key % (nx + 1)]);
          m.coords.push_back(m.yg[key / (nx + 1)]);
        }
      }
    }
  }
  m.emap.assign(static_cast<std::size_t>(nx) * ny, -1);
  for (int j = 0; j < ny; ++j) {
    for (int i = 0; i < nx; ++i) {
      std::size_t c = static_cast<std::size_t>(j) * nx + i;
      if (!cell_ok[c]) continue;
      int key[4] = {j * (nx + 1) + i, j * (nx + 1) + i + 1,
                    (j + 1) * (nx + 1) + i + 1, (j + 1) * (nx + 1) + i};
      std::array<int, 4> e = {nmap[key[0]], nmap[key[1]], nmap[key[2]], nmap[key[3]]};
      m.emap[c] = static_cast<int>(m.elems.size());
      m.elems.push_back(e);
      m.zones.push_back(cell_zone[c]);
    }
  }
  return m;
}

// Unit-modulus plane-stress element stiffness, 8x8, row-major.
inline void element_stiffness(const double xy[4][2], double nu, double t,
                              double Ke[8][8]) {
  for (int a = 0; a < 8; ++a)
    for (int b = 0; b < 8; ++b) Ke[a][b] = 0.0;
  const Quadrature* q = gauss2();
  const double D = 1.0 / (1.0 - nu * nu);
  const double Dm[3][3] = {{D, D * nu, 0.0}, {D * nu, D, 0.0},
                           {0.0, 0.0, D * 0.5 * (1.0 - nu)}};
  for (int gi = 0; gi < 4; ++gi) {
    double xi = q[gi].g, eta = q[gi].g;
    double dN[2][4];
    shape_deriv(xi, eta, dN);
    // Jacobian J = dN * xy.
    double J[2][2] = {{0, 0}, {0, 0}};
    for (int k = 0; k < 4; ++k) {
      J[0][0] += dN[0][k] * xy[k][0];
      J[0][1] += dN[0][k] * xy[k][1];
      J[1][0] += dN[1][k] * xy[k][0];
      J[1][1] += dN[1][k] * xy[k][1];
    }
    double detJ = J[0][0] * J[1][1] - J[0][1] * J[1][0];
    // inverse
    double inv[2][2] = {{J[1][1] / detJ, -J[0][1] / detJ},
                        {-J[1][0] / detJ, J[0][0] / detJ}};
    double dNxy[2][4];
    for (int k = 0; k < 4; ++k) {
      dNxy[0][k] = inv[0][0] * dN[0][k] + inv[0][1] * dN[1][k];
      dNxy[1][k] = inv[1][0] * dN[0][k] + inv[1][1] * dN[1][k];
    }
    double B[3][8] = {{0}};
    for (int k = 0; k < 4; ++k) {
      B[0][2 * k] = dNxy[0][k];
      B[1][2 * k + 1] = dNxy[1][k];
      B[2][2 * k] = dNxy[1][k];
      B[2][2 * k + 1] = dNxy[0][k];
    }
    // Ke += B^T D B detJ t
    double DB[3][8];
    for (int r = 0; r < 3; ++r)
      for (int c = 0; c < 8; ++c) {
        double s = 0;
        for (int k = 0; k < 3; ++k) s += Dm[r][k] * B[k][c];
        DB[r][c] = s;
      }
    double w = detJ * t;
    for (int r = 0; r < 8; ++r)
      for (int c = 0; c < 8; ++c) {
        double s = 0;
        for (int k = 0; k < 3; ++k) s += B[k][r] * DB[k][c];
        Ke[r][c] += s * w;
      }
  }
}

// Finite element model: holds geometric data + unit-zone element matrices.
class Model {
 public:
  Mesh mesh;
  double nu[3] = {0.33, 0.33, 0.33};
  double thickness = 1.0;
  std::size_t band_width = 0;

  Model() = default;

  void init(const Mesh& m, const double nus[3], double t) {
    mesh = m;
    thickness = t;
    for (int i = 0; i < 3; ++i) nu[i] = nus[i];
    nnodes = mesh.nnodes();
    ndofs = 2 * nnodes;
    const std::size_t ne = mesh.elems.size();
    ke.resize(ne);
    elem_zone.resize(ne);
    std::size_t b = 0;
    for (std::size_t e = 0; e < ne; ++e) {
      double xy[4][2];
      int lo = mesh.elems[e][0], hi = mesh.elems[e][0];
      for (int k = 0; k < 4; ++k) {
        int nd = mesh.elems[e][k];
        xy[k][0] = mesh.x(nd);
        xy[k][1] = mesh.y(nd);
        lo = std::min(lo, nd);
        hi = std::max(hi, nd);
      }
      b = std::max(b, static_cast<std::size_t>(hi - lo));
      elem_zone[e] = mesh.zones[e];
      double K8[8][8];
      element_stiffness(xy, nu[mesh.zones[e]], t, K8);
      for (int r = 0; r < 8; ++r)
        for (int c = 0; c < 8; ++c) ke[e][r * 8 + c] = K8[r][c];
    }
    // Bandwidth in DOF index units: element node indices span at most b, so
    // DOFs span at most 2b plus the odd/even offset.
    band_width = 2 * b + 1;
  }

  // Assemble K = sum_z E[z] * Kz into a single band matrix.
  linalg::BandMatrix assemble(const double E[3]) const {
    linalg::BandMatrix A(ndofs, band_width);
    for (std::size_t e = 0; e < mesh.elems.size(); ++e) {
      double s = E[elem_zone[e]];
      const auto& el = mesh.elems[e];
      int dofs[8];
      for (int k = 0; k < 4; ++k) {
        dofs[2 * k] = 2 * el[k];
        dofs[2 * k + 1] = 2 * el[k] + 1;
      }
      for (int r = 0; r < 8; ++r) {
        for (int c = 0; c < 8; ++c) {
          if (dofs[r] < dofs[c]) continue;
          A.add(dofs[r], dofs[r] - dofs[c], s * ke[e][r * 8 + c]);
        }
      }
    }
    return A;
  }

  // Assemble dK/dE_z, the unit-modulus stiffness of zone z alone.
  linalg::BandMatrix assemble_zone(int z) const {
    linalg::BandMatrix A(ndofs, band_width);
    for (std::size_t e = 0; e < mesh.elems.size(); ++e) {
      if (elem_zone[e] != z) continue;
      const auto& el = mesh.elems[e];
      int dofs[8];
      for (int k = 0; k < 4; ++k) {
        dofs[2 * k] = 2 * el[k];
        dofs[2 * k + 1] = 2 * el[k] + 1;
      }
      for (int r = 0; r < 8; ++r)
        for (int c = 0; c < 8; ++c) {
          if (dofs[r] < dofs[c]) continue;
          A.add(dofs[r], dofs[r] - dofs[c], ke[e][r * 8 + c]);
        }
    }
    return A;
  }

  std::size_t nnodes = 0, ndofs = 0;

  // Interpolate a nodal field at a physical point.  Returns false when the
  // point is outside the meshed domain.
  bool interp(const std::vector<double>& u, double px, double py,
              double out[2]) const {
    int i = cell_index(mesh.xg, px);
    int j = cell_index(mesh.yg, py);
    if (i < 0 || j < 0) return false;
    int e = mesh.elem_at(i, j);
    if (e < 0) return false;
    double x0 = mesh.xg[i], x1 = mesh.xg[i + 1];
    double y0 = mesh.yg[j], y1 = mesh.yg[j + 1];
    double xi = (px - x0) / (x1 - x0) * 2.0 - 1.0;
    double eta = (py - y0) / (y1 - y0) * 2.0 - 1.0;
    const double N[4] = {0.25 * (1 - xi) * (1 - eta), 0.25 * (1 + xi) * (1 - eta),
                         0.25 * (1 + xi) * (1 + eta), 0.25 * (1 - xi) * (1 + eta)};
    double sx = 0, sy = 0;
    for (int k = 0; k < 4; ++k) {
      int nd = mesh.elems[e][k];
      sx += N[k] * u[2 * nd];
      sy += N[k] * u[2 * nd + 1];
    }
    out[0] = sx;
    out[1] = sy;
    return true;
  }

 private:
  std::vector<std::array<double, 64>> ke;
  std::vector<int> elem_zone;

  static int cell_index(const std::vector<double>& g, double v) {
    if (v < g.front() - 1e-9 || v > g.back() + 1e-9) return -1;
    if (v <= g.front()) return 0;
    if (v >= g.back()) return static_cast<int>(g.size()) - 2;
    auto it = std::upper_bound(g.begin(), g.end(), v);
    int idx = static_cast<int>(it - g.begin()) - 1;
    return std::max(0, std::min(idx, static_cast<int>(g.size()) - 2));
  }
};
// --- boundary conditions and loads ---------------------------------------- //
enum class Edge { Left, Right, Bottom, Top };

struct EdgeSpec {
  Edge edge = Edge::Left;
  // Optional along-edge segment in the edge's own coordinate (y for vertical
  // edges, x for horizontal edges).  Empty means the whole edge.
  bool has_segment = false;
  double seg_lo = 0.0, seg_hi = 0.0;
};

// Return the node ids that lie on the requested edge (and segment), sorted by
// their position along the edge.
inline void edge_nodes(const Mesh& m, const EdgeSpec& spec, double tol,
                       std::vector<int>& ids, std::vector<double>& coord) {
  ids.clear();
  coord.clear();
  const bool vertical = (spec.edge == Edge::Left || spec.edge == Edge::Right);
  const double target = spec.edge == Edge::Left ? m.outline_x0
                      : spec.edge == Edge::Right ? m.outline_x1
                      : spec.edge == Edge::Bottom ? m.outline_y0
                                                  : m.outline_y1;
  for (std::size_t i = 0; i < m.nnodes(); ++i) {
    double v = vertical ? m.x(static_cast<int>(i)) : m.y(static_cast<int>(i));
    if (std::fabs(v - target) > tol) continue;
    double c = vertical ? m.y(static_cast<int>(i)) : m.x(static_cast<int>(i));
    if (spec.has_segment && (c < spec.seg_lo - tol || c > spec.seg_hi + tol)) continue;
    ids.push_back(static_cast<int>(i));
    coord.push_back(c);
  }
  // insertion sort by coordinate (edge node counts are modest)
  for (std::size_t a = 1; a < ids.size(); ++a) {
    int id = ids[a];
    double c = coord[a];
    std::size_t b = a;
    while (b > 0 && coord[b - 1] > c) {
      ids[b] = ids[b - 1];
      coord[b] = coord[b - 1];
      --b;
    }
    ids[b] = id;
    coord[b] = c;
  }
}

// Consistent nodal load for a uniform traction whose resultant is `total`
// along the unit direction (dirx, diry).
inline void build_load(const Mesh& m, const EdgeSpec& spec, double total,
                       double dirx, double diry, double tol,
                       std::vector<double>& F) {
  std::vector<int> ids;
  std::vector<double> coord;
  edge_nodes(m, spec, tol, ids, coord);
  F.assign(m.ndofs(), 0.0);
  if (ids.empty()) throw std::runtime_error("load edge has no nodes");
  std::vector<double> w(ids.size(), 0.0);
  for (std::size_t k = 0; k + 1 < ids.size(); ++k) {
    double L = coord[k + 1] - coord[k];
    w[k] += 0.5 * L;
    w[k + 1] += 0.5 * L;
  }
  double sum = 0.0;
  for (double v : w) sum += v;
  if (!(sum > 0.0)) throw std::runtime_error("load edge has zero length");
  const double norm = std::hypot(dirx, diry);
  if (!(norm > 0.0)) throw std::runtime_error("load direction has zero magnitude");
  for (std::size_t k = 0; k < ids.size(); ++k) {
    const double f = total * w[k] / sum;
    F[2 * ids[k] + 0] += f * dirx / norm;
    F[2 * ids[k] + 1] += f * diry / norm;
  }
}

// Return the DOF ids constrained by a clamp (both components) on the edge.
inline void build_clamp(const Mesh& m, const EdgeSpec& spec, double tol,
                        std::vector<int>& dofs) {
  std::vector<int> ids;
  std::vector<double> coord;
  edge_nodes(m, spec, tol, ids, coord);
  dofs.clear();
  for (int id : ids) {
    dofs.push_back(2 * id);
    dofs.push_back(2 * id + 1);
  }
}

}  // namespace fem

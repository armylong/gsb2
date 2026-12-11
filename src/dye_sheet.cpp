#include "dye/sheet.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>
#include <string>
#include <utility>

namespace dye {
namespace {

void require(bool condition, const char* message) {
  if (!condition) throw std::invalid_argument(message);
}

bool isFinite(double v) { return std::isfinite(v); }

// Structured grid: nx by ny quadrilateral elements, (nx+1)*(ny+1) nodes.
struct Grid {
  int nx = 0;
  int ny = 0;
  int nwx = 0;  // nodes in x
  int nwy = 0;  // nodes in y
  double dx = 1.0;
  double dy = 1.0;
  Vec2 lo;

  int elementCount() const { return nx * ny; }
  int nodeCount() const { return nwx * nwy; }
  double referenceCellArea() const { return dx * dy; }
  int elementIndex(int i, int j) const { return i + nx * j; }
  int nodeIndex(int i, int j) const { return i + nwx * j; }
  Vec2 nodePosition(int i, int j) const {
    return {lo.x + static_cast<double>(i) * dx, lo.y + static_cast<double>(j) * dy};
  }
  // Local node 0..3 of element (i,j): (i,j), (i+1,j), (i+1,j+1), (i,j+1).
  int elementNode(int e, int local) const {
    const int i = e % nx;
    const int j = e / nx;
    static const int di[4] = {0, 1, 1, 0};
    static const int dj[4] = {0, 0, 1, 1};
    return nodeIndex(i + di[local], j + dj[local]);
  }
  Vec2 elementNodePosition(int e, int local) const {
    const int k = elementNode(e, local);
    return nodePosition(k % nwx, k / nwx);
  }
};

// Bilinear shape functions on the reference square [-1,1]^2.  Local node
// order matches Grid::elementNode: (--), (+-), (++), (-+).
void shape(int a, double xi, double eta, double& N, double& dNdXi, double& dNdEta) {
  const double sx[4] = {-1.0, 1.0, 1.0, -1.0};
  const double sy[4] = {-1.0, -1.0, 1.0, 1.0};
  N = 0.25 * (1.0 + sx[a] * xi) * (1.0 + sy[a] * eta);
  dNdXi = 0.25 * sx[a] * (1.0 + sy[a] * eta);
  dNdEta = 0.25 * sy[a] * (1.0 + sx[a] * xi);
}

}  // namespace

// ---------------------------------------------------------------------------
// Deformations
// ---------------------------------------------------------------------------
AffineDeformation::AffineDeformation(Vec2 center, GradientFn gradient,
                                     TranslationFn translation)
    : center_(center), gradient_(std::move(gradient)), translation_(std::move(translation)) {
  require(static_cast<bool>(gradient_), "AffineDeformation needs a gradient function");
}

Vec2 AffineDeformation::map(Vec2 X, double t) const {
  Vec2 p = center_ + gradient_(t) * (X - center_);
  if (translation_) p += translation_(t);
  return p;
}

Mat2 AffineDeformation::gradient(Vec2, double t) const { return gradient_(t); }

AnalyticDeformation::AnalyticDeformation(MapFn map, double fdStep)
    : map_(std::move(map)), fdStep_(fdStep) {
  require(static_cast<bool>(map_), "AnalyticDeformation needs a map function");
  require(fdStep_ > 0.0, "AnalyticDeformation step must be positive");
}

Vec2 AnalyticDeformation::map(Vec2 X, double t) const { return map_(X, t); }

Mat2 AnalyticDeformation::gradient(Vec2 X, double t) const {
  const Vec2 ex =
      (map_({X.x + fdStep_, X.y}, t) - map_({X.x - fdStep_, X.y}, t)) * (0.5 / fdStep_);
  const Vec2 ey =
      (map_({X.x, X.y + fdStep_}, t) - map_({X.x, X.y - fdStep_}, t)) * (0.5 / fdStep_);
  return Mat2(ex, ey);
}

// ---------------------------------------------------------------------------
// Simulation state
// ---------------------------------------------------------------------------
struct Simulation::Impl {
  Options opt;
  Grid grid;
  std::shared_ptr<const Deformation> deformation;
  std::function<double(Vec2)> initial;
  std::function<double(double)> diffusivityFn;
  std::vector<Vec2> materialProbes;
  std::vector<Vec2> tableProbes;
  double initialDye = 0.0;
  bool initialSet = false;

  // Nodal lumped mass (reference measure) is fixed in time.
  std::vector<double> nodeMass;

  // Geometry at the time the operator was assembled.
  std::vector<double> jacNode;  // det F per node

  // Element stiffness matrices, 16 doubles per element, row-major local 4x4.
  std::vector<double> elemK;
  // Row sums of absolute element entries, used for a stability bound.
  std::vector<double> nodeAbsRow;

  std::vector<double> conc;

  Impl(Options o, std::shared_ptr<const Deformation> d)
      : opt(std::move(o)), deformation(std::move(d)) {
    require(static_cast<bool>(deformation), "Simulation needs a deformation");
    require(opt.nx >= 2 && opt.ny >= 2, "grid must be at least 2 x 2 cells");
    require(opt.reference.width() > 0.0 && opt.reference.height() > 0.0,
            "reference bounds must be non-empty");
    require(opt.dt > 0.0 && isFinite(opt.dt), "dt must be finite and positive");
    require(opt.cfl > 0.0 && opt.cfl <= 1.0, "cfl must be in (0, 1]");
    require(isFinite(opt.t0), "t0 must be finite");
    require(isFinite(opt.diffusivity) && opt.diffusivity >= 0.0,
            "diffusivity must be finite and non-negative");
    grid.nx = opt.nx;
    grid.ny = opt.ny;
    grid.nwx = opt.nx + 1;
    grid.nwy = opt.ny + 1;
    grid.lo = opt.reference.lo;
    grid.dx = opt.reference.width() / static_cast<double>(opt.nx);
    grid.dy = opt.reference.height() / static_cast<double>(opt.ny);
    diffusivityFn = [this](double) { return opt.diffusivity; };

    // Lumped mass: each element contributes one quarter of its reference area
    // to each of its four nodes.
    const double quarter = 0.25 * grid.referenceCellArea();
    nodeMass.assign(static_cast<std::size_t>(grid.nodeCount()), 0.0);
    for (int e = 0; e < grid.elementCount(); ++e) {
      for (int a = 0; a < 4; ++a) {
        nodeMass[static_cast<std::size_t>(grid.elementNode(e, a))] += quarter;
      }
    }
  }

  double diffusivity(double t) const {
    const double D = diffusivityFn(t);
    if (!(D >= 0.0) || !isFinite(D)) {
      throw std::runtime_error("diffusivity must be finite and non-negative");
    }
    return D;
  }

  void computeNodeGeometry(double t) {
    jacNode.resize(static_cast<std::size_t>(grid.nodeCount()));
    for (int j = 0; j < grid.nwy; ++j) {
      for (int i = 0; i < grid.nwx; ++i) {
        const Mat2 F = deformation->gradient(grid.nodePosition(i, j), t);
        const double J = F.det();
        if (!(J > 0.0) || !isFinite(J)) {
          throw std::runtime_error("sheet folded or inverted (det F <= 0) at t=" +
                                   std::to_string(t));
        }
        jacNode[static_cast<std::size_t>(grid.nodeIndex(i, j))] = J;
      }
    }
  }

  // Assemble the finite-element stiffness operator at time t with Q1 shape
  // functions and 2x2 Gauss quadrature.  Row sums of K vanish identically,
  // so the discrete total is conserved exactly and a uniform concentration
  // carries no flux under any rotation, stretch or shear.
  void assemble(double t) {
    computeNodeGeometry(t);
    const double D = diffusivity(t);
    const std::size_t elements = static_cast<std::size_t>(grid.elementCount());
    elemK.assign(elements * 16, 0.0);
    nodeAbsRow.assign(static_cast<std::size_t>(grid.nodeCount()), 0.0);

    const double g = 1.0 / std::sqrt(3.0);
    const double gx[4] = {-g, g, g, -g};
    const double gy[4] = {-g, -g, g, g};
    // Quadrature on the *current* cell: the same Q1 shape functions act on
    // the current nodal positions, so the discrete space deforms with the
    // sheet.  This is what makes the scheme isotropic under rotation and shear
    // and keeps it consistent when elements are stretched.
    double N[4], dXi[4], dEta[4];
    double gxCur[4], gyCur[4];
    for (int e = 0; e < grid.elementCount(); ++e) {
      const std::size_t eo = static_cast<std::size_t>(e) * 16;
      Vec2 xNode[4];
      for (int a = 0; a < 4; ++a) {
        xNode[a] = deformation->map(grid.elementNodePosition(e, a), t);
      }
      for (int q = 0; q < 4; ++q) {
        double xq[2] = {0.0, 0.0};
        for (int a = 0; a < 4; ++a) {
          shape(a, gx[q], gy[q], N[a], dXi[a], dEta[a]);
          xq[0] += N[a] * xNode[a].x;
          xq[1] += N[a] * xNode[a].y;
          gxCur[a] = dXi[a];
          gyCur[a] = dEta[a];
        }
        // Current-space Jacobian of the map xi -> x on this element.
        double j11 = 0.0, j12 = 0.0, j21 = 0.0, j22 = 0.0;
        for (int a = 0; a < 4; ++a) {
          j11 += gxCur[a] * xNode[a].x;
          j12 += gyCur[a] * xNode[a].x;
          j21 += gxCur[a] * xNode[a].y;
          j22 += gyCur[a] * xNode[a].y;
        }
        const double detJ = j11 * j22 - j12 * j21;  // = det F * dx*dy/4
        if (!(detJ > 0.0)) {
          throw std::runtime_error("sheet folded or inverted inside a cell at t=" +
                                   std::to_string(t));
        }
        const double i11 = j22 / detJ, i12 = -j12 / detJ;
        const double i21 = -j21 / detJ, i22 = j11 / detJ;
        // Physical gradients dN/dx = J^-T dN/dxi.
        double dxN[4], dyN[4];
        for (int a = 0; a < 4; ++a) {
          dxN[a] = i11 * gxCur[a] + i21 * gyCur[a];
          dyN[a] = i12 * gxCur[a] + i22 * gyCur[a];
        }
        const double Dq = D;  // scalar diffusivity in current coordinates
        const double w = detJ;  // Gauss weight 1
        for (int a = 0; a < 4; ++a) {
          for (int b = 0; b < 4; ++b) {
            const double val = w * Dq * (dxN[a] * dxN[b] + dyN[a] * dyN[b]);
            elemK[eo + static_cast<std::size_t>(a * 4 + b)] += val;
          }
        }
      }
      for (int a = 0; a < 4; ++a) {
        const int na = grid.elementNode(e, a);
        double row = 0.0;
        for (int b = 0; b < 4; ++b) row += std::abs(elemK[eo + static_cast<std::size_t>(a * 4 + b)]);
        nodeAbsRow[static_cast<std::size_t>(na)] += row;
      }
    }
  }

  // c_new = -(1/m) K c for the assembled operator.  This is the diffusion
  // contribution to d(rho)/dt at the nodes.
  void tendency(const std::vector<double>& rho, std::vector<double>& out) {
    const std::size_t nodes = static_cast<std::size_t>(grid.nodeCount());
    conc.resize(nodes);
    for (std::size_t k = 0; k < nodes; ++k) conc[k] = rho[k] / jacNode[k];
    out.assign(nodes, 0.0);
    const std::size_t elements = static_cast<std::size_t>(grid.elementCount());
    for (std::size_t e = 0; e < elements; ++e) {
      const std::size_t eo = e * 16;
      double localC[4];
      int nodesIdx[4];
      for (int a = 0; a < 4; ++a) {
        nodesIdx[a] = grid.elementNode(static_cast<int>(e), a);
        localC[a] = conc[static_cast<std::size_t>(nodesIdx[a])];
      }
      for (int a = 0; a < 4; ++a) {
        double q = 0.0;
        for (int b = 0; b < 4; ++b) {
          q += elemK[eo + static_cast<std::size_t>(a * 4 + b)] * localC[b];
        }
        out[static_cast<std::size_t>(nodesIdx[a])] -= q;
      }
    }
    for (std::size_t k = 0; k < nodes; ++k) out[k] /= nodeMass[k];
  }

  // Gershgorin-style bound on the per-node rate of the update, including the
  // 1/J factor that converts between amount and concentration.  Ensuring
  // dt * maxRate <= 1 keeps forward Euler positivity preserving.
  double maxRate() const {
    double worst = 0.0;
    for (std::size_t k = 0; k < nodeAbsRow.size(); ++k) {
      worst = std::max(worst, nodeAbsRow[k] / (nodeMass[k] * jacNode[k]));
    }
    return worst;
  }

  double edgeRate(const EdgeCondition& ec, double concentration) const {
    switch (ec.type) {
      case EdgeCondition::Type::Sealed:
        return 0.0;
      case EdgeCondition::Type::Flux:
        return ec.flux;
      case EdgeCondition::Type::Bath:
        return ec.transfer * (ec.bath - concentration);
    }
    return 0.0;
  }

  // Current length of the boundary edge between reference nodes X0 and X1.
  double edgeLength(Vec2 X0, Vec2 X1, double t) const {
    return norm(deformation->map(X1, t) - deformation->map(X0, t));
  }

  struct BoundaryEdge {
    int a;
    int b;
  };

  std::vector<BoundaryEdge> boundaryEdges(Edge e) const {
    std::vector<BoundaryEdge> out;
    switch (e) {
      case Edge::Left:
        for (int j = 0; j < grid.ny; ++j)
          out.push_back({grid.nodeIndex(0, j), grid.nodeIndex(0, j + 1)});
        break;
      case Edge::Right:
        for (int j = 0; j < grid.ny; ++j)
          out.push_back({grid.nodeIndex(grid.nx, j), grid.nodeIndex(grid.nx, j + 1)});
        break;
      case Edge::Bottom:
        for (int i = 0; i < grid.nx; ++i)
          out.push_back({grid.nodeIndex(i, 0), grid.nodeIndex(i + 1, 0)});
        break;
      case Edge::Top:
        for (int i = 0; i < grid.nx; ++i)
          out.push_back({grid.nodeIndex(i, grid.ny), grid.nodeIndex(i + 1, grid.ny)});
        break;
    }
    return out;
  }

  // Apply boundary exchange over one step, using edge lengths at the
  // midpoint time and concentrations at both ends of the step (trapezoidal in
  // time).  The amounts actually crossing are accumulated so that the storage
  // change always matches the recorded net input.  Extraction is capped by
  // the mass available in the boundary nodes.
  void applyEdges(std::vector<double>& rho, const std::vector<double>& concBefore, double t,
                  double dt, double& cumulativeIn, double& cumulativeOut) {
    const double tMid = t + 0.5 * dt;
    for (std::size_t ei = 0; ei < 4; ++ei) {
      const Edge e = static_cast<Edge>(ei);
      const EdgeCondition& ec = opt.edges[ei];
      if (ec.type == EdgeCondition::Type::Sealed) continue;
      const std::vector<BoundaryEdge> edges = boundaryEdges(e);
      for (const BoundaryEdge& be : edges) {
        const Vec2 X0 = nodeRef(be.a);
        const Vec2 X1 = nodeRef(be.b);
        const double lenMid = edgeLength(X0, X1, tMid);
        const double cOld = 0.5 * (concBefore[static_cast<std::size_t>(be.a)] +
                                   concBefore[static_cast<std::size_t>(be.b)]);
        const double cNew =
            0.5 * (rho[static_cast<std::size_t>(be.a)] / jacNode[static_cast<std::size_t>(be.a)] +
                   rho[static_cast<std::size_t>(be.b)] / jacNode[static_cast<std::size_t>(be.b)]);
        const double rate = 0.5 * (edgeRate(ec, cOld) + edgeRate(ec, cNew)) * lenMid;
        double amount = rate * dt;  // total over the edge, into the sheet
        if (amount == 0.0) continue;
        // Distribute half to each end node, capping extraction by locally
        // available mass.
        double parts[2] = {0.5 * amount, 0.5 * amount};
        int ids[2] = {be.a, be.b};
        for (int s = 0; s < 2; ++s) {
          const std::size_t k = static_cast<std::size_t>(ids[s]);
          if (parts[s] < 0.0) {
            const double available = std::max(rho[k], 0.0) * nodeMass[k];
            if (-parts[s] > available) parts[s] = -available;
          }
          if (parts[s] > 0.0) {
            cumulativeIn += parts[s];
          } else if (parts[s] < 0.0) {
            cumulativeOut += -parts[s];
          }
          rho[k] += parts[s] / nodeMass[k];
        }
      }
    }
  }

  Vec2 nodeRef(int node) const { return grid.nodePosition(node % grid.nwx, node / grid.nwx); }

  // Bilinear interpolation of nodal concentration at a reference point.
  double concentrationAtMaterial(const std::vector<double>& rho, Vec2 X) const {
    double fx = (X.x - grid.lo.x) / grid.dx;
    double fy = (X.y - grid.lo.y) / grid.dy;
    fx = std::min(std::max(fx, 0.0), static_cast<double>(grid.nx));
    fy = std::min(std::max(fy, 0.0), static_cast<double>(grid.ny));
    int i0 = static_cast<int>(std::floor(fx));
    int j0 = static_cast<int>(std::floor(fy));
    i0 = std::min(i0, grid.nx);
    j0 = std::min(j0, grid.ny);
    const int i1 = std::min(i0 + 1, grid.nx);
    const int j1 = std::min(j0 + 1, grid.ny);
    const double tx = fx - i0, ty = fy - j0;
    auto cAt = [&](int i, int j) {
      const int k = grid.nodeIndex(i, j);
      return rho[static_cast<std::size_t>(k)] / jacNode[static_cast<std::size_t>(k)];
    };
    const double c00 = cAt(i0, j0), c10 = cAt(i1, j0);
    const double c01 = cAt(i0, j1), c11 = cAt(i1, j1);
    return (1.0 - tx) * (1.0 - ty) * c00 + tx * (1.0 - ty) * c10 +
           (1.0 - tx) * ty * c01 + tx * ty * c11;
  }

  bool insideReference(Vec2 X) const {
    const double tol = 1e-9 * std::max(grid.dx * grid.nx, grid.dy * grid.ny);
    return X.x >= grid.lo.x - tol && X.x <= grid.lo.x + grid.dx * grid.nx + tol &&
           X.y >= grid.lo.y - tol && X.y <= grid.lo.y + grid.dy * grid.ny + tol;
  }

  bool invertMap(Vec2 x, double t, Vec2& result) const {
    auto newton = [&](Vec2 seed, Vec2& out) {
      Vec2 X = seed;
      for (int iter = 0; iter < 80; ++iter) {
        const Vec2 f = deformation->map(X, t) - x;
        if (norm(f) < 1e-13) break;
        const Mat2 F = deformation->gradient(X, t);
        if (std::abs(F.det()) < 1e-14) return false;
        const Vec2 step = F.inverse() * f;
        X -= step;
        if (norm(step) < 1e-14) break;
      }
      if (norm(deformation->map(X, t) - x) > 1e-8) return false;
      if (!insideReference(X)) return false;
      out = X;
      return true;
    };

    Vec2 X;
    if (newton(x, X)) {
      result = X;
      return true;
    }
    constexpr int kSeeds = 4;
    for (int sj = 0; sj < kSeeds; ++sj) {
      for (int si = 0; si < kSeeds; ++si) {
        const Vec2 seed = {
            grid.lo.x + (static_cast<double>(si) + 0.5) * grid.dx * grid.nx / kSeeds,
            grid.lo.y + (static_cast<double>(sj) + 0.5) * grid.dy * grid.ny / kSeeds};
        if (newton(seed, X)) {
          result = X;
          return true;
        }
      }
    }
    return false;
  }

  Sample makeSample(double t, const std::vector<double>& rho, double cumulativeIn,
                    double cumulativeOut) {
    computeNodeGeometry(t);
    const std::size_t elements = static_cast<std::size_t>(grid.elementCount());
    const double quarter = 0.25 * grid.referenceCellArea();
    Sample s;
    s.t = t;
    double total = 0.0;
    double sheetArea = 0.0;
    double cmin = std::numeric_limits<double>::infinity();
    double cmax = -std::numeric_limits<double>::infinity();
    s.cellConcentration.resize(opt.storeFields ? elements : 0);
    s.cellJacobian.resize(opt.storeFields ? elements : 0);
    s.cellCurrentArea.resize(opt.storeFields ? elements : 0);
    for (std::size_t k = 0; k < rho.size(); ++k) total += rho[k] * nodeMass[k];

    // Cell reporting: mass in the cell and its current area, so the reported
    // concentration is per unit of current area.
    const double g = 1.0 / std::sqrt(3.0);
    const double gx[4] = {-g, g, g, -g};
    const double gy[4] = {-g, -g, g, g};
    double byArea = 0.0;
    for (int e = 0; e < grid.elementCount(); ++e) {
      const std::size_t eo = static_cast<std::size_t>(e);
      double mass = 0.0;
      for (int a = 0; a < 4; ++a) mass += rho[static_cast<std::size_t>(grid.elementNode(e, a))] * quarter;
      // Current cell area from det F at the quadrature points.
      double area = 0.0;
      for (int q = 0; q < 4; ++q) {
        double Xq = 0.0, Yq = 0.0;
        for (int a = 0; a < 4; ++a) {
          double N, dXi, dEta;
          shape(a, gx[q], gy[q], N, dXi, dEta);
          const Vec2 Xa = grid.elementNodePosition(e, a);
          Xq += N * Xa.x;
          Yq += N * Xa.y;
        }
        const double J = deformation->gradient({Xq, Yq}, t).det();
        area += 0.25 * grid.referenceCellArea() * J;
      }
      const double c = area > 0.0 ? mass / area : 0.0;
      sheetArea += area;
      byArea += c * area;
      cmin = std::min(cmin, c);
      cmax = std::max(cmax, c);
      if (opt.storeFields) {
        s.cellConcentration[eo] = c;
        s.cellJacobian[eo] = area / grid.referenceCellArea();
        s.cellCurrentArea[eo] = area;
      }
    }
    s.totalDye = total;
    s.totalByCurrentArea = byArea;
    s.sheetArea = sheetArea;
    s.initialDye = initialDye;
    s.minConcentration = cmin;
    s.maxConcentration = cmax;
    s.referenceCellArea = grid.referenceCellArea();
    s.cumulativeInput = cumulativeIn;
    s.cumulativeOutput = cumulativeOut;
    for (const Vec2& X : materialProbes) {
      s.materialProbeConcentration.push_back(concentrationAtMaterial(rho, X));
    }
    for (const Vec2& x : tableProbes) {
      Vec2 X;
      if (invertMap(x, t, X)) {
        s.tableProbeConcentration.push_back(concentrationAtMaterial(rho, X));
      } else {
        s.tableProbeConcentration.push_back(offSheetValue());
      }
    }
    return s;
  }
};

// ---------------------------------------------------------------------------
// Public interface
// ---------------------------------------------------------------------------
Simulation::Simulation(Options options, std::shared_ptr<const Deformation> deformation)
    : impl_(std::make_shared<Impl>(std::move(options), std::move(deformation))) {}

void Simulation::setInitialConcentration(std::function<double(Vec2)> concentration) {
  require(static_cast<bool>(concentration), "initial concentration function is empty");
  impl_->initial = std::move(concentration);
  impl_->initialSet = true;
  double total = 0.0;
  for (int j = 0; j < impl_->grid.nwy; ++j) {
    for (int i = 0; i < impl_->grid.nwx; ++i) {
      const Vec2 X = impl_->grid.nodePosition(i, j);
      const double c = impl_->initial(X);
      if (!isFinite(c)) throw std::invalid_argument("initial concentration must be finite");
      if (c < 0.0) throw std::invalid_argument("initial concentration must be non-negative");
      const int k = impl_->grid.nodeIndex(i, j);
      const double J = impl_->deformation->gradient(X, impl_->opt.t0).det();
      if (!(J > 0.0) || !isFinite(J)) {
        throw std::runtime_error("initial deformation is not orientation preserving");
      }
      total += c * J * impl_->nodeMass[static_cast<std::size_t>(k)];
    }
  }
  impl_->initialDye = total;
}

void Simulation::setDiffusivity(double diffusivity) {
  require(isFinite(diffusivity) && diffusivity >= 0.0,
          "diffusivity must be finite and non-negative");
  impl_->diffusivityFn = [diffusivity](double) { return diffusivity; };
}

void Simulation::setDiffusivity(std::function<double(double)> diffusivity) {
  require(static_cast<bool>(diffusivity), "diffusivity function is empty");
  impl_->diffusivityFn = std::move(diffusivity);
}

void Simulation::setEdgeCondition(Edge edge, EdgeCondition condition) {
  impl_->opt.edges[static_cast<std::size_t>(edge)] = condition;
}

void Simulation::addMaterialProbe(Vec2 referencePoint) {
  impl_->materialProbes.push_back(referencePoint);
}

void Simulation::addTableProbe(Vec2 currentPoint) { impl_->tableProbes.push_back(currentPoint); }

const Options& Simulation::options() const { return impl_->opt; }
const Deformation& Simulation::deformation() const { return *impl_->deformation; }

RunResult Simulation::run(double tEnd, const std::vector<double>& sampleTimes) const {
  Impl& s = *impl_;
  const Options& opt = s.opt;
  require(isFinite(tEnd) && tEnd >= opt.t0, "tEnd must be finite and >= t0");
  if (!s.initialSet) {
    throw std::logic_error("setInitialConcentration must be called before run");
  }

  // Requested sample times, sorted and de-duplicated.  The integration
  // schedule below depends only on t0, tEnd, dt and the deformation; it is
  // independent of the readings requested, so adding intermediate samples
  // cannot change a reading at a time both runs share.
  std::vector<double> unique;
  {
    std::vector<double> requested = sampleTimes;
    if (requested.empty()) requested.push_back(tEnd);
    for (double t : requested) {
      require(isFinite(t) && t >= opt.t0 && t <= tEnd, "sample time outside [t0, tEnd]");
    }
    std::sort(requested.begin(), requested.end());
    for (double t : requested) {
      if (unique.empty()) {
        unique.push_back(t);
      } else {
        const double tol = 1e-12 * std::max(1.0, std::abs(t));
        if (t - unique.back() > tol) unique.push_back(t);
      }
    }
  }

  const int nNodes = s.grid.nodeCount();
  const std::size_t n = static_cast<std::size_t>(nNodes);
  std::vector<double> rho(n);
  for (int j = 0; j < s.grid.nwy; ++j) {
    for (int i = 0; i < s.grid.nwx; ++i) {
      const Vec2 X = s.grid.nodePosition(i, j);
      const double J = s.deformation->gradient(X, opt.t0).det();
      rho[static_cast<std::size_t>(s.grid.nodeIndex(i, j))] = s.initial(X) * J;
    }
  }

  double cumulativeIn = 0.0;
  double cumulativeOut = 0.0;
  std::size_t nextSample = 0;
  double minJ = std::numeric_limits<double>::infinity();
  long long substeps = 0;
  std::vector<Sample> byTime(unique.size());

  // Record every requested time <= tNow.  A requested time strictly inside
  // the last step is linearly interpolated between the step endpoints.  Its
  // position does not influence the integration schedule.
  auto record = [&](double tPrev, const std::vector<double>& rhoPrev, double inPrev,
                    double outPrev, double tNow, const std::vector<double>& rhoNow) {
    while (nextSample < unique.size()) {
      const double ts = unique[nextSample];
      const double tolNow = 1e-12 * std::max(1.0, std::abs(tNow));
      if (ts > tNow + tolNow) break;
      const double tolPrev = 1e-12 * std::max(1.0, std::abs(tPrev));
      if (ts <= tPrev + tolPrev || tNow <= tPrev) {
        byTime[nextSample] = s.makeSample(tPrev, rhoPrev, inPrev, outPrev);
      } else if (ts >= tNow - tolNow) {
        byTime[nextSample] = s.makeSample(tNow, rhoNow, cumulativeIn, cumulativeOut);
      } else {
        const double a = (ts - tPrev) / (tNow - tPrev);
        std::vector<double> rint(n);
        for (std::size_t k = 0; k < n; ++k) rint[k] = (1.0 - a) * rhoPrev[k] + a * rhoNow[k];
        byTime[nextSample] =
            s.makeSample(ts, rint, (1.0 - a) * inPrev + a * cumulativeIn,
                         (1.0 - a) * outPrev + a * cumulativeOut);
      }
      ++nextSample;
    }
  };

  std::vector<double> rhoPrev(n), stage1(n), k1(n), k2(n), concBefore(n);
  double prevIn = 0.0, prevOut = 0.0;
  double rhoScale = 0.0;
  for (std::size_t k = 0; k < n; ++k) {
    rhoScale = std::max(rhoScale, std::abs(rho[k]));
  }
  const double negativityLimit = -1e-11 * std::max(1.0, rhoScale);

  auto enforceNonNegative = [&](std::vector<double>& field) {
    for (std::size_t k = 0; k < n; ++k) {
      if (field[k] < 0.0) {
        if (field[k] < negativityLimit) {
          throw std::runtime_error(
              "negative dye amount beyond round-off: diffusivity or edge extraction "
              "is too strong for an explicit step");
        }
        field[k] = 0.0;
      }
    }
  };

  s.assemble(opt.t0);
  record(opt.t0, rho, 0.0, 0.0, opt.t0, rho);

  double t = opt.t0;
  while (t < tEnd) {
    double dt = std::min(opt.dt, tEnd - t);
    if (!(dt > 0.0)) break;

    // Pick a step satisfying the explicit stability limit of the assembled
    // operators at both ends.  The limit depends only on t, dt and the
    // deformation, never on requested sample times.
    for (int attempt = 0; attempt < 12; ++attempt) {
      s.assemble(t);
      const double rateStart = s.maxRate();
      s.assemble(t + dt);
      const double rateEnd = s.maxRate();
      const double rate = std::max(rateStart, rateEnd);
      if (!isFinite(rate) || rate <= 0.0) break;
      const double limit = opt.cfl / rate;
      if (dt <= limit * (1.0 + 1e-12)) break;
      dt = std::max(limit, dt * 0.5);
      if (!(dt > 0.0)) throw std::runtime_error("could not determine a stable time step");
    }

    rhoPrev = rho;
    prevIn = 0.0;
    prevOut = 0.0;

    // SSP-RK2 (Heun) with the diffusion operator frozen at the step ends.
    // Boundary exchange is applied after diffusion; the amounts it moves to
    // and from the sheet are the only source of total-dye change.
    s.assemble(t);
    s.tendency(rho, k1);
    for (std::size_t k = 0; k < n; ++k) stage1[k] = rho[k] + dt * k1[k];
    enforceNonNegative(stage1);

    s.assemble(t + dt);
    s.tendency(stage1, k2);
    for (std::size_t k = 0; k < n; ++k) rho[k] = 0.5 * rho[k] + 0.5 * (stage1[k] + dt * k2[k]);
    enforceNonNegative(rho);

    // Boundary exchange is anchored on the start-of-step geometry, the same
    // one used to compute the pre-diffusion concentrations.
    s.computeNodeGeometry(t);
    const bool anyEdge = opt.edges[0].type != EdgeCondition::Type::Sealed ||
                         opt.edges[1].type != EdgeCondition::Type::Sealed ||
                         opt.edges[2].type != EdgeCondition::Type::Sealed ||
                         opt.edges[3].type != EdgeCondition::Type::Sealed;
    for (std::size_t k = 0; k < n; ++k) {
      minJ = std::min(minJ, s.jacNode[k]);
      concBefore[k] = rhoPrev[k] / s.jacNode[k];
    }
    if (anyEdge) {
      const double inBefore = cumulativeIn;
      const double outBefore = cumulativeOut;
      s.applyEdges(rho, concBefore, t, dt, cumulativeIn, cumulativeOut);
      // Amounts attributed to the interior of this step, so a sample
      // interpolated inside it still satisfies the balance to round-off.
      prevIn = cumulativeIn - inBefore;
      prevOut = cumulativeOut - outBefore;
    }

    const double tOld = t;
    const double tNext = (tEnd - t <= dt * (1.0 + 1e-12)) ? tEnd : t + dt;
    t = tNext;
    ++substeps;
    record(tOld, rhoPrev, cumulativeIn - prevIn, cumulativeOut - prevOut, t, rho);
  }

  RunResult result;
  result.t0 = opt.t0;
  result.tEnd = tEnd;
  result.initialDye = s.initialDye;
  result.minJacobian = minJ;
  result.substeps = substeps;
  result.samples.reserve(unique.size());
  for (std::size_t i = 0; i < unique.size(); ++i) result.samples.push_back(std::move(byTime[i]));

  if (!sampleTimes.empty()) {
    std::vector<Sample> ordered;
    ordered.reserve(sampleTimes.size());
    for (double req : sampleTimes) {
      const double tol = 1e-12 * std::max(1.0, std::abs(req));
      std::size_t idx = 0;
      while (idx + 1 < unique.size() && unique[idx + 1] <= req + tol) ++idx;
      ordered.push_back(result.samples[idx]);
    }
    result.samples = std::move(ordered);
  }
  return result;
}

RunResult Simulation::run(double tEnd, double sampleTime) const {
  return run(tEnd, std::vector<double>{sampleTime});
}

}  // namespace dye

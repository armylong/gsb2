#include "torsion/solver.hpp"

#include <Eigen/Sparse>
#include <Eigen/SparseCholesky>

#include <algorithm>
#include <cmath>
#include <limits>
#include <map>

namespace torsion {

namespace {

// 7-point Dunavant rule (exact for polynomial degree 5), weights sum to 1.
struct QuadPoint {
    double l0, l1, l2, w;
};
const QuadPoint kQuad7[7] = {
    {1.0 / 3.0, 1.0 / 3.0, 1.0 / 3.0, 0.225},
    {0.059715871789770, 0.470142064105115, 0.470142064105115, 0.132394152788506},
    {0.470142064105115, 0.059715871789770, 0.470142064105115, 0.132394152788506},
    {0.470142064105115, 0.470142064105115, 0.059715871789770, 0.132394152788506},
    {0.797426985353087, 0.101286507323456, 0.101286507323456, 0.125939180544827},
    {0.101286507323456, 0.797426985353087, 0.101286507323456, 0.125939180544827},
    {0.101286507323456, 0.101286507323456, 0.797426985353087, 0.125939180544827},
};

struct Shape {
    double N[6];
    double gx[6];
    double gy[6];
};

// P2 triangle with local nodes [v0,v1,v2,m01,m12,m20].
Shape evalShape(double l0, double l1, double l2, const double dlx[3], const double dly[3]) {
    Shape s;
    s.N[0] = l0 * (2 * l0 - 1);
    s.N[1] = l1 * (2 * l1 - 1);
    s.N[2] = l2 * (2 * l2 - 1);
    s.N[3] = 4 * l0 * l1;
    s.N[4] = 4 * l1 * l2;
    s.N[5] = 4 * l2 * l0;
    s.gx[0] = (4 * l0 - 1) * dlx[0];
    s.gy[0] = (4 * l0 - 1) * dly[0];
    s.gx[1] = (4 * l1 - 1) * dlx[1];
    s.gy[1] = (4 * l1 - 1) * dly[1];
    s.gx[2] = (4 * l2 - 1) * dlx[2];
    s.gy[2] = (4 * l2 - 1) * dly[2];
    s.gx[3] = 4 * (l0 * dlx[1] + l1 * dlx[0]);
    s.gy[3] = 4 * (l0 * dly[1] + l1 * dly[0]);
    s.gx[4] = 4 * (l1 * dlx[2] + l2 * dlx[1]);
    s.gy[4] = 4 * (l1 * dly[2] + l2 * dly[1]);
    s.gx[5] = 4 * (l2 * dlx[0] + l0 * dlx[2]);
    s.gy[5] = 4 * (l2 * dly[0] + l0 * dly[2]);
    return s;
}

struct ElementGeometry {
    double x[3];
    double y[3];
    double area = 0.0;
    double dlx[3];
    double dly[3];
};

ElementGeometry elementGeometry(const TriMesh& mesh, const std::array<int, 3>& t) {
    ElementGeometry g;
    for (int i = 0; i < 3; ++i) {
        g.x[i] = mesh.nodes[t[i]].x;
        g.y[i] = mesh.nodes[t[i]].y;
    }
    const double a2 = (g.x[1] - g.x[0]) * (g.y[2] - g.y[0]) -
                      (g.x[2] - g.x[0]) * (g.y[1] - g.y[0]);
    g.area = 0.5 * std::abs(a2);
    // The mesh is stored counter-clockwise, so a2 > 0.
    const double inv = a2 >= 0 ? 1.0 / (2.0 * g.area) : -1.0 / (2.0 * g.area);
    g.dlx[0] = (g.y[1] - g.y[2]) * inv;
    g.dlx[1] = (g.y[2] - g.y[0]) * inv;
    g.dlx[2] = (g.y[0] - g.y[1]) * inv;
    g.dly[0] = (g.x[2] - g.x[1]) * inv;
    g.dly[1] = (g.x[0] - g.x[2]) * inv;
    g.dly[2] = (g.x[1] - g.x[0]) * inv;
    return g;
}

// P2 connectivity: corner nodes keep the P1 index, midpoints are appended.
void buildP2(const TriMesh& mesh, NodalField& field) {
    field.triNodes.assign(mesh.tris.size(), {-1, -1, -1, -1, -1, -1});
    field.p1Count = mesh.nodes.size();
    std::map<std::pair<int, int>, int> mids;
    auto mid = [&](int a, int b) {
        const int lo = std::min(a, b), hi = std::max(a, b);
        auto it = mids.find({lo, hi});
        if (it != mids.end()) return it->second;
        const int id = static_cast<int>(field.p1Count + mids.size());
        mids.emplace(std::make_pair(lo, hi), id);
        return id;
    };
    for (std::size_t i = 0; i < mesh.tris.size(); ++i) {
        const auto& t = mesh.tris[i];
        field.triNodes[i] = {t[0], t[1], t[2], mid(t[0], t[1]), mid(t[1], t[2]), mid(t[2], t[0])};
    }
    field.p1Node.resize(field.p1Count + mids.size());
    for (std::size_t i = 0; i < field.p1Count; ++i) field.p1Node[i] = static_cast<int>(i);
    for (const auto& kv : mids) field.p1Node[kv.second] = kv.first.first;
}

struct Grad2 {
    double wx = 0.0;
    double wy = 0.0;
};

Grad2 gradient(const std::array<int, 6>& tn, const std::vector<double>& w, const double L[3],
               const ElementGeometry& g) {
    const Shape s = evalShape(L[0], L[1], L[2], g.dlx, g.dly);
    Grad2 out;
    for (int i = 0; i < 6; ++i) {
        out.wx += w[tn[i]] * s.gx[i];
        out.wy += w[tn[i]] * s.gy[i];
    }
    return out;
}

// 3-point Gauss rule on an edge (exact for degree 5 in one dimension).
const double kEdgeGp[3] = {0.5 * (1.0 - std::sqrt(0.6)), 0.5, 0.5 * (1.0 + std::sqrt(0.6))};
const double kEdgeGw[3] = {5.0 / 18.0, 8.0 / 18.0, 5.0 / 18.0};

// Uniform-grid point location for stress queries.
class TriangleLocator {
public:
    void build(const TriMesh& mesh) {
        mesh_ = &mesh;
        bbox_ = BBox{};
        for (const auto& p : mesh.nodes) bbox_.expand(p);
        const double w = std::max(bbox_.maxx - bbox_.minx, 1e-300);
        const double h = std::max(bbox_.maxy - bbox_.miny, 1e-300);
        const double target =
            std::sqrt(w * h / std::max<double>(1.0, static_cast<double>(mesh.tris.size())));
        cell_ = std::max(target, 1e-300);
        nx_ = std::max(1, static_cast<int>(std::ceil(w / cell_)) + 1);
        ny_ = std::max(1, static_cast<int>(std::ceil(h / cell_)) + 1);
        while (static_cast<long long>(nx_) * ny_ > 4000000) {
            cell_ *= 1.5;
            nx_ = std::max(1, static_cast<int>(std::ceil(w / cell_)) + 1);
            ny_ = std::max(1, static_cast<int>(std::ceil(h / cell_)) + 1);
        }
        buckets_.assign(static_cast<std::size_t>(nx_) * ny_, {});
        for (std::size_t i = 0; i < mesh.tris.size(); ++i) {
            for (int v : mesh.tris[i]) {
                const Vec2& p = mesh.nodes[v];
                const int ix = clamp(static_cast<int>((p.x - bbox_.minx) / cell_), nx_);
                const int iy = clamp(static_cast<int>((p.y - bbox_.miny) / cell_), ny_);
                auto& b = buckets_[static_cast<std::size_t>(iy) * nx_ + ix];
                if (b.empty() || b.back() != static_cast<int>(i)) b.push_back(static_cast<int>(i));
            }
        }
    }

    int locate(const Vec2& p) const {
        if (!mesh_) return -1;
        const int ix = clamp(static_cast<int>((p.x - bbox_.minx) / cell_), nx_);
        const int iy = clamp(static_cast<int>((p.y - bbox_.miny) / cell_), ny_);
        auto check = [&](int k) {
            const auto& t = mesh_->tris[k];
            const Vec2 a = mesh_->nodes[t[0]], b = mesh_->nodes[t[1]], c = mesh_->nodes[t[2]];
            const double area2 = std::abs(cross(b - a, c - a));
            const double eps = -1e-12 * std::max(area2, 1e-300);
            return cross(b - a, p - a) >= eps && cross(c - b, p - b) >= eps &&
                   cross(a - c, p - c) >= eps;
        };
        for (int rad = 0; rad < std::max(nx_, ny_); ++rad) {
            for (int j = iy - rad; j <= iy + rad; ++j) {
                for (int i = ix - rad; i <= ix + rad; ++i) {
                    if (std::max(std::abs(i - ix), std::abs(j - iy)) != rad) continue;
                    if (i < 0 || j < 0 || i >= nx_ || j >= ny_) continue;
                    for (int k : buckets_[static_cast<std::size_t>(j) * nx_ + i])
                        if (check(k)) return k;
                }
            }
        }
        for (std::size_t k = 0; k < mesh_->tris.size(); ++k)
            if (check(static_cast<int>(k))) return static_cast<int>(k);
        return -1;
    }

private:
    static int clamp(int v, int n) { return v < 0 ? 0 : (v >= n ? n - 1 : v); }
    const TriMesh* mesh_ = nullptr;
    BBox bbox_;
    double cell_ = 1.0;
    int nx_ = 1, ny_ = 1;
    std::vector<std::vector<int>> buckets_;
};

bool barycentric(const TriMesh& mesh, int tri, const Vec2& p, double L[3]) {
    const Vec2 a = mesh.nodes[mesh.tris[tri][0]];
    const Vec2 b = mesh.nodes[mesh.tris[tri][1]];
    const Vec2 c = mesh.nodes[mesh.tris[tri][2]];
    const double det = cross(b - a, c - a);
    if (std::abs(det) < 1e-300) return false;
    const double l1 = cross(p - a, c - a) / det;
    const double l2 = cross(b - a, p - a) / det;
    L[0] = 1.0 - l1 - l2;
    L[1] = l1;
    L[2] = l2;
    return true;
}

}  // namespace

bool sampleStress(const TriMesh& mesh, const NodalField& field, const SectionGeometry& geom,
                  const Vec2& p, StressSample& out) {
    TriangleLocator loc;
    loc.build(mesh);
    const int tri = loc.locate(p);
    if (tri < 0) return false;
    const ElementGeometry g = elementGeometry(mesh, mesh.tris[tri]);
    double L[3];
    if (!barycentric(mesh, tri, p, L)) return false;
    const Grad2 grad = gradient(field.triNodes[tri], field.warping, L, g);
    out.position = p;
    out.triangle = tri;
    out.gValue = geom.shearModulusRegion(mesh.triRegion[tri]);
    out.tauXZ = out.gValue * (grad.wx - p.y);
    out.tauYZ = out.gValue * (grad.wy + p.x);
    out.tauMag = std::hypot(out.tauXZ, out.tauYZ);
    out.distanceToBoundary = geom.distanceToBoundary(p);
    out.boundaryKind = geom.boundaryKindAt(p, 1e-9 * std::max(1.0, geom.bbox().diagonal()));
    out.conditionProxy = std::sqrt(2.0 * g.area) / std::max(1e-300, out.distanceToBoundary);
    return true;
}

SolveResult solveTorsion(const SectionGeometry& geom, const TriMesh& meshIn,
                         const SolveOptions& options) {
    SolveResult res;
    if (meshIn.tris.empty()) {
        res.message = "empty mesh";
        return res;
    }
    NodalField& field = res.field;
    // Work in a frame whose origin is the section's area centroid.  This makes
    // J, the torque identities and the boundary equilibrium independent of the
    // user's choice of coordinate origin.
    const Vec2 origin = geom.centroid();
    TriMesh shifted = meshIn;
    for (auto& p : shifted.nodes) p -= origin;
    const TriMesh& local = shifted;
    buildP2(local, field);
    const int nNodes = static_cast<int>(field.p1Node.size());

    std::vector<Eigen::Triplet<double>> triplets;
    triplets.reserve(local.tris.size() * 36);
    Eigen::VectorXd f = Eigen::VectorXd::Zero(nNodes);
    double Ip = 0.0;

    for (std::size_t k = 0; k < local.tris.size(); ++k) {
        const ElementGeometry g = elementGeometry(local, local.tris[k]);
        const double G = geom.shearModulusRegion(local.triRegion[k]);
        const auto& tn = field.triNodes[k];
        double Ke[6][6] = {{0}};
        double fe[6] = {0};
        for (int q = 0; q < 7; ++q) {
            const Shape s = evalShape(kQuad7[q].l0, kQuad7[q].l1, kQuad7[q].l2, g.dlx, g.dly);
            const double xq = kQuad7[q].l0 * g.x[0] + kQuad7[q].l1 * g.x[1] + kQuad7[q].l2 * g.x[2];
            const double yq = kQuad7[q].l0 * g.y[0] + kQuad7[q].l1 * g.y[1] + kQuad7[q].l2 * g.y[2];
            const double wq = kQuad7[q].w * g.area * G;
            for (int i = 0; i < 6; ++i) {
                for (int j = 0; j < 6; ++j)
                    Ke[i][j] += wq * (s.gx[i] * s.gx[j] + s.gy[i] * s.gy[j]);
                fe[i] += wq * (yq * s.gx[i] - xq * s.gy[i]);
            }
        }
        for (int i = 0; i < 6; ++i) {
            for (int j = 0; j < 6; ++j) triplets.emplace_back(tn[i], tn[j], Ke[i][j]);
            f[tn[i]] += fe[i];
        }
        Ip += G * (g.area / 6.0) *
              (g.x[0] * g.x[0] + g.x[1] * g.x[1] + g.x[2] * g.x[2] + g.x[0] * g.x[1] +
               g.x[1] * g.x[2] + g.x[2] * g.x[0] + g.y[0] * g.y[0] + g.y[1] * g.y[1] +
               g.y[2] * g.y[2] + g.y[0] * g.y[1] + g.y[1] * g.y[2] + g.y[2] * g.y[0]);
    }

    // Pin node 0: only the constant of w is affected, and every reported
    // quantity is invariant under w -> w + const.
    {
        std::vector<Eigen::Triplet<double>> filtered;
        filtered.reserve(triplets.size());
        for (const auto& t : triplets) {
            if (t.row() == 0 || t.col() == 0) {
                if (t.row() == 0 && t.col() == 0) filtered.emplace_back(0, 0, 1.0);
                continue;
            }
            filtered.push_back(t);
        }
        triplets.swap(filtered);
        f[0] = 0.0;
    }

    Eigen::SparseMatrix<double> K(nNodes, nNodes);
    K.setFromTriplets(triplets.begin(), triplets.end());
    Eigen::SimplicialLDLT<Eigen::SparseMatrix<double>> solver;
    solver.compute(K);
    if (solver.info() != Eigen::Success) {
        res.message = "stiffness factorisation failed";
        return res;
    }
    const Eigen::VectorXd wv = solver.solve(f);
    if (solver.info() != Eigen::Success) {
        res.message = "linear solve failed";
        return res;
    }
    field.warping.assign(nNodes, 0.0);
    for (int i = 0; i < nNodes; ++i) field.warping[i] = wv[i];

    // ---- Torque audit: three independent identities ---------------------
    TorqueAudit audit;
    double twoU = 0.0;
    double tArea = 0.0;
    for (std::size_t k = 0; k < local.tris.size(); ++k) {
        const ElementGeometry g = elementGeometry(local, local.tris[k]);
        const double G = geom.shearModulusRegion(local.triRegion[k]);
        const auto& tn = field.triNodes[k];
        for (int q = 0; q < 7; ++q) {
            const Shape s = evalShape(kQuad7[q].l0, kQuad7[q].l1, kQuad7[q].l2, g.dlx, g.dly);
            const double xq = kQuad7[q].l0 * g.x[0] + kQuad7[q].l1 * g.x[1] + kQuad7[q].l2 * g.x[2];
            const double yq = kQuad7[q].l0 * g.y[0] + kQuad7[q].l1 * g.y[1] + kQuad7[q].l2 * g.y[2];
            const double wq = kQuad7[q].w * g.area;
            double wx = 0.0, wy = 0.0;
            for (int i = 0; i < 6; ++i) {
                wx += field.warping[tn[i]] * s.gx[i];
                wy += field.warping[tn[i]] * s.gy[i];
            }
            twoU += wq * G * (wx * wx + wy * wy);
            const double txz = G * (wx - yq);
            const double tyz = G * (wy + xq);
            tArea += wq * (xq * tyz - yq * txz);
        }
    }
    audit.strainEnergy2U = twoU;
    audit.jEnergy = Ip - twoU;
    audit.tArea = tArea;

    // ---- Boundary equilibrium audit -------------------------------------
    // The shear traction on a lateral surface with in-plane normal n is
    // z-directed:  t_z = tau_xz n_x + tau_yz n_y = G (dw/dn - (y n_x - x n_y)).
    // For the exact solution every lateral surface is traction free, so both
    // t_z and its resultant over each closed surface vanish.  The same
    // convention applies to the outer boundary, hole walls and slit walls.
    // On a material interface the two one-sided tractions must cancel.
    struct GroupAudit {
        int kind = 0;
        double netNormal = 0.0;  // integral of t_z ds over the closed surface
        double flux = 0.0;       // oint w dw/dn ds (diagnostic only)
        double tn2 = 0.0;        // int t_z^2 ds
        double tnMax = 0.0;
        double t2 = 0.0;         // int |t|^2 ds (scale)
        double length = 0.0;
    };
    std::map<std::pair<int, int>, GroupAudit> groups;
    double flux = 0.0;
    // The flux identity for the discrete field is
    //   int G |grad w|^2 dA = oint_free G w dw/dn ds,
    // i.e. only the free surfaces appear in the surface integral.  For
    // piecewise G the same identity is obtained by summing the outward flux of
    // every subdomain; the two one-sided interface fluxes cancel only when the
    // discrete traction is continuous, so including them makes the identity
    // exact for the discrete solution and turns any residual jump into a
    // visible error.  Each edge is integrated from each adjacent triangle
    // (one for a free-surface edge, two for an interface edge).
    for (const auto& e : local.edges) {
        if (!e.boundary) continue;
        {
            const int tri = e.leftTri >= 0 ? e.leftTri : e.rightTri;
            if (tri < 0) continue;
            const ElementGeometry g = elementGeometry(local, local.tris[tri]);
            const auto& tn = field.triNodes[tri];
            int la = -1, lb = -1, ia = -1, ib = -1;
            for (int m = 0; m < 3; ++m) {
                const int a = local.tris[tri][m], b = local.tris[tri][(m + 1) % 3];
                if ((a == e.a && b == e.b) || (a == e.b && b == e.a)) {
                    ia = a;
                    ib = b;
                }
                if (local.tris[tri][m] == e.a) la = m;
                if (local.tris[tri][m] == e.b) lb = m;
            }
            if (la < 0 || lb < 0 || ia < 0) continue;
            const Vec2 pa = local.nodes[e.a], pb = local.nodes[e.b];
            const Vec2 tangent = local.nodes[ib] - local.nodes[ia];
            // Outward normal of *this* triangle; the two interface triangles
            // traverse the edge in opposite directions, so their normals are
            // opposite and their flux contributions must cancel.
            const Vec2 nrm = normalized(Vec2(tangent.y, -tangent.x));
            const double G = geom.shearModulusRegion(local.triRegion[tri]);
            GroupAudit* gaPtr = nullptr;
            if (e.boundary) {
                GroupAudit& ga = groups[std::make_pair(e.kind, e.group)];
                ga.kind = e.kind;
                ga.length += e.length;
                gaPtr = &ga;
            }
            for (int q = 0; q < 3; ++q) {
                double L[3] = {0.0, 0.0, 0.0};
                L[la] = 1.0 - kEdgeGp[q];
                L[lb] = kEdgeGp[q];
                const Shape s = evalShape(L[0], L[1], L[2], g.dlx, g.dly);
                double wx = 0.0, wy = 0.0, wq = 0.0;
                for (int i = 0; i < 6; ++i) {
                    wx += field.warping[tn[i]] * s.gx[i];
                    wy += field.warping[tn[i]] * s.gy[i];
                    wq += field.warping[tn[i]] * s.N[i];
                }
                const Vec2 x = pa + (pb - pa) * kEdgeGp[q];
                const double txz = G * (wx - x.y);
                const double tyz = G * (wy + x.x);
                const double wlen = kEdgeGw[q] * e.length;
                const double dndn = wx * nrm.x + wy * nrm.y;
                flux += G * wlen * wq * dndn;
                if (gaPtr) {
                    const double tnz = txz * nrm.x + tyz * nrm.y;
                    gaPtr->netNormal += wlen * tnz;
                    gaPtr->tn2 += wlen * tnz * tnz;
                    gaPtr->tnMax = std::max(gaPtr->tnMax, std::abs(tnz));
                    gaPtr->t2 += wlen * (txz * txz + tyz * tyz);
                    gaPtr->flux += G * wlen * wq * dndn;
                }
            }
        }
    }
    for (const auto& kv : groups) {
        const auto& ga = kv.second;
        // Resultant of the z-directed traction has no in-plane components on a
        // lateral surface; the meaningful equilibrium check is that t_z
        // integrates to zero (and, pointwise, that it vanishes at all).
        if (kv.first.first < 0) continue;  // interface group; not a free surface
        const bool open = kv.first.first == static_cast<int>(BoundaryKind::SlitWall);
        res.boundaryGroups.push_back(BoundaryGroupAudit{
            kv.first.first, kv.first.second, open, ga.netNormal,
            std::sqrt(ga.tn2 / std::max(1e-300, ga.length)), ga.tnMax,
            std::sqrt(ga.tn2 / std::max(1e-300, ga.t2)), ga.length});
    }
    {
        double tn2 = 0.0, t2 = 0.0, tnMax = 0.0;
        for (const auto& kv : groups) {
            if (kv.first.first < 0) continue;
            tn2 += kv.second.tn2;
            t2 += kv.second.t2;
            tnMax = std::max(tnMax, kv.second.tnMax);
        }
        res.surfaceForceResidual = std::sqrt(tn2 / std::max(1e-300, t2));
        res.maxSurfaceNormalTraction = tnMax;
    }
    const double sectionSize = std::max(geom.bbox().diagonal(), 1e-300);

    // Interface traction continuity.  With one common normal n (the left
    // triangle's outward normal) the z-directed traction is
    //   t_z = G (dw/dn - (y n_x - x n_y)).
    // Traction continuity t_z^+ = t_z^- implies
    //   G^+ dw/dn^+ - G^- dw/dn^- = (G^+ - G^-) (y n_x - x n_y),
    // i.e. the normal flux jumps by a known geometric amount; only the
    // residual of this condition is an error.
    {
        InterfaceAudit auditOne;
        auditOne.group = 0;
        double maxJump = 0.0;
        double sumJumpSq = 0.0;
        for (const auto& e : local.edges) {
            if (!e.interface || e.leftTri < 0 || e.rightTri < 0) continue;
            // Common normal from the left triangle.
            const ElementGeometry gL = elementGeometry(local, local.tris[e.leftTri]);
            const auto& tnL = field.triNodes[e.leftTri];
            int la = -1, lb = -1, ia = -1, ib = -1;
            for (int m = 0; m < 3; ++m) {
                const int a = local.tris[e.leftTri][m], b = local.tris[e.leftTri][(m + 1) % 3];
                if ((a == e.a && b == e.b) || (a == e.b && b == e.a)) {
                    ia = a;
                    ib = b;
                }
                if (local.tris[e.leftTri][m] == e.a) la = m;
                if (local.tris[e.leftTri][m] == e.b) lb = m;
            }
            if (la < 0 || lb < 0 || ia < 0) continue;
            const Vec2 pa = local.nodes[e.a], pb = local.nodes[e.b];
            const Vec2 tangent = local.nodes[ib] - local.nodes[ia];
            const Vec2 nrm = normalized(Vec2(tangent.y, -tangent.x));
            // Local barycentric coordinates of the edge vertices in each tri.
            int laR[2] = {-1, -1};
            for (int m = 0; m < 3; ++m) {
                if (local.tris[e.rightTri][m] == e.a) laR[0] = m;
                if (local.tris[e.rightTri][m] == e.b) laR[1] = m;
            }
            if (laR[0] < 0 || laR[1] < 0) continue;
            const ElementGeometry gR = elementGeometry(local, local.tris[e.rightTri]);
            const auto& tnR = field.triNodes[e.rightTri];
            const double GL = geom.shearModulusRegion(local.triRegion[e.leftTri]);
            const double GR = geom.shearModulusRegion(local.triRegion[e.rightTri]);
            for (int q = 0; q < 3; ++q) {
                double LL[3] = {0.0, 0.0, 0.0};
                LL[la] = 1.0 - kEdgeGp[q];
                LL[lb] = kEdgeGp[q];
                double LR[3] = {0.0, 0.0, 0.0};
                LR[laR[0]] = 1.0 - kEdgeGp[q];
                LR[laR[1]] = kEdgeGp[q];
                const Shape sL = evalShape(LL[0], LL[1], LL[2], gL.dlx, gL.dly);
                const Shape sR = evalShape(LR[0], LR[1], LR[2], gR.dlx, gR.dly);
                double wxL = 0.0, wyL = 0.0, wxR = 0.0, wyR = 0.0;
                for (int i = 0; i < 6; ++i) {
                    wxL += field.warping[tnL[i]] * sL.gx[i];
                    wyL += field.warping[tnL[i]] * sL.gy[i];
                    wxR += field.warping[tnR[i]] * sR.gx[i];
                    wyR += field.warping[tnR[i]] * sR.gy[i];
                }
                const Vec2 x = pa + (pb - pa) * kEdgeGp[q];
                const double gterm = x.y * nrm.x - x.x * nrm.y;
                // Exact jump of the normal flux: G^+ dn^+ - G^- dn^- = (G^+ -
                // G^-) * gterm.  The residual below must vanish.
                const double dnL = wxL * nrm.x + wyL * nrm.y;
                const double dnR = wxR * nrm.x + wyR * nrm.y;
                const double jj = std::abs(GL * dnL - GR * dnR - (GL - GR) * gterm);
                maxJump = std::max(maxJump, jj);
                sumJumpSq += kEdgeGw[q] * e.length * jj * jj;
            }
            auditOne.interfaceLength += e.length;
        }
        auditOne.maxTractionJump = maxJump;
        auditOne.rmsTractionJump =
            std::sqrt(sumJumpSq / std::max(1e-300, auditOne.interfaceLength));
        res.interfaces.clear();
        if (geom.regionCount() > 0) res.interfaces.push_back(auditOne);
        res.interfaceTractionJump = maxJump;
        res.interfaceScale = std::max(1e-300, res.maxNodalStress);
    }
    // Interface correction for piecewise G.  Integrating by parts separately on
    // each material subdomain produces the extra term
    //   sum_interfaces (G_left - G_right) * oint w (x n_y - y n_x) ds,
    // with n the normal of the left subdomain.  With this term the flux
    // identity equals the stress/energy torque for piecewise materials.  (For
    // a single material it is identically zero.)
    double interfaceFlux = 0.0;
    if (geom.regionCount() > 0) {
        for (const auto& e : local.edges) {
            if (!e.interface || e.leftTri < 0 || e.rightTri < 0) continue;
            const int tri = e.leftTri;
            const ElementGeometry g = elementGeometry(local, local.tris[tri]);
            const auto& tn = field.triNodes[tri];
            int la = -1, lb = -1, ia = -1;
            for (int m = 0; m < 3; ++m) {
                const int a = local.tris[tri][m], b = local.tris[tri][(m + 1) % 3];
                if ((a == e.a && b == e.b) || (a == e.b && b == e.a)) ia = a;
                if (local.tris[tri][m] == e.a) la = m;
                if (local.tris[tri][m] == e.b) lb = m;
            }
            if (la < 0 || lb < 0 || ia < 0) continue;
            const Vec2 pa = local.nodes[e.a], pb = local.nodes[e.b];
            const int iaNext = local.tris[tri][(la + 1) % 3];
            const int ibNext = local.tris[tri][lb];
            (void)ibNext;
            const Vec2 tangent = local.nodes[iaNext] - local.nodes[ia];
            const Vec2 nrm = normalized(Vec2(tangent.y, -tangent.x));
            const double GL = geom.shearModulusRegion(local.triRegion[e.leftTri]);
            const double GR = geom.shearModulusRegion(local.triRegion[e.rightTri]);
            double integ = 0.0;
            for (int q = 0; q < 3; ++q) {
                double L[3] = {0.0, 0.0, 0.0};
                L[la] = 1.0 - kEdgeGp[q];
                L[lb] = kEdgeGp[q];
                const Shape s = evalShape(L[0], L[1], L[2], g.dlx, g.dly);
                double wq = 0.0;
                for (int i = 0; i < 6; ++i) wq += field.warping[tn[i]] * s.N[i];
                const Vec2 x = pa + (pb - pa) * kEdgeGp[q];
                integ += kEdgeGw[q] * e.length * wq * (x.x * nrm.y - x.y * nrm.x);
            }
            interfaceFlux += (GL - GR) * integ;
        }
    }
    audit.tBoundary = Ip - flux + interfaceFlux;
    audit.fluxOuter = 0.0;
    audit.fluxHoles = 0.0;
    audit.fluxSlits = 0.0;
    for (const auto& kv : groups) {
        if (kv.first.first == static_cast<int>(BoundaryKind::Outer))
            audit.fluxOuter += kv.second.flux;
        else if (kv.first.first == static_cast<int>(BoundaryKind::Hole))
            audit.fluxHoles += kv.second.flux;
        else if (kv.first.first == static_cast<int>(BoundaryKind::SlitWall))
            audit.fluxSlits += kv.second.flux;
    }
    audit.fluxTotal = audit.fluxOuter + audit.fluxHoles + audit.fluxSlits;

    // ---- Nodal stress recovery (area weighted, P2 -> P1 corners) --------
    if (options.recoverNodalStress) {
        std::vector<double> sx(nNodes, 0.0), sy(nNodes, 0.0), wsum(nNodes, 0.0);
        for (std::size_t k = 0; k < local.tris.size(); ++k) {
            const ElementGeometry g = elementGeometry(local, local.tris[k]);
            const double G = geom.shearModulusRegion(local.triRegion[k]);
            const auto& tn = field.triNodes[k];
            for (int c = 0; c < 3; ++c) {
                double L[3] = {0.0, 0.0, 0.0};
                L[c] = 1.0;
                const Shape s = evalShape(L[0], L[1], L[2], g.dlx, g.dly);
                double wx = 0.0, wy = 0.0;
                for (int i = 0; i < 6; ++i) {
                    wx += field.warping[tn[i]] * s.gx[i];
                    wy += field.warping[tn[i]] * s.gy[i];
                }
                sx[tn[c]] += g.area * G * (wx - g.y[c]);
                sy[tn[c]] += g.area * G * (wy + g.x[c]);
                wsum[tn[c]] += g.area;
            }
        }
        field.tauXZ.assign(nNodes, 0.0);
        field.tauYZ.assign(nNodes, 0.0);
        for (int i = 0; i < nNodes; ++i) {
            if (wsum[i] > 0.0) {
                field.tauXZ[i] = sx[i] / wsum[i];
                field.tauYZ[i] = sy[i] / wsum[i];
            }
        }
        double mn = std::numeric_limits<double>::infinity();
        double mx = 0.0;
        for (int i = 0; i < static_cast<int>(field.p1Count); ++i) {
            const double mag = std::hypot(field.tauXZ[i], field.tauYZ[i]);
            mn = std::min(mn, mag);
            mx = std::max(mx, mag);
        }
        res.minNodalStress = std::isfinite(mn) ? mn : 0.0;
        res.maxNodalStress = mx;
    }

    // ---- Stress samples at query points --------------------------------
    if (!options.queryPoints.empty()) {
        TriangleLocator loc;
        loc.build(local);
        for (const auto& pWorld : options.queryPoints) {
            // Query points are given in the original frame; the solve runs in
            // the centroid frame.
            const Vec2 p = pWorld - origin;
            const int tri = loc.locate(p);
            if (tri < 0) continue;
            const ElementGeometry g = elementGeometry(local, local.tris[tri]);
            double L[3];
            if (!barycentric(local, tri, p, L)) continue;
            StressSample s;
            s.position = pWorld;
            s.triangle = tri;
            const Grad2 grad = gradient(field.triNodes[tri], field.warping, L, g);
            s.gValue = geom.shearModulusRegion(local.triRegion[tri]);
            s.tauXZ = s.gValue * (grad.wx - p.y);
            s.tauYZ = s.gValue * (grad.wy + p.x);
            s.tauMag = std::hypot(s.tauXZ, s.tauYZ);
            s.distanceToBoundary = geom.distanceToBoundary(p);
            s.boundaryKind = geom.boundaryKindAt(p, 1e-9 * sectionSize);
            s.conditionProxy = std::sqrt(2.0 * g.area) / std::max(1e-300, s.distanceToBoundary);
            res.samples.push_back(s);
        }
    }

    const double jRef = Ip - twoU;
    res.j = jRef;
    res.twist = 1.0;
    if (options.useTorque) {
        if (!(std::abs(jRef) > 0.0)) {
            res.message = "zero torsional rigidity";
            return res;
        }
        res.twist = options.torque / jRef;
    }
    const double scale = res.twist;
    for (auto& s : res.samples) {
        s.tauXZ *= scale;
        s.tauYZ *= scale;
        s.tauMag *= scale;
    }
    for (auto& v : res.field.tauXZ) v *= scale;
    for (auto& v : res.field.tauYZ) v *= scale;
    res.maxNodalStress *= scale;
    res.minNodalStress *= scale;
    for (auto& g : res.boundaryGroups) {
        g.normalTractionRms *= scale;
        g.normalTractionMax *= scale;
    }
    for (auto& g : res.interfaces) {
        g.maxTractionJump *= scale;
        g.rmsTractionJump *= scale;
    }
    res.interfaceTractionJump *= scale;
    res.maxSurfaceNormalTraction *= scale;

    const double t1 = audit.tArea * scale;
    const double t2 = audit.jEnergy * scale;
    const double t3 = audit.tBoundary * scale;
    const double tscale = std::max({std::abs(t1), std::abs(t2), std::abs(t3), 1e-300});
    res.torqueSpread =
        std::max({std::abs(t1 - t2), std::abs(t2 - t3), std::abs(t1 - t3)}) / tscale;
    audit.polarMoment = Ip * scale * scale;
    audit.jReference = options.jReference;
    audit.torqueRequested = options.useTorque ? options.torque : jRef;
    audit.torqueAchieved = res.twist * jRef;
    audit.fluxOuter *= scale;
    audit.fluxHoles *= scale;
    audit.fluxSlits *= scale;
    audit.fluxTotal *= scale;
    // At the reported twist theta, Ip and 2U scale as theta^2 while J and the
    // torque scale linearly / not at all.
    audit.strainEnergy2U = twoU * scale * scale;
    audit.jEnergy = t2;
    audit.tArea = t1;
    audit.tBoundary = t3;
    res.audit = audit;
    res.jLevels[0] = jRef;
    res.ok = true;
    res.message = "ok";
    return res;
}

}  // namespace torsion

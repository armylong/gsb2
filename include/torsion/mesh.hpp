// Mesh generation on top of a constrained Delaunay triangulation.
//
// The point set is graded by distance to the nearest feature (domain boundary,
// slit wall or material interface): h(x) = clamp(grade * dist(x), hmin, hmax).
// Consequently a slit of width w is automatically resolved with elements of
// size O(w) next to its walls, so refining from one mesh level to the next is
// a well-defined operation independent of the slit width.
#ifndef TORSION_MESH_HPP
#define TORSION_MESH_HPP

#include "torsion/geometry.hpp"

#include <CDT.h>

#include <array>
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace torsion {

struct MeshOptions {
    // Largest allowed element size anywhere in the section.
    double hmax = 0.0;  // <=0: derive from bbox (L/16)
    // Smallest allowed element size.  <=0: min(0.25*hmax, 0.45*min slit width)
    double hmin = 0.0;
    // Size gradation: target size = grade * distance-to-feature.
    double grade = 0.8;
    // Optional minimum-angle Ruppert refinement (degrees).  0 disables.
    double qualityAngleDeg = 20.0;
    // Hard cap on generated vertices (safety).
    std::size_t maxVertices = 400000;
    // Levels 0..N-1 scale hmax by 1/2 per level, hmin follows the slit width.
    int level = 0;
    // Laplacian smoothing passes over interior nodes (0 disables).
    int smoothIterations = 0;
    // Background points are kept at least this many cell sizes away from every
    // constraint (prevents near-collinear slivers next to a smooth boundary).
    double clearanceFactor = 0.45;
};

struct MeshEdge {
    int a = -1;
    int b = -1;
    int kind = 0;       // BoundaryKind of this edge's midpoint
    int group = -1;     // hole / slit / region-loop identifier
    int leftRegion = -1;   // region on the left of directed a->b
    int rightRegion = -1;  // region on the right
    int leftTri = -1;      // triangle whose directed edge is a->b
    int rightTri = -1;     // triangle whose directed edge is b->a
    double length = 0.0;
    Vec2 mid;
    bool boundary = false; // only one adjacent triangle (free surface)
    bool interface = false;  // internal edge between two different regions
};

struct TriMesh {
    std::vector<Vec2> nodes;
    std::vector<std::array<int, 3>> tris;
    std::vector<int> triRegion;  // material region index or -1
    std::vector<MeshEdge> edges; // one entry per unique mesh edge
    // For each triangle, its three edges (-1 when absent).
    std::vector<std::array<int, 3>> triEdges;
    // Nodes that lie on a free surface (outer, hole or slit wall), including
    // P2 midpoint nodes (filled by the FEM layer).
    std::vector<int> boundaryNodes;
    MeshOptions options;
    double hmax = 0.0;
    double hmin = 0.0;
    std::size_t triangleCountNearSlit = 0;
};

struct MeshBuildReport {
    bool ok = false;
    std::string message;
    std::size_t inputPoints = 0;
    std::size_t keptTriangles = 0;
    std::size_t prunedTriangles = 0;
    std::size_t refinedVerticesInserted = 0;
    CDT::Unrefined unrefined{};
    double minSlitWidth = 0.0;
    double maxEdgeOnSlitWall = 0.0;
    double minAngleDeg = 0.0;
    double maxAspect = 0.0;
    double areaError = 0.0;      // |mesh area - geometry area| / area
    double momentError = 0.0;    // |mesh polar moment - geometry| / value
};

// Build a mesh for the given geometry at the requested level.
bool buildMesh(const SectionGeometry& geom, const MeshOptions& options, TriMesh& mesh,
               MeshBuildReport* report = nullptr);

// Nested ("red") refinement: every triangle is split into four by joining its
// edge midpoints, and every constrained edge is split in half.  The resulting
// mesh contains the previous one as a sub-complex, so the P2 finite-element
// space is nested and the error decreases monotonically.  This is the
// refinement sequence used for the convergence checks.
bool redRefineMesh(const SectionGeometry& geom, const TriMesh& in, int rounds, TriMesh& out,
                   MeshBuildReport* report = nullptr);

// Number of vertices of the finest level used in a refinement study.
void suggestLevelOptions(const SectionGeometry& geom, int level, MeshOptions& options);

}  // namespace torsion

#endif

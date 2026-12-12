// Torsion of a slender shaft with an arbitrary (possibly multiply connected)
// cross-section.
//
// Prandtl stress function formulation
// ----------------------------------
// With the twist per unit length theta, the warping function w satisfies
//   div(G grad w) = 0                       in A
//   G dw/dn = G (y n_x - x n_y)             on every free surface
// and the stress components are
//   tau_xz = G (dw/dx - y),  tau_yz = G (dw/dy + x).
// The torsional rigidity is
//   J = int_A G (x^2 + y^2) dA - int_A G |grad w|^2 dA  =  Ip - 2 U,
// and the total torque can be computed three independent ways:
//   (1) J       = Ip - 2U                          (energy)
//   (2) T_area  = int_A (x tau_yz - y tau_xz) dA   (section stress)
//   (3) T_bnd   = Ip - oint G w (dw/dn) ds         (surface flux)
// which agree for the exact solution.  Their spread on a given mesh is a
// built-in error indicator.
//
// The unit twist is used internally; a user torque is applied by linear
// scaling theta = T / J.  All reported stresses are per unit G*theta.
#ifndef TORSION_SOLVER_HPP
#define TORSION_SOLVER_HPP

#include "torsion/geometry.hpp"
#include "torsion/mesh.hpp"

#include <array>
#include <cstddef>
#include <string>
#include <vector>

namespace torsion {

// Torsion is invariant under a rigid translation of the section, but the
// formulas below (J = Ip - 2U, the boundary flux, the torque integrals) are
// written with the origin at the shear centre, which for a homogeneous section
// is the area centroid.  The solver therefore always shifts the mesh so the
// centroid is at the origin; the reported stress samples are transformed back.
struct SolveOptions {
    // Either unit twist (theta = 1) or a specific torque.  When torque is set,
    // the twist is derived from the computed J.
    bool useTorque = false;
    double torque = 0.0;
    // Reference rigidity supplied by the caller (for the audit only; 0 means
    // "no reference").
    double jReference = 0.0;
    // Recover stresses at the mesh nodes (P2 element gradients averaged onto
    // the P1 corner nodes).
    bool recoverNodalStress = true;
    // Extra stress sample points (section coordinates).
    std::vector<Vec2> queryPoints;
};

struct StressSample {
    Vec2 position;
    int triangle = -1;
    double tauXZ = 0.0;
    double tauYZ = 0.0;
    double tauMag = 0.0;
    // Signed distance to the closest free surface.
    double distanceToBoundary = 0.0;
    int boundaryKind = -1;
    // Ratio of the local element size to the distance from the free surface;
    // stresses with a large value are sensitive to the local mesh and should
    // not be compared across meshes.
    double conditionProxy = 0.0;
    double gValue = 0.0;
};

struct TorqueAudit {
    double polarMoment = 0.0;      // Ip, with G folded in
    double strainEnergy2U = 0.0;   // 2 int G |grad w|^2
    double jEnergy = 0.0;          // Ip - 2U
    double tArea = 0.0;            // int (x tau_yz - y tau_xz)
    double tBoundary = 0.0;        // Ip - oint G w dw/dn ds
    // Warping-flux terms by surface class (diagnostic; the identity
    // J = Ip - sum_surfaces G*oint(w dw/dn) holds exactly for the discrete
    // solution by construction of the boundary flux above).
    double fluxOuter = 0.0;
    double fluxHoles = 0.0;
    double fluxSlits = 0.0;
    double fluxTotal = 0.0;
    double jReference = 0.0;
    double torqueRequested = 0.0;
    double torqueAchieved = 0.0;
};

// Equilibrium audit of one closed free surface (outer boundary, one hole or
// one slit outline).
//
// On a lateral surface with in-plane normal n the shear traction is z-directed,
// t_z = tau_xz n_x + tau_yz n_y.  For the exact solution of the torsion
// problem every lateral surface is traction free, so both the pointwise
// residual t_z and its resultant over the closed curve must vanish.  This is
// the same equilibrium convention for the outer boundary, hole walls and slit
// walls: none of them may carry a net force, whatever the hole position.
struct BoundaryGroupAudit {
    int kind = 0;    // BoundaryKind
    int group = -1;
    // True when this curve is an open poly-line (a slit outline), not a closed
    // surface.  For an open curve the net normal force need not vanish.
    bool openCurve = false;
    // Integral of the normal traction t_z over the closed surface; must
    // vanish for any closed surface (it does not for an open slit outline,
    // whose two endpoints carry the tip reaction).
    double normalForce = 0.0;
    // RMS and maximum |t_z| over the surface (free-surface condition).
    double normalTractionRms = 0.0;
    double normalTractionMax = 0.0;
    // RMS of |t_z| relative to the RMS shear stress on that surface.
    double normalTractionRelative = 0.0;
    double surfaceLength = 0.0;
};

// Equilibrium audit of one material interface: the two one-sided tractions
// must be equal and opposite, so their sum over the interface must vanish.
struct InterfaceAudit {
    int group = -1;
    double maxTractionJump = 0.0;
    double rmsTractionJump = 0.0;
    double interfaceLength = 0.0;
};

struct NodalField {
    std::vector<double> warping;   // P2 nodal w
    std::vector<double> tauXZ;     // P2 nodal averaged stress (P1 corners)
    std::vector<double> tauYZ;
    std::vector<int> p1Node;       // P2 node -> owning P1 node
    std::vector<std::array<int, 6>> triNodes;
    std::size_t p1Count = 0;
};

struct SolveResult {
    bool ok = false;
    std::string message;
    double twist = 0.0;   // theta used for the reported stress
    double j = 0.0;       // torsional rigidity J
    double gReference = 1.0;
    TorqueAudit audit;
    NodalField field;
    std::vector<StressSample> samples;
    std::vector<BoundaryGroupAudit> boundaryGroups;
    std::vector<InterfaceAudit> interfaces;
    double minNodalStress = 0.0;
    double maxNodalStress = 0.0;
    // Relative spread of the three torque identities (0 = perfect agreement).
    double torqueSpread = 0.0;
    // Largest normal-traction residual on any free surface, relative to the
    // RMS shear stress there.
    double surfaceForceResidual = 0.0;
    // Largest relative traction jump across a material interface.
    double interfaceTractionJump = 0.0;
    // Largest |t_z| on any free surface (in the reported stress units).
    double maxSurfaceNormalTraction = 0.0;
    // Scale used to non-dimensionalise the interface jump (max nodal stress).
    double interfaceScale = 1.0;
    double jLevels[1] = {0.0};
};

// Solve the torsion problem on an already-built mesh.
SolveResult solveTorsion(const SectionGeometry& geom, const TriMesh& mesh,
                         const SolveOptions& options);

// Sample the recovered stress at an arbitrary section point.
bool sampleStress(const TriMesh& mesh, const NodalField& field, const SectionGeometry& geom,
                  const Vec2& p, StressSample& out);

}  // namespace torsion

#endif

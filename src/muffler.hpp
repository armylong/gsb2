// 2D muffler / duct acoustics solver by modal mode-matching.
//
// Geometry: a cascade of uniform rectangular segments. Each segment has
// height h and vertical extent [y0, y0+h]. A closed side branch is simply a
// wider segment whose end step closes on the rigid wall. Air is stationary
// and lossless; all walls rigid (Neumann). Time convention e^{j*w*t}.
#pragma once
#include "linalg.hpp"
#include <string>
#include <vector>

struct Segment {
    double xL = 0, xR = 0;   // axial extent
    double y0 = 0, h = 1;    // cross-section [y0, y0+h]
};

struct Probe {
    double x = 0, y = 0;
};

struct ModeInfo {
    int n;            // mode index (0 = plane)
    double ky, kx;    // transverse and axial wavenumbers
    bool propagating;
    double power;     // outgoing power for the current excitation
    Cplx amp;         // normalized complex amplitude at the port section
    double phase;     // arg(amp), radians
};

struct PortResult {
    std::vector<ModeInfo> modes;
    double totalPower = 0;
};

struct ProbeResult {
    double x, y;
    Cplx pL;          // pressure under left-port excitation
    Cplx pR;          // pressure under right-port excitation
};

struct FreqResult {
    double f;
    int nPropLeft, nPropRight;
    PortResult left, right;        // outgoing waves at the two ports
    double powerBalance;           // |sum(out)-1| relative to 1 W input
    std::vector<ProbeResult> probes;
};

struct SolverConfig {
    double c = 343.0;
    double rho = 1.21;
    int nEvanescent = 40;          // evanescent modes added above propagating set
    std::vector<Segment> segs;
    std::vector<Probe> probes;
};

class MufflerSolver {
public:
    explicit MufflerSolver(const SolverConfig& cfg);

    // Solve one frequency, excitations from both ports (all propagating modes
    // unit-power, one RHS per direction summed into port decomposition).
    FreqResult solve(double f) const;

    // Full scattering matrices at the ports (normalized unit-power basis),
    // ordered [left modes][right modes]. Exposed for reciprocity checks.
    struct Sblocks {
        int mL, mR;
        std::vector<Cplx> SLL, SLR, SRL, SRR; // row-major
    };
    Sblocks scattering(double f) const;

    int nProp(double f, double h) const;

    struct SegData {
    public:
        int M;            // number of modes
        std::vector<double> ky;
        std::vector<Cplx> kx;
        std::vector<char> prop;
        double norm2;     // integral |phi|^2 over section: h for n=0, h/2 else
        double y0, h, L;
        int offU, offV;   // global column offsets
    };

private:
    SolverConfig cfg_;
    std::vector<SegData> sd_;
    int nUnknowns_ = 0;
    int nSeg_ = 0;

    void buildSegData(double f);
    // Coupling matrix C_ab between segment mode sets over overlap [a,b].
    std::vector<Cplx> coupling(const SegData& A, const SegData& B,
                               double a, double b) const;
    // Assemble and factor the block-tridiagonal system; returns layout.
    struct System {
        int n;
        std::unique_ptr<class BlockTridiag> bt;
    };
    System assemble(double f) const;
    // Solve for prescribed unit-power incident mode (dir: -1 left port, +1 right).
    std::vector<Cplx> solveExcitation(const System& sys, int dir, int incMode,
                                      double f) const;
    Cplx pressureAt(const SegData& s, const std::vector<Cplx>& x,
                    double xp, double yp) const;
};

#pragma once

#include "config.h"
#include "grid.h"

#include <cstddef>
#include <functional>
#include <vector>

struct CureSegment {
    double left = 0.0;
    double right = 0.0;
    bool hasLeft = false;
    bool hasRight = false;
};

// One threshold crossing (rising or falling) along a grid line.
struct Crossing {
    bool found = false;
    double pos = 0.0;     // physical position in micrometres
};

struct CureInfo {
    double area = 0.0;
    double fraction = 0.0;
    double xmin = 0.0, xmax = 0.0;
    double zmin = 0.0, zmax = 0.0;
    bool any = false;
    long cells = 0;
};

struct MassAccount {
    double massU = 0.0;
    double massV = 0.0;
    double mass = 0.0;
    double minU = 0.0;
    double minV = 0.0;
    double maxAsymX = 0.0;
    bool symmetryMeasured = false;
};

class Simulation;

// Snapshot callback: called once the state is consistent at an output time.
using SnapshotFn = std::function<void(Simulation &)>;

class Simulation {
public:
    explicit Simulation(const Config &cfg);

    const Grid &grid() const { return grid_; }
    const Config &config() const { return cfg_; }
    const std::vector<double> &u() const { return u_; }
    const std::vector<double> &v() const { return v_; }

    double time() const { return t_; }
    long steps() const { return steps_; }
    double initialMass() const { return initialMass_; }

    double cellU(int i, int j) const { return u_[grid_.index(i, j)]; }
    double cellV(int i, int j) const { return v_[grid_.index(i, j)]; }
    double cellPhi(int i, int j) const;
    double cellPhiAt(double x, double z) const;   // bilinear in cell centres

    // Run every stage in order.  The callback receives the simulation at each
    // stage boundary and at the requested output times.
    void runAll(const SnapshotFn &onSnapshot);

    MassAccount massAccount() const;
    CureInfo cureInfo() const;

    // 50% cure crossings on a row (varying x) or column (varying z).
    CureSegment cureRow(int j) const;
    CureSegment cureColumn(int i) const;

    long positivityRepairs() const { return repairs_; }
    bool lastDiffusionFallback() const { return usedFallback_; }
    double workingBytes() const;
    double lastStageSteps() const { return lastStageSteps_; }
    double lastStageDt() const { return lastStageDt_; }

private:
    void initialize();
    void react(double dt, double itop, double ibot);
    // Generic implicit diffusion along one axis for every line.  theta=0.5 is
    // Crank-Nicolson; the line is redone with theta=1 (backward Euler) if the
    // centred scheme undershoots below zero.
    void diffuseAxis(bool alongX, double dt, double theta);
    bool solveLine(const double *src, double *dst, int n, const double *flux, double theta,
                   double *cprime) const;
    void enforceSymmetry();
    void step(double dt, double itop, double ibot);

    Config cfg_;
    Grid grid_;
    std::vector<double> u_;
    std::vector<double> v_;
    double t_ = 0.0;
    long steps_ = 0;
    long repairs_ = 0;
    bool usedFallback_ = false;
    bool warnedStepCap_ = false;
    double initialMass_ = 0.0;
    bool symmetric_ = false;
    double lastStageSteps_ = 0.0;
    double lastStageDt_ = 0.0;

    // Scratch reused every step; never resized inside the time loop.
    std::vector<double> old_;    // copy of the current line
    std::vector<double> rhs_;    // right-hand side / solution
    std::vector<double> cprime_;
    std::vector<double> flux_;   // face transport coefficients for one line
};

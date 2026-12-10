#pragma once
// solvers.hpp — time integrators for the 2D reaction-diffusion system.
//
// Three production engines are provided:
//   RK4Stepper   : classical 4th-order explicit Runge-Kutta (baseline; its
//                  step size is bounded by the explicit stability limit).
//   SplitStepper : stiff Strang splitting R(dt/2)-D(dt)-R(dt/2). The reaction
//                  half-step is integrated cell-locally with a 2nd-order
//                  L-stable CN+BDF2-Newton scheme (stiff coefficients K of any
//                  size); the diffusion full step is Peaceman-Rachford ADI with
//                  Thomas / cyclic-tridiagonal solves, O(N) per step and
//                  unconditionally stable. Conservative for closed networks.
//   BDFRunner    : fully coupled fixed-step BDF(1..4) + Newton + banded LU,
//                  used for the high-order convergence study, reference
//                  solutions and `integrator=bdf` runs.
#include "linalg.hpp"
#include "models.hpp"

namespace rd {

// Estimate a safe explicit RK4 step from the diffusion spectral bound and the
// largest reaction-Jacobian row-sum norm. RK4's real-axis stability boundary is
// ~2.78; `safety` (<1) adds margin. This is the step the explicit baseline is
// forced to use under strong stiffness.
double explicitStableDt(const Grid& g, const Model& m, double safety = 0.8);

// Maximum over all cells of the infinity (row-sum) norm of dR/du at state u.
double reactionJacRowNormMax(const Grid& g, const Model& m, const Vec& u);

// ---------------------------------------------------------------------------
// Explicit RK4 method-of-lines stepper (4 stages, same 5-point spatial operator).
// ---------------------------------------------------------------------------
class RK4Stepper {
public:
    RK4Stepper(const Grid& g, const Model& m);
    // Advance u by dt. Returns false if a non-finite value appears.
    bool step(Vec& u, double t, double dt);
    long rhsEvals() const { return rhsCount_; }
private:
    void rhs(const Vec& u, double t, Vec& f);
    const Grid& g_;
    const Model& m_;
    int ns_;
    int n_; // g.nNodes()*ns
    Vec k1_, k2_, k3_, k4_, tmp_, scalar_, lap_;
    long rhsCount_ = 0;
};

// ---------------------------------------------------------------------------
// Stiff splitting + ADI stepper.
// ---------------------------------------------------------------------------
class SplitStepper {
public:
    SplitStepper(const Grid& g, const Model& m);
    // One Strang step of length dt starting at physical time t.
    // Returns false on Newton failure / non-finite state.
    bool step(Vec& u, double t, double dt);

    long reactionCellSolves = 0; // number of local reaction micro-solves
    long newtonIterations = 0;    // total Newton iterations inside reactions
    long adiLineSolves = 0;
private:
    void reactionAdvanceCell(Vec& u, double t0, double h);
    void diffusionADI(Vec& u, double dt);
    void lapX(const Vec& field, Vec& out) const;
    void lapY(const Vec& field, Vec& out) const;
    void adiXLine(const Vec& base, const Vec& ly, double D, double a,
                  Vec& outStar);
    void adiYLine(const Vec& star, const Vec& lxStar, double D, double a,
                  Vec& out);

    const Grid& g_;
    const Model& m_;
    int ns_;
    int N_; // grid nodes
    Vec field_, lapDir_, rhsLine_, solLine_, workA_, workB_, workC_;
    Vec star_, lxStar_;
};

// ---------------------------------------------------------------------------
// Generic fully-coupled MOL system for BDF. State vector has n =
// grid.nNodes()*ns entries in the same interleaved layout as the Model.
// ---------------------------------------------------------------------------
struct CoupledSystem {
    int n = 0;
    int kl = 1;
    int ku = 1;
    virtual ~CoupledSystem() = default;
    virtual void rhs(double t, const Vec& u, Vec& f) = 0;
    // Assemble d f / d u into J (banded, structural bandwidths kl/ku).
    virtual void jacobian(BandMatrix& J, double t, const Vec& u) = 0;
    // Optional Dirichlet pinning.
    virtual const VecInt& pinnedIndices() const { static const VecInt empty; return empty; }
    virtual void applyPins(Vec& u, double t) const { (void)u; (void)t; }
    // When true the Jacobian is independent of u/t and is factorized once.
    virtual bool frozenJacobian() const { return false; }
};

class BDFRunner {
public:
    BDFRunner(CoupledSystem& sys, int order = 2);

    // Initialize history with u0 at t0. If preloadPast is non-null, it must
    // contain order-1 states u(t0-dt), ..., u(t0-(order-1)dt) for a fully
    // high-order start (used by the manufactured convergence test whose exact
    // solution is known at negative times).
    void initialize(const Vec& u0, double t0, double dt,
                    const std::vector<Vec>* preloadPast = nullptr);

    // Advance one fixed step; u holds the current state on entry and the new
    // state on exit. Returns false on failure.
    bool step(Vec& u);

    double time() const { return tCur_; }
    int stepIndex() const { return stepIdx_; }
    long newtonIters() const { return newtonIters_; }
    bool usedCachedFactor() const { return cached_; }

private:
    bool newtonSolve(Vec& x, double tNew, int p, const Vec& histTerm);

    CoupledSystem& sys_;
    int order_;
    double dt_ = 0.0;
    double tCur_ = 0.0;
    int stepIdx_ = 0;
    bool preloaded_ = false;
    std::vector<Vec> hist_; // hist_[j-1] = state at tCur-(j-1)dt
    long newtonIters_ = 0;

    // Cached factorization for frozen Jacobians.
    bool cached_ = false;
    std::unique_ptr<BandMatrix> Acache_;
    VecInt pivCache_;
};

// Adapter: wrap a Model + Grid as a CoupledSystem (reaction + 5-point diffusion).
// Used by `rd_solver run <cfg>` with integrator=bdf and by cross-validation.
class ModelCoupledSystem : public CoupledSystem {
public:
    ModelCoupledSystem(const Grid& g, const Model& m);
    void rhs(double t, const Vec& u, Vec& f) override;
    void jacobian(BandMatrix& J, double t, const Vec& u) override;
    const VecInt& pinnedIndices() const override { return pins_; }
    void applyPins(Vec& u, double t) const override;
private:
    const Grid& g_;
    const Model& m_;
    int ns_;
    VecInt pins_;
    Vec scalar_, lap_, jr_;
};

// ---------------------------------------------------------------------------
// Cahn-Hilliard phase-field solver.
//
// Equation (mobility 1, Neumann/no-flux):
//   phi_t = Delta mu,  mu = -eps^2 Delta phi + phi^3 - phi
// Discretized with the energy-stable stabilized semi-implicit scheme
// (convex-splitting / Eyre stabilization, S >= max|f''|/2 on the solution
// range, default S=2):
//   [I + dt eps^2 L^2 - dt S L] phi^{n+1}
//       = phi^n + dt L( (phi^n)^3 - phi^n - S phi^n ).
// The matrix is constant for fixed dt/eps/grid, so it is band-LU factorized
// once and reused. The scheme conserves the discrete mass exactly and makes
// the discrete free energy non-increasing (verified by the self test).
// ---------------------------------------------------------------------------
class CHSolver {
public:
    CHSolver(const Grid& g, double eps, double S);

    // Assemble and factorize the constant matrix for step size dt.
    bool prepare(double dt);
    // Advance one step; phi is in/out (size g.nNodes()).
    bool step(Vec& phi);

    double energy(const Vec& phi) const;
    double mass(const Vec& phi) const;
    int bandWidth() const { return 2 * g_.ny; }

    long solveCount = 0;
    bool factorOk = false;
private:
    void assembleLBand(BandMatrix& L) const;
    const Grid& g_;
    double eps_;
    double S_;
    double dt_ = 0.0;
    BandMatrix A_;
    VecInt piv_;
    Vec gprime_, lq_, rhs_, x_;
};

} // namespace rd

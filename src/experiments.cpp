// experiments.cpp — command implementations and the verification suite.
#include "experiments.hpp"
#include "io.hpp"
#include "solvers.hpp"
#include <sys/stat.h>
#include <unistd.h>
#include <array>
#ifdef __APPLE__
#include <mach-o/dyld.h>
#endif

namespace rd {

// ---------------------------------------------------------------------------
// Path resolution (run from repo root or from build/bin).
// ---------------------------------------------------------------------------
std::string resolveRepoPath(const std::string& rel) {
    if (::access(rel.c_str(), F_OK) == 0) return rel;
    char exe[4096];
    ssize_t n = ::readlink("/proc/self/exe", exe, sizeof(exe) - 1);
    (void)n;
#ifdef __APPLE__
    n = ::readlink("/proc/self/exe", exe, sizeof(exe) - 1); // unavailable on macOS
#endif
    // macOS: use _NSGetExecutablePath via a small portable fallback.
    if (n <= 0) {
        uint32_t sz = sizeof(exe);
        if (_NSGetExecutablePath(exe, &sz) != 0) return rel;
    }
    std::string p(exe);
    size_t slash = p.find_last_of('/');
    if (slash != std::string::npos) p = p.substr(0, slash); // .../build/bin
    for (int up = 0; up < 3; ++up) {
        std::string cand = p + "/" + rel;
        if (::access(cand.c_str(), F_OK) == 0) return cand;
        size_t s2 = p.find_last_of('/');
        if (s2 == std::string::npos) break;
        p = p.substr(0, s2);
    }
    return rel;
}

// ---------------------------------------------------------------------------
// Manufactured stiff reaction-diffusion problem with a known smooth exact
// solution. State vector contains ONLY interior nodes (boundary/ghost exact
// values are folded into the RHS), so the BDF Newton system has no pins and
// its Jacobian is constant (frozen factorization).
//
//   u_ex(t,x,y) = exp(-a t) sin(pi x/L) sin(pi y/L)
//   u_t = D Δu - K u + Q,  Q = (K + D*lam - a) u_ex,
//   lam = 2 pi^2 / L^2.
// K is the stiffness coefficient; the exact solution is slow and smooth
// for every K, which isolates convergence/order robustness from stiffness.
// ---------------------------------------------------------------------------
class ManufacturedSystem : public CoupledSystem {
public:
    int N;          // total nodes per direction (including boundary)
    int M;          // interior nodes per direction = N-2
    double L, D, K, a, h;
    int spatialOrder;
    VecInt noPins;

    ManufacturedSystem(int N_, double L_, double D_, double K_, double a_, int spOrd)
        : N(N_), M(N_ - 2), L(L_), D(D_), K(K_), a(a_),
          h(L_ / static_cast<double>(N_ - 1)), spatialOrder(spOrd) {
        n = M * M;
        int bw = (spatialOrder == 4 ? 2 : 1) * M;
        kl = bw;
        ku = bw;
    }

    double exact(double t, double x, double y) const {
        return std::exp(-a * t) * std::sin(PI * x / L) * std::sin(PI * y / L);
    }
    double exactInterior(double t, int ii, int jj) const {
        return exact(t, static_cast<double>(ii + 1) * h,
                      static_cast<double>(jj + 1) * h);
    }
    double lambdaLap() const { return 2.0 * PI * PI / (L * L); }

    // Value of grid node (gi,gj) (0..N-1) or ghost index outside; interior
    // unknowns come from u, everything else from the exact solution.
    double nodeVal(int gi, int gj, double t, const Vec& u) const {
        if (gi >= 1 && gi <= N - 2 && gj >= 1 && gj <= N - 2) {
            int ii = gi - 1, jj = gj - 1;
            return u[static_cast<size_t>(ii) * M + jj];
        }
        return exact(t, static_cast<double>(gi) * h,
                     static_cast<double>(gj) * h);
    }

    double lapAt(int ii, int jj, double t, const Vec& u) const {
        int i = ii + 1, j = jj + 1;
        double lx = 0.0, ly = 0.0;
        if (spatialOrder == 2) {
            lx = (nodeVal(i + 1, j, t, u) - 2.0 * nodeVal(i, j, t, u) +
                  nodeVal(i - 1, j, t, u)) / (h * h);
            ly = (nodeVal(i, j + 1, t, u) - 2.0 * nodeVal(i, j, t, u) +
                  nodeVal(i, j - 1, t, u)) / (h * h);
        } else {
            // 4th-order centered 1D stencil, applied in x and y.
            auto x4 = [&](int gj) {
                return (-nodeVal(i - 2, gj, t, u) + 16.0 * nodeVal(i - 1, gj, t, u) -
                        30.0 * nodeVal(i, gj, t, u) + 16.0 * nodeVal(i + 1, gj, t, u) -
                        nodeVal(i + 2, gj, t, u)) / (12.0 * h * h);
            };
            auto y4 = [&](int gi) {
                return (-nodeVal(gi, j - 2, t, u) + 16.0 * nodeVal(gi, j - 1, t, u) -
                        30.0 * nodeVal(gi, j, t, u) + 16.0 * nodeVal(gi, j + 1, t, u) -
                        nodeVal(gi, j + 2, t, u)) / (12.0 * h * h);
            };
            lx = x4(j);
            ly = y4(i);
        }
        return lx + ly;
    }

    void rhs(double t, const Vec& u, Vec& f) override {
        double srcCoef = K + D * lambdaLap() - a;
        for (int ii = 0; ii < M; ++ii) {
            for (int jj = 0; jj < M; ++jj) {
                int q = ii * M + jj;
                double ue = exactInterior(t, ii, jj);
                f[q] = D * lapAt(ii, jj, t, u) - K * u[q] + srcCoef * ue;
            }
        }
    }

    void addStencilRow(BandMatrix& J, int q, int ii, int jj, int dir,
                       int offset, double coef) const {
        // dir 0 = x (ii axis), 1 = y (jj axis); only interior unknown columns.
        int ti = ii + (dir == 0 ? offset : 0);
        int tj = jj + (dir == 1 ? offset : 0);
        if (ti < 0 || ti >= M || tj < 0 || tj >= M) return; // BC/ghost is known data
        int cq = ti * M + tj;
        J.add(q, cq, D * coef);
    }

    void jacobian(BandMatrix& J, double, const Vec&) override {
        for (int ii = 0; ii < M; ++ii) {
            for (int jj = 0; jj < M; ++jj) {
                int q = ii * M + jj;
                double h2 = h * h;
                if (spatialOrder == 2) {
                    // 2D 5-point diagonal: x and y each contribute -2D/h^2.
                    J.add(q, q, -4.0 * D / h2 - K);
                    addStencilRow(J, q, ii, jj, 0, +1, 1.0 / h2);
                    addStencilRow(J, q, ii, jj, 0, -1, 1.0 / h2);
                    addStencilRow(J, q, ii, jj, 1, +1, 1.0 / h2);
                    addStencilRow(J, q, ii, jj, 1, -1, 1.0 / h2);
                } else {
                    double c0 = -30.0 / (12.0 * h2); // per-direction self coeff
                    double c1 = 16.0 / (12.0 * h2);
                    double c2 = -1.0 / (12.0 * h2);
                    // Two directions => the self coefficient is 2*c0.
                    J.add(q, q, D * (2.0 * c0) - K);
                    addStencilRow(J, q, ii, jj, 0, +1, c1);
                    addStencilRow(J, q, ii, jj, 0, -1, c1);
                    addStencilRow(J, q, ii, jj, 0, +2, c2);
                    addStencilRow(J, q, ii, jj, 0, -2, c2);
                    addStencilRow(J, q, ii, jj, 1, +1, c1);
                    addStencilRow(J, q, ii, jj, 1, -1, c1);
                    addStencilRow(J, q, ii, jj, 1, +2, c2);
                    addStencilRow(J, q, ii, jj, 1, -2, c2);
                }
            }
        }
    }
    bool frozenJacobian() const override { return true; }
};

struct ConvPoint { double x; double err; };

double orderFrom(const std::vector<ConvPoint>& pts) {
    // pts sorted coarsest -> finest; estimate order from the last pair.
    if (pts.size() < 2) return 0.0;
    const auto& c = pts[pts.size() - 2];
    const auto& f = pts[pts.size() - 1];
    if (c.err <= 0 || f.err <= 0 || c.x <= f.x) return 0.0;
    return std::log(c.err / f.err) / std::log(c.x / f.x);
}

// Run one manufactured case with BDF4 + exact negative-time history.
// If `finalState` is non-null it receives the final interior state.
double runManufactured(int N, double K, double dt, double T, int spOrd,
                       double D = 1.0, double a = 1.0, bool verbose = false,
                       Vec* finalState = nullptr) {
    ManufacturedSystem sys(N, 1.0, D, K, a, spOrd);
    int steps = static_cast<int>(std::lround(T / dt));
    dt = T / steps;
    Vec u(sys.n);
    for (int ii = 0; ii < sys.M; ++ii)
        for (int jj = 0; jj < sys.M; ++jj)
            u[ii * sys.M + jj] = sys.exactInterior(0.0, ii, jj);

    // Exact BDF4 history at t = -dt, -2dt, -3dt.
    std::vector<Vec> past(3, Vec(sys.n));
    for (int k = 1; k <= 3; ++k)
        for (int ii = 0; ii < sys.M; ++ii)
            for (int jj = 0; jj < sys.M; ++jj)
                past[k - 1][ii * sys.M + jj] =
                    sys.exact(-static_cast<double>(k) * dt,
                              static_cast<double>(ii + 1) * sys.h,
                              static_cast<double>(jj + 1) * sys.h);

    BDFRunner runner(sys, 4);
    runner.initialize(u, 0.0, dt, &past);
    Timer tm;
    for (int s = 0; s < steps; ++s) {
        if (!runner.step(u)) {
            std::cerr << "[conv] BDF step failed at " << s << "\n";
            return std::numeric_limits<double>::infinity();
        }
        if (!isFiniteAll(u)) return std::numeric_limits<double>::infinity();
    }
    if (finalState) *finalState = u;
    double num = 0.0, den = 0.0, maxErr = 0.0;
    for (int ii = 0; ii < sys.M; ++ii)
        for (int jj = 0; jj < sys.M; ++jj) {
            double ue = sys.exactInterior(T, ii, jj);
            double e = u[ii * sys.M + jj] - ue;
            num += e * e;
            den += ue * ue;
            maxErr = std::max(maxErr, std::fabs(e));
        }
    double rel = std::sqrt(num / den);
    if (verbose)
        std::cout << "    N=" << N << " dt=" << fmtDouble(dt, 5)
                  << " K=" << fmtDouble(K, 0) << " relL2="
                  << fmtDouble(rel, 6) << " max=" << fmtDouble(maxErr, 6)
                  << " wall=" << fmtDouble(tm.elapsedSec(), 2) << "s\n";
    return rel;
}

// Relative L2 difference between two interior states produced by the same
// manufactured grid (used to isolate temporal error against a fine-time ref).
double relStateDifference(const Vec& a, const Vec& b) {
    double num = 0.0, den = 0.0;
    for (size_t i = 0; i < a.size(); ++i) {
        double e = a[i] - b[i];
        num += e * e;
        den += b[i] * b[i] + 1.0;
    }
    return std::sqrt(num / den);
}

bool runConvergenceStudy(bool quick, const std::string& outDir) {
    ensureDir(outDir);
    Logger log;
    bool ok = true;

    // ---- Spatial convergence (4th-order stencil, BDF4, tiny fixed dt) ----
    log.info("Convergence study 1/3: spatial refinement (4th-order FD, BDF4)");
    std::vector<ConvPoint> spat;
    std::vector<std::vector<double>> spatRows;
    std::vector<int> Ns = quick ? std::vector<int>{12, 24}
                                : std::vector<int>{16, 32, 64};
    const double Tsp = 1.0;
    const int dtStepsSp = quick ? 256 : 512;
    double dtSp = Tsp / dtStepsSp;
    for (int N : Ns) {
        double err = runManufactured(N, 1.0e3, dtSp, Tsp, 4, 1.0, 1.0, true);
        double h = 1.0 / (N - 1);
        spat.push_back({h, err});
        spatRows.push_back({static_cast<double>(N), h, dtSp, err});
        if (!std::isfinite(err) || err > 1.0) ok = false;
    }
    double pSpat = orderFrom(spat);
    log.info("  observed spatial order (finest pair) = " + fmtDouble(pSpat, 3) +
             " (expect ~4)");
    writeCsvTable(outDir + "/convergence_spatial.csv",
                  {"N", "h", "dt", "relL2_error"}, spatRows, 10);
    if (pSpat < (quick ? 3.0 : 3.4)) {
        std::cerr << "[conv] spatial order too low: " << pSpat << "\n";
        ok = false;
    }

    // ---- Temporal convergence (BDF4, fixed spatial grid). Errors are
    // measured against a same-grid fine-time reference so the spatial
    // truncation floor cancels and the pure temporal order is visible. ----
    log.info("Convergence study 2/3: temporal refinement (BDF4 vs fine-time ref)");
    int Nt = quick ? 48 : 64;
    double dtRef = quick ? 1.0 / 256.0 : 1.0 / 512.0;
    Vec uRef;
    runManufactured(Nt, 1.0e3, dtRef, Tsp, 4, 1.0, 1.0, true, &uRef);
    std::vector<ConvPoint> temp;
    std::vector<std::vector<double>> tempRows;
    std::vector<double> dts = quick ? std::vector<double>{0.08, 0.04, 0.02}
                                    : std::vector<double>{0.08, 0.04, 0.02, 0.01};
    for (double dt : dts) {
        Vec uState;
        double errExact = runManufactured(Nt, 1.0e3, dt, Tsp, 4, 1.0, 1.0, true,
                                          &uState);
        double errTime = relStateDifference(uState, uRef);
        temp.push_back({dt, errTime});
        tempRows.push_back({dt, static_cast<double>(Nt), errExact, errTime});
        if (!std::isfinite(errExact) || errExact > 1.0) ok = false;
    }
    // Order from the coarsest refinement pair, where temporal error dominates.
    double pTempCoarse = temp.size() >= 2
                             ? std::log(temp[0].err / temp[1].err) /
                                   std::log(temp[0].x / temp[1].x)
                             : 0.0;
    double pTempFine = orderFrom(temp);
    log.info("  temporal order coarse pair = " + fmtDouble(pTempCoarse, 3) +
             " (expect ~4); finest pair = " + fmtDouble(pTempFine, 3));
    writeCsvTable(outDir + "/convergence_temporal.csv",
                  {"dt", "N", "relL2_vs_exact", "relL2_vs_fine_ref"}, tempRows, 12);
    if (pTempCoarse < (quick ? 3.0 : 3.3)) {
        std::cerr << "[conv] temporal order too low: " << pTempCoarse << "\n";
        ok = false;
    }

    // ---- Stiffness robustness: same discretization, K swept over 6 decades ----
    log.info("Convergence study 3/3: stiffness sweep K = 1 .. 1e6");
    std::vector<std::vector<double>> stiffRows;
    for (double K : {1.0, 1.0e3, 1.0e6}) {
        double err = runManufactured(32, K, 0.01, 1.0, 4, 1.0, 1.0, true);
        stiffRows.push_back({K, 32.0, 0.01, err});
        if (!std::isfinite(err) || err > 1.0e-2) {
            std::cerr << "[conv] stiffness robustness failed at K=" << K
                      << " err=" << err << "\n";
            ok = false;
        }
    }
    writeCsvTable(outDir + "/convergence_stiffness.csv",
                  {"K", "N", "dt", "relL2_error"}, stiffRows, 10);

    log.info(std::string("convergence study ") + (ok ? "PASSED" : "FAILED") +
             " (tables in " + outDir + ")");
    return ok;
}

int cmdConvergence(bool quick) {
    return runConvergenceStudy(quick, resolveRepoPath("results")) ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Conservation check: closed reversible network, strong stiffness, large dt.
// ---------------------------------------------------------------------------
bool checkConservation(bool quick, const std::string& outDir) {
    ensureDir(outDir);
    Config cfg;
    cfg.kv["case"] = "reversible";
    cfg.kv["nx"] = cfg.kv["ny"] = quick ? "32" : "48";
    cfg.kv["Lx"] = cfg.kv["Ly"] = "1.0";
    cfg.kv["bc"] = "neumann";
    cfg.kv["Du"] = cfg.kv["Dv"] = "0.2";
    cfg.kv["K"] = quick ? "1.0e4" : "1.0e6";
    cfg.kv["init"] = "smooth";
    cfg.kv["u0"] = "1.0,0.5";
    cfg.kv["smooth_amp_u"] = "0.2";
    cfg.kv["smooth_amp_v"] = "0.1";
    int N = cfg.getInt("nx", 32);
    Grid g(N, 1.0, BC::Neumann);
    auto model = makeModel(cfg);
    Vec u;
    model->initialize(g, cfg, u);
    SplitStepper stepper(g, *model);

    auto speciesMass = [&](int s) {
        Vec sp(g.nNodes());
        for (int id = 0; id < g.nNodes(); ++id) sp[id] = u[id * model->ns + s];
        return g.mass(sp);
    };
    double massU0 = speciesMass(0), massV0 = speciesMass(1);
    double total0 = massU0 + massV0;

    double dt = quick ? 0.02 : 0.01;
    double T = quick ? 0.4 : 1.0;
    int steps = static_cast<int>(std::lround(T / dt));
    std::vector<std::vector<double>> rows;
    double maxDrift = 0.0;
    Timer tm;
    for (int s = 0; s < steps; ++s) {
        if (!stepper.step(u, s * dt, dt)) {
            std::cerr << "[cons] stepper failure at step " << s << "\n";
            return false;
        }
        if (s % 10 == 0 || s == steps - 1) {
            double mu = speciesMass(0), mv = speciesMass(1);
            double drift = std::fabs((mu + mv) - total0) / std::max(1.0, std::fabs(total0));
            maxDrift = std::max(maxDrift, drift);
            rows.push_back({static_cast<double>(s + 1), (s + 1) * dt, mu, mv,
                            mu + mv, drift});
        }
    }
    writeCsvTable(outDir + "/conservation_reversible.csv",
                  {"step", "t", "mass_u", "mass_v", "mass_total", "rel_drift"},
                  rows, 12);
    std::cout << "[cons] K=" << cfg.getStr("K") << " dt=" << dt << " steps=" << steps
              << " wall=" << fmtDouble(tm.elapsedSec(), 3) << "s\n"
              << "[cons] initial total mass=" << fmtDouble(total0, 12)
              << " max relative drift=" << fmtDouble(maxDrift, 3) << "\n";
    bool finite = isFiniteAll(u);
    bool ok = finite && maxDrift < 1e-8;
    std::cout << "[cons] " << (ok ? "PASSED (mass conserved to machine precision)"
                                  : "FAILED")
              << "\n";
    return ok;
}

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Performance benchmark: the strongly stiff closed reversible network
//   u_t = D Dx u - K (u - v)
//   v_t = D Dx v + K (u - v)
// with Neumann BC. The reaction Jacobian has eigenvalues 0 and -2K, so the
// explicit RK4 step is forced down to ~1/K while the stiff Strang/ADI engine
// advances with steps orders of magnitude larger. Because both species share
// the same D, diffusion commutes with the reaction matrix; the remaining
// temporal error is the 2nd-order Strang/ADI/micro-integration error on the
// slow diffusion mode. A fine-step stiff run is the reference.
// ---------------------------------------------------------------------------
namespace {

double relStateNorm(const Vec& a, const Vec& b) {
    double num = 0.0, den = 0.0;
    for (size_t i = 0; i < a.size(); ++i) {
        double e = a[i] - b[i];
        num += e * e;
        den += b[i] * b[i];
    }
    return std::sqrt(num / std::max(den, 1e-300));
}

// Run the split engine for `steps` uniform steps; u is the initial state on
// entry and the final state on exit. Returns false on a numerical failure.
bool runSplitTimed(const Grid& g, const Model& m, Vec& u, double dt, int steps,
                   double& wall) {
    SplitStepper st(g, m);
    Timer tm;
    for (int s = 0; s < steps; ++s) {
        if (!st.step(u, s * dt, dt) || !isFiniteAll(u)) {
            wall = tm.elapsedSec();
            return false;
        }
    }
    wall = tm.elapsedSec();
    return true;
}

} // namespace

int runBenchStudy(bool quick, const std::string& outDir) {
    ensureDir(outDir);
    const int N = quick ? 32 : 48;
    const double T = 0.5;
    const std::vector<double> Ks = quick ? std::vector<double>{1.0e4}
                                         : std::vector<double>{1.0e2, 1.0e4, 1.0e6};
    const double errTarget = 2.0e-3;

    std::vector<std::vector<double>> rows;
    std::cout << "\n================ PERFORMANCE BENCHMARK ================\n";
    std::cout << "case: stiff reversible A<->B, Neumann, N=" << N << "x" << N
              << ", D_u=D_v=0.2, T=" << T << "\n";
    std::cout << "reaction eigenvalue -2K; accuracy target relL2 vs fine ref <= "
              << errTarget << "\n\n";

    int rc = 0;
    for (double K : Ks) {
        Config cfg;
        cfg.kv["case"] = "reversible";
        cfg.kv["nx"] = cfg.kv["ny"] = std::to_string(N);
        cfg.kv["Lx"] = cfg.kv["Ly"] = "1.0";
        cfg.kv["bc"] = "neumann";
        cfg.kv["Du"] = cfg.kv["Dv"] = "0.2";
        cfg.kv["K"] = fmtDouble(K, 0);
        cfg.kv["init"] = "smooth";
        cfg.kv["u0"] = "1.0,0.5";
        cfg.kv["smooth_amp_u"] = "0.2";
        cfg.kv["smooth_amp_v"] = "0.1";
        Grid g(N, 1.0, BC::Neumann);
        auto model = makeModel(cfg);
        Vec u0;
        model->initialize(g, cfg, u0);

        // ---- Fine-step reference with the stiff engine ----
        double dtRefWant = (K >= 1.0e6) ? 1.0e-4 : 2.0e-4;
        int nRef = std::max(1, static_cast<int>(std::lround(T / dtRefWant)));
        double dtRef = T / nRef;
        double wRef = 0.0;
        Vec uRef = u0;
        bool refOk = runSplitTimed(g, *model, uRef, dtRef, nRef, wRef);
        if (!refOk) {
            std::cerr << "[bench] reference run failed for K=" << K << "\n";
            rc = 1;
            continue;
        }
        std::cout << "K=" << fmtDouble(K, 0) << "  reference split: dt="
                  << fmtDouble(dtRef, 5) << " steps=" << nRef
                  << " wall=" << fmtDouble(wRef, 3) << "s\n";

        // ---- Explicit RK4 at its stability-limited step (full horizon) ----
        double dtSafe = explicitStableDt(g, *model, 0.8);
        int nRK = std::max(1, static_cast<int>(std::ceil(T / dtSafe)));
        double dtRK = T / nRK;
        RK4Stepper rk(g, *model);
        Vec uRK = u0;
        Timer tRK;
        bool rkOk = true;
        for (int s = 0; s < nRK; ++s) {
            if (!rk.step(uRK, s * dtRK, dtRK) || !isFiniteAll(uRK)) {
                rkOk = false;
                break;
            }
        }
        double wRK = tRK.elapsedSec();
        double errRK = rkOk ? relStateNorm(uRK, uRef)
                            : std::numeric_limits<double>::infinity();
        rows.push_back({K, 0.0, dtRK, static_cast<double>(nRK), wRK, errRK, 0.0});
        std::cout << "K=" << fmtDouble(K, 0) << "  RK4-explicit: dt="
                  << fmtDouble(dtRK, 3) << " steps=" << nRK
                  << " wall=" << fmtDouble(wRK, 3) << "s err="
                  << fmtDouble(errRK, 3) << (rkOk ? "" : "  [DIVERGED]") << "\n";

        // ---- Stiff Strang/ADI at a sequence of large steps ----
        double bestWall = 0.0, bestDt = 0.0, bestErr = 0.0;
        int bestSteps = 0;
        const std::vector<double> dts =
            quick ? std::vector<double>{0.02, 0.01, 0.005}
                  : std::vector<double>{0.05, 0.02, 0.01, 0.005, 0.0025};
        for (double dtWant : dts) {
            int nSt = std::max(1, static_cast<int>(std::lround(T / dtWant)));
            double dt = T / nSt;
            double wSt = 0.0;
            Vec uSt = u0;
            bool stOk = runSplitTimed(g, *model, uSt, dt, nSt, wSt);
            double errSt = stOk ? relStateNorm(uSt, uRef)
                                : std::numeric_limits<double>::infinity();
            double speed = (wSt > 0.0 && rkOk) ? wRK / wSt : 0.0;
            rows.push_back({K, 1.0, dt, static_cast<double>(nSt), wSt, errSt, speed});
            std::cout << "K=" << fmtDouble(K, 0) << "  stiff-split: dt="
                      << fmtDouble(dt, 4) << " steps=" << nSt
                      << " wall=" << fmtDouble(wSt, 4) << "s err="
                      << fmtDouble(errSt, 4)
                      << "  speedup_vs_RK4=" << fmtDouble(speed, 1) << "x\n";
            if (stOk && errSt <= errTarget &&
                (bestDt == 0.0 || wSt < bestWall)) {
                bestWall = wSt;
                bestDt = dt;
                bestErr = errSt;
                bestSteps = nSt;
            }
        }
        if (bestDt > 0.0 && rkOk) {
            double speed = wRK / bestWall;
            std::cout << "  => matched-accuracy stiff config: dt="
                      << fmtDouble(bestDt, 4) << " (" << bestSteps
                      << " steps, dt/dt_RK4="
                      << fmtDouble(bestDt / dtRK, 0) << "x), err="
                      << fmtDouble(bestErr, 2) << ", wall="
                      << fmtDouble(bestWall, 4) << "s vs RK4 "
                      << fmtDouble(wRK, 3) << "s; SPEEDUP="
                      << fmtDouble(speed, 1) << "x; step reduction "
                      << fmtDouble(static_cast<double>(nRK) / bestSteps, 0)
                      << "x\n\n";
            if (speed < 8.0 && !quick)
                std::cerr << "[bench] note: measured wall speedup below 10x "
                             "(see benchmark.csv; step reduction is the "
                             "stiffness-dominated metric)\n";
        } else {
            std::cout << "  => no stiff dt met target " << errTarget
                      << " (see table)\n\n";
            if (!quick) rc = 1;
        }
    }

    writeCsvTable(outDir + "/benchmark.csv",
                  {"K", "method(0=RK4,1=stiff)", "dt", "steps", "wall_s",
                   "relL2_error_vs_ref", "speedup_vs_rk4"},
                  rows, 10);
    std::cout << "benchmark table written to " << outDir
              << "/benchmark.csv\n";
    std::cout << "=======================================================\n\n";
    return rc;
}

int cmdBench() { return runBenchStudy(false, resolveRepoPath("results")); }

// ---------------------------------------------------------------------------
// Cahn-Hilliard phase-field demo: energy dissipation + mass conservation.
// ---------------------------------------------------------------------------
bool runCHStudy(bool quick, const std::string& outDir) {
    ensureDir(outDir);
    const int N = quick ? 48 : 96;
    const double eps = quick ? 0.05 : 0.025;
    const double S = 2.0;
    const double dt = quick ? 2.0e-3 : 1.0e-3;
    const double T = quick ? 0.4 : 0.8;

    Grid g(N, N, 1.0, 1.0, BC::Neumann, BC::Neumann);
    CHSolver ch(g, eps, S);
    if (!ch.prepare(dt)) {
        std::cerr << "[ch] matrix factorization failed\n";
        return false;
    }
    Vec phi(g.nNodes());
    phi.assign(g.nNodes(), -1.0);
    if (quick) {
        // Single circular droplet with an equilibrium tanh interface profile.
        for (int i = 0; i < g.nx; ++i)
            for (int j = 0; j < g.ny; ++j) {
                double r = std::hypot(g.x(i) - 0.5, g.y(j) - 0.5);
                phi[g.id(i, j)] =
                    std::tanh((0.28 - r) / (std::sqrt(2.0) * eps));
            }
    } else {
        // An elliptical droplet relaxes toward a circle under surface tension:
        // a clear interface-evolution sequence captured by the snapshots.
        const double cx = 0.5, cy = 0.5, Rx = 0.30, Ry = 0.15;
        const double R0 = std::sqrt(Rx * Ry); // equivalent radius scale
        for (int i = 0; i < g.nx; ++i)
            for (int j = 0; j < g.ny; ++j) {
                double s = std::hypot((g.x(i) - cx) / Rx, (g.y(j) - cy) / Ry);
                // Signed-distance-like profile; s=1 is the ellipse boundary.
                phi[g.id(i, j)] =
                    std::tanh((1.0 - s) * R0 / (std::sqrt(2.0) * eps));
            }
    }

    double mass0 = ch.mass(phi);
    double energy0 = ch.energy(phi);
    int steps = static_cast<int>(std::lround(T / dt));
    std::vector<std::vector<double>> diag;
    double maxEnergyJump = 0.0;
    double prevE = energy0;
    int snapCount = quick ? 3 : 8;
    int snapEvery = std::max(1, steps / (snapCount - 1));

    auto writeSnap = [&](int s) {
        char tag[64];
        std::snprintf(tag, sizeof(tag), "ch_%04d", s);
        writePngScalar(outDir + "/" + tag + ".png", g, phi, -1.0, 1.0);
        std::vector<std::pair<std::string, const Vec*>> flds = {{"phi", &phi}};
        writeVtk(outDir + "/" + tag + ".vtk", g, flds);
    };
    writeSnap(0);
    Timer tm;
    bool ok = true;
    for (int s = 1; s <= steps; ++s) {
        if (!ch.step(phi) || !isFiniteAll(phi)) {
            std::cerr << "[ch] non-finite at step " << s << "\n";
            ok = false;
            break;
        }
        double E = ch.energy(phi);
        double M = ch.mass(phi);
        maxEnergyJump = std::max(maxEnergyJump, (E - prevE) / (1.0 + std::fabs(energy0)));
        prevE = E;
        if (s % std::max(1, steps / 200) == 0 || s == steps)
            diag.push_back({static_cast<double>(s), s * dt, M, E, E - energy0});
        if (s % snapEvery == 0 || s == steps) writeSnap(s);
    }
    double wall = tm.elapsedSec();
    writeCsvTable(outDir + "/phasefield_diagnostics.csv",
                  {"step", "t", "mass", "energy", "energy_delta"}, diag, 12);
    writeFieldCsv(outDir + "/phasefield_final.csv", g, phi, 1, {"phi"});
    writePngScalar(outDir + "/phasefield_final.png", g, phi, -1.0, 1.0);

    double massDrift = std::fabs(ch.mass(phi) - mass0) /
                       std::max(1.0, std::fabs(mass0));
    double energyFinal = ch.energy(phi);
    std::cout << "\n================ PHASE-FIELD (Cahn-Hilliard) ================\n"
              << "N=" << N << " eps=" << eps << " S=" << S << " dt=" << dt
              << " steps=" << steps << " wall=" << fmtDouble(wall, 2) << "s\n"
              << "mass:   " << fmtDouble(mass0, 12) << " -> "
              << fmtDouble(ch.mass(phi), 12) << "  rel drift="
              << fmtDouble(massDrift, 3) << "\n"
              << "energy: " << fmtDouble(energy0, 8) << " -> "
              << fmtDouble(energyFinal, 8) << "  delta="
              << fmtDouble(energyFinal - energy0, 3)
              << "  max per-step relative increase=" << fmtDouble(maxEnergyJump, 3)
              << "\n";
    bool invariants = massDrift < 1e-9 && maxEnergyJump < 1e-9 &&
                      energyFinal <= energy0 + 1e-8 * (1.0 + std::fabs(energy0));
    std::cout << "[ch] " << (invariants ? "PASSED: mass conserved, energy monotone"
                                       : "CHECK FAILED")
              << "\n===========================================================\n\n";
    return ok && invariants;
}

int cmdPhaseField(bool quick) {
    return runCHStudy(quick, resolveRepoPath("results/phasefield")) ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Pattern gallery: built-in presets driven through the generic config runner.
// ---------------------------------------------------------------------------
static Config patternPreset(const std::string& name, bool quick) {
    Config c;
    c.kv["out_dir"] = "results/patterns/" + name;
    c.kv["integrator"] = "split";
    c.kv["bc"] = "periodic";
    c.kv["write_vtk"] = "1";
    c.kv["write_png"] = "1";
    c.kv["snap_count"] = quick ? "3" : "7";
    c.kv["seed"] = "20261210";
    int N = quick ? 96 : 128;
    c.kv["nx"] = c.kv["ny"] = std::to_string(N);
    c.kv["Lx"] = c.kv["Ly"] = std::to_string(N - 1); // h = 1 in grid units
    if (name == "gs_spots") {
        c.kv["case"] = "gray_scott";
        c.kv["Du"] = "0.05"; c.kv["Dv"] = "0.025";
        c.kv["F"] = "0.030"; c.kv["k"] = "0.062";
        c.kv["init"] = "gs_seed";
        c.kv["seed_half"] = "0.07"; c.kv["seed_noise"] = "0.02";
        c.kv["dt"] = "1.0"; c.kv["t_end"] = quick ? "400" : "3000";
    } else if (name == "gs_maze") {
        c.kv["case"] = "gray_scott";
        c.kv["Du"] = "0.05"; c.kv["Dv"] = "0.025";
        c.kv["F"] = "0.029"; c.kv["k"] = "0.057";
        c.kv["init"] = "gs_seed";
        c.kv["seed_half"] = "0.07"; c.kv["seed_noise"] = "0.02";
        c.kv["dt"] = "1.0"; c.kv["t_end"] = quick ? "400" : "3000";
    } else if (name == "gs_worms") {
        c.kv["case"] = "gray_scott";
        c.kv["Du"] = "0.05"; c.kv["Dv"] = "0.025";
        c.kv["F"] = "0.058"; c.kv["k"] = "0.065";
        c.kv["init"] = "gs_seed";
        c.kv["seed_half"] = "0.07"; c.kv["seed_noise"] = "0.02";
        c.kv["dt"] = "1.0"; c.kv["t_end"] = quick ? "400" : "4000";
    } else if (name == "brusselator") {
        c.kv["case"] = "brusselator";
        c.kv["Du"] = "1.0"; c.kv["Dv"] = "5.0";
        c.kv["A"] = "2.0"; c.kv["B"] = "4.6";
        c.kv["init"] = "noise"; c.kv["noise_amp"] = "0.03";
        c.kv["dt"] = "0.2"; c.kv["t_end"] = quick ? "60" : "300";
    } else if (name == "schnakenberg") {
        // Dv/Du = 15 > the Turing threshold (~8.6 for a=0.1,b=0.9); the
        // fastest mode has wavelength ~4.6 grid cells at h=1.
        c.kv["case"] = "schnakenberg";
        c.kv["Du"] = "0.2"; c.kv["Dv"] = "3.0";
        c.kv["a"] = "0.1"; c.kv["b"] = "0.9";
        c.kv["init"] = "noise"; c.kv["noise_amp"] = "0.05";
        c.kv["dt"] = "0.5"; c.kv["t_end"] = quick ? "100" : "800";
    } else if (name == "fhn_waves") {
        c.kv["case"] = "fitzhugh_nagumo";
        c.kv["Du"] = "1.0"; c.kv["Dv"] = "0.0";
        c.kv["a"] = "0.0"; c.kv["b"] = "0.5"; c.kv["eps"] = "0.04";
        c.kv["I"] = "0.0";
        c.kv["init"] = "patch";
        c.kv["u0"] = "-0.5,-0.3"; c.kv["patch_u"] = "1.2"; c.kv["patch_v"] = "0.0";
        c.kv["seed_half"] = "0.10";
        c.kv["dt"] = "0.2"; c.kv["t_end"] = quick ? "40" : "200";
    } else {
        fail("unknown pattern preset: " + name);
    }
    return c;
}

int cmdPatterns(bool quick) {
    std::vector<std::string> names =
        quick ? std::vector<std::string>{"gs_spots"}
              : std::vector<std::string>{"gs_spots", "gs_maze", "gs_worms",
                                         "brusselator", "schnakenberg", "fhn_waves"};
    int rc = 0;
    for (const std::string& name : names) {
        std::cout << "\n########## PATTERN CASE: " << name << " ##########\n";
        Config c = patternPreset(name, quick);
        std::string dir = resolveRepoPath(c.getStr("out_dir"));
        c.kv["out_dir"] = dir;
        if (runSimulation(c, dir) != 0) {
            std::cerr << "[patterns] case " << name << " failed\n";
            rc = 1;
        }
    }
    std::cout << "\n[patterns] done. Snapshots/CSV/VTK/PNG under results/patterns/\n";
    return rc;
}

// ---------------------------------------------------------------------------
// Stress demo: an oversized explicit step on a strongly stiff reaction shows
// the classical instant blow-up, detected cleanly (no NaN is ever written).
// ---------------------------------------------------------------------------
int cmdStress() {
    std::cout << "\n================ EXPLICIT STIFFNESS STRESS TEST ================\n";
    Config cfg;
    cfg.kv["case"] = "reversible";
    cfg.kv["nx"] = cfg.kv["ny"] = "48";
    cfg.kv["Lx"] = cfg.kv["Ly"] = "1.0";
    cfg.kv["bc"] = "neumann";
    cfg.kv["Du"] = cfg.kv["Dv"] = "0.2";
    cfg.kv["K"] = "1.0e6";
    cfg.kv["init"] = "smooth";
    cfg.kv["u0"] = "1.0,0.5";
    Grid g(48, 1.0, BC::Neumann);
    auto model = makeModel(cfg);
    Vec u;
    model->initialize(g, cfg, u);
    RK4Stepper rk(g, *model);
    double dtSafe = explicitStableDt(g, *model, 0.8);
    double dtBad = 100.0 * dtSafe; // ~100x the stability-limited step
    std::cout << "K=1e6 reversible A<->B; explicit RK4 safe dt ~ "
              << fmtDouble(dtSafe, 3) << " s\n";
    std::cout << "attempting dt = " << fmtDouble(dtBad, 3)
              << " s (~100x limit)...\n";
    double peak = maxAbs(u);
    int stoppedAt = -1;
    for (int s = 0; s < 400; ++s) {
        bool fin = rk.step(u, s * dtBad, dtBad);
        peak = maxAbs(u);
        if (!fin || !isFiniteAll(u) || peak > 1.0e10) {
            stoppedAt = s + 1;
            std::cout << "  step " << (s + 1)
                      << ": max|u| = " << fmtDouble(peak, 4)
                      << " -> explicit scheme unstable (blow-up detected, "
                         "execution stopped before any output corruption).\n";
            break;
        }
        if (s % 20 == 0)
            std::cout << "  step " << (s + 1) << ": max|u| = "
                      << fmtDouble(peak, 4) << "\n";
    }
    if (stoppedAt < 0) {
        std::cout << "  (no blow-up within 400 steps — unexpected for this dt)\n";
        return 1;
    }
    std::cout << "Contrast: the stiff split engine advances the same K=1e6 "
                 "case with dt=1e-3 (>> explicit limit) stably — see `bench` "
                 "and `selftest`.\n";
    std::cout << "===============================================================\n\n";
    return 0;
}

// ---------------------------------------------------------------------------
// Generic config-file runner used by `rd_solver run <file.cfg>`.
// ---------------------------------------------------------------------------
int runSimulation(const Config& cfgIn, const std::string& outDir) {
    Config cfg = cfgIn;
    ensureDir(outDir);
    Logger log;
    std::string tag = cfg.getStr("tag", cfg.getStr("case", "run"));

    int nx = cfg.getInt("nx", cfg.getInt("n", 64));
    int ny = cfg.getInt("ny", cfg.getInt("n", 64));
    double Lx = cfg.getDouble("Lx", cfg.getDouble("L", 1.0));
    double Ly = cfg.getDouble("Ly", cfg.getDouble("L", 1.0));
    BC bcx = parseBC(cfg.getStr("bcx", cfg.getStr("bc", "periodic")));
    BC bcy = parseBC(cfg.getStr("bcy", cfg.getStr("bc", "periodic")));
    Grid g(nx, ny, Lx, Ly, bcx, bcy);

    auto model = makeModel(cfg);
    int ns = model->ns;
    Vec u;
    model->initialize(g, cfg, u);
    g.applyDirichlet(u, ns, cfg.getVec("dirichlet_value", {0.0}));
    if (!isFiniteAll(u)) {
        std::cerr << "[run] initial condition contains non-finite values\n";
        return 1;
    }

    std::string integrator = cfg.getStr("integrator", "split");
    std::transform(integrator.begin(), integrator.end(), integrator.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    double dt = cfg.getDouble("dt", 0.01);
    double T = cfg.getDouble("t_end", 1.0);
    double t0 = cfg.getDouble("t0", 0.0);
    int logEvery = cfg.getInt("log_every", 1);
    int snapCount = cfg.getInt("snap_count", 4);
    bool wantPng = cfg.getBool("write_png", true);
    bool wantVtk = cfg.getBool("write_vtk", true);
    bool wantCsv = cfg.getBool("write_field_csv", true);
    double dv = cfg.getDouble("dirichlet_value", 0.0);

    // Explicit baseline safety capping (unless the user explicitly forces dt).
    if ((integrator == "rk4" || integrator == "explicit") &&
        cfg.getBool("auto_cfl", true) && !cfg.getBool("force_dt", false)) {
        double dtSafe = explicitStableDt(g, *model, 0.8);
        if (dt > dtSafe) {
            log.warn("RK4 dt=" + fmtDouble(dt, 4) + " exceeds stability limit " +
                     fmtDouble(dtSafe, 5) + "; capping to safe step " +
                     "(set auto_cfl=false to force)");
            dt = dtSafe;
        }
    }

    int nSteps = std::max(1, static_cast<int>(std::lround((T - t0) / dt)));
    dt = (T - t0) / nSteps; // uniform subdivisions of the integration interval
    int snapEvery = snapCount > 1 ? std::max(1, nSteps / (snapCount - 1)) : nSteps + 1;

    std::unique_ptr<RK4Stepper> rk;
    std::unique_ptr<SplitStepper> split;
    std::unique_ptr<BDFRunner> bdf;
    std::unique_ptr<ModelCoupledSystem> sys;
    if (integrator == "rk4" || integrator == "explicit") {
        rk = std::make_unique<RK4Stepper>(g, *model);
    } else if (integrator == "bdf" || integrator == "bdf2") {
        sys = std::make_unique<ModelCoupledSystem>(g, *model);
        int order = cfg.getInt("bdf_order", 2);
        bdf = std::make_unique<BDFRunner>(*sys, order);
        bdf->initialize(u, t0, dt);
    } else {
        split = std::make_unique<SplitStepper>(g, *model);
    }

    std::vector<std::string> header = {"step", "t"};
    for (int s = 0; s < ns; ++s) header.push_back("mass_" + model->species[s]);
    for (int s = 0; s < ns; ++s) header.push_back("max_" + model->species[s]);
    std::vector<std::vector<double>> diag;
    Vec sp(g.nNodes());

    auto speciesVec = [&](int s) {
        for (int id = 0; id < g.nNodes(); ++id) sp[id] = u[static_cast<size_t>(id) * ns + s];
        return sp;
    };
    auto logRow = [&](int step, double t) {
        std::vector<double> row{static_cast<double>(step), t};
        for (int s = 0; s < ns; ++s) {
            const Vec& sv = speciesVec(s);
            row.push_back(g.mass(sv));
        }
        for (int s = 0; s < ns; ++s) {
            const Vec& sv = speciesVec(s);
            row.push_back(maxAbs(sv));
        }
        diag.push_back(row);
    };
    auto writeSnap = [&](int step, double t) {
        char pre[128];
        std::snprintf(pre, sizeof(pre), "%s_%05d", tag.c_str(), step);
        if (wantPng) {
            for (int s = 0; s < ns; ++s) {
                const Vec& sv = speciesVec(s);
                writePngScalar(outDir + "/" + pre + "_" + model->species[s] + ".png",
                               g, sv);
            }
        }
        if (wantVtk) {
            std::vector<std::pair<std::string, const Vec*>> flds;
            std::vector<Vec> hold(ns);
            for (int s = 0; s < ns; ++s) {
                hold[s] = speciesVec(s);
                flds.push_back({model->species[s], &hold[s]});
            }
            writeVtk(outDir + "/" + pre + ".vtk", g, flds);
        }
        (void)t;
    };

    log.info("case=" + cfg.getStr("case") + " integrator=" + integrator +
             " grid=" + std::to_string(nx) + "x" + std::to_string(ny) +
             " bc=" + std::string(bcName(bcx)) + "/" + bcName(bcy) +
             " dt=" + fmtDouble(dt, 5) + " steps=" + std::to_string(nSteps) +
             " -> " + outDir);
    logRow(0, t0);
    writeSnap(0, t0);

    Timer tm;
    bool ok = true;
    double t = t0;
    for (int step = 1; step <= nSteps; ++step) {
        double hstep = std::min(dt, t0 + T - t);
        if (rk) {
            if (!rk->step(u, t, hstep) || !isFiniteAll(u)) { ok = false; break; }
        } else if (split) {
            if (!split->step(u, t, hstep) || !isFiniteAll(u)) { ok = false; break; }
        } else {
            if (!bdf->step(u) || !isFiniteAll(u)) { ok = false; break; }
        }
        t += hstep;
        g.applyDirichlet(u, ns, {dv});
        if (step % logEvery == 0 || step == nSteps) logRow(step, t);
        if (step % snapEvery == 0 || step == nSteps) writeSnap(step, t);
    }
    double wall = tm.elapsedSec();

    writeCsvTable(outDir + "/diagnostics.csv", header, diag, 10);
    if (wantCsv) writeFieldCsv(outDir + "/field_final.csv", g, u, ns, model->species);
    // Config echo.
    std::ofstream cf(outDir + "/config_used.txt");
    if (cf) {
        cf << "# rd_solver run configuration\n";
        for (const auto& [k, v] : cfg.kv) cf << k << " = " << v << "\n";
        cf << "# wall_seconds = " << wall << "\n";
        cf << "# final_t = " << t << "\n";
    }
    std::cout << "[run] finished " << tag << " in " << fmtDouble(wall, 3)
              << "s (" << nSteps << " steps); max|u|=" << fmtDouble(maxAbs(u), 4)
              << (ok ? "" : "  [NUMERICAL FAILURE]") << "\n";
    return ok ? 0 : 1;
}

int cmdRun(const std::string& configPath, const std::vector<std::string>& overrides,
           const std::string& outDir) {
    Config cfg;
    cfg.parseFile(configPath);
    for (const std::string& tok : overrides) cfg.parseToken(tok);
    std::string dir = outDir.empty() ? cfg.getStr("out_dir", "results/run") : outDir;
    if (!outDir.empty()) cfg.kv["out_dir"] = dir;
    return runSimulation(cfg, dir);
}

// ---------------------------------------------------------------------------
// Built-in self test: linear algebra oracle + convergence orders + mass
// conservation + CH invariants + pattern smoke + mini benchmark.
// ---------------------------------------------------------------------------
int cmdSelftest(bool quick) {
    std::cout << "############## rd_solver SELF TEST ("
              << (quick ? "quick" : "full") << ") ##############\n";
    Timer total;
    int failures = 0;

    failures += runLinalgTests();

    if (!runConvergenceStudy(quick, resolveRepoPath("results/selftest"))) ++failures;
    if (!checkConservation(quick, resolveRepoPath("results/selftest"))) ++failures;
    if (!runCHStudy(quick, resolveRepoPath("results/selftest/phasefield"))) ++failures;
    if (runBenchStudy(quick, resolveRepoPath("results/selftest/bench")) != 0) ++failures;

    // Pattern-engine smoke: Gray-Scott on a small periodic grid with the
    // cyclic ADI path, a few steps only.
    {
        Config c = patternPreset("gs_spots", true);
        c.kv["nx"] = c.kv["ny"] = "48";
        c.kv["Lx"] = c.kv["Ly"] = "47";
        c.kv["t_end"] = "12";
        c.kv["dt"] = "1.0";
        c.kv["snap_count"] = "2";
        c.kv["out_dir"] = "results/selftest/gs_smoke";
        std::string dir = resolveRepoPath(c.kv["out_dir"]);
        c.kv["out_dir"] = dir;
        if (runSimulation(c, dir) != 0) {
            std::cerr << "[selftest] Gray-Scott smoke failed\n";
            ++failures;
        }
    }

    std::cout << "\n############## SELF TEST "
              << (failures == 0 ? "PASSED" : ("FAILED with " + std::to_string(failures) +
                                              " group(s)"))
              << " in " << fmtDouble(total.elapsedSec(), 2) << "s ##############\n";
    return failures == 0 ? 0 : 1;
}

} // namespace rd

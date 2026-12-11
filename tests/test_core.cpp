// Dependency-free invariant / oracle tests for the thermal-table tool.
// Run via CTest (`thermal_tests`) or directly; exits non-zero on failure.

#include "thermal/angle.hpp"
#include "thermal/config.hpp"
#include "thermal/cyclic.hpp"
#include "thermal/reference.hpp"
#include "thermal/solver.hpp"

#include <cmath>
#include <cstdio>
#include <random>
#include <string>
#include <vector>

using namespace thermal;

namespace {

int g_failures = 0;
int g_checks = 0;

#define CHECK(cond)                                                          \
    do {                                                                     \
        ++g_checks;                                                          \
        if (!(cond)) {                                                       \
            ++g_failures;                                                    \
            std::printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond);      \
        }                                                                    \
    } while (0)

#define CHECK_NEAR(a, b, tol)                                                \
    do {                                                                     \
        ++g_checks;                                                          \
        double _va = static_cast<double>(a), _vb = static_cast<double>(b);     \
        if (std::fabs(_va - _vb) > (tol)) {                                  \
            ++g_failures;                                                    \
            std::printf("FAIL %s:%d  %s = %.12g vs %.12g (tol %g)\n",        \
                        __FILE__, __LINE__, #a, _va, _vb, (tol));            \
        }                                                                    \
    } while (0)

inline void checkIntEqImpl(int a, int b, const char* file, int line,
                           int& checks, int& failures) {
    ++checks;
    if (a != b) {
        ++failures;
        std::printf("FAIL %s:%d  int %d != %d\n", file, line, a, b);
    }
}

#define CHECK_EQ_INT(a, b)                                                   \
    checkIntEqImpl(static_cast<int>(a), static_cast<int>(b),                \
                   __FILE__, __LINE__, g_checks, g_failures)

// Dense Gaussian-elimination oracle for the cyclic system.
std::vector<double> denseSolve(const std::vector<double>& A,
                               const std::vector<double>& B,
                               const std::vector<double>& C,
                               const std::vector<double>& R) {
    const int N = static_cast<int>(B.size());
    std::vector<std::vector<double>> M(N, std::vector<double>(N + 1, 0.0));
    for (int j = 0; j < N; ++j) {
        M[j][(j - 1 + N) % N] = A[j];
        M[j][j] = B[j];
        M[j][(j + 1) % N] = C[j];
        M[j][N] = R[j];
    }
    for (int col = 0; col < N; ++col) {
        int piv = col;
        for (int r = col + 1; r < N; ++r)
            if (std::fabs(M[r][col]) > std::fabs(M[piv][col])) piv = r;
        std::swap(M[piv], M[col]);
        const double d = M[col][col];
        for (int c = col; c <= N; ++c) M[col][c] /= d;
        for (int r = 0; r < N; ++r) {
            if (r == col) continue;
            const double f = M[r][col];
            for (int c = col; c <= N; ++c) M[r][c] -= f * M[col][c];
        }
    }
    std::vector<double> x(N);
    for (int j = 0; j < N; ++j) x[j] = M[j][N];
    return x;
}

void testAngleAndSeamTopology() {
    CHECK_NEAR(norm360(-10.0), 350.0, 1e-12);
    CHECK_NEAR(norm360(370.0), 10.0, 1e-12);
    CHECK_NEAR(norm360(720.0), 0.0, 1e-12);
    CHECK(inPeriodicArc(0.0, 0.0, 4.0));
    CHECK(inPeriodicArc(359.0, 0.0, 4.0));   // crosses origin
    CHECK(inPeriodicArc(1.0, 0.0, 4.0));
    CHECK(!inPeriodicArc(10.0, 0.0, 4.0));
    CHECK(inPeriodicArc(0.0, 358.0, 4.0));   // seam centred near origin
    CHECK(inPeriodicArc(356.0, 358.0, 4.0));
    CHECK(!inPeriodicArc(350.0, 358.0, 4.0));
    CHECK_NEAR(angleErrorDeg(359.0, 1.0), 2.0, 1e-12);
    CHECK_NEAR(circularMeanDeg({350.0, 10.0}), 0.0, 1e-9);
    CHECK_NEAR(renumberBack(norm360(100.0 - 137.5), 137.5), 100.0, 1e-10);

    // Arc intersection: identical arcs overlap fully; disjoint zero.
    CHECK_NEAR(arcIntersectionLengthDeg(0, 4, 0, 4), 8.0, 1e-9);
    CHECK_NEAR(arcIntersectionLengthDeg(0, 4, 180, 4), 0.0, 1e-9);
    // Arc centred 358 half-width 4 (wraps) vs arc centred 2 half-width 4:
    // overlap is [358,360) and [0,2], i.e. 2 + 2 = 4 degrees total.
    CHECK_NEAR(arcIntersectionLengthDeg(358.0, 4, 2.0, 4), 4.0, 1e-9);

    // Parabolic peak on a symmetric three-sample hump.
    {
        double y[5] = {0.1, 0.4, 1.0, 0.4, 0.1};
        CHECK_NEAR(parabolicPeakOffsetSamples(y, 5, 2), 0.0, 1e-12);
    }

    // Wrapping seam built through the config parser is one cyclic arc.
    const std::string cfg = R"(
name = topo
[geometry]
r_in_m = 0.03
r_out_m = 0.12
thickness_m = 0.01
[time]
period_s = 20
cycles = 1
steps_per_cycle = 64
[grid]
theta_cells = 64
[materials]
material = A,3100,760,2.6
material = seam,1900,900,0.05
[seam]
enabled = true
center_deg = 0
width_deg = 8
material = seam
[belt]
center_deg = 90
half_width_deg = 12
flux_w_m2 = 100000
[loss]
h_conv = 30
[probes]
probe = p1,10,table,G1
)";
    SimConfig c = parseConfigText(cfg, "topo");
    int seamIdx = 1;
    int leaving = 0, seamCells = 0;
    for (int j = 0; j < c.theta_cells; ++j) {
        const bool a = c.material_index[j] == seamIdx;
        const bool b = c.material_index[(j + 1) % c.theta_cells] == seamIdx;
        if (a) ++seamCells;
        if (a && !b) ++leaving;
    }
    CHECK(seamCells >= 2);
    CHECK(leaving == 1);  // exactly one connected arc on the ring

    // Explicit region that wraps the origin assigns correctly.
    const std::string cfg2 = R"(
name = wrapregion
[geometry]
r_in_m = 0.03
r_out_m = 0.12
thickness_m = 0.01
[time]
period_s = 20
cycles = 1
steps_per_cycle = 64
[grid]
theta_cells = 120
[materials]
material = A,3100,760,2.6
material = B,2400,850,0.35
[regions]
region = 300,60,B
region = 60,300,A
[probes]
probe = p1,10,lab,G1
)";
    SimConfig w = parseConfigText(cfg2, "wrapregion");
    auto matAt = [&](double deg) {
        const int j = static_cast<int>(std::floor(deg / 360.0 * w.theta_cells));
        return w.materials[w.material_index[(j + w.theta_cells) % w.theta_cells]].name;
    };
    CHECK(matAt(0.0) == "B");
    CHECK(matAt(350.0) == "B");
    CHECK(matAt(100.0) == "A");
    CHECK(matAt(200.0) == "A");
}

void testCyclicSolverAgainstDenseOracle() {
    std::mt19937 rng(20261212);
    std::uniform_real_distribution<double> u(0.1, 10.0);
    std::uniform_real_distribution<double> capD(1.0, 1000.0);
    std::uniform_real_distribution<double> rhsD(0.0, 100.0);
    const int sizes[] = {4, 5, 7, 16, 33, 100};
    for (int N : sizes) {
        for (int trial = 0; trial < 40; ++trial) {
            std::vector<double> A(N), B(N), C(N), R(N);
            for (int j = 0; j < N; ++j) {
                const double gL = u(rng), gR = u(rng), Gj = u(rng);
                A[j] = -gL;
                C[j] = -gR;
                B[j] = capD(rng) + gL + gR + Gj;  // strict M-matrix
                R[j] = rhsD(rng);
            }
            std::vector<double> xc, xd = denseSolve(A, B, C, R);
            solveCyclicTridiagonal(A, B, C, R, xc);
            double err = 0.0, scale = 0.0;
            for (int j = 0; j < N; ++j) {
                err = std::max(err, std::fabs(xc[j] - xd[j]));
                scale = std::max(scale, std::fabs(xd[j]));
            }
            CHECK(err <= 1e-9 * std::max(scale, 1.0));
        }
    }
}

std::string tinyConfig(const std::string& extra = "") {
    return R"(
name = tiny
[geometry]
r_in_m = 0.03
r_out_m = 0.12
thickness_m = 0.01
[time]
period_s = 10
cycles = 6
steps_per_cycle = 96
t_init_K = 300
[grid]
theta_cells = 48
stable_cycles = 2
[coordinates]
mount_deg = 0
[materials]
material = A,3100,760,2.6
material = seam,1900,900,0.08
[seam]
enabled = true
center_deg = 0
width_deg = 8
material = seam
[belt]
center_deg = 90
half_width_deg = 12
flux_w_m2 = 200000
[loss]
h_conv = 40
t_ambient_K = 300
[probes]
probe = t1,40,table,G1
probe = t2,200,lab,G2
)" + extra;
}

void testConservationAndLedger() {
    SimConfig c = parseConfigText(tinyConfig(), "tiny");
    RunResult r = runSimulation(c);
    CHECK_EQ_INT(r.ledger.size(), 6);
    double worst = 0.0;
    for (const auto& l : r.ledger) {
        worst = std::max(worst, l.imbalance_rel);
        CHECK(l.Q_in_J > 0.0);
        CHECK(l.Q_out_J > 0.0);
        CHECK_NEAR(l.U_end_J - l.U_start_J, l.dU_J, 1e-6 * std::max(l.Q_in_J, 1.0));
    }
    CHECK(worst < 1e-8);
    // Boundary energy series agrees with the ledger storage changes.
    for (int k = 0; k < 6; ++k) {
        const double dU = r.boundary_U_J[k + 1] - r.boundary_U_J[k];
        CHECK_NEAR(dU, r.ledger[k].dU_J, 1e-6 * std::max(r.ledger[k].Q_in_J, 1.0));
    }
}

void testCooldownMaxPrinciple() {
    const std::string cfg = tinyConfig(R"(
[time]
cycles = 3
cooldown_cycles = 5
[loss]
h_conv = 12
emissivity = 0.85
t_ambient_K = 300
)");
    // The appended [time]/[loss] sections duplicate keys; the parser keeps the
    // last value for scalar keys because applyKeyValue overwrites the struct.
    SimConfig c = parseConfigText(cfg, "cooldown");
    CHECK_EQ_INT(c.cycles, 3);
    CHECK_EQ_INT(c.cooldown_cycles, 5);
    CHECK(c.loss.emissivity > 0.0);
    RunResult r = runSimulation(c);
    const int heatSteps = c.cycles * r.M;
    double maxRise = 0.0;
    for (size_t i = static_cast<size_t>(heatSteps) + 1; i < r.step_Tmax_K.size(); ++i)
        maxRise = std::max(maxRise, r.step_Tmax_K[i] - r.step_Tmax_K[i - 1]);
    CHECK(maxRise <= 1e-9);
    CHECK(r.step_Tmax_K.back() < r.step_Tmax_K[heatSteps - 1]);
}

void testOriginRelabelEquivalence() {
    SimConfig a = parseConfigText(tinyConfig(), "origin0");
    SimConfig b = parseConfigText(tinyConfig(), "origin1");
    b.angle_origin_deg = 97.3;  // label-only: solver must not read it
    RunResult ra = runSimulation(a);
    RunResult rb = runSimulation(b);
    double maxDiff = 0.0;
    for (const auto& [name, va] : ra.traces) {
        const auto& vb = rb.traces.at(name);
        CHECK_EQ_INT(va.size(), vb.size());
        for (size_t i = 0; i < va.size(); ++i)
            maxDiff = std::max(maxDiff, std::fabs(va[i].T_K - vb[i].T_K));
    }
    CHECK(maxDiff < 1e-12);
    for (size_t i = 0; i < ra.ledger.size(); ++i) {
        CHECK_NEAR(ra.ledger[i].Q_in_J, rb.ledger[i].Q_in_J, 1e-10);
        CHECK_NEAR(ra.ledger[i].Q_out_J, rb.ledger[i].Q_out_J, 1e-10);
    }
}

void testFourierUniformOracle() {
    SimConfig c = makePreset(Preset::Uniform, "coarse");
    c.theta_cells = 256;
    c.steps_per_cycle = 256;
    c.cycles = 100;
    c.stable_cycles = 4;
    RunResult r = runSimulation(c);
    FourierProfile ref = solveFourierUniform(c, 600, 4000);
    ProfileCompare cmp = compareUniformProfiles(r, ref);
    CHECK(cmp.peak_angle_err_deg < 1.0);
    CHECK(cmp.rms_T_K < 0.1);
    CHECK(cmp.max_abs_T_K < 1.0);
}

}  // namespace

int main() {
    testAngleAndSeamTopology();
    testCyclicSolverAgainstDenseOracle();
    testConservationAndLedger();
    testCooldownMaxPrinciple();
    testOriginRelabelEquivalence();
    testFourierUniformOracle();
    std::printf("thermal_tests: %d checks, %d failures\n", g_checks, g_failures);
    return g_failures == 0 ? 0 : 1;
}

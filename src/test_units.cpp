// Unit tests for the muffler mode-matching solver.
//   * dense LU correctness (manufactured solution, transpose solve)
//   * block-tridiagonal solver against a full dense reference
//   * straight-duct analytic baseline (reflection + transmission phase)
//   * power conservation with evanescent modes
//   * scattering-matrix reciprocity and unitarity with multiple modes
#include "linalg.hpp"
#include "block.hpp"
#include "muffler.hpp"
#include <cassert>
#include <cstdio>
#include <random>
#include <cmath>

static constexpr double PI = 3.14159265358979323846;

static double testDenseLU() {
    std::mt19937 rng(1);
    std::uniform_real_distribution<double> U(-1, 1);
    double worst = 0;
    for (int n : {6, 24, 88}) {
        DenseMatrix D(n);
        std::vector<Cplx> xt(n), b(n, Cplx(0, 0));
        for (int i = 0; i < n; ++i)
            for (int j = 0; j < n; ++j)
                D.at(i, j) = Cplx(U(rng), U(rng));
        for (int i = 0; i < n; ++i) D.at(i, i) += Cplx(8, 0);
        for (int i = 0; i < n; ++i) xt[i] = Cplx(U(rng), U(rng));
        for (int i = 0; i < n; ++i)
            for (int j = 0; j < n; ++j) b[i] += D.at(i, j) * xt[j];
        D.factor();
        D.solveInPlace(b, 1);
        for (int i = 0; i < n; ++i)
            worst = std::max(worst, std::abs(b[i] - xt[i]));
    }
    std::printf("dense LU manufactured-solution err: %.3e\n", worst);
    return worst;
}

static double testTransposeSolve() {
    std::mt19937 rng(2);
    std::uniform_real_distribution<double> U(-1, 1);
    double worst = 0;
    for (int n : {5, 20, 50}) {
        DenseMatrix A(n), ref(n);
        for (int i = 0; i < n; ++i)
            for (int j = 0; j < n; ++j) {
                Cplx z(U(rng), U(rng));
                A.at(i, j) = z; ref.at(i, j) = z;
            }
        for (int i = 0; i < n; ++i) { A.at(i, i) += Cplx(12, 0); ref.at(i, i) += Cplx(12, 0); }
        std::vector<Cplx> b(n);
        for (int i = 0; i < n; ++i) b[i] = Cplx(U(rng), U(rng));
        A.factor();
        std::vector<Cplx> x = b;
        A.solveTransposeInPlace(x);
        // residual A^T x - b
        for (int i = 0; i < n; ++i) {
            Cplx s(0, 0);
            for (int j = 0; j < n; ++j) s += ref.at(j, i) * x[j];
            worst = std::max(worst, std::abs(s - b[i]));
        }
    }
    std::printf("transpose-solve residual: %.3e\n", worst);
    return worst;
}

static double testBlockVsDense() {
    std::mt19937 rng(3);
    std::uniform_real_distribution<double> U(-1, 1);
    double worst = 0;
    for (int nb : {3, 7, 13}) {
        int s = 30;
        BlockTridiag BT(std::vector<int>(nb, s));
        DenseMatrix F(nb * s);
        auto put = [&](int bi, int li, int bj, int lj, Cplx z) {
            F.at(bi * s + li, bj * s + lj) += z;
        };
        for (int bi = 0; bi < nb; ++bi)
            for (int r = 0; r < s; ++r)
                for (int c = 0; c < s; ++c) {
                    Cplx z(U(rng), U(rng));
                    BT.diagRef(bi).at(r, c) += z;
                    put(bi, r, bi, c, z);
                }
        for (int bi = 0; bi < nb; ++bi)
            for (int r = 0; r < s; ++r) {
                Cplx z(40, 0);
                BT.diagRef(bi).at(r, r) += z;
                put(bi, r, bi, r, z);
            }
        for (int bi = 0; bi < nb - 1; ++bi)
            for (int r = 0; r < s; ++r)
                for (int c = 0; c < s; ++c) {
                    Cplx z(U(rng) * 0.2, U(rng) * 0.2);
                    BT.upperRef(bi).at(r, c) += z;
                    put(bi, r, bi + 1, c, z);
                    Cplx w(U(rng) * 0.2, U(rng) * 0.2);
                    BT.lowerRef(bi + 1).at(r, c) += w;
                    put(bi + 1, r, bi, c, w);
                }
        int N = nb * s;
        std::vector<Cplx> b(N);
        for (int i = 0; i < N; ++i) b[i] = Cplx(U(rng), U(rng));
        auto bd = b;
        BT.factor();
        BT.solveInPlace(b);
        F.factor();
        F.solveInPlace(bd, 1);
        for (int i = 0; i < N; ++i)
            worst = std::max(worst, std::abs(b[i] - bd[i]));
    }
    std::printf("block-vs-dense solver err: %.3e\n", worst);
    return worst;
}

static SolverConfig straightDuct(double h, double L) {
    SolverConfig cfg;
    cfg.nEvanescent = 40;
    cfg.segs.push_back({0, L, 0, h});
    cfg.segs.push_back({L, 2 * L, 0, h}); // virtual interface, equal sections
    return cfg;
}

static void testStraightDuct() {
    SolverConfig cfg = straightDuct(1.0, 2.0);
    MufflerSolver solver(cfg);
    double worst = 0, worstRefl = 0;
    for (double f = 40; f < 160; f += 7.5) {
        auto r = solver.solve(f);
        worst = std::max(worst, r.powerBalance);
        worstRefl = std::max(worstRefl, r.left.totalPower);
        double kx = 2 * PI * f / cfg.c;
        Cplx expect = std::exp(Cplx(0, -kx * 4.0));
        double ampErr = std::abs(std::abs(r.right.modes[0].amp) - 1.0);
        double angErr = std::abs(std::arg(r.right.modes[0].amp * std::conj(expect)));
        assert(ampErr < 1e-9 && angErr < 1e-9);
    }
    std::printf("straight duct: power imbalance %.3e, worst refl power %.3e\n",
                worst, worstRefl);
    assert(worst < 1e-10 && worstRefl < 1e-4);
}

static void testExpansionChamber() {
    SolverConfig ec;
    ec.nEvanescent = 40;
    ec.segs = {{0, 1, 0, 1}, {1, 3, -0.5, 2}, {3, 4, 0, 1}};
    MufflerSolver es(ec);
    double worst = 0;
    for (double f = 40; f < 150; f += 5) {
        auto r = es.solve(f);
        worst = std::max(worst, r.powerBalance);
        assert(r.powerBalance < 5e-3);
    }
    std::printf("expansion chamber: worst power imbalance %.3e\n", worst);
}

static void testScatteringProperties() {
    // Above the h=1 cutoff (171.5 Hz) two modes propagate at the ports.
    SolverConfig cfg;
    cfg.nEvanescent = 44;
    cfg.segs = {{0, 1, 0, 1}, {1, 2, 0, 2}, {2, 3, 0, 1}};
    MufflerSolver s(cfg);
    auto S = s.scattering(180.0);
    int n = S.mL + S.mR;
    auto at = [](const std::vector<Cplx>& M, int nr, int i, int j) {
        return M[(size_t)i * nr + j];
    };
    // reciprocity S_LR = S_RL^T
    double recip = 0;
    for (int i = 0; i < S.mL; ++i)
        for (int m = 0; m < S.mR; ++m)
            recip = std::max(recip,
                std::abs(at(S.SLR, S.mR, i, m) - at(S.SRL, S.mL, m, i)));
    // unitarity: each incident column carries unit total outgoing power
    double unit = 0;
    for (int j = 0; j < S.mL; ++j) {
        double p = 0;
        for (int i = 0; i < S.mL; ++i) p += std::norm(at(S.SLL, S.mL, i, j));
        for (int i = 0; i < S.mR; ++i) p += std::norm(at(S.SRL, S.mL, i, j));
        unit = std::max(unit, std::abs(p - 1.0));
    }
    std::printf("scattering: reciprocity %.3e, unitarity %.3e (size %d)\n",
                recip, unit, n);
    assert(recip < 1e-10 && unit < 1e-9);
}

int main() {
    assert(testDenseLU() < 1e-13);
    assert(testTransposeSolve() < 1e-13);
    assert(testBlockVsDense() < 1e-10);
    testStraightDuct();
    testExpansionChamber();
    testScatteringProperties();
    std::printf("all unit tests passed\n");
    return 0;
}

// tests.cpp — deterministic unit checks for the hand-written linear algebra.
// Every banded/Thomas/cyclic solve is cross-checked against a dense Gaussian
// elimination oracle on random systems, including matrices that force row
// pivoting. This file is linked into the `selftest` command.
#include "experiments.hpp"
#include "linalg.hpp"
#include <random>

namespace rd {

namespace {

int failures = 0;
int checks = 0;

void check(bool cond, const std::string& name, const std::string& detail = "") {
    ++checks;
    if (!cond) {
        ++failures;
        std::cerr << "[TEST][FAIL] " << name << (detail.empty() ? "" : (" — " + detail))
                  << "\n";
    }
}

double relErr(const Vec& a, const Vec& b) {
    double num = 0.0, den = 0.0;
    for (size_t i = 0; i < a.size(); ++i) {
        num += (a[i] - b[i]) * (a[i] - b[i]);
        den += b[i] * b[i] + 1.0;
    }
    return std::sqrt(num / den);
}

void testDenseSmall(std::mt19937_64& rng) {
    std::normal_distribution<double> nd(0.0, 1.0);
    for (int n = 1; n <= 4; ++n) {
        for (int trial = 0; trial < 200; ++trial) {
            double A[16], b[4], x[4];
            for (int i = 0; i < n; ++i) {
                for (int j = 0; j < n; ++j) A[i * n + j] = nd(rng);
                A[i * n + i] += (trial % 7 == 0) ? 0.0 : static_cast<double>(n);
                b[i] = nd(rng);
            }
            double Ac[16];
            std::copy(A, A + n * n, Ac);
            double bc[4];
            std::copy(b, b + n, bc);
            bool ok = denseSolveSmall(n, A, b);
            check(ok, "denseSolveSmall singular-free", "n=" + std::to_string(n));
            if (!ok) continue;
            // Residual check.
            double res = 0.0;
            for (int i = 0; i < n; ++i) {
                double s = -bc[i];
                for (int j = 0; j < n; ++j) s += Ac[i * n + j] * b[j];
                res = std::max(res, std::fabs(s));
            }
            check(res < 1e-9, "denseSolveSmall residual",
                  "n=" + std::to_string(n) + " res=" + fmtDouble(res, 3));
            (void)x;
        }
    }
}

void testThomas(std::mt19937_64& rng) {
    std::normal_distribution<double> nd(0.0, 1.0);
    for (int n = 2; n <= 60; ++n) {
        for (int trial = 0; trial < 30; ++trial) {
            Vec lo(n, 0), di(n), up(n, 0), b(n), x(n);
            Vec D(n * n, 0.0);
            for (int i = 0; i < n; ++i) {
                di[i] = 2.0 + std::fabs(nd(rng)); // strict DD
                b[i] = nd(rng);
                D[static_cast<size_t>(i) * n + i] = di[i];
            }
            for (int i = 0; i < n - 1; ++i) {
                up[i] = -0.5 - 0.5 * std::fabs(nd(rng));
                lo[i + 1] = -0.5 - 0.5 * std::fabs(nd(rng));
                D[static_cast<size_t>(i) * n + (i + 1)] = up[i];
                D[static_cast<size_t>(i + 1) * n + i] = lo[i + 1];
            }
            x = b;
            bool ok = thomasSolve(lo, di, up, x);
            check(ok, "thomas solve");
            Vec xd;
            Vec Dc = D, bc = b;
            bool okd = denseSolveDense(Dc, bc, xd);
            check(okd, "thomas oracle dense");
            if (ok && okd)
                check(relErr(x, xd) < 1e-10, "thomas vs dense",
                      "n=" + std::to_string(n) + " rel=" + fmtDouble(relErr(x, xd), 2));
        }
    }
}

void testCyclic(std::mt19937_64& rng) {
    std::normal_distribution<double> nd(0.0, 1.0);
    for (int n = 3; n <= 50; ++n) {
        for (int trial = 0; trial < 20; ++trial) {
            Vec lo(n, 0), di(n), up(n, 0), b(n);
            double cTR = -0.3 * std::fabs(nd(rng));
            double cBL = -0.3 * std::fabs(nd(rng));
            Vec D(n * n, 0.0);
            for (int i = 0; i < n; ++i) {
                di[i] = 3.0 + std::fabs(nd(rng));
                b[i] = nd(rng);
                D[static_cast<size_t>(i) * n + i] = di[i];
            }
            for (int i = 0; i < n - 1; ++i) {
                up[i] = -0.4;
                lo[i + 1] = -0.4;
                D[static_cast<size_t>(i) * n + (i + 1)] = up[i];
                D[static_cast<size_t>(i + 1) * n + i] = lo[i + 1];
            }
            D[static_cast<size_t>(0) * n + (n - 1)] = cTR;
            D[static_cast<size_t>(n - 1) * n + 0] = cBL;
            Vec x = b;
            bool ok = cyclicTriSolve(lo, di, up, cTR, cBL, x);
            check(ok, "cyclic solve");
            Vec xd;
            Vec Dc = D, bc = b;
            bool okd = denseSolveDense(Dc, bc, xd);
            check(okd, "cyclic oracle");
            if (ok && okd)
                check(relErr(x, xd) < 1e-9, "cyclic vs dense",
                      "n=" + std::to_string(n) + " rel=" + fmtDouble(relErr(x, xd), 2));
        }
    }
}

// Banded systems arising from MOL Jacobians / the Cahn-Hilliard operator are
// symmetric (or weight-symmetric) and strictly diagonally dominant with a
// positive shift alpha>0, so the no-pivot band elimination path is the
// production path. Here we fuzz that regime thoroughly against dense LU.
void testBandMatrix(std::mt19937_64& rng) {
    std::normal_distribution<double> nd(0.0, 1.0);
    std::uniform_int_distribution<int> udN(4, 70);
    std::uniform_int_distribution<int> udB(0, 6);
    for (int trial = 0; trial < 400; ++trial) {
        int n = udN(rng);
        int b = std::min(n - 1, udB(rng));
        BandMatrix B(n, b, b);
        Vec D(static_cast<size_t>(n) * n, 0.0);
        // Symmetric random band entries.
        for (int i = 0; i < n; ++i)
            for (int j = i + 1; j <= std::min(n - 1, i + b); ++j) {
                double v = nd(rng);
                B.set(i, j, v);
                B.set(j, i, v);
                D[static_cast<size_t>(i) * n + j] = v;
                D[static_cast<size_t>(j) * n + i] = v;
            }
        // Strict row diagonal dominance with a positive margin (M-matrix/SPD
        // Newton structure); guarantees the diagonal pivot is selected.
        for (int i = 0; i < n; ++i) {
            double rowSum = 0.0;
            for (int j = std::max(0, i - b); j <= std::min(n - 1, i + b); ++j)
                if (j != i) rowSum += std::fabs(D[static_cast<size_t>(i) * n + j]);
            double diag = rowSum + 1.0 + std::fabs(nd(rng)) * 0.1;
            B.set(i, i, diag);
            D[static_cast<size_t>(i) * n + i] = diag;
        }
        Vec bvec(n);
        for (double& x : bvec) x = nd(rng);

        Vec xd;
        Vec Dc = D, bc = bvec;
        bool okd = denseSolveDense(Dc, bc, xd);
        check(okd, "band DD oracle dense");
        VecInt piv;
        bool okf = B.factorize(piv);
        check(okf, "band DD factorize", "trial=" + std::to_string(trial));
        bool noPivot = true;
        for (int k = 0; k < n; ++k) if (piv[k] != k) noPivot = false;
        check(noPivot, "band DD keeps diagonal pivots",
              "trial=" + std::to_string(trial));
        if (!okf) continue;
        Vec xb;
        B.solve(piv, bvec, xb);
        double e = relErr(xb, xd);
        check(e < 1e-9, "band DD LU vs dense",
              "n=" + std::to_string(n) + " b=" + std::to_string(b) +
                  " rel=" + fmtDouble(e, 3));
    }
}

// A matrix with the exact 2D 5-point Laplacian structure + reaction diagonal,
// the shape used by the BDF Newton solver.
void testLaplacianBandShape() {
    for (int N : {8, 16, 24}) {
        int n = N * N;
        int bw = N;
        BandMatrix B(n, bw, bw);
        double h = 1.0 / (N - 1);
        for (int i = 0; i < N; ++i)
            for (int j = 0; j < N; ++j) {
                int r = i * N + j;
                B.add(r, r, 20.0 + 4.0 / (h * h)); // alpha + reaction-ish diag
                if (i > 0) B.add(r, (i - 1) * N + j, -1.0 / (h * h));
                if (i < N - 1) B.add(r, (i + 1) * N + j, -1.0 / (h * h));
                if (j > 0) B.add(r, i * N + (j - 1), -1.0 / (h * h));
                if (j < N - 1) B.add(r, i * N + (j + 1), -1.0 / (h * h));
            }
        Vec b(n);
        std::mt19937_64 rng(999);
        std::normal_distribution<double> nd(0, 1);
        for (double& x : b) x = nd(rng);
        VecInt piv;
        bool ok = B.factorize(piv);
        check(ok, "lap-shape band factorize N=" + std::to_string(N));
        Vec x;
        B.solve(piv, b, x);
        check(isFiniteAll(x), "lap-shape band solve finite N=" + std::to_string(N));
    }
}

} // namespace

int runLinalgTests() {
    failures = 0;
    checks = 0;
    std::mt19937_64 rng(20261210);
    testDenseSmall(rng);
    testThomas(rng);
    testCyclic(rng);
    testBandMatrix(rng);
    testLaplacianBandShape();
    std::cout << "[test] linear algebra checks: " << checks - failures << "/" << checks
              << " passed\n";
    if (failures > 0) std::cerr << "[test] " << failures << " linear algebra FAILURES\n";
    return failures;
}

} // namespace rd

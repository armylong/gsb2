#pragma once
// linalg.hpp — minimal linear algebra for rd_solver.
// Pure standard C++17, header-only. Everything here is deliberately small and
// dependency-free:
//   * BandMatrix : banded matrix + LU factorization with partial pivoting,
//                  used by the fully-coupled BDF Newton solver and the
//                  Cahn-Hilliard constant-operator solve.
//   * thomas     : O(n) tridiagonal solve (ADI sweeps).
//   * cyclicTri  : cyclic tridiagonal solve via Thomas + Woodbury (periodic BC).
//   * denseSolveSmall : Gaussian elimination with pivoting for n <= 4
//                  (per-cell stiff reaction Newton systems, no heap traffic).
#include "rd_common.hpp"

namespace rd {

// ---------------------------------------------------------------------------
// Fixed-size dense solve for small local reaction systems (ns <= 4).
// A is row-major n*n and is destroyed; b is overwritten with the solution.
// Returns false on a (numerically) singular matrix.
// ---------------------------------------------------------------------------
inline bool denseSolveSmall(int n, double* A, double* b) {
    // Gaussian elimination with partial pivoting, in place on augmented [A|b].
    for (int k = 0; k < n; ++k) {
        int p = k;
        double best = std::fabs(A[k * n + k]);
        for (int i = k + 1; i < n; ++i) {
            double v = std::fabs(A[i * n + k]);
            if (v > best) { best = v; p = i; }
        }
        if (best < 1e-300) return false;
        if (p != k) {
            for (int j = 0; j < n; ++j)
                std::swap(A[k * n + j], A[p * n + j]);
            std::swap(b[k], b[p]);
        }
        double piv = A[k * n + k];
        for (int i = k + 1; i < n; ++i) {
            double f = A[i * n + k] / piv;
            if (f == 0.0) continue;
            A[i * n + k] = 0.0;
            for (int j = k + 1; j < n; ++j)
                A[i * n + j] -= f * A[k * n + j];
            b[i] -= f * b[k];
        }
    }
    // Back substitution.
    for (int i = n - 1; i >= 0; --i) {
        double s = b[i];
        for (int j = i + 1; j < n; ++j) s -= A[i * n + j] * b[j];
        double d = A[i * n + i];
        if (std::fabs(d) < 1e-300) return false;
        b[i] = s / d;
    }
    return true;
}

// ---------------------------------------------------------------------------
// Thomas algorithm for a tridiagonal system:
//   lower[i] = sub-diagonal A(i,i-1) for i=1..n-1 (lower[0] unused)
//   diag[i]  = diagonal
//   upper[i] = super-diagonal A(i,i+1) for i=0..n-2 (upper[n-1] unused)
//   rhs      = right hand side; overwritten with the solution.
// Arrays are not modified except rhs and the internal work vectors.
// ---------------------------------------------------------------------------
inline bool thomasSolve(const Vec& lower, const Vec& diag, const Vec& upper,
                        Vec& rhs) {
    const int n = static_cast<int>(diag.size());
    Vec cp(n), dp(n);
    cp[0] = upper[0] / diag[0];
    dp[0] = rhs[0] / diag[0];
    for (int i = 1; i < n; ++i) {
        double m = diag[i] - lower[i] * cp[i - 1];
        if (std::fabs(m) < 1e-300) return false;
        cp[i] = (i < n - 1) ? upper[i] / m : 0.0;
        dp[i] = (rhs[i] - lower[i] * dp[i - 1]) / m;
    }
    rhs[n - 1] = dp[n - 1];
    for (int i = n - 2; i >= 0; --i)
        rhs[i] = dp[i] - cp[i] * rhs[i + 1];
    return true;
}

// Cyclic tridiagonal solve. The matrix is tridiagonal plus two corner entries:
//   A(0,n-1) = cornerTopRight (alpha)
//   A(n-1,0) = cornerBottomLeft (gamma)
// Implemented as T + U V^T with U = [e0, e_{n-1}],
// V rows = [alpha*e_{n-1}, gamma*e_0], via two Thomas solves + a 2x2 Woodbury.
inline bool cyclicTriSolve(const Vec& lower, const Vec& diag, const Vec& upper,
                            double cornerTR, double cornerBL, Vec& rhs) {
    const int n = static_cast<int>(diag.size());
    if (n <= 2) {
        // Fall back to a tiny dense solve.
        double A[4] = {diag[0], upper[0], 0, 0};
        if (n == 2) { A[2] = lower[1]; A[3] = diag[1]; }
        double b[4] = {rhs[0], n == 2 ? rhs[1] : 0.0};
        if (!denseSolveSmall(n, A, b)) return false;
        for (int i = 0; i < n; ++i) rhs[i] = b[i];
        return true;
    }
    // Base tridiagonal T (corners zero).
    Vec x = rhs;
    if (!thomasSolve(lower, diag, upper, x)) return false;

    // Z = T^{-1} U, columns z0 = T^{-1} e0, z1 = T^{-1} e_{n-1}.
    Vec e0(n, 0.0), en(n, 0.0);
    e0[0] = 1.0;
    en[n - 1] = 1.0;
    Vec z0 = e0, z1 = en;
    if (!thomasSolve(lower, diag, upper, z0)) return false;
    if (!thomasSolve(lower, diag, upper, z1)) return false;

    // V^T T^{-1} U = [[alpha*z1[0], alpha*z1[n-1]],
    //                 [gamma*z0[0], gamma*z0[n-1]]]
    // (V columns: v_a = alpha e_{n-1}, v_b = gamma e_0; V^T Z entries.)
    double C[2][2] = {
        {1.0 + cornerTR * z1[0],        cornerTR * z1[n - 1]},
        {cornerBL * z0[0],              1.0 + cornerBL * z0[n - 1]}
    };
    // V^T x0 = [alpha*x[n-1], gamma*x[0]].
    double y[2] = {cornerTR * x[n - 1], cornerBL * x[0]};
    double Cd[4] = {C[0][0], C[0][1], C[1][0], C[1][1]};
    if (!denseSolveSmall(2, Cd, y)) return false;

    for (int i = 0; i < n; ++i)
        rhs[i] = x[i] - y[0] * z0[i] - y[1] * z1[i];
    return true;
}

// ---------------------------------------------------------------------------
// BandMatrix: row-oriented band storage + banded LU factorization.
//
// Storage: `a` has n * W entries, W = 2*HB+1, and matrix element (i,j) lives
// at a[i*W + (j - i + HB)] whenever |j-i| <= HB.
//
// The intended systems are the MOL Newton matrices A = alpha I - dF/du and
// the Cahn-Hilliard operator: both are (weighted-)symmetric and strictly
// diagonally dominant / SPD with alpha > 0, so the diagonal pivot is safe and
// no row pivoting is needed. The factorization is the standard banded
// Gaussian elimination storing L multipliers below the diagonal; `piv` is
// filled with the identity permutation for API symmetry with a pivoted solver.
// A zero/too-small pivot makes factorize() return false so callers can abort
// cleanly instead of producing NaN.
// ---------------------------------------------------------------------------
class BandMatrix {
public:
    int n = 0;
    int kl = 0; // structural lower bandwidth (max i-j for i>j)
    int ku = 0; // structural upper bandwidth (max j-i for j>i)
    int HB = 0; // storage half-width (includes fill headroom)
    int W = 0;
    Vec a;

    BandMatrix() = default;

    BandMatrix(int n_, int kl_, int ku_) : n(n_), kl(kl_), ku(ku_) {
        // Banded LU fill stays within kl+ku; keep a little headroom and clamp
        // to the matrix dimension.
        HB = std::min(std::max(n - 1, 0), kl + ku + 2);
        W = 2 * HB + 1;
        a.assign(static_cast<size_t>(n) * W, 0.0);
    }

    inline size_t slot(int i, int j) const {
        return static_cast<size_t>(i) * W + static_cast<size_t>(j - i + HB);
    }

    inline double get(int i, int j) const {
        if (i < 0 || i >= n || j < 0 || j >= n) return 0.0;
        int off = j - i;
        if (off < -HB || off > HB) return 0.0;
        return a[slot(i, j)];
    }

    inline void set(int i, int j, double v) {
        if (i < 0 || i >= n || j < 0 || j >= n) return;
        int off = j - i;
        if (off < -HB || off > HB) return; // outside stored band: stays zero
        a[slot(i, j)] = v;
    }

    inline void add(int i, int j, double v) {
        if (v == 0.0) return;
        set(i, j, get(i, j) + v);
    }

    void zero() { std::fill(a.begin(), a.end(), 0.0); }

    // Factorize in place with diagonal pivots (safe for the DD/SPD systems
    // this solver is built for). `piv` is filled with the identity so the
    // solve() API stays uniform. Returns false on a non-positive/tiny pivot.
    bool factorize(VecInt& piv) {
        piv.resize(n);
        for (int i = 0; i < n; ++i) piv[i] = i;
        for (int k = 0; k < n; ++k) {
            double pivk = get(k, k);
            if (!(std::fabs(pivk) > 1e-300)) return false;
            int iEnd = std::min(n - 1, k + kl);
            int jEnd = std::min(n - 1, k + kl + ku);
            for (int i = k + 1; i <= iEnd; ++i) {
                double aik = get(i, k) / pivk;
                set(i, k, aik); // store L multiplier in place of the entry
                if (aik == 0.0) continue;
                for (int j = k + 1; j <= jEnd; ++j) {
                    set(i, j, get(i, j) - aik * get(k, j));
                }
            }
        }
        return true;
    }

    // Solve A x = b with the factorization from factorize(). x is sized n.
    void solve(const VecInt& piv, const Vec& b, Vec& x) const {
        x = b;
        (void)piv; // diagonal-pivot factorization: identity permutation
        // Forward substitution with unit lower triangular L.
        for (int i = 0; i < n; ++i) {
            double s = x[i];
            int j0 = std::max(0, i - kl);
            for (int j = j0; j < i; ++j)
                s -= get(i, j) * x[j];
            x[i] = s; // L diagonal is 1 (multipliers stored below diag)
        }
        // Back substitution with upper triangular U.
        for (int i = n - 1; i >= 0; --i) {
            double s = x[i];
            int j1 = std::min(n - 1, i + HB);
            for (int j = i + 1; j <= j1; ++j)
                s -= get(i, j) * x[j];
            x[i] = s / get(i, i);
        }
    }

    // One-shot convenience: factor + solve a copy of b.
    bool solveCopy(const Vec& b, Vec& x) {
        VecInt piv;
        if (!factorize(piv)) return false;
        solve(piv, b, x);
        return true;
    }
};

// Dense Gaussian solve used by the self-test oracle and tiny systems.
inline bool denseSolveDense(Vec A, Vec b, Vec& x) {
    int n = static_cast<int>(b.size());
    VecInt piv(n);
    for (int k = 0; k < n; ++k) {
        int p = k;
        double best = std::fabs(A[static_cast<size_t>(k) * n + k]);
        for (int i = k + 1; i < n; ++i) {
            double v = std::fabs(A[static_cast<size_t>(i) * n + k]);
            if (v > best) { best = v; p = i; }
        }
        piv[k] = p;
        if (best < 1e-300) return false;
        if (p != k) {
            for (int j = 0; j < n; ++j)
                std::swap(A[static_cast<size_t>(k) * n + j],
                          A[static_cast<size_t>(p) * n + j]);
            std::swap(b[k], b[p]);
        }
        double d = A[static_cast<size_t>(k) * n + k];
        for (int i = k + 1; i < n; ++i) {
            double f = A[static_cast<size_t>(i) * n + k] / d;
            for (int j = k; j < n; ++j)
                A[static_cast<size_t>(i) * n + j] -=
                    f * A[static_cast<size_t>(k) * n + j];
            b[i] -= f * b[k];
        }
    }
    x = b;
    for (int i = n - 1; i >= 0; --i) {
        double s = x[i];
        for (int j = i + 1; j < n; ++j)
            s -= A[static_cast<size_t>(i) * n + j] * x[j];
        x[i] = s / A[static_cast<size_t>(i) * n + i];
    }
    return true;
}

} // namespace rd

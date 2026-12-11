#pragma once

// Direct O(N) solver for a periodic tridiagonal (cyclic) linear system.
//
// Row j:  A[j]*x[j-1] + B[j]*x[j] + C[j]*x[j+1] = R[j], indices mod N.
//
// The interior chain j=1..N-2 is an ordinary tridiagonal system.  We solve it
// three times (RHS, unit forcing from x0, unit forcing from x_{N-1}), which
// gives affine expressions for the interior unknowns in terms of the two
// corner unknowns; the two corner rows then form a 2x2 system.  No iteration
// means the discrete energy identity is preserved to roundoff.

#include <cmath>
#include <stdexcept>
#include <vector>

namespace thermal {

namespace cyclic_detail {

inline void thomas(const std::vector<double>& sub, const std::vector<double>& diag,
                   const std::vector<double>& sup, const std::vector<double>& rhs,
                   std::vector<double>& x) {
    const int n = static_cast<int>(diag.size());
    std::vector<double> cp(n), dp(n);
    cp[0] = sup[0] / diag[0];
    dp[0] = rhs[0] / diag[0];
    for (int i = 1; i < n; ++i) {
        const double m = diag[i] - sub[i] * cp[i - 1];
        if (std::fabs(m) < 1e-300) throw std::runtime_error("Thomas: zero pivot");
        cp[i] = sup[i] / m;
        dp[i] = (rhs[i] - sub[i] * dp[i - 1]) / m;
    }
    x.assign(n, 0.0);
    x[n - 1] = dp[n - 1];
    for (int i = n - 2; i >= 0; --i) x[i] = dp[i] - cp[i] * x[i + 1];
}

}  // namespace cyclic_detail

inline void solveCyclicTridiagonal(const std::vector<double>& A,
                                  const std::vector<double>& B,
                                  const std::vector<double>& C,
                                  const std::vector<double>& R,
                                  std::vector<double>& x) {
    const int N = static_cast<int>(B.size());
    if (N < 4) throw std::runtime_error("cyclic solver requires N >= 4");
    const int n = N - 2;

    std::vector<double> sub(n, 0.0), diag(n), sup(n, 0.0);
    std::vector<double> r0(n), ru(n, 0.0), rv(n, 0.0);
    for (int i = 0; i < n; ++i) {
        const int j = i + 1;
        diag[i] = B[j];
        if (i > 0) sub[i] = A[j];
        if (i < n - 1) sup[i] = C[j];
        r0[i] = R[j];
        if (i == 0) ru[i] = A[j];        // coefficient of external x0
        if (i == n - 1) rv[i] = C[j];    // coefficient of external x_{N-1}
    }

    std::vector<double> y0, u, v;
    cyclic_detail::thomas(sub, diag, sup, r0, y0);
    cyclic_detail::thomas(sub, diag, sup, ru, u);
    cyclic_detail::thomas(sub, diag, sup, rv, v);

    const double e00 = B[0] - C[0] * u[0];
    const double e01 = A[0] - C[0] * v[0];
    const double r0c = R[0] - C[0] * y0[0];
    const double e10 = C[N - 1] - A[N - 1] * u[n - 1];
    const double e11 = B[N - 1] - A[N - 1] * v[n - 1];
    const double r1c = R[N - 1] - A[N - 1] * y0[n - 1];

    const double det = e00 * e11 - e01 * e10;
    double x0, xn;
    const double scale = std::fabs(e00 * e11) + std::fabs(e01 * e10) + 1e-30;
    if (std::fabs(det) > 1e-12 * scale) {
        x0 = (r0c * e11 - e01 * r1c) / det;
        xn = (e00 * r1c - r0c * e10) / det;
    } else {
        if (std::fabs(e00) >= std::fabs(e10)) {
            x0 = r0c / e00;
            xn = (r1c - e10 * x0) / e11;
        } else {
            xn = r1c / e11;
            x0 = (r0c - e01 * xn) / e00;
        }
    }

    x.resize(N);
    x[0] = x0;
    x[N - 1] = xn;
    for (int i = 0; i < n; ++i) {
        const int j = i + 1;
        x[j] = y0[i] - u[i] * x0 - v[i] * xn;
    }
}

}  // namespace thermal

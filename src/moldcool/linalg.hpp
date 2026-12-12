#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <stdexcept>
#include <utility>
#include <vector>

namespace moldcool {

// Compressed sparse row matrix (sorted column indices, summed duplicates).
struct CsrMatrix {
    int n = 0;
    std::vector<int> rowPtr;
    std::vector<int> colIdx;
    std::vector<double> val;

    CsrMatrix() = default;
    explicit CsrMatrix(int n_) : n(n_) { rowPtr.assign(n_ + 1, 0); }

    double get(int i, int j) const {
        if (i < 0 || i >= n) throw std::out_of_range("CsrMatrix::get row");
        for (int k = rowPtr[i]; k < rowPtr[i + 1]; ++k) {
            if (colIdx[k] == j) return val[k];
            if (colIdx[k] > j) break;
        }
        return 0.0;
    }

    double diag(int i) const { return get(i, i); }

    void matVec(const std::vector<double>& x, std::vector<double>& y) const {
        if (static_cast<int>(x.size()) != n || static_cast<int>(y.size()) != n)
            throw std::runtime_error("CsrMatrix::matVec size mismatch");
        for (int i = 0; i < n; ++i) {
            double s = 0.0;
            for (int k = rowPtr[i]; k < rowPtr[i + 1]; ++k)
                s += val[k] * x[colIdx[k]];
            y[i] = s;
        }
    }
};

// Assembles entries as (row, col, value) pushes, then merges.
class CsrBuilder {
public:
    explicit CsrBuilder(int n) : n_(n), rows_(n) {}

    void add(int i, int j, double v) {
        if (i < 0 || i >= n_ || j < 0 || j >= n_)
            throw std::out_of_range("CsrBuilder::add index out of range");
        if (v == 0.0) return;
        rows_[i].emplace_back(j, v);
    }

    CsrMatrix build() {
        CsrMatrix A(n_);
        A.rowPtr[0] = 0;
        for (int i = 0; i < n_; ++i) {
            auto& r = rows_[i];
            std::sort(r.begin(), r.end(),
                      [](const std::pair<int, double>& a, const std::pair<int, double>& b) {
                          return a.first < b.first;
                      });
            for (size_t k = 0; k < r.size();) {
                int j = r[k].first;
                double sum = 0.0;
                size_t m = k;
                while (m < r.size() && r[m].first == j) { sum += r[m].second; ++m; }
                if (sum != 0.0) {
                    A.colIdx.push_back(j);
                    A.val.push_back(sum);
                }
                k = m;
            }
            A.rowPtr[i + 1] = static_cast<int>(A.colIdx.size());
        }
        return A;
    }

private:
    int n_;
    std::vector<std::vector<std::pair<int, double>>> rows_;
};

struct CgResult {
    bool converged = false;
    int iterations = 0;
    double residual = 0.0;
};

// Deterministic preconditioned CG (Jacobi). Single-threaded so repeated runs
// follow identical floating-point operation order.
inline CgResult cgSolve(const CsrMatrix& A, std::vector<double>& x,
                        const std::vector<double>& b, double tol = 1e-11,
                        int maxIter = 4000) {
    const int n = A.n;
    if (static_cast<int>(x.size()) != n) x.assign(n, 0.0);
    std::vector<double> diag(n), r(n), z(n), p(n), Ap(n), tmp(n);
    for (int i = 0; i < n; ++i) {
        double d = A.diag(i);
        diag[i] = std::abs(d) > 1e-300 ? d : 1.0;
    }
    A.matVec(x, tmp);
    double bnorm = 0.0;
    for (int i = 0; i < n; ++i) {
        r[i] = b[i] - tmp[i];
        bnorm += b[i] * b[i];
    }
    bnorm = std::sqrt(bnorm);
    double rnorm = 0.0;
    for (double v : r) rnorm += v * v;
    rnorm = std::sqrt(rnorm);
    double scale = std::max(1.0, bnorm);
    CgResult res;
    res.residual = rnorm;
    if (rnorm <= tol * scale) { res.converged = true; return res; }

    for (int i = 0; i < n; ++i) z[i] = r[i] / diag[i];
    p = z;
    double rz = 0.0;
    for (int i = 0; i < n; ++i) rz += r[i] * z[i];

    for (int it = 1; it <= maxIter; ++it) {
        A.matVec(p, Ap);
        double pAp = 0.0;
        for (int i = 0; i < n; ++i) pAp += p[i] * Ap[i];
        if (pAp == 0.0 || !std::isfinite(pAp)) {
            res.iterations = it;
            return res;
        }
        double alpha = rz / pAp;
        double rnorm2 = 0.0;
        for (int i = 0; i < n; ++i) {
            x[i] += alpha * p[i];
            r[i] -= alpha * Ap[i];
            rnorm2 += r[i] * r[i];
        }
        rnorm = std::sqrt(rnorm2);
        res.residual = rnorm;
        if (rnorm <= tol * scale) {
            res.converged = true;
            res.iterations = it;
            return res;
        }
        for (int i = 0; i < n; ++i) z[i] = r[i] / diag[i];
        double rzNew = 0.0;
        for (int i = 0; i < n; ++i) rzNew += r[i] * z[i];
        double beta = rzNew / rz;
        for (int i = 0; i < n; ++i) p[i] = z[i] + beta * p[i];
        rz = rzNew;
        res.iterations = it;
    }
    return res; // converged stays false
}

// Solve a tridiagonal system (Thomas). Used by the independent polar reference.
inline bool thomasSolve(const std::vector<double>& lower, const std::vector<double>& diag,
                        const std::vector<double>& upper, const std::vector<double>& rhs,
                        std::vector<double>& x) {
    int n = static_cast<int>(diag.size());
    if (static_cast<int>(lower.size()) != n || static_cast<int>(upper.size()) != n ||
        static_cast<int>(rhs.size()) != n)
        return false;
    std::vector<double> cp(n), dp(n);
    cp[0] = upper[0] / diag[0];
    dp[0] = rhs[0] / diag[0];
    for (int i = 1; i < n; ++i) {
        double m = diag[i] - lower[i] * cp[i - 1];
        if (std::abs(m) < 1e-300) return false;
        cp[i] = (i + 1 < n ? upper[i] / m : 0.0);
        dp[i] = (rhs[i] - lower[i] * dp[i - 1]) / m;
    }
    x.assign(n, 0.0);
    x[n - 1] = dp[n - 1];
    for (int i = n - 2; i >= 0; --i) x[i] = dp[i] - cp[i] * x[i + 1];
    return true;
}

} // namespace moldcool

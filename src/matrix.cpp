#include "gmm_hmm/matrix.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <limits>
#include <utility>

namespace gmh {

EigenSymmetric jacobiEigenSymmetric(const Matrix& A, int max_sweeps, double tolerance) {
    const int n = A.rows();
    if (n == 0 || A.cols() != n) {
        throw std::invalid_argument("jacobiEigenSymmetric: expected non-empty square matrix");
    }
    if (!A.allFinite()) {
        throw std::invalid_argument("jacobiEigenSymmetric: non-finite input");
    }

    Matrix S = symmetrize(A);
    Matrix V = Matrix::identity(n);

    for (int sweep = 0; sweep < max_sweeps; ++sweep) {
        double off_sq = 0.0;
        double diag_sq = 0.0;
        for (int i = 0; i < n; ++i) {
            diag_sq += S(i, i) * S(i, i);
            for (int j = i + 1; j < n; ++j) {
                off_sq += S(i, j) * S(i, j);
            }
        }
        const double off_norm = std::sqrt(off_sq);
        const double diag_norm = std::sqrt(diag_sq);
        if (off_norm <= tolerance * std::max(1.0, diag_norm)) {
            break;
        }

        for (int p = 0; p < n; ++p) {
            for (int q = p + 1; q < n; ++q) {
                const double apq = S(p, q);
                if (std::abs(apq) <= std::numeric_limits<double>::min()) continue;

                const double app = S(p, p);
                const double aqq = S(q, q);
                // t = tan(theta), chosen so the rotation annihilates A_pq.
                const double tau = (aqq - app) / (2.0 * apq);
                double t;
                if (tau >= 0.0) {
                    t = 1.0 / (tau + std::sqrt(1.0 + tau * tau));
                } else {
                    t = -1.0 / (-tau + std::sqrt(1.0 + tau * tau));
                }
                const double c = 1.0 / std::sqrt(1.0 + t * t);
                const double s = t * c;

                // Right rotation of the matrix columns p,q.
                for (int k = 0; k < n; ++k) {
                    const double akp = S(k, p);
                    const double akq = S(k, q);
                    S(k, p) = c * akp - s * akq;
                    S(k, q) = s * akp + c * akq;
                }
                // Left rotation of the matrix rows p,q (congruence R^T S R).
                for (int k = 0; k < n; ++k) {
                    const double spk = S(p, k);
                    const double sqk = S(q, k);
                    S(p, k) = c * spk - s * sqk;
                    S(q, k) = s * spk + c * sqk;
                }
                // Accumulate eigenvectors: V <- V R.
                for (int k = 0; k < n; ++k) {
                    const double vkp = V(k, p);
                    const double vkq = V(k, q);
                    V(k, p) = c * vkp - s * vkq;
                    V(k, q) = s * vkp + c * vkq;
                }
            }
        }
    }

    EigenSymmetric result;
    result.values.resize(n);
    std::vector<int> order(n);
    for (int i = 0; i < n; ++i) {
        result.values[i] = S(i, i);
        order[i] = i;
    }
    std::sort(order.begin(), order.end(), [&](int a, int b) {
        return result.values[a] < result.values[b];
    });

    result.vectors = Matrix(n, n, 0.0);
    std::vector<double> sorted_values(n);
    for (int col = 0; col < n; ++col) {
        const int src = order[col];
        sorted_values[col] = result.values[src];
        for (int i = 0; i < n; ++i) {
            result.vectors(i, col) = V(i, src);
        }
    }
    result.values = std::move(sorted_values);
    return result;
}

bool choleskyLower(const Matrix& A, Matrix& L) {
    const int n = A.rows();
    if (n == 0 || A.cols() != n || !A.allFinite()) return false;

    L = Matrix::zeros(n, n);
    for (int i = 0; i < n; ++i) {
        for (int j = 0; j <= i; ++j) {
            double s = A(i, j);
            for (int k = 0; k < j; ++k) {
                s -= L(i, k) * L(j, k);
            }
            if (i == j) {
                if (!std::isfinite(s) || s <= 0.0) return false;
                L(i, i) = std::sqrt(s);
            } else {
                const double diag_j = L(j, j);
                if (!std::isfinite(s) || diag_j <= 0.0) return false;
                L(i, j) = s / diag_j;
            }
        }
    }
    return L.allFinite();
}

std::vector<double> solveLowerTriangular(const Matrix& L,
                                         const std::vector<double>& b) {
    const int n = L.rows();
    if (L.cols() != n || static_cast<int>(b.size()) != n) {
        throw std::invalid_argument("solveLowerTriangular: dimension mismatch");
    }
    std::vector<double> y(n, 0.0);
    for (int i = 0; i < n; ++i) {
        double s = b[i];
        for (int j = 0; j < i; ++j) {
            s -= L(i, j) * y[j];
        }
        const double diag = L(i, i);
        if (!(diag > 0.0) || !std::isfinite(diag)) {
            throw std::runtime_error("solveLowerTriangular: singular factor");
        }
        y[i] = s / diag;
    }
    return y;
}

Matrix symmetrize(const Matrix& A) {
    const int n = A.rows();
    Matrix out(n, A.cols());
    for (int i = 0; i < n; ++i) {
        for (int j = 0; j < A.cols(); ++j) {
            out(i, j) = 0.5 * (A(i, j) + A(j, i));
        }
    }
    return out;
}

bool stabilizeCovariance(const Matrix& raw_cov,
                         double rel_floor,
                         double abs_floor,
                         Matrix& stable_cov,
                         Matrix& chol_lower,
                         double& logdet) {
    const int n = raw_cov.rows();
    if (n == 0 || raw_cov.cols() != n || !raw_cov.allFinite()) return false;
    if (!(rel_floor >= 0.0) || !(abs_floor >= 0.0)) return false;

    const Matrix C = symmetrize(raw_cov);
    EigenSymmetric eig = jacobiEigenSymmetric(C);

    double lambda_max = 0.0;
    for (double v : eig.values) {
        if (std::isfinite(v) && v > lambda_max) lambda_max = v;
    }
    // Eigenvalues of a true covariance are non-negative; tiny negative values
    // are rounding noise and are brought back by the floor.
    const double floor = std::max(abs_floor, rel_floor * lambda_max);
    if (!(floor > 0.0) || !std::isfinite(floor)) {
        // Degenerate all-zero matrix with no usable scale: fall back to a
        // small but absolute regulariser in the caller's coordinate units.
        // 1e-12 is chosen to sit far below any realistic feature scale while
        // keeping every subsequent operation far from underflow.
        stable_cov = Matrix::identity(n).scaled(1e-12);
    } else {
        std::vector<double> clipped(n);
        for (int i = 0; i < n; ++i) {
            clipped[i] = std::max(eig.values[i], floor);
        }
        stable_cov = Matrix::zeros(n, n);
        for (int i = 0; i < n; ++i) {
            for (int j = 0; j < n; ++j) {
                double v = 0.0;
                for (int k = 0; k < n; ++k) {
                    v += eig.vectors(i, k) * clipped[k] * eig.vectors(j, k);
                }
                stable_cov(i, j) = v;
            }
        }
        if (!stable_cov.allFinite()) return false;
    }

    // Cholesky with escalating diagonal jitter as a last-resort guard.
    double jitter = 0.0;
    for (int attempt = 0; attempt < 6; ++attempt) {
        Matrix trial = stable_cov;
        if (jitter != 0.0) {
            const double j = jitter;
            for (int i = 0; i < n; ++i) trial(i, i) += j;
        }
        if (choleskyLower(trial, chol_lower)) {
            if (jitter != 0.0) stable_cov = trial;
            logdet = 0.0;
            for (int i = 0; i < n; ++i) logdet += 2.0 * std::log(chol_lower(i, i));
            return std::isfinite(logdet);
        }
        double trace = 0.0;
        for (int i = 0; i < n; ++i) trace += stable_cov(i, i);
        jitter = (attempt == 0 ? 1e-12 : jitter * 100.0) *
                 std::max(1.0, std::abs(trace) / n);
    }
    return false;
}

}  // namespace gmh

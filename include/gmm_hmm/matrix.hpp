// Core dense matrix / symmetric eigendecomposition / Cholesky primitives.
//
// Everything here is plain standard C++17 with RAII storage (std::vector),
// so there are no raw allocations to leak.  The numerical routines are written
// defensively:
//   * Jacobi eigenvalue decomposition is used to stabilise covariance matrices
//     that are rank-deficient (exact collinearity) or have wildly separated
//     eigenvalues (pathological variance disparity).
//   * Cholesky reports failure instead of producing NaN/Inf; callers escalate
//     the eigenvalue floor.
#pragma once

#include <cmath>
#include <cstddef>
#include <stdexcept>
#include <vector>

namespace gmh {

class Matrix {
public:
    Matrix() = default;

    Matrix(int rows, int cols, double value = 0.0)
        : rows_(rows), cols_(cols),
          data_(static_cast<std::size_t>(rows) * static_cast<std::size_t>(cols), value) {
        if (rows < 0 || cols < 0) {
            throw std::invalid_argument("Matrix: negative dimensions");
        }
    }

    static Matrix zeros(int rows, int cols) { return Matrix(rows, cols, 0.0); }

    static Matrix identity(int n) {
        Matrix m(n, n, 0.0);
        for (int i = 0; i < n; ++i) m(i, i) = 1.0;
        return m;
    }

    int rows() const noexcept { return rows_; }
    int cols() const noexcept { return cols_; }
    std::size_t size() const noexcept { return data_.size(); }

    double& operator()(int i, int j) {
        return data_[static_cast<std::size_t>(i) * static_cast<std::size_t>(cols_) +
                     static_cast<std::size_t>(j)];
    }

    double operator()(int i, int j) const {
        return data_[static_cast<std::size_t>(i) * static_cast<std::size_t>(cols_) +
                     static_cast<std::size_t>(j)];
    }

    double* data() noexcept { return data_.data(); }
    const double* data() const noexcept { return data_.data(); }

    bool allFinite() const noexcept {
        for (double v : data_) {
            if (!std::isfinite(v)) return false;
        }
        return true;
    }

    Matrix transposed() const {
        Matrix out(cols_, rows_);
        for (int i = 0; i < rows_; ++i) {
            for (int j = 0; j < cols_; ++j) {
                out(j, i) = (*this)(i, j);
            }
        }
        return out;
    }

    // C = A * B (naive i-k-j order; dimensions in this library are small,
    // typically D <= 32).
    Matrix multiply(const Matrix& B) const {
        if (cols_ != B.rows()) {
            throw std::invalid_argument("Matrix::multiply: dimension mismatch");
        }
        Matrix C(rows_, B.cols(), 0.0);
        for (int i = 0; i < rows_; ++i) {
            for (int k = 0; k < cols_; ++k) {
                const double aik = (*this)(i, k);
                if (aik == 0.0) continue;
                for (int j = 0; j < B.cols(); ++j) {
                    C(i, j) += aik * B(k, j);
                }
            }
        }
        return C;
    }

    Matrix operator*(const Matrix& B) const { return multiply(B); }

    Matrix scaled(double s) const {
        Matrix out = *this;
        for (double& v : out.data_) v *= s;
        return out;
    }

    void addScaled(const Matrix& B, double alpha) {
        if (rows_ != B.rows() || cols_ != B.cols()) {
            throw std::invalid_argument("Matrix::addScaled: dimension mismatch");
        }
        for (std::size_t i = 0; i < data_.size(); ++i) {
            data_[i] += alpha * B.data_[i];
        }
    }

private:
    int rows_ = 0;
    int cols_ = 0;
    std::vector<double> data_;
};

struct EigenSymmetric {
    std::vector<double> values;  // eigenvalues, ascending
    Matrix vectors;              // columns are the matching eigenvectors
};

// Cyclic Jacobi eigendecomposition of a real symmetric matrix.  Best-effort:
// even if the sweep budget is exhausted the returned decomposition is usable
// for covariance stabilisation (the caller floors every eigenvalue).
EigenSymmetric jacobiEigenSymmetric(const Matrix& A,
                                    int max_sweeps = 200,
                                    double tolerance = 1e-15);

// Cholesky factor L of a symmetric positive-definite matrix A = L L^T.
// Returns false (and leaves L undefined) when a non-positive / non-finite
// pivot is encountered instead of producing NaN.
bool choleskyLower(const Matrix& A, Matrix& L);

// Solve L y = b for a lower-triangular Cholesky factor.  b must have length
// L.rows(); the result has the same length.
std::vector<double> solveLowerTriangular(const Matrix& L,
                                         const std::vector<double>& b);

// Symmetrise a matrix in place-ish (returns 0.5*(A + A^T)).
Matrix symmetrize(const Matrix& A);

// Build a numerically safe positive-definite covariance:
//   1. symmetrise to kill rounding asymmetry,
//   2. Jacobi eigen-decompose,
//   3. clip eigenvalues to  max(abs_floor, rel_floor * lambda_max),
//   4. reconstruct and Cholesky-factor.
// On the extremely unlikely Cholesky failure the diagonal jitter is
// escalated internally.  Returns false only for non-finite input / bad dims.
bool stabilizeCovariance(const Matrix& raw_cov,
                         double rel_floor,
                         double abs_floor,
                         Matrix& stable_cov,
                         Matrix& chol_lower,
                         double& logdet);

}  // namespace gmh

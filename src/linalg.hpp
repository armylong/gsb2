// Complex linear algebra: a banded LU (LAPACK zgbtrf style, retained as a
// utility) and the dense partial-pivot LU used by the block-tridiagonal solver.
#pragma once
#include <complex>
#include <vector>
#include <cmath>
#include <stdexcept>
#include <algorithm>
#include <cstdint>

using Cplx = std::complex<double>;

// Band matrix in LAPACK general-band storage (reference utility; the acoustic
// solver factors its block-tridiagonal system via DenseMatrix instead).
// rows = 2*kl + ku + 1, cols = n.
// A(i,j) lives at ab[(ku + kl) + (i-j)][j].
// The extra kl top rows hold elimination fill-in.
class BandMatrix {
public:
    int n, kl, ku, lda;
    std::vector<Cplx> ab; // size lda*n, row-major over (band-row, col)
    std::vector<int> piv;

    BandMatrix(int n_, int kl_, int ku_)
        : n(n_), kl(kl_), ku(ku_), lda(2 * kl_ + ku_ + 1),
          ab(lda * n_, Cplx(0, 0)), piv(n_) {}

    int rowIndex(int i, int j) const { return ku + kl + (i - j); }

    Cplx& at(int i, int j) {
        int r = rowIndex(i, j);
        if (r < 0 || r >= lda)
            throw std::runtime_error("band width exceeded at (" +
                                     std::to_string(i) + "," + std::to_string(j) + ")");
        return ab[r * n + j];
    }
    void add(int i, int j, Cplx v) { at(i, j) += v; }

    // LU factorization (partial pivoting), LAPACK zgbtrf banded storage.
    // Stored band rows are 0..2*kl+ku; the original matrix occupies rows
    // kl..2*kl+ku (diagonal at row kl+ku), with the top kl rows reserved for
    // upper fill caused by pivoting.
    void factor() {
        for (int i = 0; i < n; ++i) piv[i] = i;
        for (int j = 0; j < n; ++j) {
            // pivot search in column j, stored rows for matrix rows j..j+kl
            int imax = j;
            double best = std::abs(ab[rowIndex(j, j) * n + j]);
            int ilo = std::min(n - 1, j + kl);
            for (int i = j + 1; i <= ilo; ++i) {
                double v = std::abs(ab[rowIndex(i, j) * n + j]);
                if (v > best) { best = v; imax = i; }
            }
            if (best == 0.0)
                throw std::runtime_error("singular band matrix at col " + std::to_string(j));
            if (imax != j) {
                std::swap(piv[j], piv[imax]);
                // LAPACK zgbtrf row interchange. After earlier pivots the
                // upper band carries fill, so a row's leftmost stored column
                // is imax-kl-ku; the rightmost column row j can reach is j+ku.
                int j1 = std::max(0, imax - kl - ku);
                int j2 = std::min(n - 1, j + ku);
                for (int jj = j1; jj <= j2; ++jj) {
                    int r1 = rowIndex(j, jj);
                    int r2 = rowIndex(imax, jj);
                    bool in1 = r1 >= 0 && r1 < lda;
                    bool in2 = r2 >= 0 && r2 < lda;
                    if (in1 && in2)
                        std::swap(ab[r1 * n + jj], ab[r2 * n + jj]);
                    else if (in1)
                        ab[r1 * n + jj] = Cplx(0, 0);
                    else if (in2)
                        ab[r2 * n + jj] = Cplx(0, 0);
                }
            }
            Cplx pivot = ab[rowIndex(j, j) * n + j];
            for (int i = j + 1; i <= std::min(n - 1, j + kl); ++i) {
                Cplx m = ab[rowIndex(i, j) * n + j] / pivot;
                ab[rowIndex(i, j) * n + j] = m;
                int jmax = std::min(n - 1, j + ku + kl);
                for (int jj = j + 1; jj <= jmax; ++jj) {
                    int ri = rowIndex(i, jj), rj = rowIndex(j, jj);
                    if (ri < 0 || ri >= lda || rj < 0 || rj >= lda) continue;
                    ab[ri * n + jj] -= m * ab[rj * n + jj];
                }
            }
        }
    }

    // Solve A X = B for nrhs right-hand sides (B columns overwritten with X).
    void solveInPlace(std::vector<Cplx>& B, int nrhs) const {
        // piv[] is the accumulated row permutation; permute the RHS fully
        // before the banded forward substitution.
        for (int rhs = 0; rhs < nrhs; ++rhs) {
            Cplx* b = B.data() + (size_t)rhs * n;
            std::vector<Cplx> y(n);
            for (int k = 0; k < n; ++k) y[k] = b[piv[k]];
            for (int k = 0; k < n; ++k) {       // forward: L y = P b
                int ilast = std::min(n - 1, k + kl);
                for (int i = k + 1; i <= ilast; ++i)
                    y[i] -= ab[rowIndex(i, k) * n + k] * y[k];
            }
            for (int k = n - 1; k >= 0; --k) {  // back: U x = y
                Cplx s = y[k];
                int jlast = std::min(n - 1, k + ku + kl);
                for (int j = k + 1; j <= jlast; ++j) {
                    int r = rowIndex(k, j);
                    if (r >= 0 && r < lda) s -= ab[r * n + j] * y[j];
                }
                y[k] = s / ab[rowIndex(k, k) * n + k];
            }
            for (int k = 0; k < n; ++k) b[k] = y[k];
        }
    }
};

// Dense complex matrix with partial-pivot LU. Square for factorization;
// rectangular matrices can be built as temporaries (e.g. block products).
class DenseMatrix {
public:
    int rows, cols;
    std::vector<Cplx> a; // row-major rows*cols
    std::vector<int> piv;
    explicit DenseMatrix(int n_) : rows(n_), cols(n_), a(n_ * n_, Cplx(0, 0)), piv(n_) {}
    DenseMatrix(int r_, int c_) : rows(r_), cols(c_), a(r_ * c_, Cplx(0, 0)),
                                  piv(std::max(r_, c_)) {}
    int n() const { return rows; }
    Cplx& at(int i, int j) { return a[(size_t)i * cols + j]; }
    const Cplx& at(int i, int j) const { return a[(size_t)i * cols + j]; }

    // y = this * x (x length cols)
    std::vector<Cplx> multiply(const std::vector<Cplx>& x) const {
        std::vector<Cplx> y(rows, Cplx(0, 0));
        for (int i = 0; i < rows; ++i) {
            Cplx s(0, 0);
            for (int j = 0; j < cols; ++j) s += a[(size_t)i * cols + j] * x[j];
            y[i] = s;
        }
        return y;
    }

    void factor() {
        if (rows != cols) throw std::runtime_error("factor: matrix not square");
        int n = rows;
        for (int i = 0; i < n; ++i) piv[i] = i;
        for (int j = 0; j < n; ++j) {
            int imax = j;
            double best = std::abs(at(j, j));
            for (int i = j + 1; i < n; ++i)
                if (std::abs(at(i, j)) > best) { best = std::abs(at(i, j)); imax = i; }
            if (best == 0.0) throw std::runtime_error("singular dense matrix");
            if (imax != j) {
                std::swap(piv[j], piv[imax]);
                for (int jj = 0; jj < n; ++jj) std::swap(at(j, jj), at(imax, jj));
            }
            for (int i = j + 1; i < n; ++i) {
                Cplx m = at(i, j) / at(j, j);
                at(i, j) = m;
                for (int jj = j + 1; jj < n; ++jj) at(i, jj) -= m * at(j, jj);
            }
        }
    }
    void solveInPlace(std::vector<Cplx>& B, int nrhs) const {
        if (rows != cols) throw std::runtime_error("solve: matrix not square");
        int n = rows;
        // piv[] is the accumulated row permutation: row k of the factored
        // system holds original row piv[k]. Apply the full permutation before
        // forward substitution (sequential swaps would be incorrect).
        for (int rhs = 0; rhs < nrhs; ++rhs) {
            Cplx* b = B.data() + (size_t)rhs * n;
            std::vector<Cplx> y(n);
            for (int k = 0; k < n; ++k) y[k] = b[piv[k]];
            for (int k = 0; k < n; ++k) {       // forward: L y = P b
                Cplx s = y[k];
                for (int i = k + 1; i < n; ++i) y[i] -= at(i, k) * s;
            }
            for (int k = n - 1; k >= 0; --k) {  // back: U x = y
                Cplx s = y[k];
                for (int j = k + 1; j < n; ++j) s -= at(k, j) * y[j];
                y[k] = s / at(k, k);
            }
            for (int k = 0; k < n; ++k) b[k] = y[k];
        }
    }

    // Solve A^T x = b using existing factors PA = LU.
    // A^T = U^T L^T P^T -> x = P^T L^{-T} U^{-T} b (no conjugation: plain T).
    void solveTransposeInPlace(std::vector<Cplx>& b) const {
        if (rows != cols) throw std::runtime_error("solveTranspose: not square");
        int n = rows;
        std::vector<Cplx> z(n), w(n);
        // U^T z = b; U^T lower triangular, diagonal U(k,k).
        for (int k = 0; k < n; ++k) {
            Cplx s = b[k];
            for (int j = 0; j < k; ++j) s -= at(j, k) * z[j]; // U^T(k,j)=U(j,k)
            z[k] = s / at(k, k);
        }
        // L^T w = z; L^T upper triangular with unit diagonal, L(j,k) below.
        for (int k = n - 1; k >= 0; --k) {
            Cplx s = z[k];
            for (int j = k + 1; j < n; ++j) s -= at(j, k) * w[j]; // L^T(k,j)=L(j,k)
            w[k] = s;
        }
        // x = P^T w: (P^T w)[piv[k]] = w[k].
        for (int k = 0; k < n; ++k) b[piv[k]] = w[k];
    }
};

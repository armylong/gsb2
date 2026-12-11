// Block-tridiagonal solver (variable block sizes) via block Thomas algorithm.
//
//   [ D0  U0                 ]
//   [ L1  D1  U1             ]
//   [      ...               ]
//   [           L{b-1} D{b-1}]
// Diagonal blocks are dense complex matrices, factored in place with partial
// pivot LU. Block Gaussian elimination updates D_i in place; memory is
// O(sum s_i^2) and there is no scalar pivot fill-in to track.
#pragma once
#include "linalg.hpp"
#include <vector>
#include <memory>
#include <stdexcept>

class BlockTridiag {
public:
    // sizes[i] = row/column dimension of block i.
    explicit BlockTridiag(const std::vector<int>& sizes)
        : nblocks((int)sizes.size()), sizes_(sizes),
          offset_(sizes.size() + 1, 0) {
        for (int i = 0; i < nblocks; ++i) offset_[i + 1] = offset_[i] + sizes_[i];
        n = offset_.back();
        diag_.reserve(nblocks);
        for (int s : sizes_) diag_.emplace_back(s);
        lower_.resize(nblocks);
        upper_.resize(nblocks);
        for (int i = 1; i < nblocks; ++i)
            lower_[i] = std::make_unique<DenseMatrix>(sizes_[i], sizes_[i - 1]);
        for (int i = 0; i < nblocks - 1; ++i)
            upper_[i] = std::make_unique<DenseMatrix>(sizes_[i], sizes_[i + 1]);
    }

    int blockOfRow(int row) const {
        int i = 0;
        while (offset_[i + 1] <= row) ++i;
        return i;
    }

    void add(int row, int col, Cplx v) {
        int bi = blockOfRow(row), bj = blockOfRow(col);
        int li = row - offset_[bi], lj = col - offset_[bj];
        if (bi == bj) diag_[bi].at(li, lj) += v;
        else if (bj == bi + 1) upper_[bi]->at(li, lj) += v;
        else if (bj == bi - 1) lower_[bi]->at(li, lj) += v;
        else throw std::runtime_error("BlockTridiag: entry outside block band");
    }

    const DenseMatrix& diagStored(int i) const { return diag_[i]; }
    const DenseMatrix& lowerStored(int i) const { return *lower_[i]; }
    const DenseMatrix& upperStored(int i) const { return *upper_[i]; }
    DenseMatrix& diagRef(int i) { return diag_[i]; }
    DenseMatrix& lowerRef(int i) { return *lower_[i]; }
    DenseMatrix& upperRef(int i) { return *upper_[i]; }

    void factor() {
        diag_[0].factor();
        for (int i = 1; i < nblocks; ++i) {
            int sp = sizes_[i - 1], si = sizes_[i];
            // T = L_i * inv(Dhat_{i-1}); L_i is si x sp. Each row r of T
            // satisfies T_r * D = L_r, i.e. D^T T_r^T = L_r^T, solved via the
            // transpose system using D's existing LU factors.
            DenseMatrix T(si, sp);
            std::vector<Cplx> rhs(sp);
            for (int r = 0; r < si; ++r) {
                for (int c = 0; c < sp; ++c) rhs[c] = lower_[i]->at(r, c);
                diag_[i - 1].solveTransposeInPlace(rhs);
                for (int c = 0; c < sp; ++c) T.at(r, c) = rhs[c];
            }
            // D_i <- D_i - T * U_{i-1}
            for (int r = 0; r < si; ++r)
                for (int c = 0; c < si; ++c) {
                    Cplx s(0, 0);
                    for (int k = 0; k < sp; ++k)
                        s += T.at(r, k) * upper_[i - 1]->at(k, c);
                    diag_[i].at(r, c) -= s;
                }
            diag_[i].factor();
        }
    }

    void solveInPlace(std::vector<Cplx>& b) const {
        std::vector<std::vector<Cplx>> y(nblocks);
        for (int i = 0; i < nblocks; ++i)
            y[i].assign(b.begin() + offset_[i], b.begin() + offset_[i + 1]);
        // forward elimination of lower blocks:
        // y_i <- y_i - L_i * inv(Dhat_{i-1}) y_{i-1}
        for (int i = 1; i < nblocks; ++i) {
            std::vector<Cplx> t = y[i - 1];
            diag_[i - 1].solveInPlace(t, 1);
            std::vector<Cplx> corr = lower_[i]->multiply(t);
            for (int r = 0; r < sizes_[i]; ++r) y[i][r] -= corr[r];
        }
        // back substitution: x_i = inv(Dhat_i) (y_i - U_i x_{i+1})
        std::vector<std::vector<Cplx>> x(nblocks);
        for (int i = nblocks - 1; i >= 0; --i) {
            std::vector<Cplx> rhs = y[i];
            if (i < nblocks - 1) {
                std::vector<Cplx> corr = upper_[i]->multiply(x[i + 1]);
                for (int r = 0; r < sizes_[i]; ++r) rhs[r] -= corr[r];
            }
            diag_[i].solveInPlace(rhs, 1);
            x[i] = rhs;
        }
        for (int i = 0; i < nblocks; ++i)
            for (int r = 0; r < sizes_[i]; ++r)
                b[offset_[i] + r] = x[i][r];
    }

private:
    int nblocks, n;
    std::vector<int> sizes_, offset_;
    std::vector<DenseMatrix> diag_;
    std::vector<std::unique_ptr<DenseMatrix>> lower_;
    std::vector<std::unique_ptr<DenseMatrix>> upper_;
};

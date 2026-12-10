// multigrid.hpp — 二维压力泊松方程的几何多重网格求解器
//
// 求解五点算子 A phi = rhs（周期情形半正定、解差一常数）：
//   A phi = ac*pc - aw*pw - ae*pe - as*ps - an*pn
//   * 周期边界：两方向周期，解扣除均值。
//   * 齐次 Neumann 固壁边界：法向零梯度，缺方向邻居系数置零，对角相应减小。
// 各层算子在本层网格上重离散（保持 A*1=0）；限制为边界归一化的全加权，
// 延拓为双线性。红黑 Gauss–Seidel 光滑。全部手写，无第三方库。
#pragma once

#include <vector>
#include <cmath>
#include <algorithm>
#include <cassert>
#include <chrono>
#include <numeric>

namespace ns2d {

struct PoissonResult {
    int iterations = 0;
    double residual = 0.0;
    bool converged = false;
    double elapsed_ms = 0.0;
};

namespace detail_poisson {

inline int wrapPeriodic(int i, int n) {
    int r = i % n;
    return r < 0 ? r + n : r;
}

struct StencilLevel {
    int nx = 0, ny = 0;
    double dx = 0.0, dy = 0.0;
    std::vector<double> ac, aw, ae, as, an;  // 五点模板（非负系数）
    std::vector<double> phi, rhs, res;
};

}  // namespace detail_poisson

class PoissonMG {
public:
    PoissonMG(int nx, int ny, double dx, double dy, bool periodic,
              bool /*mac*/,
              int pre_smooth = 2, int post_smooth = 2, int coarse_sweeps = 80)
        : PoissonMG(nx, ny, dx, dy, periodic, pre_smooth, post_smooth,
                    coarse_sweeps) {}

    PoissonMG(int nx, int ny, double dx, double dy, bool periodic,
              int pre_smooth = 2, int post_smooth = 2, int coarse_sweeps = 80)
        : per_(periodic), n_pre_(pre_smooth), n_post_(post_smooth),
          n_coarse_(coarse_sweeps) {
        assert(nx >= 4 && ny >= 4 && nx % 2 == 0 && ny % 2 == 0);
        int cx = nx, cy = ny;
        double cdx = dx, cdy = dy;
        while (true) {
            detail_poisson::StencilLevel lv;
            lv.nx = cx; lv.ny = cy; lv.dx = cdx; lv.dy = cdy;
            size_t sz = static_cast<size_t>(cx) * cy;
            lv.ac.assign(sz, 0.0); lv.aw.assign(sz, 0.0);
            lv.ae.assign(sz, 0.0); lv.as.assign(sz, 0.0);
            lv.an.assign(sz, 0.0);
            lv.phi.assign(sz, 0.0); lv.rhs.assign(sz, 0.0);
            lv.res.assign(sz, 0.0);
            levels_.push_back(std::move(lv));
            if (!canCoarsen(cx, cy)) break;
            cx /= 2; cy /= 2; cdx *= 2.0; cdy *= 2.0;
        }
        for (auto& lv : levels_) discretize(lv);
    }

    int n_levels() const { return static_cast<int>(levels_.size()); }

    PoissonResult solve(const std::vector<double>& rhs,
                        std::vector<double>& x,
                        double tol, int max_cycles) {
        auto t0 = std::chrono::high_resolution_clock::now();
        auto& fine = levels_.front();
        assert(rhs.size() == fine.ac.size());
        double mean = std::accumulate(rhs.begin(), rhs.end(), 0.0) /
                      static_cast<double>(rhs.size());
        for (size_t k = 0; k < rhs.size(); ++k) fine.rhs[k] = rhs[k] - mean;
        std::fill(fine.phi.begin(), fine.phi.end(), 0.0);
        PoissonResult out = runCycles(tol, max_cycles);
        x = fine.phi;
        if (per_) removeMean(x);
        auto t1 = std::chrono::high_resolution_clock::now();
        out.elapsed_ms =
            std::chrono::duration<double, std::milli>(t1 - t0).count();
        return out;
    }

    PoissonResult runCycles(double tol, int max_cycles) {
        auto& fine = levels_.front();
        double rhs_norm = std::sqrt(std::inner_product(
            fine.rhs.begin(), fine.rhs.end(), fine.rhs.begin(), 0.0));
        double scale = rhs_norm > 1e-30 ? rhs_norm : 1.0;
        PoissonResult out;
        for (int it = 1; it <= max_cycles; ++it) {
            vCycle(0);
            double rn = residualNorm(0);
            out.iterations = it;
            out.residual = rn / scale;
            if (out.residual <= tol) {
                out.converged = true;
                break;
            }
        }
        return out;
    }

private:
    bool per_;
    int n_pre_, n_post_, n_coarse_;
    std::vector<detail_poisson::StencilLevel> levels_;

    bool canCoarsen(int nx, int ny) const {
        if (nx % 2 != 0 || ny % 2 != 0) return false;
        return nx / 2 >= 4 && ny / 2 >= 4;
    }

    int nbr(int i, int n) const {
        return per_ ? detail_poisson::wrapPeriodic(i, n)
                    : std::clamp(i, 0, n - 1);
    }

    // 在本层网格重离散标准五点 -∇²。Neumann 边界缺方向置零并减小对角，
    // 严格保持 A*1=0（常数零空间）。
    void discretize(detail_poisson::StencilLevel& lv) {
        double idx2 = 1.0 / (lv.dx * lv.dx);
        double idy2 = 1.0 / (lv.dy * lv.dy);
        for (int j = 0; j < lv.ny; ++j)
            for (int i = 0; i < lv.nx; ++i) {
                size_t k = static_cast<size_t>(i) +
                           static_cast<size_t>(j) * lv.nx;
                double aw = (per_ || i > 0) ? idx2 : 0.0;
                double ae = (per_ || i < lv.nx - 1) ? idx2 : 0.0;
                double as = (per_ || j > 0) ? idy2 : 0.0;
                double an = (per_ || j < lv.ny - 1) ? idy2 : 0.0;
                lv.aw[k] = aw; lv.ae[k] = ae;
                lv.as[k] = as; lv.an[k] = an;
                lv.ac[k] = aw + ae + as + an;
            }
    }

    double phiAt(const detail_poisson::StencilLevel& lv, int i, int j) const {
        return lv.phi[static_cast<size_t>(nbr(i, lv.nx)) +
                      static_cast<size_t>(nbr(j, lv.ny)) * lv.nx];
    }

    double applyA(const detail_poisson::StencilLevel& lv,
                  int i, int j) const {
        size_t k = static_cast<size_t>(i) +
                   static_cast<size_t>(j) * lv.nx;
        return lv.ac[k] * lv.phi[k] -
               lv.aw[k] * phiAt(lv, i - 1, j) -
               lv.ae[k] * phiAt(lv, i + 1, j) -
               lv.as[k] * phiAt(lv, i, j - 1) -
               lv.an[k] * phiAt(lv, i, j + 1);
    }

    void smooth(detail_poisson::StencilLevel& lv, int color) const {
        for (int j = 0; j < lv.ny; ++j)
            for (int i = 0; i < lv.nx; ++i) {
                if (((i + j) & 1) != color) continue;
                size_t k = static_cast<size_t>(i) +
                           static_cast<size_t>(j) * lv.nx;
                double nb = lv.aw[k] * phiAt(lv, i - 1, j) +
                            lv.ae[k] * phiAt(lv, i + 1, j) +
                            lv.as[k] * phiAt(lv, i, j - 1) +
                            lv.an[k] * phiAt(lv, i, j + 1);
                lv.phi[k] = (lv.rhs[k] + nb) / lv.ac[k];
            }
    }

    void smoothSweeps(detail_poisson::StencilLevel& lv, int n) const {
        for (int k = 0; k < n; ++k) { smooth(lv, 0); smooth(lv, 1); }
    }

    double residualNorm(int lvl) const {
        const auto& lv = levels_[lvl];
        double s = 0.0;
        for (int j = 0; j < lv.ny; ++j)
            for (int i = 0; i < lv.nx; ++i) {
                double r = lv.rhs[static_cast<size_t>(i) +
                                  static_cast<size_t>(j) * lv.nx] -
                           applyA(lv, i, j);
                s += r * r;
            }
        return std::sqrt(s);
    }

    void computeResidual(int lvl) {
        auto& lv = levels_[lvl];
        for (int j = 0; j < lv.ny; ++j)
            for (int i = 0; i < lv.nx; ++i) {
                size_t k = static_cast<size_t>(i) +
                           static_cast<size_t>(j) * lv.nx;
                lv.res[k] = lv.rhs[k] - applyA(lv, i, j);
            }
    }

    // 细格 (fi,fj) 的延拓连接（粗索引+权重）。Neumann 越界折回。
    struct PTerm { int I, J; double w; };
    void prolongTerms(int fi, int fj, int cnx, int cny,
                      PTerm out[4], int& nterm) const {
        int Ic = fi / 2, Jc = fj / 2;
        double wx = (fi & 1) ? 0.5 : 1.0;
        double wy = (fj & 1) ? 0.5 : 1.0;
        int Ir[2] = {Ic, Ic + 1}, Jr[2] = {Jc, Jc + 1};
        double wa[2] = {wx, 1.0 - wx}, wb[2] = {wy, 1.0 - wy};
        nterm = 0;
        for (int bj = 0; bj < 2; ++bj)
            for (int bi = 0; bi < 2; ++bi) {
                double w = wa[bi] * wb[bj];
                if (w == 0.0) continue;
                int II = per_ ? detail_poisson::wrapPeriodic(Ir[bi], cnx)
                              : std::clamp(Ir[bi], 0, cnx - 1);
                int JJ = per_ ? detail_poisson::wrapPeriodic(Jr[bj], cny)
                              : std::clamp(Jr[bj], 0, cny - 1);
                out[nterm++] = {II, JJ, w};
            }
    }

    void prolongCorrection(int lvl) {
        const auto& c = levels_[lvl + 1];
        auto& f = levels_[lvl];
        for (int fj = 0; fj < f.ny; ++fj)
            for (int fi = 0; fi < f.nx; ++fi) {
                PTerm t[4]; int nt;
                prolongTerms(fi, fj, c.nx, c.ny, t, nt);
                double corr = 0.0;
                for (int q = 0; q < nt; ++q)
                    corr += t[q].w * c.phi[static_cast<size_t>(t[q].I) +
                                          static_cast<size_t>(t[q].J) * c.nx];
                f.phi[static_cast<size_t>(fi) +
                      static_cast<size_t>(fj) * f.nx] += corr;
            }
    }

    // 全加权限制（与延拓转置配套）。Neumann 边界处越界细格折回并累加，
    // 再按该粗格实际权重和归一化，保证常向量被精确保持（R 1 = 1）。
    void restrictRhs(int lvl) {
        const auto& f = levels_[lvl];
        auto& c = levels_[lvl + 1];
        std::fill(c.phi.begin(), c.phi.end(), 0.0);
        std::fill(c.rhs.begin(), c.rhs.end(), 0.0);
        std::vector<double> wsum(c.ac.size(), 0.0);
        for (int fj = 0; fj < f.ny; ++fj)
            for (int fi = 0; fi < f.nx; ++fi) {
                double rv = f.res[static_cast<size_t>(fi) +
                                  static_cast<size_t>(fj) * f.nx];
                PTerm t[4]; int nt;
                prolongTerms(fi, fj, c.nx, c.ny, t, nt);
                for (int q = 0; q < nt; ++q) {
                    size_t ck = static_cast<size_t>(t[q].I) +
                                static_cast<size_t>(t[q].J) * c.nx;
                    c.rhs[ck] += 0.25 * t[q].w * rv;
                    wsum[ck] += 0.25 * t[q].w;
                }
            }
        if (!per_) {
            // 边界归一化：使每个粗格的限制权重和为 1（常数精确保留）。
            for (size_t k = 0; k < c.rhs.size(); ++k)
                if (wsum[k] > 0.0) c.rhs[k] /= wsum[k];
        } else {
            double m = std::accumulate(c.rhs.begin(), c.rhs.end(), 0.0) /
                       static_cast<double>(c.rhs.size());
            for (double& v : c.rhs) v -= m;
        }
    }

    void vCycle(int lvl) {
        auto& lv = levels_[lvl];
        if (lvl == static_cast<int>(levels_.size()) - 1) {
            smoothSweeps(lv, n_coarse_);
            if (per_) removeMean(lv.phi);
            return;
        }
        smoothSweeps(lv, n_pre_);
        computeResidual(lvl);
        restrictRhs(lvl);
        vCycle(lvl + 1);
        prolongCorrection(lvl);
        smoothSweeps(lv, n_post_);
    }

    static void removeMean(std::vector<double>& x) {
        double m = std::accumulate(x.begin(), x.end(), 0.0) /
                   static_cast<double>(x.size());
        for (double& v : x) v -= m;
    }
};

// 基础对照：加权 Jacobi（ω=2/3），同五点算子，展示朴素迭代的网格依赖恶化。
class JacobiPoissonSolver {
public:
    JacobiPoissonSolver(int nx, int ny, double dx, double dy, bool periodic,
                        bool /*mac*/ = false)
        : nx_(nx), ny_(ny), per_(periodic),
          x_(static_cast<size_t>(nx) * ny, 0.0),
          xnew_(static_cast<size_t>(nx) * ny, 0.0) {
        idx2_ = 1.0 / (dx * dx);
        idy2_ = 1.0 / (dy * dy);
    }

    PoissonResult solve(const std::vector<double>& rhs,
                        std::vector<double>& x,
                        double tol, int max_iter) {
        auto t0 = std::chrono::high_resolution_clock::now();
        double mean = std::accumulate(rhs.begin(), rhs.end(), 0.0) /
                      static_cast<double>(rhs.size());
        std::fill(x_.begin(), x_.end(), 0.0);
        const double omega = 2.0 / 3.0;
        double rhs_norm = 0.0;
        for (double v : rhs) { double r = v - mean; rhs_norm += r * r; }
        double scale = rhs_norm > 1e-30 ? std::sqrt(rhs_norm) : 1.0;

        PoissonResult out;
        for (int it = 1; it <= max_iter; ++it) {
            for (int j = 0; j < ny_; ++j)
                for (int i = 0; i < nx_; ++i) {
                    size_t k = static_cast<size_t>(i) +
                               static_cast<size_t>(j) * nx_;
                    double aw = (per_ || i > 0) ? idx2_ : 0.0;
                    double ae = (per_ || i < nx_ - 1) ? idx2_ : 0.0;
                    double as = (per_ || j > 0) ? idy2_ : 0.0;
                    double an = (per_ || j < ny_ - 1) ? idy2_ : 0.0;
                    double ac = aw + ae + as + an;
                    double nb = aw * at(i - 1, j) + ae * at(i + 1, j) +
                                as * at(i, j - 1) + an * at(i, j + 1);
                    xnew_[k] = x_[k] + omega *
                               ((rhs[k] - mean) - (ac * x_[k] - nb)) / ac;
                }
            x_.swap(xnew_);
            double rn = 0.0;
            for (int j = 0; j < ny_; ++j)
                for (int i = 0; i < nx_; ++i) {
                    size_t k = static_cast<size_t>(i) +
                               static_cast<size_t>(j) * nx_;
                    double aw = (per_ || i > 0) ? idx2_ : 0.0;
                    double ae = (per_ || i < nx_ - 1) ? idx2_ : 0.0;
                    double as = (per_ || j > 0) ? idy2_ : 0.0;
                    double an = (per_ || j < ny_ - 1) ? idy2_ : 0.0;
                    double ac = aw + ae + as + an;
                    double lap = ac * x_[k] -
                                 aw * at(i - 1, j) - ae * at(i + 1, j) -
                                 as * at(i, j - 1) - an * at(i, j + 1);
                    double r = (rhs[k] - mean) - lap;
                    rn += r * r;
                }
            out.iterations = it;
            out.residual = std::sqrt(rn) / scale;
            if (out.residual <= tol) {
                out.converged = true;
                break;
            }
        }
        x = x_;
        if (per_) {
            double m = std::accumulate(x.begin(), x.end(), 0.0) /
                       static_cast<double>(x.size());
            for (double& v : x) v -= m;
        }
        auto t1 = std::chrono::high_resolution_clock::now();
        out.elapsed_ms =
            std::chrono::duration<double, std::milli>(t1 - t0).count();
        return out;
    }

private:
    int nx_, ny_;
    double idx2_ = 0.0, idy2_ = 0.0;
    bool per_;
    std::vector<double> x_, xnew_;

    int nbr(int i, int n) const {
        return per_ ? detail_poisson::wrapPeriodic(i, n)
                    : std::clamp(i, 0, n - 1);
    }
    double at(int i, int j) const {
        return x_[static_cast<size_t>(nbr(i, nx_)) +
                  static_cast<size_t>(nbr(j, ny_)) * nx_];
    }
};

}  // namespace ns2d

// =============================================================================
// solver.cpp — 有限体积求解器实现
//
// 离散要点:
//  * 面通量只计算一次存入 Fx/Fy; 周期缝两端写入同一个值, 保证全局望远镜守恒
//  * 对流: MUSCL 线性重构 + 限幅器, 迎风选取面状态
//  * 扩散: 保守形式面通量; 各向异性张量含交叉导数, 切向导数用相邻单元梯度平均
//  * Dirichlet 扩散通量用含边值的三点二阶单侧公式; 零通量边强制法向扩散通量为 0
//  * 时间: SSP-RK3 (三阶强稳定), 步长由 CFL/扩散行和估计, 失败减半重试
// =============================================================================
#include "solver.hpp"

#include <iostream>
#include <utility>

namespace pde {

namespace {

/// 根据两侧差分与重构方式计算单元斜率 dc/dx (或 dc/dy)
double limitedSlope(ReconType recon, double dl, double dr,
                    bool hasLeft, bool hasRight) {
    switch (recon) {
        case ReconType::Upwind1:
            return 0.0;
        case ReconType::Linear:
            if (hasLeft && hasRight) return 0.5 * (dl + dr);
            return hasLeft ? dl : (hasRight ? dr : 0.0);
        case ReconType::Minmod:
            if (hasLeft && hasRight) return minmod2(dl, dr);
            return hasLeft ? dl : (hasRight ? dr : 0.0);
        case ReconType::VanLeer:
            if (hasLeft && hasRight) {
                double prod = dl * dr;
                if (prod <= 0.0) return 0.0; // 异号 -> 极值, 斜率置零
                return 2.0 * dl * dr / (dl + dr);
            }
            return hasLeft ? dl : (hasRight ? dr : 0.0);
        case ReconType::MC:
            if (hasLeft && hasRight) {
                double dc = 0.5 * (dl + dr);
                return minmod3(dc, 2.0 * dl, 2.0 * dr);
            }
            // 边界单元只有单侧信息: 直接采用单侧差分(保证相邻面为线性插值)
            return hasLeft ? dl : (hasRight ? dr : 0.0);
    }
    return 0.0;
}

} // namespace

// ---------------------------------------------------------------------------
// 构造
// ---------------------------------------------------------------------------
Solver::Solver(const Problem& problem, const Grid& grid, SolverOptions options)
    : p_(problem), g_(grid), o_(std::move(options)), bc_(problem.boundaries()) {
    o_.validate();
    bc_.validate();
    if (g_.size() <= 0) throw ConfigError("网格为空");

    const int n = g_.size();
    c_.resize(n);
    sx_.assign(n, 0.0);
    sy_.assign(n, 0.0);
    fx_.assign((g_.nx + 1) * g_.ny, 0.0);
    fy_.assign(g_.nx * (g_.ny + 1), 0.0);
    k1_.assign(n, 0.0);
    k2_.assign(n, 0.0);
    k3_.assign(n, 0.0);
    stageU1_.assign(n, 0.0);
    stageU2_.assign(n, 0.0);
    cNext_.assign(n, 0.0);

    for (int j = 0; j < g_.ny; ++j) {
        for (int i = 0; i < g_.nx; ++i) {
            double v = p_.initial(g_.xc[i], g_.yc[j]);
            if (!std::isfinite(v))
                throw ConfigError("初始浓度在单元 (" + std::to_string(i) + "," +
                                  std::to_string(j) + ") 处非有限值");
            c_[g_.id(i, j)] = v;
        }
    }
}

// ---------------------------------------------------------------------------
// 物理参数合法性检查: 在所有面求值点采样
// ---------------------------------------------------------------------------
void Solver::validatePhysics() const {
    auto checkPoint = [&](double x, double y, const char* where) {
        double u = 0.0, v = 0.0;
        p_.velocity(x, y, 0.0, u, v);
        if (!std::isfinite(u) || !std::isfinite(v))
            throw ConfigError(std::string("流速场在 ") + where +
                              " (" + std::to_string(x) + "," + std::to_string(y) +
                              ") 处非有限: u=" + std::to_string(u) +
                              " v=" + std::to_string(v));
        Tensor2 D = p_.diffusion(x, y, 0.0);
        if (!std::isfinite(D.xx) || !std::isfinite(D.xy) || !std::isfinite(D.yy))
            throw ConfigError(std::string("扩散张量在 ") + where + " (" +
                              std::to_string(x) + "," + std::to_string(y) +
                              ") 含 NaN/Inf");
        if (D.xx < -1e-14 || D.yy < -1e-14)
            throw ConfigError("扩散系数必须非负; 在 (" + std::to_string(x) + "," +
                              std::to_string(y) + ") 处 Dxx=" +
                              std::to_string(D.xx) + " Dyy=" + std::to_string(D.yy));
        double det = D.determinant();
        double tol = 1e-12 * std::max(1.0, D.xx * D.yy);
        if (det < -tol)
            throw ConfigError("各向异性扩散张量必须半正定 (Dxx*Dyy-Dxy^2 >= 0); "
                              "在 (" + std::to_string(x) + "," + std::to_string(y) +
                              ") 处 D=[[" + std::to_string(D.xx) + "," +
                              std::to_string(D.xy) + "],[" + std::to_string(D.xy) +
                              "," + std::to_string(D.yy) + "]] 行列式=" +
                              std::to_string(det));
    };

    for (int j = 0; j < g_.ny; ++j) {
        for (int f = 0; f <= g_.nx; ++f)
            checkPoint(g_.x0 + f * g_.dx, g_.yc[j], "x-face");
    }
    for (int i = 0; i < g_.nx; ++i) {
        for (int gg = 0; gg <= g_.ny; ++gg)
            checkPoint(g_.xc[i], g_.y0 + gg * g_.dy, "y-face");
    }

    // Dirichlet 边值抽样
    for (int j = 0; j < g_.ny; ++j) {
        if (bc_.at(Side::Left) == BcType::Dirichlet)
            checkPoint(g_.x0, g_.yc[j], "left-dirichlet"); // 张量/速度顺带检查
        if (bc_.at(Side::Right) == BcType::Dirichlet)
            checkPoint(g_.x1, g_.yc[j], "right-dirichlet");
    }
    for (int i = 0; i < g_.nx; ++i) {
        if (bc_.at(Side::Bottom) == BcType::Dirichlet)
            p_.dirichletValue(Side::Bottom, g_.xc[i], g_.y0, 0.0);
        if (bc_.at(Side::Top) == BcType::Dirichlet)
            p_.dirichletValue(Side::Top, g_.xc[i], g_.y1, 0.0);
    }
}

// ---------------------------------------------------------------------------
// 稳定时间步上限
//   对流: 经典 CFL 数 max(|u|/dx+|v|/dy) <= cfl
//   扩散: 显式算子行和估计 dt <= 0.5 / rowDiffBound (含交叉导数保守系数)
// ---------------------------------------------------------------------------
double Solver::stableDtCap() const {
    double maxCflNum = 0.0;
    double rowDiff = 0.0;
    for (int j = 0; j < g_.ny; ++j) {
        for (int i = 0; i < g_.nx; ++i) {
            double x = g_.xc[i], y = g_.yc[j];
            double u = 0.0, v = 0.0;
            p_.velocity(x, y, 0.0, u, v);
            maxCflNum = std::max(maxCflNum,
                                 std::abs(u) / g_.dx + std::abs(v) / g_.dy);
            Tensor2 D = p_.diffusion(x, y, 0.0);
            double rd = 4.0 * (D.xx / (g_.dx * g_.dx) +
                               D.yy / (g_.dy * g_.dy) +
                               std::abs(D.xy) / (g_.dx * g_.dy));
            rowDiff = std::max(rowDiff, rd);
        }
    }
    const double INF = std::numeric_limits<double>::infinity();
    double dtAdv = (maxCflNum > 1e-300) ? o_.cfl / maxCflNum : INF;
    double dtDiff = (rowDiff > 1e-300) ? 0.5 / rowDiff : INF;
    return std::min(dtAdv, dtDiff);
}

// ---------------------------------------------------------------------------
// 斜率重构
// ---------------------------------------------------------------------------
void Solver::computeSlopes(const std::vector<double>& c,
                           std::vector<double>& sx,
                           std::vector<double>& sy) const {
    const int nx = g_.nx, ny = g_.ny;
    const bool px = bc_.xPeriodic();
    const bool py = bc_.yPeriodic();

    for (int j = 0; j < ny; ++j) {
        for (int i = 0; i < nx; ++i) {
            const double ci = c[g_.id(i, j)];

            // x 方向
            bool hasL = (i > 0) || px;
            bool hasR = (i < nx - 1) || px;
            double dl = 0.0, dr = 0.0;
            if (hasL) {
                int il = (i > 0) ? i - 1 : nx - 1;
                dl = (ci - c[g_.id(il, j)]) / g_.dx;
            }
            if (hasR) {
                int ir = (i < nx - 1) ? i + 1 : 0;
                dr = (c[g_.id(ir, j)] - ci) / g_.dx;
            }
            sx[g_.id(i, j)] = limitedSlope(o_.recon, dl, dr, hasL, hasR);

            // y 方向
            hasL = (j > 0) || py;
            hasR = (j < ny - 1) || py;
            dl = 0.0;
            dr = 0.0;
            if (hasL) {
                int jl = (j > 0) ? j - 1 : ny - 1;
                dl = (ci - c[g_.id(i, jl)]) / g_.dy;
            }
            if (hasR) {
                int jr = (j < ny - 1) ? j + 1 : 0;
                dr = (c[g_.id(i, jr)] - ci) / g_.dy;
            }
            sy[g_.id(i, j)] = limitedSlope(o_.recon, dl, dr, hasL, hasR);
        }
    }
}

// ---------------------------------------------------------------------------
// 单元中心导数(用于各向异性通量的切向分量)
// ---------------------------------------------------------------------------
double Solver::yGradCell(const std::vector<double>& c, int i, int j) const {
    const int ny = g_.ny;
    if (bc_.yPeriodic()) {
        int jm = (j - 1 + ny) % ny;
        int jp = (j + 1) % ny;
        return (c[g_.id(i, jp)] - c[g_.id(i, jm)]) / (2.0 * g_.dy);
    }
    if (j == 0)
        return (-3.0 * c[g_.id(i, 0)] + 4.0 * c[g_.id(i, 1)] -
                c[g_.id(i, 2)]) / (2.0 * g_.dy);
    if (j == ny - 1)
        return (3.0 * c[g_.id(i, ny - 1)] - 4.0 * c[g_.id(i, ny - 2)] +
                c[g_.id(i, ny - 3)]) / (2.0 * g_.dy);
    return (c[g_.id(i, j + 1)] - c[g_.id(i, j - 1)]) / (2.0 * g_.dy);
}

double Solver::xGradCell(const std::vector<double>& c, int i, int j) const {
    const int nx = g_.nx;
    if (bc_.xPeriodic()) {
        int im = (i - 1 + nx) % nx;
        int ip = (i + 1) % nx;
        return (c[g_.id(ip, j)] - c[g_.id(im, j)]) / (2.0 * g_.dx);
    }
    if (i == 0)
        return (-3.0 * c[g_.id(0, j)] + 4.0 * c[g_.id(1, j)] -
                c[g_.id(2, j)]) / (2.0 * g_.dx);
    if (i == nx - 1)
        return (3.0 * c[g_.id(nx - 1, j)] - 4.0 * c[g_.id(nx - 2, j)] +
                c[g_.id(nx - 3, j)]) / (2.0 * g_.dx);
    return (c[g_.id(i + 1, j)] - c[g_.id(i - 1, j)]) / (2.0 * g_.dx);
}

// ---------------------------------------------------------------------------
// x 向面通量
// ---------------------------------------------------------------------------
double Solver::xInteriorFlux(const std::vector<double>& c, double t,
                             int f, int j) const {
    const double xf = g_.x0 + static_cast<double>(f) * g_.dx;
    const double yf = g_.yc[j];
    double u = 0.0, v = 0.0;
    p_.velocity(xf, yf, t, u, v);

    // 面 f 左侧单元 i=f-1 的右面值; 右侧单元 i=f 的左面值
    double cL = c[g_.id(f - 1, j)] + 0.5 * g_.dx * sx_[g_.id(f - 1, j)];
    double cR = c[g_.id(f, j)] - 0.5 * g_.dx * sx_[g_.id(f, j)];
    double cf = (u >= 0.0) ? cL : cR;
    double jConv = u * cf;

    Tensor2 D = p_.diffusion(xf, yf, t);
    double dcDx = (c[g_.id(f, j)] - c[g_.id(f - 1, j)]) / g_.dx;
    double dcDy = 0.5 * (yGradCell(c, f - 1, j) + yGradCell(c, f, j));
    double jDiff = -(D.xx * dcDx + D.xy * dcDy);
    return jConv + jDiff;
}

double Solver::xPeriodicFlux(const std::vector<double>& c, double t,
                             int j) const {
    const double xf = g_.x0; // 周期缝 x0 ≡ x1, 周期场在两点相同
    const double yf = g_.yc[j];
    double u = 0.0, v = 0.0;
    p_.velocity(xf, yf, t, u, v);

    const int iL = g_.nx - 1; // 缝的 -x 侧(末单元)
    const int iR = 0;         // 缝的 +x 侧(首单元)
    double cL = c[g_.id(iL, j)] + 0.5 * g_.dx * sx_[g_.id(iL, j)];
    double cR = c[g_.id(iR, j)] - 0.5 * g_.dx * sx_[g_.id(iR, j)];
    double cf = (u >= 0.0) ? cL : cR;
    double jConv = u * cf;

    Tensor2 D = p_.diffusion(xf, yf, t);
    double dcDx = (c[g_.id(0, j)] - c[g_.id(g_.nx - 1, j)]) / g_.dx;
    double dcDy = 0.5 * (yGradCell(c, g_.nx - 1, j) + yGradCell(c, 0, j));
    double jDiff = -(D.xx * dcDx + D.xy * dcDy);
    return jConv + jDiff;
}

double Solver::xBoundaryFlux(const std::vector<double>& c, double t,
                             int j, Side side) const {
    const bool isLeft = (side == Side::Left);
    const double xf = isLeft ? g_.x0 : g_.x1;
    const double yf = g_.yc[j];
    const BcType bc = bc_.at(side);

    double u = 0.0, v = 0.0;
    p_.velocity(xf, yf, t, u, v);

    // 边界单元的重构面状态(用于流出/零通量)
    int ib = isLeft ? 0 : g_.nx - 1;
    double faceInterior = isLeft
        ? c[g_.id(0, j)] - 0.5 * g_.dx * sx_[g_.id(0, j)]
        : c[g_.id(g_.nx - 1, j)] + 0.5 * g_.dx * sx_[g_.id(g_.nx - 1, j)];

    double jConv;
    if (bc == BcType::Dirichlet) {
        // 流入边用给定边值; 流出边用内部重构状态(迎风物理)
        bool inflow = isLeft ? (u > 0.0) : (u < 0.0);
        double cf = inflow ? p_.dirichletValue(side, xf, yf, t) : faceInterior;
        jConv = u * cf;
    } else {
        // NeumannZero: 对流同样取边界重构面状态(零梯度的二阶推广)
        jConv = u * faceInterior;
    }

    double jDiff = 0.0;
    if (bc == BcType::NeumannZero) {
        // 零法向扩散通量: 在 x 法向边上 J_diff_x = -(Dxx Cx + Dxy Cy) = 0
        jDiff = 0.0;
    } else {
        Tensor2 D = p_.diffusion(xf, yf, t);
        double dcDx;
        double gv = p_.dirichletValue(side, xf, yf, t);
        if (isLeft) {
            // 三点二阶单侧导数, 模板节点: x0(g), x0+dx/2(c0), x0+3dx/2(c1)
            dcDx = (-8.0 / 3.0 * gv + 3.0 * c[g_.id(0, j)] -
                    (1.0 / 3.0) * c[g_.id(1, j)]) / g_.dx;
        } else {
            dcDx = (8.0 / 3.0 * gv - 3.0 * c[g_.id(g_.nx - 1, j)] +
                    (1.0 / 3.0) * c[g_.id(g_.nx - 2, j)]) / g_.dx;
        }
        double dcDy = yGradCell(c, ib, j);
        jDiff = -(D.xx * dcDx + D.xy * dcDy);
    }
    return jConv + jDiff;
}

// ---------------------------------------------------------------------------
// y 向面通量(与 x 向对称)
// ---------------------------------------------------------------------------
double Solver::yInteriorFlux(const std::vector<double>& c, double t,
                              int i, int g) const {
    const double xf = g_.xc[i];
    const double yf = g_.y0 + static_cast<double>(g) * g_.dy;
    double u = 0.0, v = 0.0;
    p_.velocity(xf, yf, t, u, v);

    double cLow = c[g_.id(i, g - 1)] + 0.5 * g_.dy * sy_[g_.id(i, g - 1)];
    double cUp = c[g_.id(i, g)] - 0.5 * g_.dy * sy_[g_.id(i, g)];
    double cf = (v >= 0.0) ? cLow : cUp;
    double jConv = v * cf;

    Tensor2 D = p_.diffusion(xf, yf, t);
    double dcDy = (c[g_.id(i, g)] - c[g_.id(i, g - 1)]) / g_.dy;
    double dcDx = 0.5 * (xGradCell(c, i, g - 1) + xGradCell(c, i, g));
    double jDiff = -(D.yy * dcDy + D.xy * dcDx);
    return jConv + jDiff;
}

double Solver::yPeriodicFlux(const std::vector<double>& c, double t,
                             int i) const {
    const double xf = g_.xc[i];
    const double yf = g_.y0;
    double u = 0.0, v = 0.0;
    p_.velocity(xf, yf, t, u, v);

    const int jL = g_.ny - 1;
    const int jR = 0;
    double cLow = c[g_.id(i, jL)] + 0.5 * g_.dy * sy_[g_.id(i, jL)];
    double cUp = c[g_.id(i, jR)] - 0.5 * g_.dy * sy_[g_.id(i, jR)];
    double cf = (v >= 0.0) ? cLow : cUp;
    double jConv = v * cf;

    Tensor2 D = p_.diffusion(xf, yf, t);
    double dcDy = (c[g_.id(i, 0)] - c[g_.id(i, g_.ny - 1)]) / g_.dy;
    double dcDx = 0.5 * (xGradCell(c, i, g_.ny - 1) + xGradCell(c, i, 0));
    double jDiff = -(D.yy * dcDy + D.xy * dcDx);
    return jConv + jDiff;
}

double Solver::yBoundaryFlux(const std::vector<double>& c, double t,
                             int i, Side side) const {
    const bool isBottom = (side == Side::Bottom);
    const double xf = g_.xc[i];
    const double yf = isBottom ? g_.y0 : g_.y1;
    const BcType bc = bc_.at(side);

    double u = 0.0, v = 0.0;
    p_.velocity(xf, yf, t, u, v);

    int jb = isBottom ? 0 : g_.ny - 1;
    double faceInterior = isBottom
        ? c[g_.id(i, 0)] - 0.5 * g_.dy * sy_[g_.id(i, 0)]
        : c[g_.id(i, g_.ny - 1)] + 0.5 * g_.dy * sy_[g_.id(i, g_.ny - 1)];

    double jConv;
    if (bc == BcType::Dirichlet) {
        bool inflow = isBottom ? (v > 0.0) : (v < 0.0);
        double cf = inflow ? p_.dirichletValue(side, xf, yf, t) : faceInterior;
        jConv = v * cf;
    } else {
        jConv = v * faceInterior;
    }

    double jDiff = 0.0;
    if (bc == BcType::NeumannZero) {
        jDiff = 0.0;
    } else {
        Tensor2 D = p_.diffusion(xf, yf, t);
        double dcDy;
        double gv = p_.dirichletValue(side, xf, yf, t);
        if (isBottom) {
            dcDy = (-8.0 / 3.0 * gv + 3.0 * c[g_.id(i, 0)] -
                    (1.0 / 3.0) * c[g_.id(i, 1)]) / g_.dy;
        } else {
            dcDy = (8.0 / 3.0 * gv - 3.0 * c[g_.id(i, g_.ny - 1)] +
                    (1.0 / 3.0) * c[g_.id(i, g_.ny - 2)]) / g_.dy;
        }
        double dcDx = xGradCell(c, i, jb);
        jDiff = -(D.yy * dcDy + D.xy * dcDx);
    }
    return jConv + jDiff;
}

// ---------------------------------------------------------------------------
// 右端项组装
// ---------------------------------------------------------------------------
double Solver::computeRhs(const std::vector<double>& c, double t,
                          std::vector<double>& rhs) const {
    computeSlopes(c, sx_, sy_);

    // x 向面通量
    for (int j = 0; j < g_.ny; ++j) {
        if (bc_.left() == BcType::Periodic) {
            double val = xPeriodicFlux(c, t, j);
            fx_[fxId(0, j)] = val;
            fx_[fxId(g_.nx, j)] = val; // 同一周期缝, 严格同值 -> 望远镜守恒
        } else {
            fx_[fxId(0, j)] = xBoundaryFlux(c, t, j, Side::Left);
            fx_[fxId(g_.nx, j)] = xBoundaryFlux(c, t, j, Side::Right);
        }
        for (int f = 1; f < g_.nx; ++f)
            fx_[fxId(f, j)] = xInteriorFlux(c, t, f, j);
    }

    // y 向面通量
    for (int i = 0; i < g_.nx; ++i) {
        if (bc_.bottom() == BcType::Periodic) {
            double val = yPeriodicFlux(c, t, i);
            fy_[fyId(i, 0)] = val;
            fy_[fyId(i, g_.ny)] = val;
        } else {
            fy_[fyId(i, 0)] = yBoundaryFlux(c, t, i, Side::Bottom);
            fy_[fyId(i, g_.ny)] = yBoundaryFlux(c, t, i, Side::Top);
        }
        for (int gg = 1; gg < g_.ny; ++gg)
            fy_[fyId(i, gg)] = yInteriorFlux(c, t, i, gg);
    }

    const double vol = g_.volume();
    KahanSum rateSum;
    for (int j = 0; j < g_.ny; ++j) {
        for (int i = 0; i < g_.nx; ++i) {
            int id = g_.id(i, j);
            double divX = (fx_[fxId(i, j)] - fx_[fxId(i + 1, j)]) / g_.dx;
            double divY = (fy_[fyId(i, j)] - fy_[fyId(i, j + 1)]) / g_.dy;
            double cc = c[id];
            double r = divX + divY +
                       p_.reaction(cc, g_.xc[i], g_.yc[j], t) +
                       p_.source(g_.xc[i], g_.yc[j], t);
            rhs[id] = r;
            rateSum.add(r * vol);
        }
    }
    return rateSum.value();
}

// ---------------------------------------------------------------------------
// SSP-RK3 单步(Shu-Osher 强稳定形式, 等价于经典 1/6,1/6,2/3 权重)
//   U1 = C + dt L(C, t)
//   U2 = 3/4 C + 1/4 (U1 + dt L(U1, t+dt))
//   C' = 1/3 C + 2/3 (U2 + dt L(U2, t+dt/2))
// ---------------------------------------------------------------------------
bool Solver::attemptStep(double dt, double tNow, double& budgetIncrement) {
    const int n = g_.size();

    double I1 = computeRhs(c_, tNow, k1_);
    for (int k = 0; k < n; ++k)
        stageU1_[k] = c_[k] + dt * k1_[k];

    double I2 = computeRhs(stageU1_, tNow + dt, k2_);
    for (int k = 0; k < n; ++k)
        stageU2_[k] = 0.75 * c_[k] + 0.25 * (stageU1_[k] + dt * k2_[k]);

    double I3 = computeRhs(stageU2_, tNow + 0.5 * dt, k3_);
    for (int k = 0; k < n; ++k)
        cNext_[k] = (1.0 / 3.0) * c_[k] +
                    (2.0 / 3.0) * (stageU2_[k] + dt * k3_[k]);

    if (!allFinite(cNext_)) return false;

    budgetIncrement = dt / 6.0 * (I1 + I2 + 4.0 * I3);
    return true;
}

double Solver::massOf(const std::vector<double>& c) const {
    KahanSum m;
    double vol = g_.volume();
    for (double v : c) m.add(v * vol);
    return m.value();
}

// ---------------------------------------------------------------------------
// 时间推进主循环(自适应步长 + 失败保护)
// ---------------------------------------------------------------------------
RunReport Solver::run() {
    o_.validate();
    bc_.validate();
    validatePhysics();

    RunReport rep;
    rep.tFinal = o_.T;

    double icMin = std::numeric_limits<double>::infinity();
    double icMax = -std::numeric_limits<double>::infinity();
    for (double v : c_) {
        icMin = std::min(icMin, v);
        icMax = std::max(icMax, v);
    }
    rep.icMin = icMin;
    rep.icMax = icMax;
    rep.mass0 = massOf(c_);

    double dtCap = stableDtCap();
    const bool fixedDt = (o_.dt > 0.0);
    double dtCur;
    if (fixedDt) {
        if (o_.dtPolicy == DtPolicy::Error && o_.dt > dtCap * (1.0 + 1e-12)) {
            throw ConfigError(
                "请求时间步长 dt=" + std::to_string(o_.dt) +
                " 超过当前网格稳定上限 dt_cap=" + std::to_string(dtCap) +
                " (cfl=" + std::to_string(o_.cfl) + ", dt_policy=error)。"
                "请减小 dt 或改用 dt_policy=clamp。");
        }
        dtCur = std::min(o_.dt, dtCap); // clamp 策略: 自动截断到稳定上限
        if (o_.dt > dtCap) {
            std::cerr << "[保护] 请求 dt=" << o_.dt
                      << " 超过稳定上限 " << dtCap
                      << ", 已自动截断为 " << dtCur << " (dt_policy=clamp)\n";
        }
    } else {
        dtCur = dtCap; // 自动模式: 直接采用 CFL/扩散稳定性上限
    }
    if (!std::isfinite(dtCur) || dtCur <= 0.0)
        throw NumericalError("无法确定正的稳定时间步长 dt_cap=" +
                             std::to_string(dtCap));
    rep.dtInitial = dtCur;

    auto makeFrame = [&](double tt) {
        Frame fr;
        fr.t = tt;
        fr.mass = massOf(c_);
        fr.cmin = *std::min_element(c_.begin(), c_.end());
        fr.cmax = *std::max_element(c_.begin(), c_.end());
        fr.c = c_;
        rep.frames.push_back(std::move(fr));
    };

    bool wantFrames = o_.snapshotDt > 0.0;
    double nextSnap = o_.snapshotDt;
    if (wantFrames) makeFrame(0.0);

    double t = 0.0;
    double budget = 0.0;
    long long steps = 0, rejected = 0, attempts = 0;

    while (t < o_.T - 1e-15) {
        double dtTry = std::min(dtCur, o_.T - t);
        double acceptedDt = 0.0;
        double budgetInc = 0.0;
        bool accepted = false;

        for (int retry = 0; retry <= o_.maxRetries; ++retry) {
            ++attempts;
            double bud = 0.0;
            if (attemptStep(dtTry, t, bud)) {
                accepted = true;
                acceptedDt = dtTry;
                budgetInc = bud;
                break;
            }
            ++rejected;
            dtTry *= 0.5;
            if (!(dtTry > 1.0e-300)) break;
        }

        if (!accepted) {
            rep.finished = false;
            rep.failureMessage =
                "时间推进在 t=" + std::to_string(t) + " 附近连续 " +
                std::to_string(o_.maxRetries + 1) +
                " 次出现 NaN/Inf, 步长已降至 " + std::to_string(dtTry) +
                " 仍失败; 已中止以避免产生 NaN 结果。请检查物理参数/网格/CFL。";
            rep.steps = steps;
            rep.rejected = rejected;
            rep.attempts = attempts;
            rep.tFinal = t;
            return rep;
        }

        c_.swap(cNext_);
        t += acceptedDt;
        ++steps;
        budget += budgetInc;

        // 步长策略:
        //  * 显式 dt: 严格遵守请求值(仅在重试减半后采用更安全的步长, 不自动增长)
        //  * 自动 dt: 从稳定上限出发; 若曾因失败减半, 成功后谨慎恢复增长, 永不超 cap
        if (fixedDt) {
            dtCur = acceptedDt;
        } else {
            dtCur = std::min(dtCap, acceptedDt * 1.1);
        }

        if (wantFrames && t + 1e-12 >= nextSnap) {
            makeFrame(t);
            nextSnap += o_.snapshotDt;
        }
    }

    if (wantFrames && (rep.frames.empty() ||
                      std::abs(rep.frames.back().t - t) > 1e-12)) {
        makeFrame(t);
    }

    rep.finished = true;
    rep.steps = steps;
    rep.rejected = rejected;
    rep.attempts = attempts;
    rep.dtFinal = dtCur;
    rep.tFinal = t;
    rep.budget = budget;
    rep.massEnd = massOf(c_);
    double massScale = std::max({1.0, std::abs(rep.mass0), std::abs(rep.massEnd)});
    rep.massRelDrift = std::abs(rep.massEnd - rep.mass0) / massScale;
    rep.budgetResidual = std::abs((rep.massEnd - rep.mass0) - budget) / massScale;

    rep.cMin = *std::min_element(c_.begin(), c_.end());
    rep.cMax = *std::max_element(c_.begin(), c_.end());
    rep.overshoot = std::max(0.0, rep.cMax - rep.icMax);
    rep.undershoot = std::max(0.0, rep.icMin - rep.cMin);
    return rep;
}

// ---------------------------------------------------------------------------
// 误差范数与收敛阶
// ---------------------------------------------------------------------------
ErrorNorms computeErrors(const Grid& g, const std::vector<double>& c,
                         const Problem& p, double t) {
    ErrorNorms e;
    KahanSum l1, l2sq, ex2;
    double linf = 0.0;
    for (int j = 0; j < g.ny; ++j) {
        for (int i = 0; i < g.nx; ++i) {
            double xe = g.xc[i], ye = g.yc[j];
            double exact = p.exact(xe, ye, t);
            double err = c[g.id(i, j)] - exact;
            l1.add(std::abs(err) * g.volume());
            l2sq.add(err * err * g.volume());
            ex2.add(exact * exact * g.volume());
            linf = std::max(linf, std::abs(err));
        }
    }
    e.l1 = l1.value();
    e.l2 = std::sqrt(std::max(0.0, l2sq.value()));
    e.linfty = linf;
    e.exactL2 = std::sqrt(std::max(0.0, ex2.value()));
    return e;
}

double convergenceRate(double errCoarse, double errFine, int refine) {
    if (!(errCoarse > 0.0) || !(errFine > 0.0)) return 0.0;
    if (errFine >= errCoarse) return 0.0; // 未下降(可能已到机器/统计噪声底)
    return std::log(errCoarse / errFine) / std::log(static_cast<double>(refine));
}

} // namespace pde

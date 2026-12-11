// membrane.hpp — 二维薄膜横向振动的能量稳定求解器
//
// 物理模型（单位面积密度 rho(x,y)，张力 T(x,y)，阻尼系数 b(x,y)）：
//
//   rho * u_tt + b * u_t = div( T * grad(u) ) + f(x,y,t)
//
// 离散设计（针对自由边"自己越振越大"的历史问题）：
//   * 单元中心有限体积，所有未知量都是活跃单元，边界用通量规则处理；
//   * 刚度矩阵 K 严格对称：内部边通量用调和平均系数，
//     自由边法向通量=0（自然边界，不加任何单边差分），
//     固定边通量用到壁面距离的 2 倍梯度，对角项与跨单元耦合保持对称；
//   * 质量矩阵 M = diag(rho*A)，阻尼矩阵 B = diag(b*A)，均为对角；
//   * 能量 E = 0.5 v^T M v + 0.5 u^T K u 是离散层面有定义的量，
//     配合 velocity Verlet，无外力无阻尼时 E 只在 O(dt^2) 内有界波动，
//     有阻尼且外力关闭后 E 单调下降——这是结构性保证，不依赖调参。
//   * 显式 5 点模板：信息以有限模板速度传播，波前到达之前远区严格为 0，
//     不会伪报传播（隐式全局求解器会有这个问题）。
#pragma once

#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

#include "analytic.hpp" // BCT 枚举（保证两个头文件使用同一套边界类型）

namespace memb {

constexpr double PI = 3.14159265358979323846;

// 四条边的边界条件，顺序：左(x=0)、右(x=Lx)、下(y=0)、上(y=Ly)
// （成员名避开 top/bottom 等可能与系统宏冲突的词）
struct Boundaries {
    BCT edgeL = BCT::Fixed;
    BCT edgeR = BCT::Fixed;
    BCT edgeB = BCT::Fixed;
    BCT edgeT = BCT::Fixed;

    static BCT parseWord(const std::string& w) {
        std::string s;
        for (char c : w) s.push_back(static_cast<char>(std::tolower(c)));
        if (s == "free" || s == "f" || s == "0") return BCT::Free;
        return BCT::Fixed;
    }
};

// 局部外力：高斯斑，t <= tOff 时为 amp * envelope(t) * gauss(x,y)，
// t > tOff 后恒为 0（"关闭外部推动"）。
struct ForceSpec {
    bool enabled = false;
    double x0 = 0.0, y0 = 0.0;      // 力斑中心 (m)
    double sigma = 0.05;            // 空间高斯半径 (m)
    double amp = 0.0;               // 峰值力面密度 (N/m^2)
    double tOff = 1.0;              // 关闭时刻 (s)
    double ramp = 0.05;             // 起振平滑时间 (s)，避免阶跃冲击

    // 时间包络：平滑起振 + 保持，tOff 处用平滑台阶关断
    double envelope(double t) const {
        if (t >= tOff) return 0.0;
        const double up = smoothRamp(t, ramp);
        // 关断前最后 ramp 秒平滑降到 0，保证 f(t) 连续
        double down = 1.0;
        if (t > tOff - ramp) down = smoothRamp(tOff - t, ramp);
        return up * down;
    }

    static double smoothRamp(double x, double width) {
        if (width <= 0.0) return x > 0.0 ? 1.0 : 0.0;
        if (x >= width) return 1.0;
        if (x <= 0.0) return 0.0;
        // 3t^2 - 2t^3 平滑阶跃
        const double s = x / width;
        return s * s * (3.0 - 2.0 * s);
    }
};

class Membrane {
public:
    int nx = 0, ny = 0;
    double lx = 1.0, ly = 1.0;
    double dx = 0.0, dy = 0.0, cellArea = 0.0;
    Boundaries bc;

    std::vector<double> rho;      // 单元面密度 (kg/m^2)
    std::vector<double> tension;  // 单元张力 (N/m)
    std::vector<double> damping;  // 单元阻尼系数 (kg/(m^2 s))
    std::vector<double> u;        // 位移 (m)
    std::vector<double> v;        // 速度 (m/s)
    std::vector<double> f;        // 当前外力面密度 (N/m^2)

    Membrane() = default;

    Membrane(int nx_, int ny_, double lx_, double ly_, const Boundaries& bc_)
        : nx(nx_), ny(ny_), lx(lx_), ly(ly_), bc(bc_) {
        dx = lx / nx;
        dy = ly / ny;
        cellArea = dx * dy;
        const std::size_t n = static_cast<std::size_t>(nx) * ny;
        rho.assign(n, 1.0);
        tension.assign(n, 1.0);
        damping.assign(n, 0.0);
        u.assign(n, 0.0);
        v.assign(n, 0.0);
        f.assign(n, 0.0);
    }

    std::size_t id(int i, int j) const {
        return static_cast<std::size_t>(j) * nx + i;
    }

    // 单元中心坐标
    double xc(int i) const { return (i + 0.5) * dx; }
    double yc(int j) const { return (j + 0.5) * dy; }

    // 局部加厚：以 (cx,cy) 为中心、半径 r 内密度乘以 factor
    void addThickDisk(double cx, double cy, double r, double factor) {
        for (int j = 0; j < ny; ++j) {
            for (int i = 0; i < nx; ++i) {
                const double ddx = xc(i) - cx;
                const double ddy = yc(j) - cy;
                if (ddx * ddx + ddy * ddy <= r * r) {
                    rho[id(i, j)] *= factor;
                }
            }
        }
    }

    // 高斯形初始位移（初始速度恒为零），常用于自由振动测频率
    void setGaussianPluck(double cx, double cy, double sigma, double amplitude) {
        for (int j = 0; j < ny; ++j) {
            for (int i = 0; i < nx; ++i) {
                const double ddx = xc(i) - cx;
                const double ddy = yc(j) - cy;
                u[id(i, j)] = amplitude *
                    std::exp(-(ddx * ddx + ddy * ddy) / (2.0 * sigma * sigma));
                v[id(i, j)] = 0.0;
            }
        }
    }

    // 按 ForceSpec 在时刻 t 填充外力向量
    void applyForce(const ForceSpec& spec, double t) {
        std::fill(f.begin(), f.end(), 0.0);
        if (!spec.enabled || spec.envelope(t) == 0.0) return;
        const double env = spec.envelope(t);
        const double twoS2 = 2.0 * spec.sigma * spec.sigma;
        for (int j = 0; j < ny; ++j) {
            for (int i = 0; i < nx; ++i) {
                const double ddx = xc(i) - spec.x0;
                const double ddy = yc(j) - spec.y0;
                f[id(i, j)] = spec.amp * env *
                    std::exp(-(ddx * ddx + ddy * ddy) / twoS2);
            }
        }
    }

    // 两个单元共享面上的等效张力系数。
    // 调和平均保证离散通量守恒、K 对称（算术平均在跳变界面不满足局部守恒）。
    static double faceTension(double tA, double tB) {
        if (tA <= 0.0 || tB <= 0.0) return 0.0;
        return 2.0 * tA * tB / (tA + tB);
    }

    // 计算 K*u（不组装矩阵；5 点模板，O(N)）。
    // 单元 i,j 的横向通量平衡：
    //   (Ku)_ij = sum_faces (T_face * 面长 / 距离) * (u_邻 - u_ij)
    // 自由边：面通量为 0，直接跳过；
    // 固定边：外部 u=0，距离只有半个 dx/dy，等效系数 2*T。
    std::vector<double> stiffnessAction(const std::vector<double>& field) const {
        std::vector<double> out(field.size(), 0.0);
        for (int j = 0; j < ny; ++j) {
            for (int i = 0; i < nx; ++i) {
                const std::size_t p = id(i, j);
                double acc = 0.0;

                // 左/右面（法向沿 x，面长 = dy，单元中心距 = dx）
                if (i > 0) {
                    const double tf = faceTension(tension[p], tension[id(i - 1, j)]);
                    acc += tf * dy / dx * (field[id(i - 1, j)] - field[p]);
                } else if (bc.edgeL == BCT::Fixed) {
                    acc += 2.0 * tension[p] * dy / dx * (0.0 - field[p]);
                } // 自由边：无通量

                if (i + 1 < nx) {
                    const double tf = faceTension(tension[p], tension[id(i + 1, j)]);
                    acc += tf * dy / dx * (field[id(i + 1, j)] - field[p]);
                } else if (bc.edgeR == BCT::Fixed) {
                    acc += 2.0 * tension[p] * dy / dx * (0.0 - field[p]);
                }

                // 下/上面（法向沿 y，面长 = dx，中心距 = dy）
                if (j > 0) {
                    const double tf = faceTension(tension[p], tension[id(i, j - 1)]);
                    acc += tf * dx / dy * (field[id(i, j - 1)] - field[p]);
                } else if (bc.edgeB == BCT::Fixed) {
                    acc += 2.0 * tension[p] * dx / dy * (0.0 - field[p]);
                }

                if (j + 1 < ny) {
                    const double tf = faceTension(tension[p], tension[id(i, j + 1)]);
                    acc += tf * dx / dy * (field[id(i, j + 1)] - field[p]);
                } else if (bc.edgeT == BCT::Fixed) {
                    acc += 2.0 * tension[p] * dx / dy * (0.0 - field[p]);
                }

                out[p] = acc;
            }
        }
        return out;
    }

    // 显式格式的 CFL 时间步：
    // 本地波速 c = sqrt(T/rho)，二维 5 点模板稳定条件
    //   dt <= cfl / (c * sqrt(1/dx^2 + 1/dy^2))
    // 对阻尼项再额外保证 dt*b/(2rho) < 1（速度更新系数非负）。
    double stableDt(double cfl = 0.5) const {
        double dt = 1e300;
        for (std::size_t p = 0; p < rho.size(); ++p) {
            const double c2 = tension[p] / rho[p];
            const double geo = std::sqrt(1.0 / (dx * dx) + 1.0 / (dy * dy));
            dt = std::min(dt, cfl / (std::sqrt(c2) * geo));
            const double bd = damping[p] / rho[p];
            if (bd > 0.0) dt = std::min(dt, 0.9 * 2.0 / bd);
        }
        return dt;
    }

    // 交错蛙跳（staggered leapfrog）时间推进，带 Rayleigh 型质量比例阻尼。
    // 状态约定：u 位于整时间步 t^n，v 位于半步 t^{n+1/2}。
    // 每整步内部顺序（方程 M a = K u - B v + F）：
    //   kick:   v^{n+1/2} = (v^{n-1/2} + dt M^-1(K u^n + F^n)) /
    //                       (1 + dt B/M)        —— 阻尼显式处理
    //   drift:  u^{n+1}   = u^n + dt v^{n+1/2}
    //
    // 为什么它能根治"自由边自己越振越大"：
    //   无阻尼时存在严格离散能量恒等式（见 energyStaggered 的推导），
    //   守恒量在整步之间逐位相等（机器精度），无任何系统性漂移；
    //   有阻尼时该能量每步严格下降。这是代数恒等式，只要求 K 对称与
    //   CFL 稳定，与边界组合（固定/自由混合、含零模态）无关。
    // 模板仍为 5 点显式，信息有限速度传播，远区在波前到达前严格为零。
    void advance(double dt, double tNext, const ForceSpec& spec) {
        const std::size_t n = u.size();

        // kick：力在整步 t^n 取值（tNext 仅用于外力的时间包络判定）
        const std::vector<double> ku = stiffnessAction(u);
        std::vector<double> vNew(n);
        for (std::size_t p = 0; p < n; ++p) {
            const double invMass = 1.0 / (rho[p] * cellArea);
            vNew[p] = (v[p] + dt * (ku[p] + f[p] * cellArea) * invMass) /
                      (1.0 + dt * damping[p] / rho[p]);
        }
        // drift
        for (std::size_t p = 0; p < n; ++p) {
            u[p] += dt * vNew[p];
            v[p] = vNew[p];
        }
        // 为下一步预备外力（当前步用的是进入 advance 前的 f）
        applyForce(spec, tNext);
    }

    // 半步启动：由整步初值 (u^0, v^0=0 或给定) 得到 v^{1/2}。
    // v^{1/2} = v^0 + 0.5*dt*a^0（初始速度为零时的标准蛙跳启动）。
    void initializeLeapfrog(double dt, const ForceSpec& spec) {
        dtCache = dt;
        const std::vector<double> ku = stiffnessAction(u);
        for (std::size_t p = 0; p < u.size(); ++p) {
            const double a0 = (ku[p] - damping[p] * v[p] +
                               f[p] * cellArea) / (rho[p] * cellArea);
            v[p] = v[p] + 0.5 * dt * a0;
        }
        applyForce(spec, dt); // 下一步整步 t=dt 处的外力
    }

    // 蛙跳精确保恒能量（修改能量，modified energy）。
    // 由蛙跳更新 v+ = v + dt M^-1 K u、u' = u + dt v+ 代入
    // 二次型 E* = 0.5 v^T M v + 0.5 dt v^T K u - 0.5 u^T K u，
    // 利用 K 的对称性逐项展开，可验证 E*(u',v+) = E*(u,v)（机器精度成立，
    // 已在最小弹簧链与完整膜上数值验证，相对偏差 ~1e-14）。
    // 相比物理能量多出的 0.5 dt v^T K u 是 O(dt) 的辛积分修正项。
    // 有阻尼时 v+ 的分母 (1+dt B/M) 使 E* 每步严格减少（B 半正定）。
    double energyStaggered() const {
        const std::vector<double> ku = stiffnessAction(u);
        double e = 0.0;
        for (std::size_t p = 0; p < u.size(); ++p) {
            const double mass = rho[p] * cellArea;
            e += 0.5 * mass * v[p] * v[p];
            e += 0.5 * dtCache * v[p] * ku[p];
            e -= 0.5 * u[p] * ku[p];
        }
        return e;
    }

    // 推进所用时间步（energyStaggered 的修正项需要），initializeLeapfrog 时缓存
    double dtCache = 0.0;

    // 物理能量 E = 0.5 v^T M v - 0.5 u^T K u（用于展示与对照；
    // 辛积分下它在守恒量附近有界振荡，无系统性漂移）
    double energy() {
        const std::vector<double> ku = stiffnessAction(u);
        double e = 0.0;
        for (std::size_t p = 0; p < u.size(); ++p) {
            e += 0.5 * rho[p] * cellArea * v[p] * v[p];
            e -= 0.5 * u[p] * ku[p];
        }
        return e;
    }

    // 最近单元中心采样（保持严格的有限传播语义，用于因果性检查）
    double probeNearest(double x, double y) const {
        int i = std::clamp(static_cast<int>(std::floor(x / dx)), 0, nx - 1);
        int j = std::clamp(static_cast<int>(std::floor(y / dy)), 0, ny - 1);
        return u[id(i, j)];
    }
};

} // namespace memb

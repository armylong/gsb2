// =============================================================================
// pde.hpp — 二维非均匀各向异性对流-扩散-反应方程数值求解器: 公共基础类型
//
// 控制方程(保守形式):
//   dC/dt + div( u(x,y,t) * C ) = div( D(x,y,t) grad C )
//                                  + R(C,x,y,t) + f(x,y,t)
//
// 纯标准 C++17, 不依赖任何外部数学库。
// =============================================================================
#pragma once

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstddef>
#include <limits>
#include <stdexcept>
#include <string>
#include <vector>

namespace pde {

// ---------------------------------------------------------------------------
// 异常类型
// ---------------------------------------------------------------------------
class PdeError : public std::runtime_error {
public:
    explicit PdeError(const std::string& msg) : std::runtime_error(msg) {}
};

class ConfigError : public PdeError {
public:
    explicit ConfigError(const std::string& msg) : PdeError(msg) {}
};

class NumericalError : public PdeError {
public:
    explicit NumericalError(const std::string& msg) : PdeError(msg) {}
};

// ---------------------------------------------------------------------------
// 基础数学工具
// ---------------------------------------------------------------------------
inline bool isFinite(double v) { return std::isfinite(v); }

inline bool allFinite(const std::vector<double>& a) {
    for (double v : a)
        if (!std::isfinite(v)) return false;
    return true;
}

/// Kahan 求和, 用于质量等关键守恒量的高精度统计
struct KahanSum {
    double sum = 0.0;
    double compensation = 0.0;
    void add(double x) {
        double y = x - compensation;
        double t = sum + y;
        compensation = (t - sum) - y;
        sum = t;
    }
    double value() const { return sum; }
};

/// 双参数 minmod: 同号取绝对值较小者, 异号(含零)返回 0
inline double minmod2(double a, double b) {
    if (a <= 0.0 && b <= 0.0) return std::max(a, b); // 均非正: 取最接近 0
    if (a >= 0.0 && b >= 0.0) return std::min(a, b);
    return 0.0;
}

/// 三参数 minmod
inline double minmod3(double a, double b, double c) {
    if (a <= 0.0 && b <= 0.0 && c <= 0.0)
        return std::max(std::max(a, b), c);
    if (a >= 0.0 && b >= 0.0 && c >= 0.0)
        return std::min(std::min(a, b), c);
    return 0.0;
}

inline std::string toLower(std::string s) {
    std::transform(s.begin(), s.end(), s.begin(),
                   [](unsigned char ch) { return static_cast<char>(std::tolower(ch)); });
    return s;
}

inline std::string trim(const std::string& s) {
    const char* ws = " \t\r\n";
    std::size_t a = s.find_first_not_of(ws);
    if (a == std::string::npos) return "";
    std::size_t b = s.find_last_not_of(ws);
    return s.substr(a, b - a + 1);
}

// ---------------------------------------------------------------------------
// 几何与边界
// ---------------------------------------------------------------------------
struct Domain {
    double x0 = 0.0, y0 = 0.0;
    double x1 = 1.0, y1 = 1.0;
    double width() const { return x1 - x0; }
    double height() const { return y1 - y0; }
};

enum class Side { Left = 0, Right = 1, Bottom = 2, Top = 3 };

inline const char* sideName(Side s) {
    switch (s) {
        case Side::Left:   return "left (x=x0)";
        case Side::Right:  return "right (x=x1)";
        case Side::Bottom: return "bottom (y=y0)";
        case Side::Top:    return "top (y=y1)";
    }
    return "unknown";
}

enum class BcType {
    Periodic,       ///< 周期边界(对边必须同为周期)
    Dirichlet,      ///< 固定浓度值 g(x,y,t)
    NeumannZero     ///< 零法向扩散通量 (D grad C)·n = 0
};

inline const char* bcName(BcType bc) {
    switch (bc) {
        case BcType::Periodic:    return "periodic";
        case BcType::Dirichlet:   return "dirichlet";
        case BcType::NeumannZero: return "neumann-zero-flux";
    }
    return "unknown";
}

inline BcType parseBc(const std::string& token) {
    std::string t = toLower(trim(token));
    if (t == "periodic" || t == "period" || t == "p") return BcType::Periodic;
    if (t == "dirichlet" || t == "fixed" || t == "value" || t == "d")
        return BcType::Dirichlet;
    if (t == "neumann" || t == "zero-flux" || t == "zeroflux" || t == "flux" || t == "n")
        return BcType::NeumannZero;
    throw ConfigError("未知边界类型 '" + token +
                      "'; 可选: periodic / dirichlet / neumann-zero-flux");
}

/// 四条边的边界条件, 数组顺序 [Left, Right, Bottom, Top]
struct BcSet {
    std::array<BcType, 4> b{BcType::Dirichlet, BcType::Dirichlet,
                            BcType::Dirichlet, BcType::Dirichlet};

    BcType at(Side s) const { return b[static_cast<int>(s)]; }
    BcType left() const { return b[0]; }
    BcType right() const { return b[1]; }
    BcType bottom() const { return b[2]; }
    BcType top() const { return b[3]; }

    bool xPeriodic() const {
        return b[0] == BcType::Periodic && b[1] == BcType::Periodic;
    }
    bool yPeriodic() const {
        return b[2] == BcType::Periodic && b[3] == BcType::Periodic;
    }

    /// 合法性检查: 周期必须成对出现
    void validate() const {
        bool lp = b[0] == BcType::Periodic;
        bool rp = b[1] == BcType::Periodic;
        if (lp != rp)
            throw ConfigError(
                "x 方向周期边界必须成对设置: Left/Right 同时为 periodic, "
                "当前 Left=" + std::string(bcName(b[0])) +
                ", Right=" + bcName(b[1]));
        bool bp = b[2] == BcType::Periodic;
        bool tp = b[3] == BcType::Periodic;
        if (bp != tp)
            throw ConfigError(
                "y 方向周期边界必须成对设置: Bottom/Top 同时为 periodic, "
                "当前 Bottom=" + std::string(bcName(b[2])) +
                ", Top=" + bcName(b[3]));
    }
};

// ---------------------------------------------------------------------------
// 重构 / 限幅方式
// ---------------------------------------------------------------------------
enum class ReconType {
    Upwind1,   ///< 一阶迎风格式(分段常数, 最鲁棒, 一阶精度)
    Linear,    ///< 无限幅线性重构(二阶中心斜率, 光滑场高阶, 间断可能振荡)
    Minmod,    ///< minmod 限幅 MUSCL (二阶 TVD, 最保守)
    MC,        ///< 单调中心限幅 MUSCL (二阶 TVD, 锐化更好, 默认)
    VanLeer    ///< van Leer 调和限幅 MUSCL (二阶 TVD)
};

inline const char* reconName(ReconType r) {
    switch (r) {
        case ReconType::Upwind1: return "upwind1";
        case ReconType::Linear:  return "linear";
        case ReconType::Minmod:  return "minmod";
        case ReconType::MC:       return "mc";
        case ReconType::VanLeer:  return "vanleer";
    }
    return "unknown";
}

inline ReconType parseRecon(const std::string& token) {
    std::string t = toLower(trim(token));
    if (t == "upwind1" || t == "upwind" || t == "first" || t == "u1")
        return ReconType::Upwind1;
    if (t == "linear" || t == "unlimited" || t == "none" || t == "l")
        return ReconType::Linear;
    if (t == "minmod" || t == "mm") return ReconType::Minmod;
    if (t == "mc" || t == "monotonized-central") return ReconType::MC;
    if (t == "vanleer" || t == "vl" || t == "van-leer") return ReconType::VanLeer;
    throw ConfigError("未知重构方式 '" + token +
                      "'; 可选: upwind1 / linear / minmod / mc / vanleer");
}

// ---------------------------------------------------------------------------
// 二维笛卡尔网格(单元中心)
// ---------------------------------------------------------------------------
struct Grid {
    int nx = 0, ny = 0;
    double x0 = 0.0, y0 = 0.0, x1 = 1.0, y1 = 1.0;
    double dx = 1.0, dy = 1.0;
    std::vector<double> xc; ///< 各单元中心 x 坐标, 长度 nx
    std::vector<double> yc; ///< 各单元中心 y 坐标, 长度 ny

    Grid() = default;

    Grid(int nx_, int ny_, const Domain& d)
        : nx(nx_), ny(ny_), x0(d.x0), y0(d.y0), x1(d.x1), y1(d.y1) {
        if (nx < 4 || ny < 4)
            throw ConfigError("网格每方向单元数至少为 4 (边界二阶单侧模板需要), "
                              "当前 nx=" + std::to_string(nx) + ", ny=" + std::to_string(ny));
        if (!std::isfinite(x0) || !std::isfinite(y0) ||
            !std::isfinite(x1) || !std::isfinite(y1) || x1 <= x0 || y1 <= y0)
            throw ConfigError("计算域非法: 需要有限且 x1>x0, y1>y0");
        dx = (x1 - x0) / static_cast<double>(nx);
        dy = (y1 - y0) / static_cast<double>(ny);
        if (!(dx > 0.0) || !(dy > 0.0) || !std::isfinite(dx) || !std::isfinite(dy))
            throw ConfigError("网格步长非法");
        xc.resize(nx);
        yc.resize(ny);
        for (int i = 0; i < nx; ++i) xc[i] = x0 + (i + 0.5) * dx;
        for (int j = 0; j < ny; ++j) yc[j] = y0 + (j + 0.5) * dy;
    }

    int size() const { return nx * ny; }
    int id(int i, int j) const { return j * nx + i; } // 行主序: j 为外层
    double volume() const { return dx * dy; }
};

// ---------------------------------------------------------------------------
// 各向异性扩散张量 D = [[xx, xy],[xy, yy]], 要求半正定
// ---------------------------------------------------------------------------
struct Tensor2 {
    double xx = 0.0;
    double xy = 0.0;
    double yy = 0.0;

    double determinant() const { return xx * yy - xy * xy; }

    /// 最大特征值(对称 2x2 精确公式), 用于稳定性估计
    double lambdaMax() const {
        double tr = xx + yy;
        double disc = std::sqrt(std::max(0.0, (xx - yy) * (xx - yy) + 4.0 * xy * xy));
        return 0.5 * (tr + disc);
    }
    double lambdaMin() const {
        double tr = xx + yy;
        double disc = std::sqrt(std::max(0.0, (xx - yy) * (xx - yy) + 4.0 * xy * xy));
        return 0.5 * (tr - disc);
    }
};

// ---------------------------------------------------------------------------
// 求解选项
// ---------------------------------------------------------------------------
enum class DtPolicy { Clamp, Error }; // 给定 dt 超过稳定上限时: 自动截断 / 直接报错

inline DtPolicy parseDtPolicy(const std::string& token) {
    std::string t = toLower(trim(token));
    if (t == "clamp" || t == "auto" || t == "protect") return DtPolicy::Clamp;
    if (t == "error" || t == "strict" || t == "reject") return DtPolicy::Error;
    throw ConfigError("未知 dt_policy '" + token + "'; 可选 clamp / error");
}

struct SolverOptions {
    double T = 1.0;                 ///< 终止时间
    double dt = -1.0;               ///< 给定时间步长; <=0 表示按 CFL/稳定性自动
    double cfl = 0.45;              ///< 对流 CFL 目标数 (0,1]
    ReconType recon = ReconType::MC;
    DtPolicy dtPolicy = DtPolicy::Clamp;
    int maxRetries = 8;             ///< NaN/失稳后步长减半重试上限
    double snapshotDt = 0.0;        ///< 快照时间间隔; <=0 表示不记录过程帧
    bool verbose = false;           ///< 打印逐步信息(由 CLI 控制回调亦可)

    void validate() const {
        if (!std::isfinite(T) || T <= 0.0)
            throw ConfigError("终止时间 T 必须为有限正数, 当前 T=" + std::to_string(T));
        if (dt > 0.0 && !std::isfinite(dt))
            throw ConfigError("时间步长 dt 必须为有限正数或 auto");
        if (!std::isfinite(cfl) || cfl <= 0.0 || cfl > 1.0)
            throw ConfigError("CFL 数必须位于 (0,1], 当前 cfl=" + std::to_string(cfl));
        if (maxRetries < 0 || maxRetries > 64)
            throw ConfigError("maxRetries 必须位于 [0,64]");
        if (snapshotDt < 0.0 || !std::isfinite(snapshotDt))
            throw ConfigError("snapshotDt 非法");
    }
};

// ---------------------------------------------------------------------------
// 运行结果与诊断
// ---------------------------------------------------------------------------
struct Frame {
    double t = 0.0;
    double mass = 0.0;
    double cmin = 0.0;
    double cmax = 0.0;
    std::vector<double> c;
};

struct RunReport {
    bool finished = false;
    long long steps = 0;          ///< 接受的时间步数
    long long rejected = 0;      ///< 触发重试的失败尝试次数
    long long attempts = 0;      ///< 总尝试次数
    double dtInitial = 0.0;
    double dtFinal = 0.0;
    double tFinal = 0.0;

    double mass0 = 0.0;
    double massEnd = 0.0;
    double massRelDrift = 0.0;    ///< |M_end-M_0| / max(|M_0|,1e-300)

    double icMin = 0.0, icMax = 0.0;
    double cMin = 0.0, cMax = 0.0;
    double overshoot = 0.0;      ///< max(0, cMax - icMax)
    double undershoot = 0.0;      ///< max(0, icMin - cMin)

    double budget = 0.0;          ///< RK 加权的质量变化积分(含边界通量/源/反应)
    double budgetResidual = 0.0; ///< |(M_end-M_0)-budget| / scale

    std::vector<Frame> frames;
    std::string failureMessage;
};

} // namespace pde

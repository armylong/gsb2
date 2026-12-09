// =============================================================================
// cases.cpp — 内置工况实现(制造解源项均由解析导数逐项推导, 无有限差分近似)
// =============================================================================
#include "cases.hpp"

#include <cmath>
#include <stdexcept>
#include <utility>

namespace pde {

namespace {
constexpr double PI = 3.14159265358979323846;
constexpr double K2 = 2.0 * PI; // 周期波数

// ---------------------------------------------------------------------------
// 工况 1: 全周期 MMS — 变剪切流速 + 非均匀各向异性 D + 线性反应
//
//   C* = E(t) F(x,y),  E = exp(-lam t)
//   F  = 1 + A sin(Kx x) sin(Ky y),  Kx=Ky=2π
//   u  = U0 + Ua sin(K y),  v = V0 + Va sin(K x)  (div u = 0)
//   Dxx = d0 (2 + sin(Kx))
//   Dyy = d0 (2 + cos(Ky))
//   Dxy = rho d0 sin(Kx) sin(Ky)                 (处处半正定)
//   R(C) = -k C
//   f    = C_t + div(u C) - div(D grad C*) - R(C*)
// ---------------------------------------------------------------------------
class MmsPeriodic : public Problem {
public:
    std::string caseName() const override { return "mms_periodic"; }
    Domain domain() const override { return {0.0, 0.0, 1.0, 1.0}; }
    BcSet boundaries() const override {
        BcSet b;
        b.b = {BcType::Periodic, BcType::Periodic,
               BcType::Periodic, BcType::Periodic};
        return b;
    }

    void velocity(double x, double y, double /*t*/,
                  double& u, double& v) const override {
        u = U0 + UA * std::sin(K2 * y);
        v = V0 + VA * std::sin(K2 * x);
    }

    Tensor2 diffusion(double x, double y, double /*t*/) const override {
        return {D0 * (2.0 + std::sin(K2 * x)),
                RHO * D0 * std::sin(K2 * x) * std::sin(K2 * y),
                D0 * (2.0 + std::cos(K2 * y))};
    }

    double reaction(double c, double, double, double) const override {
        return -KREACT * c;
    }

    double initial(double x, double y) const override { return F(x, y); }

    double exact(double x, double y, double t) const override {
        return E(t) * F(x, y);
    }
    bool hasExact() const override { return true; }

    double source(double x, double y, double t) const override {
        double sx = std::sin(K2 * x), cx = std::cos(K2 * x);
        double sy = std::sin(K2 * y), cy = std::cos(K2 * y);
        double e = E(t);

        double Fv = 1.0 + A * sx * sy;
        double Fx = A * K2 * cx * sy;
        double Fy = A * K2 * sx * cy;
        double Fxx = -A * K2 * K2 * sx * sy;
        double Fyy = -A * K2 * K2 * sx * sy;
        double Fxy = A * K2 * K2 * cx * cy;

        double Dxx = D0 * (2.0 + sx);
        double Dxx_x = D0 * K2 * cx;
        double Dyy = D0 * (2.0 + cy);
        double Dyy_y = -D0 * K2 * sy;
        double Dxy = RHO * D0 * sx * sy;
        double Dxy_x = RHO * D0 * K2 * cx * sy;
        double Dxy_y = RHO * D0 * sx * K2 * cy;

        // Gdiv = div(D grad F)
        double Gdiv = (Dxx_x * Fx + Dxx * Fxx + Dxy_x * Fy + Dxy * Fxy) +
                      (Dxy_y * Fx + Dxy * Fxy + Dyy_y * Fy + Dyy * Fyy);

        double u = U0 + UA * sy;
        double v = V0 + VA * sx;

        return e * (-LAM * Fv + (u * Fx + v * Fy) - Gdiv + KREACT * Fv);
    }

private:
    static constexpr double LAM = 0.3;
    static constexpr double A = 0.8;
    static constexpr double KREACT = 0.1;
    static constexpr double D0 = 0.005;
    static constexpr double RHO = 0.25;
    static constexpr double U0 = 1.0, UA = 0.3;
    static constexpr double V0 = 0.2, VA = 0.25;

    double E(double t) const { return std::exp(-LAM * t); }
    double F(double x, double y) const {
        return 1.0 + A * std::sin(K2 * x) * std::sin(K2 * y);
    }
};

// ---------------------------------------------------------------------------
// 工况 2: 混合边界 MMS
//   Left=Dirichlet(g=C*(0,y,t)); Right=NeumannZero; Bottom/Top=Periodic
//   C* = E(t)(C0 + A cos(π x) cos(2π y))
//   在 x=1 处 Cx=0 且 Dxy=0 (Dxy ∝ sin(πx) sin(2πy)), 故精确满足零通量
// ---------------------------------------------------------------------------
class MmsMixed : public Problem {
public:
    std::string caseName() const override { return "mms_mixed"; }
    Domain domain() const override { return {0.0, 0.0, 1.0, 1.0}; }
    BcSet boundaries() const override {
        BcSet b;
        b.b = {BcType::Dirichlet, BcType::NeumannZero,
               BcType::Periodic, BcType::Periodic};
        return b;
    }

    void velocity(double x, double y, double /*t*/,
                  double& u, double& v) const override {
        u = U0 + UA * std::sin(K2 * y); // 处处 > 0: 左入右出
        v = VA2 * std::sin(K2 * x);
    }

    Tensor2 diffusion(double x, double y, double /*t*/) const override {
        return {D0 * (2.0 + 0.5 * std::sin(K2 * y) + 0.3 * std::sin(PI * x)),
                RHO * D0 * std::sin(PI * x) * std::sin(K2 * y),
                D0 * (2.0 + 0.4 * std::cos(K2 * y) + 0.2 * std::cos(PI * x))};
    }

    double reaction(double c, double, double, double) const override {
        return -KREACT * c;
    }

    double initial(double x, double y) const override { return F(x, y); }

    double dirichletValue(Side, double x, double y, double t) const override {
        return exact(x, y, t); // 唯一 Dirichlet 边为 Left(x=0)
    }

    double exact(double x, double y, double t) const override {
        return E(t) * F(x, y);
    }
    bool hasExact() const override { return true; }

    double source(double x, double y, double t) const override {
        double px = PI * x, py = K2 * y;
        double cx = std::cos(px), sx = std::sin(px);
        double cy = std::cos(py), sy = std::sin(py);
        double e = E(t);

        double Fv = C0 + A * cx * cy;
        double Fx = -A * PI * sx * cy;
        double Fxx = -A * PI * PI * cx * cy;
        double Fy = -A * K2 * cx * sy;
        double Fyy = -A * K2 * K2 * cx * cy;
        double Fxy = A * PI * K2 * sx * sy;

        double Dxx = D0 * (2.0 + 0.5 * sy + 0.3 * sx);
        double Dxx_x = D0 * 0.3 * PI * std::cos(PI * x);
        double Dyy = D0 * (2.0 + 0.4 * cy + 0.2 * cx);
        double Dyy_y = D0 * (-0.4 * K2 * sy);
        double Dxy = RHO * D0 * sx * sy;
        double Dxy_x = RHO * D0 * PI * std::cos(PI * x) * sy;
        double Dxy_y = RHO * D0 * sx * K2 * cy;

        double Gdiv = (Dxx_x * Fx + Dxx * Fxx + Dxy_x * Fy + Dxy * Fxy) +
                      (Dxy_y * Fx + Dxy * Fxy + Dyy_y * Fy + Dyy * Fyy);

        double u = U0 + UA * sy;
        double v = VA2 * std::sin(K2 * x);

        return e * (-LAM * Fv + (u * Fx + v * Fy) - Gdiv + KREACT * Fv);
    }

private:
    static constexpr double LAM = 0.3;
    static constexpr double C0 = 1.0;
    static constexpr double A = 0.6;
    static constexpr double KREACT = 0.1;
    static constexpr double D0 = 0.005;
    static constexpr double RHO = 0.2;
    static constexpr double U0 = 1.0, UA = 0.25;
    static constexpr double VA2 = 0.15;

    double E(double t) const { return std::exp(-LAM * t); }
    double F(double x, double y) const {
        return C0 + A * std::cos(PI * x) * std::cos(K2 * y);
    }
};

// ---------------------------------------------------------------------------
// 工况 3: 强各向异性非均匀扩散主导 MMS(全周期, 小流速)
// ---------------------------------------------------------------------------
class MmsDiff : public Problem {
public:
    std::string caseName() const override { return "mms_diff"; }
    Domain domain() const override { return {0.0, 0.0, 1.0, 1.0}; }
    BcSet boundaries() const override {
        BcSet b;
        b.b = {BcType::Periodic, BcType::Periodic,
               BcType::Periodic, BcType::Periodic};
        return b;
    }

    void velocity(double, double, double, double& u, double& v) const override {
        u = 0.20;
        v = 0.10;
    }

    Tensor2 diffusion(double x, double y, double /*t*/) const override {
        return {D0 * (1.5 + 0.5 * std::sin(K2 * x)),
                RHO * D0 * std::sin(K2 * x) * std::sin(K2 * y),
                D0 * (1.5 + 0.5 * std::cos(K2 * y))};
    }

    double reaction(double c, double, double, double) const override {
        return -KREACT * c;
    }

    double initial(double x, double y) const override { return F(x, y); }
    double exact(double x, double y, double t) const override {
        return E(t) * F(x, y);
    }
    bool hasExact() const override { return true; }

    double source(double x, double y, double t) const override {
        double sx = std::sin(K2 * x), cx = std::cos(K2 * x);
        double sy = std::sin(K2 * y), cy = std::cos(K2 * y);
        double e = E(t);

        double Fv = C0 + A * sx * sy;
        double Fx = A * K2 * cx * sy;
        double Fy = A * K2 * sx * cy;
        double Fxx = -A * K2 * K2 * sx * sy;
        double Fyy = -A * K2 * K2 * sx * sy;
        double Fxy = A * K2 * K2 * cx * cy;

        double Dxx = D0 * (1.5 + 0.5 * sx);
        double Dxx_x = D0 * 0.5 * K2 * cx;
        double Dyy = D0 * (1.5 + 0.5 * cy);
        double Dyy_y = -D0 * 0.5 * K2 * sy;
        double Dxy = RHO * D0 * sx * sy;
        double Dxy_x = RHO * D0 * K2 * cx * sy;
        double Dxy_y = RHO * D0 * sx * K2 * cy;

        double Gdiv = (Dxx_x * Fx + Dxx * Fxx + Dxy_x * Fy + Dxy * Fxy) +
                      (Dxy_y * Fx + Dxy * Fxy + Dyy_y * Fy + Dyy * Fyy);

        return e * (-LAM * Fv + (0.20 * Fx + 0.10 * Fy) - Gdiv +
                    KREACT * Fv);
    }

private:
    static constexpr double LAM = 1.0;
    static constexpr double C0 = 1.0;
    static constexpr double A = 0.7;
    static constexpr double KREACT = 0.05;
    static constexpr double D0 = 0.05;
    static constexpr double RHO = 0.3;

    double E(double t) const { return std::exp(-LAM * t); }
    double F(double x, double y) const {
        return C0 + A * std::sin(K2 * x) * std::sin(K2 * y);
    }
};

// ---------------------------------------------------------------------------
// 工况 4: 强对流旋转 + 方形顶帽间断(周期)
//   刚体旋转场绕 (0.5,0.5), 角速度 2π (周期 1)
//   扩散取小幅度、非均匀、各向异性的对角张量(正系数单调模板),
//   使陡峭间断算例在 MC 限幅下达到机器精度级保界;
//   含非对角交叉项的全张量能力由 mms_* 收敛工况专门验证。
// ---------------------------------------------------------------------------
class SharpRotation : public Problem {
public:
    std::string caseName() const override { return "sharp_rotation"; }
    Domain domain() const override { return {0.0, 0.0, 1.0, 1.0}; }
    BcSet boundaries() const override {
        BcSet b;
        b.b = {BcType::Periodic, BcType::Periodic,
               BcType::Periodic, BcType::Periodic};
        return b;
    }

    void velocity(double x, double y, double /*t*/,
                  double& u, double& v) const override {
        u = -OMEGA * (y - 0.5);
        v = OMEGA * (x - 0.5);
    }

    Tensor2 diffusion(double x, double y, double /*t*/) const override {
        return {1.0e-5 * (1.0 + 0.3 * std::sin(K2 * x) * std::sin(K2 * y)),
                0.0,
                1.0e-5 * (1.0 + 0.3 * std::cos(K2 * x) * std::cos(K2 * y))};
    }

    double initial(double x, double y) const override {
        bool inside = (x >= 0.30 && x <= 0.70 && y >= 0.30 && y <= 0.70);
        return inside ? 1.0 : 0.0;
    }

private:
    static constexpr double OMEGA = 2.0 * PI;
};

// ---------------------------------------------------------------------------
// 工况 5: 周期斜向/单向平移 + 顶帽间断
// ---------------------------------------------------------------------------
class SharpTranslate : public Problem {
public:
    explicit SharpTranslate(double ux = 1.0, double uy = 0.0)
        : ux_(ux), uy_(uy) {}

    std::string caseName() const override { return "sharp_translate"; }
    Domain domain() const override { return {0.0, 0.0, 1.0, 1.0}; }
    BcSet boundaries() const override {
        BcSet b;
        b.b = {BcType::Periodic, BcType::Periodic,
               BcType::Periodic, BcType::Periodic};
        return b;
    }

    void velocity(double, double, double, double& u, double& v) const override {
        u = ux_;
        v = uy_;
    }

    Tensor2 diffusion(double /*x*/, double /*y*/, double /*t*/) const override {
        return {1.0e-6, 0.0, 1.0e-6};
    }

    double initial(double x, double y) const override {
        bool inside = (x >= 0.25 && x <= 0.55 && y >= 0.40 && y <= 0.65);
        return inside ? 1.0 : 0.0;
    }

private:
    double ux_, uy_;
};

// ---------------------------------------------------------------------------
// 工况 6: 混合边界工程演示 — 污染物从左边界恒定注入, 右边界流出, 上下周期
// ---------------------------------------------------------------------------
class MixedInlet : public Problem {
public:
    std::string caseName() const override { return "mixed_inlet"; }
    Domain domain() const override { return {0.0, 0.0, 1.0, 1.0}; }
    BcSet boundaries() const override {
        BcSet b;
        b.b = {BcType::Dirichlet, BcType::NeumannZero,
               BcType::Periodic, BcType::Periodic};
        return b;
    }

    void velocity(double x, double y, double /*t*/,
                  double& u, double& v) const override {
        u = 1.0 + 0.2 * std::sin(K2 * y); // 剪切流速, 全程正向
        v = 0.1 * std::sin(K2 * x);
    }

    Tensor2 diffusion(double x, double y, double /*t*/) const override {
        // 非均匀各向异性, 幅度小 -> 强对流主导
        return {0.01 * (1.0 + 0.4 * std::sin(K2 * y)),
                0.002 * std::sin(PI * x) * std::sin(K2 * y),
                0.01 * (1.0 + 0.3 * std::cos(K2 * y))};
    }

    double initial(double /*x*/, double /*y*/) const override { return 0.0; }

    double dirichletValue(Side side, double /*x*/, double y,
                          double /*t*/) const override {
        if (side != Side::Left) return 0.0;
        // 入口浓度: 主体为 1, 沿 y 有轻微非均匀剖面(光滑)
        return 1.0 + 0.1 * std::cos(K2 * y);
    }
};

} // namespace

std::unique_ptr<Problem> makeCase(const std::string& nameIn) {
    std::string name = toLower(trim(nameIn));
    if (name == "mms_periodic" || name == "periodic")
        return std::make_unique<MmsPeriodic>();
    if (name == "mms_mixed" || name == "mixed-mms")
        return std::make_unique<MmsMixed>();
    if (name == "mms_diff" || name == "diff")
        return std::make_unique<MmsDiff>();
    if (name == "sharp_rotation" || name == "rotation")
        return std::make_unique<SharpRotation>();
    if (name == "sharp_translate" || name == "translate")
        return std::make_unique<SharpTranslate>(1.0, 0.0);
    if (name == "sharp_diagonal")
        return std::make_unique<SharpTranslate>(1.0, 0.6);
    if (name == "mixed_inlet" || name == "inlet")
        return std::make_unique<MixedInlet>();
    throw ConfigError("未知工况 '" + nameIn + "'; 可用: " +
                      "mms_periodic, mms_mixed, mms_diff, sharp_rotation, "
                      "sharp_translate, sharp_diagonal, mixed_inlet");
}

std::vector<std::string> allCaseNames() {
    return {"mms_periodic", "mms_mixed", "mms_diff",
            "sharp_rotation", "sharp_translate", "mixed_inlet"};
}

bool isMmsCase(const std::string& name) {
    std::string n = toLower(trim(name));
    return n.rfind("mms", 0) == 0;
}

} // namespace pde

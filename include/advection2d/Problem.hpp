// Problem.hpp —— 基准算例定义：初值、解析解、开放边界流入函数
//
// 三个算例：
//   periodic_smooth  : 周期域内光滑正弦分布，恒定速度刚体平移（基准 1）
//   periodic_gaussian: 周期域内窄高斯凸峰，验证窄峰不跨边、形状可复原
//   open_pulse       : 开放域（x 方向流入/流出），初始凸峰 + 局部高斯注入脉冲（基准 2）
#pragma once

#include <memory>
#include <string>
#include <cmath>
#include "Config.hpp"

namespace adv2d {

inline double gaussian2d(double dx, double dy, double sigma) {
    double s2 = 2.0 * sigma * sigma;
    return std::exp(-(dx * dx + dy * dy) / s2);
}

// 周期距离：把 d 折回 [-L/2, L/2)
inline double periodic_delta(double d, double L) {
    d = std::fmod(d, L);
    if (d > 0.5 * L) d -= L;
    if (d < -0.5 * L) d += L;
    return d;
}

struct Problem {
    virtual ~Problem() = default;
    virtual bool periodic_x() const = 0;
    virtual bool periodic_y() const = 0;
    virtual double initial(double x, double y) const = 0;
    // 解析解（开放算例为无界平移解；周期算例内部做周期折回）
    virtual double exact(double x, double y, double t) const = 0;
    // x=0 开放面上的给定流入浓度（仅 open_pulse 非零）
    virtual double inflow_x(double /*y*/, double /*t*/) const { return 0.0; }
    virtual double inflow_y(double /*x*/, double /*t*/) const { return 0.0; }
};

// ---------- 基准 1：光滑周期分布 ----------
// c(x,y,t) = a + b*sin(2π(x-u t)/Lx)*cos(2π(y-v t)/Ly)
struct PeriodicSmooth : Problem {
    double Lx, Ly, u, v, a, b;
    PeriodicSmooth(double Lx_, double Ly_, double u_, double v_,
                   double a_, double b_)
        : Lx(Lx_), Ly(Ly_), u(u_), v(v_), a(a_), b(b_) {}
    bool periodic_x() const override { return true; }
    bool periodic_y() const override { return true; }
    double initial(double x, double y) const override {
        return a + b * std::sin(2.0 * ADV2D_PI * x / Lx)
                   * std::cos(2.0 * ADV2D_PI * y / Ly);
    }
    double exact(double x, double y, double t) const override {
        double sx = std::sin(2.0 * ADV2D_PI * (x - u * t) / Lx);
        double cy = std::cos(2.0 * ADV2D_PI * (y - v * t) / Ly);
        return a + b * sx * cy;
    }
};

// ---------- 周期窄高斯凸峰 ----------
struct PeriodicGaussian : Problem {
    double Lx, Ly, u, v, x0, y0, sigma;
    PeriodicGaussian(double Lx_, double Ly_, double u_, double v_,
                     double x0_, double y0_, double s_)
        : Lx(Lx_), Ly(Ly_), u(u_), v(v_), x0(x0_), y0(y0_), sigma(s_) {}
    bool periodic_x() const override { return true; }
    bool periodic_y() const override { return true; }
    double initial(double x, double y) const override {
        return gaussian2d(periodic_delta(x - x0, Lx),
                          periodic_delta(y - y0, Ly), sigma);
    }
    double exact(double x, double y, double t) const override {
        return gaussian2d(periodic_delta(x - (x0 + u * t), Lx),
                          periodic_delta(y - (y0 + v * t), Ly), sigma);
    }
};

// ---------- 基准 2：开放域脉冲（局部进入 + 离开） ----------
// 初始凸峰中心 (x0,y0)；t>=t_inj 起从 x=0 注入一个中心位于 y0 的高斯脉冲，
// 注入脉冲在域内的解析形态为 G(x-u(t-t_inj), y-y0)。
// 整个算例在无界域上的解析解 = 初始凸峰平移 + 注入脉冲。
struct OpenPulse : Problem {
    double Lx, Ly, u, v, x0, y0, sigma, t_inj;
    OpenPulse(double Lx_, double Ly_, double u_, double v_,
              double x0_, double y0_, double s_, double tinj_)
        : Lx(Lx_), Ly(Ly_), u(u_), v(v_), x0(x0_), y0(y0_),
          sigma(s_), t_inj(tinj_) {}
    bool periodic_x() const override { return false; }
    bool periodic_y() const override { return true; }
    double initial(double x, double y) const override {
        return gaussian2d(x - x0, y - y0, sigma);
    }
    double injected(double x, double y, double t) const {
        if (t < t_inj) return 0.0;
        return gaussian2d(x - u * (t - t_inj), y - y0, sigma);
    }
    double exact(double x, double y, double t) const override {
        double c1 = gaussian2d(x - (x0 + u * t), y - (y0 + v * t), sigma);
        double c2 = injected(x, y, t);
        return c1 + c2;
    }
    // x=0 面上的流入浓度（u>0 时为入流）
    double inflow_x(double y, double t) const override {
        if (t < t_inj) return 0.0;
        return gaussian2d(-u * (t - t_inj), y - y0, sigma);
    }
};

inline std::unique_ptr<Problem> make_problem(const std::string &name,
                                             const Config &cfg) {
    double Lx = cfg.get_double("Lx");
    double Ly = cfg.get_double("Ly");
    double u  = cfg.get_double("u");
    double v  = cfg.get_double("v", 0.0);
    if (name == "periodic_smooth") {
        return std::make_unique<PeriodicSmooth>(
            Lx, Ly, u, v,
            cfg.get_double("smooth_a", 0.5),
            cfg.get_double("smooth_b", 0.25));
    }
    if (name == "periodic_gaussian") {
        return std::make_unique<PeriodicGaussian>(
            Lx, Ly, u, v,
            cfg.get_double("x0", 0.25 * Lx),
            cfg.get_double("y0", 0.5 * Ly),
            cfg.get_double("sigma", 0.05));
    }
    if (name == "open_pulse") {
        if (u <= 0.0)
            throw std::runtime_error("open_pulse 要求 u>0（x=0 为入流面）");
        return std::make_unique<OpenPulse>(
            Lx, Ly, u, v,
            cfg.get_double("x0", 0.55 * Lx),
            cfg.get_double("y0", 0.5 * Ly),
            cfg.get_double("sigma", 0.04),
            cfg.get_double("t_inj", 0.2));
    }
    throw std::runtime_error("未知算例: " + name);
}

}  // namespace adv2d

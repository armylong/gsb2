// =============================================================================
// problem.hpp — 物理问题接口: 流速场 / 各向异性扩散张量 / 反应 / 源项 / 边界 / 初值
//
// 使用者通过继承 Problem 描述任意二维矩形域上的 CFD 工况; 内置工况见 cases.hpp。
// 所有场函数均为 (x,y,t) 的纯函数, 不得在其中修改外部状态。
// =============================================================================
#pragma once

#include "pde.hpp"

#include <functional>
#include <utility>

namespace pde {

class Problem {
public:
    virtual ~Problem() = default;

    /// 工况名称(用于输出与日志)
    virtual std::string caseName() const = 0;

    /// 矩形计算域
    virtual Domain domain() const = 0;

    /// 四条边的边界条件
    virtual BcSet boundaries() const = 0;

    /// 随空间(可随时间)变化的流速场 (u,v)
    virtual void velocity(double x, double y, double t,
                          double& u, double& v) const = 0;

    /// 非均匀各向异性扩散张量 D(x,y,t); 必须处处半正定(允许全零=纯对流)
    virtual Tensor2 diffusion(double x, double y, double t) const = 0;

    /// 反应项 R(C,x,y,t) (例如 -k*C); 进入方程右端
    virtual double reaction(double /*c*/, double /*x*/, double /*y*/,
                            double /*t*/) const {
        return 0.0;
    }

    /// 外加源项 f(x,y,t)
    virtual double source(double /*x*/, double /*y*/, double /*t*/) const {
        return 0.0;
    }

    /// 初始浓度 C(x,y,0)
    virtual double initial(double x, double y) const = 0;

    /// Dirichlet 边固定浓度 g(side, x, y, t); 仅 Dirichlet 边会被调用
    virtual double dirichletValue(Side /*side*/, double /*x*/, double /*y*/,
                                  double /*t*/) const {
        return 0.0;
    }

    ///  Manufactured Solution 的精确解(用于收敛测试); 默认无精确解
    virtual double exact(double /*x*/, double /*y*/, double /*t*/) const {
        return std::numeric_limits<double>::quiet_NaN();
    }
    virtual bool hasExact() const { return false; }
};

/// 方便测试/示例使用的 Lambda 适配器
class LambdaProblem : public Problem {
public:
    using VelFn = std::function<void(double, double, double, double&, double&)>;
    using DiffFn = std::function<Tensor2(double, double, double)>;
    using ScalarFn = std::function<double(double, double, double)>;
    using ReactionFn = std::function<double(double, double, double, double)>;
    using ConcFn = std::function<double(double, double)>;
    using BcFn = std::function<double(Side, double, double, double)>;

    LambdaProblem(std::string name, Domain dom, BcSet bcs,
                  VelFn vel, DiffFn diff, ConcFn ic)
        : name_(std::move(name)), dom_(dom), bcs_(bcs),
          vel_(std::move(vel)), diff_(std::move(diff)), ic_(std::move(ic)) {}

    void setReaction(ReactionFn r) { reaction_ = std::move(r); }
    void setSource(ScalarFn s) { source_ = std::move(s); }
    void setDirichlet(BcFn g) { bc_ = std::move(g); }
    void setExactTime(ScalarFn e) { exact_ = std::move(e); hasExact_ = true; }

    std::string caseName() const override { return name_; }
    Domain domain() const override { return dom_; }
    BcSet boundaries() const override { return bcs_; }
    void velocity(double x, double y, double t, double& u, double& v) const override {
        vel_(x, y, t, u, v);
    }
    Tensor2 diffusion(double x, double y, double t) const override {
        return diff_(x, y, t);
    }
    double reaction(double c, double x, double y, double t) const override {
        return reaction_ ? reaction_(c, x, y, t) : 0.0;
    }
    double source(double x, double y, double t) const override {
        return source_ ? source_(x, y, t) : 0.0;
    }
    double initial(double x, double y) const override { return ic_(x, y); }
    double dirichletValue(Side s, double x, double y, double t) const override {
        return bc_ ? bc_(s, x, y, t) : 0.0;
    }
    double exact(double x, double y, double t) const override {
        return exact_ ? exact_(x, y, t)
                      : std::numeric_limits<double>::quiet_NaN();
    }
    bool hasExact() const override { return hasExact_; }

private:
    std::string name_;
    Domain dom_;
    BcSet bcs_;
    VelFn vel_;
    DiffFn diff_;
    ConcFn ic_;
    ReactionFn reaction_;
    ScalarFn source_;
    BcFn bc_;
    ScalarFn exact_;
    bool hasExact_ = false;
};

} // namespace pde

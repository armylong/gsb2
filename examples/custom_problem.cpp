// =============================================================================
// custom_problem.cpp — 如何用本库定义自己的工况(无需修改求解器)
//
// 编译(见 Makefile): make example
// 运行: ./build/example_custom
//
// 工况: 周期域上高斯云团在均匀斜向流 + 各向同性扩散 + 一阶衰减下的输运。
// =============================================================================
#include "cases.hpp"
#include "solver.hpp"

#include <cmath>
#include <iostream>

using namespace pde;

namespace {
constexpr double PI = 3.14159265358979323846;

/// 自定义物理问题: 继承 Problem 并实现场函数即可
class GaussianTransport : public Problem {
public:
    std::string caseName() const override { return "custom_gaussian"; }
    Domain domain() const override { return {0.0, 0.0, 1.0, 1.0}; }

    BcSet boundaries() const override {
        BcSet b;
        b.b = {BcType::Periodic, BcType::Periodic,
               BcType::Periodic, BcType::Periodic};
        return b;
    }

    void velocity(double, double, double, double& u, double& v) const override {
        u = 1.0;
        v = 0.5; // 斜向均匀流
    }

    Tensor2 diffusion(double, double, double) const override {
        return {0.01, 0.0, 0.01}; // 均匀各向同性扩散
    }

    double reaction(double c, double, double, double) const override {
        return -0.2 * c; // 一阶衰减
    }

    double initial(double x, double y) const override {
        double r2 = (x - 0.35) * (x - 0.35) + (y - 0.5) * (y - 0.5);
        return std::exp(-r2 / (2.0 * 0.08 * 0.08)); // 高斯云团
    }
};
} // namespace

int main() {
    try {
        GaussianTransport prob;
        Grid grid(96, 96, prob.domain());

        SolverOptions opt;
        opt.T = 0.6;
        opt.cfl = 0.4;
        opt.recon = ReconType::Linear; // 光滑场用无限幅二阶重构
        opt.snapshotDt = 0.2;

        Solver solver(prob, grid, opt);
        RunReport rep = solver.run();

        std::cout << "自定义工况 " << prob.caseName() << " 运行结束\n";
        std::cout << "  finished      : " << (rep.finished ? "yes" : "no") << "\n";
        std::cout << "  steps         : " << rep.steps << "\n";
        std::cout << "  mass drift    : " << rep.massRelDrift << "\n";
        std::cout << "  C min / max   : " << rep.cMin << " / " << rep.cMax << "\n";
        std::cout << "  budget resid  : " << rep.budgetResidual << "\n";

        // 演示非法参数会被明确拒绝(而不是产生 NaN)
        LambdaProblem bad("bad", Domain{}, BcSet{},
            [](double, double, double, double& u, double& v) { u = v = 0; },
            [](double, double, double) { return Tensor2{1, 9, 1}; }, // 非正定
            [](double, double) { return 0; });
        Solver badSolver(bad, grid, SolverOptions{});
        try {
            badSolver.validatePhysics();
            std::cout << "ERROR: 非法张量未被拒绝\n";
            return 1;
        } catch (const PdeError& e) {
            std::cout << "非法参数保护生效: " << e.what() << "\n";
        }
        (void)PI;
        return rep.finished && allFinite(solver.finalC()) ? 0 : 1;
    } catch (const std::exception& e) {
        std::cerr << "运行失败: " << e.what() << "\n";
        return 2;
    }
}

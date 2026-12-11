#pragma once
//
// 公共数据类型：材料层、边界条件、算例配置
//
#include <string>
#include <vector>
#include <functional>

namespace heat1d {

// 单层材料：厚度 L[m]、导热系数 k[W/(m·K)]、体积热容 ρc[J/(m³·K)]、
// 可选体积热源 qv[W/m³]（与温度无关，输入文件中为常数）
struct Layer {
    double thickness = 0.0;
    double k         = 0.0;
    double rho_c     = 0.0;
    double qv        = 0.0;
    int    n_cells   = 0;      // 该层网格数（0 表示由全局规则统一生成）
    double stretch   = 1.0;    // 非均匀网格几何伸缩比，1.0 为均匀
};

// 边界条件类型
// DIRICHLET  : 给定壁温 T(t)            [K]
// FLUX       : 给定法向热通量 q(t)      [W/m²]，约定流入为正
// INSULATED  : 绝热（等价于 FLUX 0）
// ROBIN      : 对流换热  q = h*(T_env - T_wall)
enum class BCType { DIRICHLET, FLUX, INSULATED, ROBIN };

struct BC {
    BCType type = BCType::INSULATED;
    double v0 = 0.0, v1 = 0.0, v2 = 0.0; // 时间函数参数（含义见 eval）
    double h  = 0.0;                      // Robin 换热系数 h[W/(m²·K)]
    // 时间依赖求值：
    //   DIRICHLET: const=v0 | sine=v0+v1*sin(2π t/v2) | step= t<v2?v0:v1
    //   FLUX/INSULATED: const=v0 | sine=v0+v1*sin(...) | pulse= t∈[v1,v2)?v0:0
    //   ROBIN: h 单独给出，环境温度 T_env(t) 同 DIRICHLET 规则
    std::string mode = "const";
    double eval(double t) const;
};

// 完整算例
struct Case {
    std::string title = "case";
    std::vector<Layer> layers;

    BC left;
    BC right;

    // 时间推进
    double dt       = 1.0;   // 时间步长 [s]
    double t_end    = 1.0;   // 终止时刻 [s]
    double theta    = 1.0;   // 1=向后 Euler（单调），0.5=Crank-Nicolson（二阶）

    // 初始条件：均匀初始温度；或从给定稳态解起步
    double T_init       = 293.15;
    bool   steady_start = false;

    // 输出
    std::string snapshot_path;   // 温度快照 CSV
    std::string energy_path;     // 能量收支 CSV
    int         n_snapshots = 0; // 快照份数（0 表示只输出首尾）

    // 稳态模式：true 时忽略时间设置，直接求解稳态边值问题
    bool steady = false;

    double total_thickness() const;
};

} // namespace heat1d

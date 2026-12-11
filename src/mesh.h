#pragma once
//
// 非均匀一维有限体积网格
//
// 坐标：x=0 左壁，x=L 右壁。
// 每个材料层独立划分 n_cells 个单元，界面与材料界面严格重合；
// 层内可按几何伸缩比生成非均匀网格（stretch>1 时向层右端加密）。
//
#include "types.h"
#include <vector>

namespace heat1d {

struct Mesh {
    int n = 0;                       // 单元总数
    std::vector<double> xc;          // 单元中心坐标，n
    std::vector<double> dx;          // 单元厚度，n
    std::vector<double> xf;          // 界面坐标，n+1
    std::vector<double> k_face;      // 界面等效导热系数（调和平均），n+1
    std::vector<double> k_cell;      // 单元导热系数，n
    std::vector<double> rho_c_cell;  // 单元体积热容，n
    std::vector<double> qv_cell;     // 单元体积热源，n
    std::vector<int>    layer_of;    // 每个单元所属材料层编号，n
    std::vector<int>    layer_start; // 每层起始单元号，nlayers+1
    std::vector<char>   is_material_face; // 界面 i 是否落在材料突变处，n+1

    double total_thickness() const { return xf.back(); }
};

// 按 Case 构造网格（每层使用各自的 n_cells / stretch）
Mesh build_mesh(const Case& c);

// 界面导热系数：单元 i-1 与 i 之间的调和平均。
// 调和平均保持界面热流唯一（界面两侧热流严格相等），
// 在 k 相差几个数量级的薄层/隔热层组合下不会出现算术平均的热流失衡。
double harmonic_conductivity(double k_left, double k_right,
                             double dx_left, double dx_right);

} // namespace heat1d

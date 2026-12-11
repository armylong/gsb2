#include "mesh.h"
#include <cmath>
#include <stdexcept>

namespace heat1d {

double harmonic_conductivity(double k_left, double k_right,
                             double dx_left, double dx_right) {
    // 界面等效 k：串联热阻 (dx/2)/k 叠加
    //   1/kf = (1/kL * dxL/2 + 1/kR * dxR/2) / ((dxL+dxR)/2)
    const double denom = dx_left / k_left + dx_right / k_right;
    return (dx_left + dx_right) / denom;
}

Mesh build_mesh(const Case& c) {
    Mesh m;
    const int nlayers = static_cast<int>(c.layers.size());
    m.layer_start.assign(nlayers + 1, 0);

    // 先累计单元数
    int n = 0;
    for (const auto& L : c.layers) {
        if (L.n_cells <= 0)
            throw std::runtime_error("mesh: layer n_cells must be > 0");
        if (!(L.thickness > 0.0) || !(L.k > 0.0) || !(L.rho_c > 0.0))
            throw std::runtime_error("mesh: thickness/k/rho_c must be positive");
        m.layer_start[&L - &c.layers[0]] = n;
        n += L.n_cells;
    }
    m.layer_start[nlayers] = n;
    m.n = n;
    m.xc.resize(n);
    m.dx.resize(n);
    m.xf.resize(n + 1);
    m.k_face.resize(n + 1);
    m.k_cell.resize(n);
    m.rho_c_cell.resize(n);
    m.qv_cell.resize(n);
    m.layer_of.resize(n);
    m.is_material_face.assign(n + 1, 0);

    // 逐层生成界面坐标
    double x_interface = 0.0;
    m.xf[0] = 0.0;
    for (int li = 0; li < nlayers; ++li) {
        const Layer& L = c.layers[li];
        const int s = m.layer_start[li];
        const int nc = L.n_cells;
        const double r = L.stretch;

        if (std::abs(r - 1.0) < 1e-12) {
            // 均匀划分
            const double h = L.thickness / nc;
            for (int j = 0; j < nc; ++j) {
                m.dx[s + j] = h;
                m.xf[s + j + 1] = x_interface + h * (j + 1);
            }
        } else {
            // 几何伸缩：单元厚度 h_j = h0 * r^j，满足 sum h_j = thickness
            const double h0 = L.thickness * (r - 1.0) / (std::pow(r, nc) - 1.0);
            double x = x_interface;
            for (int j = 0; j < nc; ++j) {
                const double h = h0 * std::pow(r, j);
                m.dx[s + j] = h;
                x += h;
                m.xf[s + j + 1] = x;
            }
            // 消除浮点累计误差，材料界面位置精确
            m.xf[s + nc] = x_interface + L.thickness;
        }
        x_interface += L.thickness;

        for (int j = 0; j < nc; ++j) {
            const int idx = s + j;
            m.xc[idx] = 0.5 * (m.xf[idx] + m.xf[idx + 1]);
            m.k_cell[idx] = L.k;
            m.rho_c_cell[idx] = L.rho_c;
            m.qv_cell[idx] = L.qv;
            m.layer_of[idx] = li;
        }
    }

    // 内部界面调和平均；两端壁面先占位（壁面通量在 solver 中按 BC 处理）
    m.k_face[0] = c.layers.front().k;
    m.k_face[n] = c.layers.back().k;
    for (int i = 1; i < n; ++i) {
        m.k_face[i] = harmonic_conductivity(
            m.k_cell[i - 1], m.k_cell[i], m.dx[i - 1], m.dx[i]);
        if (m.layer_of[i - 1] != m.layer_of[i])
            m.is_material_face[i] = 1;
    }
    return m;
}

} // namespace heat1d

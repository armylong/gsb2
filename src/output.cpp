// =============================================================================
// output.cpp — CSV / VTK 输出实现
// =============================================================================
#include "output.hpp"

#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>

namespace pde {

bool ensureDirectory(const std::string& path) {
    if (path.empty()) return true;
    std::error_code ec;
    std::filesystem::create_directories(path, ec);
    if (ec) {
        std::cerr << "[输出] 无法创建目录 " << path << ": " << ec.message() << "\n";
        return false;
    }
    return true;
}

void writeFieldCsv(const std::string& path, const Grid& g,
                   const std::vector<double>& c, double t) {
    std::ofstream os(path);
    if (!os) throw PdeError("无法写入文件: " + path);
    os << "# pde-solver field snapshot t=" << std::setprecision(17) << t
       << " nx=" << g.nx << " ny=" << g.ny << "\n";
    os << "x,y,c\n";
    os << std::setprecision(15);
    for (int j = 0; j < g.ny; ++j) {
        for (int i = 0; i < g.nx; ++i) {
            os << g.xc[i] << ',' << g.yc[j] << ',' << c[g.id(i, j)] << '\n';
        }
    }
}

void writeMetricsCsv(const std::string& path,
                     const std::vector<Frame>& frames, const Grid& g) {
    std::ofstream os(path);
    if (!os) throw PdeError("无法写入文件: " + path);
    os << "t,mass,cmin,cmax,total_variation\n";
    os << std::setprecision(15);
    for (const Frame& f : frames) {
        double tv = 0.0;
        for (int j = 0; j < g.ny; ++j) {
            for (int i = 0; i < g.nx; ++i) {
                int id = g.id(i, j);
                if (i + 1 < g.nx) tv += std::abs(f.c[id] - f.c[g.id(i + 1, j)]);
                if (j + 1 < g.ny) tv += std::abs(f.c[id] - f.c[g.id(i, j + 1)]);
            }
        }
        os << f.t << ',' << f.mass << ',' << f.cmin << ',' << f.cmax << ','
           << tv << '\n';
    }
}

void writeVtk(const std::string& path, const Grid& g,
              const std::vector<double>& c,
              const std::string& scalarName) {
    std::ofstream os(path);
    if (!os) throw PdeError("无法写入文件: " + path);
    os << std::setprecision(12);
    os << "# vtk DataFile Version 3.0\n";
    os << "pde-solver 2D concentration\n";
    os << "ASCII\n";
    os << "DATASET STRUCTURED_GRID\n";
    os << "DIMENSIONS " << (g.nx + 1) << ' ' << (g.ny + 1) << " 1\n";
    os << "POINTS " << (g.nx + 1) * (g.ny + 1) << " double\n";
    // VTK 结构化网格: x 下标变化最快
    for (int j = 0; j <= g.ny; ++j) {
        for (int i = 0; i <= g.nx; ++i) {
            os << g.x0 + i * g.dx << ' ' << g.y0 + j * g.dy << " 0.0\n";
        }
    }
    os << "CELLS " << g.nx * g.ny << ' ' << g.nx * g.ny * 5 << '\n';
    for (int j = 0; j < g.ny; ++j) {
        for (int i = 0; i < g.nx; ++i) {
            int p00 = j * (g.nx + 1) + i;
            int p10 = p00 + 1;
            int p01 = (j + 1) * (g.nx + 1) + i;
            int p11 = p01 + 1;
            os << "4 " << p00 << ' ' << p10 << ' ' << p11 << ' ' << p01 << '\n';
        }
    }
    os << "CELL_DATA " << g.nx * g.ny << '\n';
    os << "SCALARS " << scalarName << " double 1\n";
    os << "LOOKUP_TABLE default\n";
    os << std::setprecision(15);
    for (int j = 0; j < g.ny; ++j)
        for (int i = 0; i < g.nx; ++i)
            os << c[g.id(i, j)] << '\n';
}

void writeConvergenceCsv(const std::string& path,
                        const std::vector<ConvergenceRow>& rows) {
    std::ofstream os(path);
    if (!os) throw PdeError("无法写入文件: " + path);
    os << "case,nx,ny,dx,dt,T,l1,l2,linf,rate_l1,rate_l2,rate_linf\n";
    os << std::setprecision(12);
    for (const ConvergenceRow& r : rows) {
        os << r.caseName << ',' << r.nx << ',' << r.ny << ',' << r.dx << ','
           << r.dt << ',' << r.T << ','
           << r.l1 << ',' << r.l2 << ',' << r.linf << ','
           << r.rateL1 << ',' << r.rateL2 << ',' << r.rateLinf << '\n';
    }
}

} // namespace pde

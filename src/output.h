// output.h - write pressure/flux/velocity CSV, summary JSON/TXT and VTK.
#pragma once

#include "engine.h"

#include <filesystem>
#include <fstream>
#include <iomanip>
#include <sstream>

namespace vf {

namespace fs = std::filesystem;

inline std::string num(double v, int prec = 17) {
  std::ostringstream o;
  o << std::setprecision(prec) << v;
  return o.str();
}

inline void writePressureCSV(const Solution& sol, const std::string& dir) {
  const Grid& g = sol.g;
  std::ofstream f(dir + "/pressure.csv");
  f << "cell_id,i,j,x_lab_m,y_lab_m,x_local_m,y_local_m,"
       "material_id,material,permeability_m2,viscosity_Pa_s,pressure_Pa\n";
  f << std::setprecision(17);
  for (int id = 0; id < g.n; ++id) {
    int i = id % g.nx, j = id / g.nx;
    int m = g.mat[id];
    f << id << ',' << i << ',' << j << ','
      << g.center[id].x << ',' << g.center[id].y << ','
      << g.local[id].x << ',' << g.local[id].y << ','
      << m << ',' << sol.c.mats[m].name << ','
      << sol.c.mats[m].k << ',' << sol.c.mu << ',' << sol.p[id] << '\n';
  }
}

inline void writeFluxCSV(const Solution& sol, const std::string& dir) {
  const Grid& g = sol.g;
  std::ofstream f(dir + "/flux.csv");
  f << "face_id,type,axis,side,c1,c2,cx_m,cy_m,nx,ny,edge_len_m,area_m2,"
       "transmissibility_m3_Pa_s,flux_m3_s,flux_density_m_s,mat1,mat2,material_interface\n";
  f << std::setprecision(17);
  for (int fid = 0; fid < (int)g.faces.size(); ++fid) {
    const Face& fc = g.faces[fid];
    f << fid << ',' << (fc.kind == 0 ? "interior" : "boundary") << ',' << fc.axis << ','
      << (fc.kind == 1 ? sideName(fc.side) : "-") << ','
      << fc.c1 << ',' << fc.c2 << ','
      << fc.center.x << ',' << fc.center.y << ','
      << fc.normal.x << ',' << fc.normal.y << ','
      << fc.edgeLen << ',' << fc.area << ',' << fc.T << ',' << fc.q << ','
      << (fc.area > 0 ? fc.q / fc.area : 0.0) << ','
      << fc.mat1 << ',' << fc.mat2 << ',' << (fc.materialInterface ? 1 : 0) << '\n';
  }
}

inline void writeVelocityCSV(const Solution& sol, const std::string& dir) {
  const Grid& g = sol.g;
  std::vector<double> uxSum(g.n, 0.0), uySum(g.n, 0.0);
  std::vector<int> uxCnt(g.n, 0), uyCnt(g.n, 0);
  for (const Face& f : g.faces) {
    double vn = f.area > 0 ? f.q / f.area : 0.0;  // along f.normal [m/s]
    double su = dot(f.normal, g.eu);              // ~ +/-1 for axis-0 faces
    double sv = dot(f.normal, g.ev);              // ~ +/-1 for axis-1 faces
    if (f.axis == 0) {
      double uloc = vn * su;
      uxSum[f.c1] += uloc; uxCnt[f.c1]++;
      if (f.c2 >= 0) { uxSum[f.c2] += uloc; uxCnt[f.c2]++; }
    } else {
      double vloc = vn * sv;
      uySum[f.c1] += vloc; uyCnt[f.c1]++;
      if (f.c2 >= 0) { uySum[f.c2] += vloc; uyCnt[f.c2]++; }
    }
  }
  std::ofstream f(dir + "/velocity.csv");
  f << "cell_id,i,j,u_local_x_m_s,u_local_y_m_s,u_lab_x_m_s,u_lab_y_m_s,speed_m_s\n";
  f << std::setprecision(17);
  for (int id = 0; id < g.n; ++id) {
    double ul = uxCnt[id] ? uxSum[id] / uxCnt[id] : 0.0;
    double vl = uyCnt[id] ? uySum[id] / uyCnt[id] : 0.0;
    Vec2 ulab = g.eu * ul + g.ev * vl;
    f << id << ',' << id % g.nx << ',' << id / g.nx << ','
      << ul << ',' << vl << ',' << ulab.x << ',' << ulab.y << ','
      << std::hypot(ulab.x, ulab.y) << '\n';
  }
}

inline void writeSummaryJSON(const Solution& sol, const std::string& dir) {
  const Case& c = sol.c;
  const Metrics& m = sol.m;
  std::ofstream f(dir + "/summary.json");
  f << "{\n";
  f << "  \"title\": " << std::quoted(c.title) << ",\n";
  f << "  \"case_path\": " << std::quoted(c.path) << ",\n";
  f << "  \"tool\": \"vaporflow\", \"version\": \"1.0.0\",\n";
  f << "  \"model\": \"steady_Darcy_cell_centered_FV_harmonic_interface_banded_cholesky\",\n";
  f << "  \"grid\": {\"nx\": " << c.nx << ", \"ny\": " << c.ny
    << ", \"ncells\": " << sol.g.n << ", \"dx_m\": " << num(sol.g.dx)
    << ", \"dy_m\": " << num(sol.g.dy) << ", \"angle_deg\": " << num(c.angleDeg)
    << ", \"origin_x_m\": " << num(c.originX) << ", \"origin_y_m\": " << num(c.originY)
    << ", \"thickness_m\": " << num(c.thickness) << "},\n";
  f << "  \"fluid\": {\"viscosity_Pa_s\": " << num(c.mu)
    << ", \"density_kg_m3\": " << num(c.rho) << "},\n";
  f << "  \"boundary_conditions\": [";
  for (int s = 0; s < 4; ++s) {
    if (s) f << ", ";
    const char* kind = c.bcKind[s] == BCKind::Wall ? "wall"
                      : c.bcKind[s] == BCKind::Pressure ? "pressure" : "flux";
    f << "{\"side\": \"" << sideName(s) << "\", \"kind\": \"" << kind
      << "\", \"value\": " << num(c.bcVal[s]) << "}";
  }
  f << "],\n";
  f << "  \"metrics\": {\n";
  f << "    \"Q_in_m3_s\": " << num(m.qIn) << ",\n";
  f << "    \"Q_out_m3_s\": " << num(m.qOut) << ",\n";
  f << "    \"mass_in_kg_s\": " << num(c.rho * m.qIn) << ",\n";
  f << "    \"mass_out_kg_s\": " << num(c.rho * m.qOut) << ",\n";
  f << "    \"boundary_sum_outward_m3_s\": " << num(m.boundarySum) << ",\n";
  f << "    \"imbalance_abs_m3_s\": " << num(m.imbAbs) << ",\n";
  f << "    \"imbalance_relative_to_Qin\": " << num(m.imbRel) << ",\n";
  f << "    \"max_cell_balance_m3_s\": " << num(m.maxCellBalance) << ",\n";
  f << "    \"max_cell_balance_relative\": " << num(m.maxCellBalanceRel) << ",\n";
  f << "    \"pressure_min_Pa\": " << num(m.pmin) << ",\n";
  f << "    \"pressure_max_Pa\": " << num(m.pmax) << ",\n";
  f << "    \"pressure_bc_low_Pa\": " << num(m.pLo) << ",\n";
  f << "    \"pressure_bc_high_Pa\": " << num(m.pHi) << ",\n";
  f << "    \"bound_violation_Pa\": " << num(m.boundViol) << ",\n";
  f << "    \"bound_violation_relative\": " << num(m.boundViolRel) << "\n";
  f << "  },\n";
  f << "  \"side_Q_outward_m3_s\": [";
  std::array<double, 4> sideQ{0, 0, 0, 0};
  for (const Face& fc : sol.g.faces)
    if (fc.kind == 1) sideQ[fc.side] += fc.q;
  for (int s = 0; s < 4; ++s) { if (s) f << ", "; f << num(sideQ[s]); }
  f << "],\n";
  f << "  \"material_interfaces\": [\n";
  for (size_t k = 0; k < m.interfaces.size(); ++k) {
    const auto& r = m.interfaces[k];
    f << "    {\"materials\": [\"" << r.nameA << "\", \"" << r.nameB
      << "\"], \"faces\": " << r.faceCount << ", \"length_m\": " << num(r.length)
      << ", \"Q_net_A_to_B_m3_s\": " << num(r.qNet)
      << ", \"Q_abs_sum_m3_s\": " << num(r.qAbs) << "}"
      << (k + 1 == m.interfaces.size() ? "\n" : ",\n");
  }
  f << "  ],\n";
  f << "  \"zones\": [\n";
  for (size_t k = 0; k < m.zones.size(); ++k) {
    const auto& z = m.zones[k];
    f << "    {\"material\": \"" << z.name << "\", \"material_id\": " << z.mat
      << ", \"permeability_m2\": " << num(z.k) << ", \"cells\": " << z.cells
      << ", \"area_m2\": " << num(z.area)
      << ", \"Q_side_xmin\": " << num(z.sideOut[0])
      << ", \"Q_side_xmax\": " << num(z.sideOut[1])
      << ", \"Q_side_ymin\": " << num(z.sideOut[2])
      << ", \"Q_side_ymax\": " << num(z.sideOut[3])
      << ", \"Q_boundary_out\": " << num(z.boundaryOut)
      << ", \"Q_interface_out\": " << num(z.interfaceOut)
      << ", \"closure\": " << num(z.closure) << "}"
      << (k + 1 == m.zones.size() ? "\n" : ",\n");
  }
  f << "  ]\n}\n";
}

inline void writeSummaryTXT(const Solution& sol, const std::string& dir) {
  const Case& c = sol.c;
  const Metrics& m = sol.m;
  std::ofstream f(dir + "/summary.txt");
  f << "vaporflow summary: " << c.title << "\n";
  f << "case: " << c.path << "\n";
  f << "grid: " << c.nx << " x " << c.ny << " cells, dx=" << num(sol.g.dx, 10)
    << " m dy=" << num(sol.g.dy, 10) << " m angle=" << num(c.angleDeg, 6) << " deg\n";
  f << "BCs: ";
  for (int s = 0; s < 4; ++s) {
    f << sideName(s) << '=';
    if (c.bcKind[s] == BCKind::Wall) f << "wall ";
    else if (c.bcKind[s] == BCKind::Pressure) f << "p(" << num(c.bcVal[s], 12) << ") ";
    else f << "flux(" << num(c.bcVal[s], 12) << ") ";
  }
  f << "\n\n";
  f << "Flow rates (volumetric, per full thickness t=" << num(c.thickness, 6)
    << " m):\n";
  f << "  Q_in  = " << num(m.qIn) << " m^3/s   (mass " << num(c.rho * m.qIn)
    << " kg/s)\n";
  f << "  Q_out = " << num(m.qOut) << " m^3/s   (mass " << num(c.rho * m.qOut)
    << " kg/s)\n";
  f << "  net imbalance |Qin-Qout|/Qin = " << num(m.imbRel) << "\n";
  f << "  max cell balance / Qin       = " << num(m.maxCellBalanceRel) << "\n";
  f << "\nPressure range: [" << num(m.pmin) << ", " << num(m.pmax) << "] Pa; "
       "Dirichlet range [" << num(m.pLo) << ", " << num(m.pHi)
    << "] Pa; bound violation rel = " << num(m.boundViolRel) << "\n\n";
  if (!m.interfaces.empty()) {
    f << "Material interfaces (net flux oriented from first to second material):\n";
    for (const auto& r : m.interfaces)
      f << "  " << r.nameA << " -> " << r.nameB << ": Q_net=" << num(r.qNet)
        << " m^3/s, |Q|sum=" << num(r.qAbs) << " over " << r.faceCount
        << " faces, length=" << num(r.length, 10) << " m\n";
    f << "\n";
  }
  f << "Zone budgets (outward positive; closure must be ~0):\n";
  for (const auto& z : m.zones)
    f << "  [" << z.name << "] k=" << num(z.k, 10) << " m^2 cells=" << z.cells
      << " Qbnd=" << num(z.boundaryOut) << " Qiface=" << num(z.interfaceOut)
      << " closure=" << num(z.closure) << "\n";
}

inline void writeVTK(const Solution& sol, const std::string& dir) {
  const Grid& g = sol.g;
  int npx = g.nx + 1, npy = g.ny + 1;
  auto node = [&](int i, int j) -> Vec2 {
    return g.origin + g.eu * (i * g.dx) + g.ev * (j * g.dy);
  };
  std::ofstream f(dir + "/result.vtk");
  f << "# vtk DataFile Version 3.0\nvaporflow pressure field\nASCII\n";
  f << "DATASET UNSTRUCTURED_GRID\n";
  f << "POINTS " << npx * npy << " float\n";
  for (int j = 0; j < npy; ++j)
    for (int i = 0; i < npx; ++i) {
      Vec2 p = node(i, j);
      f << std::setprecision(10) << p.x << ' ' << p.y << " 0\n";
    }
  int ncells = g.nx * g.ny;
  f << "CELLS " << ncells << ' ' << ncells * 5 << '\n';
  for (int j = 0; j < g.ny; ++j)
    for (int i = 0; i < g.nx; ++i) {
      int n00 = j * npx + i;
      int n10 = j * npx + (i + 1);
      int n11 = (j + 1) * npx + (i + 1);
      int n01 = (j + 1) * npx + i;
      f << "4 " << n00 << ' ' << n10 << ' ' << n11 << ' ' << n01 << '\n';
    }
  f << "CELL_TYPES " << ncells << '\n';
  for (int k = 0; k < ncells; ++k) f << "9\n";
  f << "CELL_DATA " << ncells << '\n';
  f << "SCALARS pressure_Pa float 1\nLOOKUP_TABLE default\n";
  f << std::setprecision(17);
  for (double p : sol.p) f << p << '\n';
  f << "SCALARS material_id int 1\nLOOKUP_TABLE default\n";
  for (int m : g.mat) f << m << '\n';
}

inline void writeOutputs(const Solution& sol) {
  const std::string& dir = sol.c.outDir;
  fs::create_directories(dir);
  writePressureCSV(sol, dir);
  writeFluxCSV(sol, dir);
  writeVelocityCSV(sol, dir);
  writeSummaryJSON(sol, dir);
  writeSummaryTXT(sol, dir);
  writeVTK(sol, dir);
}

}  // namespace vf

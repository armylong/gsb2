#pragma once
// Minimal dependency-free output helpers: 1D CSV profiles, 2D CSV grids and
// legacy VTK (STRUCTURED_POINTS, ASCII) snapshots for ParaView.
#include "common.hpp"

#include <fstream>
#include <iomanip>
#include <string>
#include <vector>

namespace swe {

inline bool writeCsv1D(const std::string& path,
                       const std::vector<double>& x,
                       const std::vector<double>& b,
                       const std::vector<double>& h,
                       const std::vector<double>& q,
                       double g = kGravity) {
  std::ofstream f(path);
  if (!f) return false;
  f << std::setprecision(12) << std::scientific;
  f << "# x,b,h,u,eta,stage_momentum_q\n";
  for (size_t i = 0; i < x.size(); ++i) {
    const double u = h[i] > kDryTol ? q[i] / h[i] : 0.0;
    f << x[i] << ',' << b[i] << ',' << h[i] << ',' << u << ','
      << h[i] + b[i] << ',' << q[i] << '\n';
  }
  (void)g;
  return true;
}

// Row-major CSV: i fastest (x), j rows (y). Columns x,y,b,h,u,v,eta.
inline bool writeCsv2D(const std::string& path,
                        const std::vector<double>& x,
                        const std::vector<double>& y,
                        const std::vector<double>& b,
                        const std::vector<double>& h,
                        const std::vector<double>& qx,
                        const std::vector<double>& qy,
                        int nx, int ny) {
  std::ofstream f(path);
  if (!f) return false;
  f << std::setprecision(10) << std::scientific;
  f << "# x,y,b,h,u,v,eta\n";
  for (int j = 0; j < ny; ++j) {
    for (int i = 0; i < nx; ++i) {
      const int c = j * nx + i;
      const double u = h[c] > kDryTol ? qx[c] / h[c] : 0.0;
      const double v = h[c] > kDryTol ? qy[c] / h[c] : 0.0;
      f << x[i] << ',' << y[j] << ',' << b[c] << ',' << h[c] << ','
        << u << ',' << v << ',' << h[c] + b[c] << '\n';
    }
  }
  return true;
}

// Legacy VTK structured points. Cell-centred data is written as POINT_DATA on
// a grid with (nx) x (ny) points spanning the cell centres (uniform dx/dy),
// which ParaView reads without complaining about extent offsets.
inline bool writeVtk2D(const std::string& path, double x0, double y0,
                       double dx, double dy, int nx, int ny,
                       const std::vector<double>& b,
                       const std::vector<double>& h,
                       const std::vector<double>& qx,
                       const std::vector<double>& qy) {
  std::ofstream f(path);
  if (!f) return false;
  f << "# vtk DataFile Version 3.0\nSWE 2D snapshot\nASCII\n"
    << "DATASET STRUCTURED_POINTS\n"
    << "DIMENSIONS " << nx << ' ' << ny << " 1\n"
    << "ORIGIN " << x0 + 0.5 * dx << ' ' << y0 + 0.5 * dy << " 0\n"
    << "SPACING " << dx << ' ' << dy << " 1\n"
    << "POINT_DATA " << nx * ny << "\n";
  f << std::setprecision(8) << std::scientific;
  auto writeScalar = [&](const std::string& name,
                         const std::vector<double>& a) {
    f << "SCALARS " << name << " double 1\nLOOKUP_TABLE default\n";
    // VTK expects x fastest, then y: our storage is j*nx+i already.
    for (double v : a) f << v << '\n';
  };
  writeScalar("h", h);
  writeScalar("bed", b);
  std::vector<double> eta(nx * ny), u(nx * ny), v(nx * ny);
  for (int c = 0; c < nx * ny; ++c) {
    eta[c] = h[c] + b[c];
    u[c] = h[c] > kDryTol ? qx[c] / h[c] : 0.0;
    v[c] = h[c] > kDryTol ? qy[c] / h[c] : 0.0;
  }
  writeScalar("eta", eta);
  writeScalar("u", u);
  writeScalar("v", v);
  f << "VECTORS velocity double\n";
  for (int c = 0; c < nx * ny; ++c)
    f << u[c] << ' ' << v[c] << " 0\n";
  return true;
}

} // namespace swe

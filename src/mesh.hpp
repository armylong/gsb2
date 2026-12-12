#pragma once

#include "config.hpp"
#include <vector>
#include <array>
#include <complex>
#include <string>

namespace mem {

struct Mesh {
  // Global structured grid lines (sorted, de-duplicated).
  std::vector<double> xs;
  std::vector<double> ys;

  int nX = 0;  // number of x lines
  int nY = 0;  // number of y lines

  // Cell (i,j) spans xs[i..i+1], ys[j..j+1]; index = j*(nX-1) + i.
  std::vector<unsigned char> cellActive;
  std::vector<int> cellPatch;  // patch index per active cell, -1 otherwise

  // Grid node (i,j) flat index = j*nX + i.
  std::vector<int> nodeSerial;  // >=0: used node serial; -1: unused
  std::vector<int> nodeDof;     // equation id or -1 (clamped / unused)

  std::vector<double> dofX;  // coordinates of each free DOF
  std::vector<double> dofY;

  int nDof = 0;
  int nActiveCells = 0;
  int nUsedNodes = 0;
  int nClampedNodes = 0;
  double hMin = 0.0, hMax = 0.0;

  int cellId(int i, int j) const { return j * (nX - 1) + i; }
  int nodeId(int i, int j) const { return j * nX + i; }

  bool activeCell(int i, int j) const {
    return i >= 0 && j >= 0 && i < nX - 1 && j < nY - 1 &&
           cellActive[cellId(i, j)] != 0;
  }

  // Locate the active cell containing (x,y). Works for points exactly on
  // grid lines / patch edges by trying neighbouring cells. Returns false if
  // the point is outside the membrane.
  bool locate(double x, double y, int& ci, int& cj,
              double tol = 1e-8) const;

  // Bilinear Q4 shape values and physical derivatives for cell (ci,cj) at
  // point (x,y). Corner order: (i,j),(i+1,j),(i+1,j+1),(i,j+1).
  void q4At(int ci, int cj, double x, double y,
            double N[4], double dNdx[4], double dNdy[4]) const;

  // Interpolate a nodal solution vector (size nDof) at an arbitrary point.
  std::complex<double> interpolate(const std::complex<double>* u,
                                   double x, double y) const;
};

Mesh buildMesh(const Config& cfg);

// Exact integral of the four bilinear shape functions over an axis-aligned
// sub-rectangle (usually the intersection of a load rectangle with a cell).
// Returns true and fills intN[4] = integral_cellOverlap N_k dA.
bool integrateQ4Overlap(const Mesh& m, int ci, int cj, const Rect& R,
                        double intN[4]);

}  // namespace mem

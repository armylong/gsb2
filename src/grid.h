#pragma once

#include "config.h"

#include <cmath>
#include <cstddef>
#include <string>
#include <vector>

// Discrete description of the sample.  Material properties vary only with
// depth; the optical apertures vary only with x.  Both are precomputed once
// so the time loop allocates nothing per step.
//
// The depth coordinate z runs from the top illuminated surface (z=0) to the
// bottom (z=H).
struct Grid {
    int nx = 0;
    int nz = 0;
    double Lx = 0.0;
    double H = 0.0;
    double dx = 0.0;
    double dz = 0.0;

    std::vector<double> xc;   // cell centres, nx
    std::vector<double> zc;   // cell centres, nz

    std::vector<double> D;      // depth diffusion coefficient per row, nz
    std::vector<double> Dx;     // in-plane diffusion coefficient per row, nz
    std::vector<double> kappa;  // reaction rate per row, nz
    std::vector<double> kdark;  // dark reaction rate per row, nz
    std::vector<double> u0;     // initial mobile amount per row, nz
    std::vector<double> v0;     // initial immobile amount per row, nz
    std::vector<double> x0;     // left edge of the initial charge per row, nz
    std::vector<double> x1;     // right edge of the initial charge per row, nz
    std::vector<double> cmodeAmp; // in-plane cosine amplitude per row, nz
    std::vector<int> cmodeN;      // cosine mode number per row, nz
    std::vector<double> attTop; // exact cell-average exp(-optical depth from top), nz
    std::vector<double> attBot; // exact cell-average from the bottom, nz

    std::vector<double> axTop;  // aperture overlap fraction per column, nx
    std::vector<double> axBot;  // aperture overlap fraction per column, nx

    std::vector<double> Dface;  // harmonic mean of D between rows, nz-1
    std::vector<double> Dxface; // in-plane D per row (alias of Dx), nz
    double opticalDepth = 0.0;  // integral of alpha over the full thickness

    bool symmetricX = false;    // apertures and initial charge mirror-symmetric

    std::size_t cells() const { return (std::size_t)nx * (std::size_t)nz; }
    std::size_t index(int i, int j) const { return (std::size_t)j * nx + i; }

    void build(const Config &cfg);
};

// Overlap fraction of [x0,x1] with the aperture [a,b], in units of the cell
// width.  Clamped to [0,1].
double aperture_fraction(double x0, double x1, double a, double b);

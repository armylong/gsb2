#pragma once
// io.hpp — output writers: CSV tables, field CSV, legacy VTK (ParaView) and a
// tiny self-contained PNG encoder (no zlib / image library required).
#include "grid.hpp"

namespace rd {

// Write a numeric time-series / results table. `header` has one label per
// column; rows may have fewer entries (missing rendered as empty).
void writeCsvTable(const std::string& path, const std::vector<std::string>& header,
                   const std::vector<std::vector<double>>& rows,
                   int precision = 8);

// Write a full multi-species field as CSV: i,j,x,y,<species...>.
void writeFieldCsv(const std::string& path, const Grid& g, const Vec& u, int ns,
                    const std::vector<std::string>& speciesNames);

// Write one or more scalar fields as a legacy ASCII VTK STRUCTURED_POINTS file.
// Each pair is (field name, interleaved-or-not scalar vector of size nNodes).
void writeVtk(const std::string& path, const Grid& g,
              const std::vector<std::pair<std::string, const Vec*>>& fields);

// Write a color PNG of one scalar field using a built-in perceptual-ish map.
// Values are clamped/mapped with vlo/vhi (if vhi<=vlo the field min/max is
// used). The image is nx x ny with x horizontal, y vertical (flipped so y=0
// is at the bottom, matching the physical domain).
void writePngScalar(const std::string& path, const Grid& g, const Vec& f,
                    double vlo = 0.0, double vhi = 0.0);

// Write an RGB PNG from three scalar fields already normalized to [0,1] by the
// caller (each size nNodes).
void writePngRgb(const std::string& path, const Grid& g, const Vec& r,
                 const Vec& grn, const Vec& blu);

// Simple 2D colormap lookup, t in [0,1] -> RGB 0..255 (black -> blue ->
// cyan -> green -> yellow -> red -> white).
void colormap(double t, unsigned char& r, unsigned char& g, unsigned char& b);

} // namespace rd

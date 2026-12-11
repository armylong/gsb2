#pragma once

// Periodic angular coordinate utilities for the rotary-table thermal tool.
//
// All public angle values in configuration / reports are in DEGREES in the
// half-open interval [0, 360).  Internally the solver works in radians.
// The angular coordinate is a circle: a seam that crosses the chosen angle
// origin is ONE seam, never two fragments.

#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

namespace thermal {

constexpr double PI = 3.14159265358979323846;
constexpr double DEG2RAD = PI / 180.0;
constexpr double RAD2DEG = 180.0 / PI;
constexpr double TWO_PI = 2.0 * PI;

/// Wrap an angle in degrees into [0, 360).
inline double norm360(double d) {
    d = std::fmod(d, 360.0);
    if (d < 0.0) d += 360.0;
    if (d >= 360.0) d -= 360.0;  // guard against rounding at exact multiples
    return d;
}

/// Wrap an angle in radians into [0, 2*pi).
inline double norm2pi(double r) {
    r = std::fmod(r, TWO_PI);
    if (r < 0.0) r += TWO_PI;
    if (r >= TWO_PI) r -= TWO_PI;
    return r;
}

/// Convert degrees to radians.
inline double deg2rad(double d) { return d * DEG2RAD; }

/// Convert radians to degrees.
inline double rad2deg(double r) { return r * RAD2DEG; }

/// Signed shortest angular difference `a - b` in degrees, result in (-180, 180].
inline double shortestDeltaDeg(double a, double b) {
    double d = norm360(a - b);
    if (d > 180.0) d -= 360.0;
    return d;
}

/// Circular distance between two angles in degrees, in [0, 180].
inline double circularDistanceDeg(double a, double b) {
    return std::fabs(shortestDeltaDeg(a, b));
}

/// Is `a` inside the periodic interval centered at `center` with half-width
/// `half_width` (both degrees)?  The interval may cross 0/360; it is always
/// treated as one connected arc on the circle.  Boundaries are inclusive.
inline bool inPeriodicArc(double a, double center, double half_width) {
    if (half_width >= 180.0) return true;  // arc covers the whole circle
    const double d = norm360(a - center);  // [0,360), clockwise offset
    return d <= half_width || d >= 360.0 - half_width;
}

/// Length (degrees) of the intersection of two periodic arcs given by
/// (center, half-width).  Used by the source-overlap accounting.
inline double arcIntersectionLengthDeg(double c1, double hw1,
                                       double c2, double hw2) {
    // Sample-free exact-ish computation via interval intersection on the
    // unwrapped line: place arc 1 as [c1-hw1, c1+hw1] and test arc 2 copies
    // shifted by +/-360.  The overlap of two arcs on a circle is at most the
    // sum of the overlaps with those three copies.
    double total = 0.0;
    const double l1 = c1 - hw1, r1 = c1 + hw1;
    for (int k = -1; k <= 1; ++k) {
        const double l2 = c2 - hw2 + k * 360.0;
        const double r2 = c2 + hw2 + k * 360.0;
        const double lo = std::max(l1, l2);
        const double hi = std::min(r1, r2);
        if (hi > lo) total += hi - lo;
    }
    return std::min(total, 2.0 * std::min(hw1, hw2));
}

/// Map a table-fixed angle expressed in numbering frame `origin` back to the
/// canonical numbering: numbered angle `psi = norm(phi - origin_deg)`, so the
/// inverse is `phi = norm(psi + origin_deg)`.
inline double renumberBack(double numbered_deg, double origin_deg) {
    return norm360(numbered_deg + origin_deg);
}

/// Parabolic sub-sample peak location on a uniform circular sample grid.
/// `y` has `n` samples spaced `step_deg`; `imax` is the index of the maximum.
/// Returns the peak angle corresponding to sample index coordinates, i.e.
/// `(imax + delta) * step_deg` in the grid's native angle convention (caller
/// adds the grid start).  `delta` is clamped to [-1, 1].
inline double parabolicPeakOffsetSamples(const double* y, int n, int imax) {
    if (n < 3) return 0.0;
    const int im = (imax - 1 + n) % n;
    const int ip = (imax + 1) % n;
    const double ym = y[im], y0 = y[imax], yp = y[ip];
    const double denom = ym - 2.0 * y0 + yp;
    if (std::fabs(denom) < 1e-30) return 0.0;
    double delta = 0.5 * (ym - yp) / denom;
    delta = std::max(-1.0, std::min(1.0, delta));
    return delta;
}

/// Circular mean of angles (degrees), robust when values wrap across 0.
inline double circularMeanDeg(const std::vector<double>& angles_deg) {
    if (angles_deg.empty()) return 0.0;
    double sx = 0.0, sy = 0.0;
    for (double a : angles_deg) {
        const double r = deg2rad(norm360(a));
        sx += std::cos(r);
        sy += std::sin(r);
    }
    return norm360(rad2deg(std::atan2(sy, sx)));
}

/// Compare two angles with wrap awareness; returns absolute circular error.
inline double angleErrorDeg(double predicted, double reference) {
    return circularDistanceDeg(predicted, reference);
}

}  // namespace thermal

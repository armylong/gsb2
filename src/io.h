#pragma once

#include "config.h"
#include "solver.h"

#include <cstdio>
#include <string>
#include <vector>

struct Observation {
    double time = 0.0;
    double mass = 0.0;
    double massU = 0.0;
    double massV = 0.0;
    double drift = 0.0;          // mass - initial mass
    double minU = 0.0;
    double minV = 0.0;
    double asym = 0.0;           // max mirror asymmetry
    double cureArea = 0.0;
    double cureFraction = 0.0;
    double cureXmin = 0.0, cureXmax = 0.0, cureZmin = 0.0, cureZmax = 0.0;
    bool cureAny = false;
    long cureCells = 0;
    std::vector<double> probeX, probeZ, probeU, probeV, probePhi;
    bool frontValid = false;
    double frontLeft = 0.0, frontRight = 0.0;
};

// Format a number with full enough precision for cross-checking.
std::string fmt(double v);

// Write a single snapshot of the field (u, v, phi) as plain text.  Rows are
// written bottom to top so the file can be read the same way as the config.
// Returns false if the file cannot be created.
bool writeField(const std::string &path, const Simulation &sim);

// Write observations collected over the run.
void printObservations(const std::vector<Observation> &obs, std::FILE *out);

// Collect one observation from the current state.
Observation observe(const Simulation &sim);

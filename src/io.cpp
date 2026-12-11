#include "io.h"

#include <cmath>
#include <cstdio>
#include <cstring>

std::string fmt(double v) {
    char buf[64];
    if (std::isfinite(v)) {
        std::snprintf(buf, sizeof buf, "%.17g", v);
    } else if (std::isnan(v)) {
        std::snprintf(buf, sizeof buf, "nan");
    } else {
        std::snprintf(buf, sizeof buf, "%sinf", v < 0 ? "-" : "");
    }
    return std::string(buf);
}

Observation observe(const Simulation &sim) {
    Observation o;
    o.time = sim.time();
    MassAccount m = sim.massAccount();
    o.mass = m.mass;
    o.massU = m.massU;
    o.massV = m.massV;
    o.drift = m.mass - sim.initialMass();
    o.minU = m.minU;
    o.minV = m.minV;
    o.asym = m.maxAsymX;
    CureInfo c = sim.cureInfo();
    o.cureArea = c.area;
    o.cureFraction = c.fraction;
    o.cureXmin = c.xmin; o.cureXmax = c.xmax;
    o.cureZmin = c.zmin; o.cureZmax = c.zmax;
    o.cureAny = c.any;
    o.cureCells = c.cells;

    const Config &cfg = sim.config();
    for (const auto &p : cfg.probes) {
        double phi = sim.cellPhiAt(p.x, p.z);
        double u = 0.0, v = 0.0;
        // Nearest cell for u,v in addition to the interpolated phi.
        int i = std::min(sim.grid().nx - 1, std::max(0, (int)(p.x / sim.grid().dx)));
        int j = std::min(sim.grid().nz - 1, std::max(0, (int)(p.z / sim.grid().dz)));
        u = sim.cellU(i, j);
        v = sim.cellV(i, j);
        o.probeX.push_back(p.x);
        o.probeZ.push_back(p.z);
        o.probeU.push_back(u);
        o.probeV.push_back(v);
        o.probePhi.push_back(phi);
    }
    if (cfg.frontRow >= 0) {
        CureSegment s = sim.cureRow(cfg.frontRow);
        o.frontValid = true;
        o.frontLeft = s.left;
        o.frontRight = s.right;
    }
    return o;
}

bool writeField(const std::string &path, const Simulation &sim) {
    std::FILE *f = std::fopen(path.c_str(), "wb");
    if (!f) return false;
    const Grid &g = sim.grid();
    std::fprintf(f, "# t %s\n", fmt(sim.time()).c_str());
    std::fprintf(f, "# nx %d nz %d Lx %s H %s\n", g.nx, g.nz, fmt(g.Lx).c_str(), fmt(g.H).c_str());
    std::fprintf(f, "# x z u v phi\n");
    std::vector<char> line;
    line.reserve(512);
    char buf[256];
    for (int j = 0; j < g.nz; ++j) {
        for (int i = 0; i < g.nx; ++i) {
            int n = std::snprintf(buf, sizeof buf, "%s %s %s %s %s\n",
                                  fmt((i + 0.5) * g.dx).c_str(),
                                  fmt((j + 0.5) * g.dz).c_str(),
                                  fmt(sim.cellU(i, j)).c_str(),
                                  fmt(sim.cellV(i, j)).c_str(),
                                  fmt(sim.cellPhi(i, j)).c_str());
            std::fwrite(buf, 1, (size_t)n, f);
        }
    }
    std::fclose(f);
    return true;
}

void printObservations(const std::vector<Observation> &obs, std::FILE *out) {
    std::fprintf(out,
                 "time mass massU massV drift minU minV asym cureArea cureFrac "
                 "cureXmin cureXmax cureZmin cureZmax frontLeft frontRight\n");
    for (const auto &o : obs) {
        std::fprintf(out, "%s %s %s %s %s %s %s %s %s %s %s %s %s %s %s %s\n",
                     fmt(o.time).c_str(), fmt(o.mass).c_str(), fmt(o.massU).c_str(),
                     fmt(o.massV).c_str(), fmt(o.drift).c_str(), fmt(o.minU).c_str(),
                     fmt(o.minV).c_str(), fmt(o.asym).c_str(), fmt(o.cureArea).c_str(),
                     fmt(o.cureFraction).c_str(),
                     o.cureAny ? fmt(o.cureXmin).c_str() : "nan",
                     o.cureAny ? fmt(o.cureXmax).c_str() : "nan",
                     o.cureAny ? fmt(o.cureZmin).c_str() : "nan",
                     o.cureAny ? fmt(o.cureZmax).c_str() : "nan",
                     o.frontValid ? fmt(o.frontLeft).c_str() : "nan",
                     o.frontValid ? fmt(o.frontRight).c_str() : "nan");
    }
}

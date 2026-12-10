// Command-line driver for the 2D spectral-element elastic wave solver.
//
// Example:
//   ./ew_sim --nx 64 --nz 32 --degree 4 --tend 2.0 \
//            --model gradient --sx 1.0 --sz 0.5 --f0 6 --out trace.dat
//
// The program builds a rectilinear spectral-element mesh, attaches an absorbing
// layer, injects a controlled source, and writes the velocity trace at each
// requested receiver to a text file (one column per time/amplitude pair).
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <string>
#include <vector>

#include "ew/common.h"
#include "ew/solver.h"

using namespace ew;

static void usage() {
  std::printf(
      "usage: ew_sim [options]\n"
      "  --nx N --nz N          elements across the domain (default 40 20)\n"
      "  --degree D             GLL polynomial degree (default 4)\n"
      "  --x0/--x1/--z0/--z1    physical extent (default 2 0 1 0 -> x:[0,2] z:[0,1])\n"
      "  --tend T               final time (default 2.0)\n"
      "  --cfl C                CFL safety factor for auto dt (default 0.85)\n"
      "  --dt DT                fixed time step (default automatic)\n"
      "  --model M               'uniform' | 'gradient' | 'layercake' (default gradient)\n"
      "  --absorb on|off        absorbing layer (default on)\n"
      "  --absorb-width W       layer thickness (default 0.12 of the shorter side)\n"
      "  --sx/--sz              source location (default centre)\n"
      "  --f0 F                 dominant source frequency (default 6)\n"
      "  --wavelet W            'ricker' | 'gauss' | 'sweep' (default ricker)\n"
      "  --dirx/--dirz          force direction (default 1 0)\n"
      "  --rx/--rz              receiver location (repeatable; default centre)\n"
      "  --out FILE             output trace file (default trace.dat)\n"
      "  --nt-out N             samples to write per trace (decimated)\n");
}

int main(int argc, char** argv) {
  double x0 = 0.0, x1 = 2.0, z0 = 0.0, z1 = 1.0;
  int nx = 40, nz = 20, degree = 4;
  double tEnd = 2.0, cfl = 0.85, dt = 0.0;
  std::string model = "gradient", wavelet = "ricker";
  bool absorb = true;
  double absorbWidth = -1.0;
  double sx = std::nan(""), sz = std::nan("");
  double f0 = 6.0;
  double dirx = 1.0, dirz = 0.0;
  std::vector<double> rxValues, rzValues;  // paired receiver coordinates
  std::string outFile = "trace.dat";

  for (int i = 1; i < argc; ++i) {
    std::string a = argv[i];
    auto next = [&]() -> std::string {
      if (i + 1 >= argc) {
        std::fprintf(stderr, "missing value after %s\n", a.c_str());
        std::exit(2);
      }
      return argv[++i];
    };
    if (a == "--help" || a == "-h") { usage(); return 0; }
    else if (a == "--nx") nx = std::atoi(next().c_str());
    else if (a == "--nz") nz = std::atoi(next().c_str());
    else if (a == "--degree") degree = std::atoi(next().c_str());
    else if (a == "--x0") x0 = std::atof(next().c_str());
    else if (a == "--x1") x1 = std::atof(next().c_str());
    else if (a == "--z0") z0 = std::atof(next().c_str());
    else if (a == "--z1") z1 = std::atof(next().c_str());
    else if (a == "--tend") tEnd = std::atof(next().c_str());
    else if (a == "--cfl") cfl = std::atof(next().c_str());
    else if (a == "--dt") dt = std::atof(next().c_str());
    else if (a == "--model") model = next();
    else if (a == "--wavelet") wavelet = next();
    else if (a == "--absorb") absorb = next() == "on";
    else if (a == "--absorb-width") absorbWidth = std::atof(next().c_str());
    else if (a == "--sx") sx = std::atof(next().c_str());
    else if (a == "--sz") sz = std::atof(next().c_str());
    else if (a == "--f0") f0 = std::atof(next().c_str());
    else if (a == "--dirx") dirx = std::atof(next().c_str());
    else if (a == "--dirz") dirz = std::atof(next().c_str());
    else if (a == "--rx") rxValues.push_back(std::atof(next().c_str()));
    else if (a == "--rz") rzValues.push_back(std::atof(next().c_str()));
    else if (a == "--out") outFile = next();
    else { std::fprintf(stderr, "unknown option %s\n", a.c_str()); usage(); return 2; }
  }

  try {
    // --- model ---
    MaterialFn material;
    double cx = 0.5 * (x0 + x1), cz = 0.5 * (z0 + z1);
    if (model == "uniform") {
      material = homogeneousModel(1.0, 2.0, 1.0);
    } else if (model == "layercake") {
      material = layercakeModel();
    } else {  // gradient: speeds increase with depth
      double depth = (z1 - z0);
      material = gradientModel(1.0, 1.6, 2.0, 2.8, 1.0, 1.4, depth);
    }

    SimConfig cfg;
    cfg.mesh.x0 = x0; cfg.mesh.x1 = x1; cfg.mesh.z0 = z0; cfg.mesh.z1 = z1;
    cfg.mesh.nx = nx; cfg.mesh.nz = nz; cfg.mesh.degree = degree;
    cfg.mesh.material = material;
    cfg.cfl = cfl;
    cfg.dt = dt;
    cfg.tEnd = tEnd;
    if (absorb) {
      cfg.absorb.enabled = true;
      double w = (absorbWidth > 0) ? absorbWidth
                                   : 0.12 * std::min(x1 - x0, z1 - z0);
      cfg.absorb.width_x = w;
      cfg.absorb.width_z = w;
      cfg.absorb.depth = 8.0;
      cfg.absorb.power = 2;
    }

    Simulation sim(cfg);
    std::printf("mesh: %d x %d elements, degree %d, %d nodes\n", nx, nz, degree,
                sim.mesh().numNodes());
    std::printf("dt = %.6g, %d steps, vp_max = %.3f\n", sim.dt(),
                static_cast<int>(tEnd / sim.dt() + 0.5), sim.mesh().vpMax());

    // --- source ---
    Source s;
    s.x = std::isnan(sx) ? cx : sx;
    s.z = std::isnan(sz) ? cz : sz;
    s.dirx = dirx;
    s.dirz = dirz;
    s.amplitude = 1.0;
    s.radius = 0.02 * std::min(x1 - x0, z1 - z0);
    if (wavelet == "gauss") s.wavelet = gaussianDerivative(f0, 3.0 / f0);
    else if (wavelet == "sweep") s.wavelet = linearSweep(f0, 2.0 * f0, 1.0 / f0, 3.0 / f0);
    else s.wavelet = ricker(f0, 1.5 / f0);
    sim.addSource(s);

    // --- receivers ---
    if (rxValues.size() != rzValues.size())
      throw Error("--rx and --rz must be given the same number of times");
    if (rxValues.empty()) {
      rxValues.push_back(cx);
      rzValues.push_back(cz);
    }
    for (size_t k = 0; k < rxValues.size(); ++k) {
      Receiver rec;
      rec.x = rxValues[k];
      rec.z = rzValues[k];
      rec.component = 1;      // vertical velocity is the usual seismic channel
      rec.velocity = true;
      sim.addReceiver(rec);
    }

    std::vector<Trace> traces = sim.run();

    FILE* f = std::fopen(outFile.c_str(), "w");
    if (!f) throw Error("cannot open output file " + outFile);
    std::fprintf(f, "# 2D elastic spectral-element simulation\n");
    std::fprintf(f, "# model=%s wavelet=%s f0=%.3f dt=%.6e\n", model.c_str(), wavelet.c_str(),
                 f0, sim.dt());
    for (size_t r = 0; r < traces.size(); ++r) {
      std::fprintf(f, "# receiver %zu at (%.4f, %.4f) comp=%s\n", r, traces[r].x, traces[r].z,
                   traces[r].component == 0 ? "vx" : "vz");
    }
    size_t nt = traces.empty() ? 0 : traces[0].t.size();
    std::fprintf(f, "# %zu samples, columns: t", nt);
    for (size_t r = 0; r < traces.size(); ++r) std::fprintf(f, " r%zu", r);
    std::fprintf(f, "\n");
    for (size_t i = 0; i < nt; ++i) {
      std::fprintf(f, "%.6e", traces[0].t[i]);
      for (size_t r = 0; r < traces.size(); ++r) std::fprintf(f, " %.6e", traces[r].y[i]);
      std::fprintf(f, "\n");
    }
    std::fclose(f);
    std::printf("wrote %zu samples x %zu receiver(s) to %s\n", nt, traces.size(), outFile.c_str());
  } catch (const Error& e) {
    std::fprintf(stderr, "error: %s\n", e.what());
    return 1;
  }
  return 0;
}

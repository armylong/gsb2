#include "checks.h"
#include "config.h"
#include "io.h"
#include "solver.h"

#include <cstdio>
#include <cstring>
#include <exception>
#include <cstdlib>
#include <string>
#include <vector>

#if defined(__APPLE__)
#include <sys/resource.h>
#else
#include <sys/resource.h>
#endif

namespace {

// Peak resident set size of this process, in bytes.  On macOS ru_maxrss is
// already bytes; on Linux it is kilobytes.
double peakRssBytes() {
    struct rusage ru;
    if (getrusage(RUSAGE_SELF, &ru) != 0) return -1.0;
#if defined(__APPLE__)
    return (double)ru.ru_maxrss;
#else
    return (double)ru.ru_maxrss * 1024.0;
#endif
}

void writeProfiles(const std::string &dir, const Simulation &sim, double t) {
    const Grid &g = sim.grid();
    for (const auto &fr : sim.config().profiles) {
        char name[512];
        if (fr.alongRow)
            std::snprintf(name, sizeof name, "%s/profile_row_%d_t_%09.4f.txt", dir.c_str(), fr.index, t);
        else
            std::snprintf(name, sizeof name, "%s/profile_col_%d_t_%09.4f.txt", dir.c_str(), fr.index, t);
        std::FILE *f = std::fopen(name, "wb");
        if (!f) continue;
        std::fprintf(f, "# t %s  %s %d\n", fmt(sim.time()).c_str(),
                     fr.alongRow ? "row" : "col", fr.index);
        std::fprintf(f, "# x z u v phi\n");
        if (fr.alongRow) {
            int j = fr.index;
            for (int i = 0; i < g.nx; ++i)
                std::fprintf(f, "%s %s %s %s %s\n", fmt(g.xc[i]).c_str(), fmt(g.zc[j]).c_str(),
                             fmt(sim.cellU(i, j)).c_str(), fmt(sim.cellV(i, j)).c_str(),
                             fmt(sim.cellPhi(i, j)).c_str());
        } else {
            int i = fr.index;
            for (int j = 0; j < g.nz; ++j)
                std::fprintf(f, "%s %s %s %s %s\n", fmt(g.xc[i]).c_str(), fmt(g.zc[j]).c_str(),
                             fmt(sim.cellU(i, j)).c_str(), fmt(sim.cellV(i, j)).c_str(),
                             fmt(sim.cellPhi(i, j)).c_str());
        }
        std::fclose(f);
    }
}

void usage() {
    std::fprintf(stderr,
                 "usage:\n"
                 "  photoexpose run <config> [--out DIR] [--quiet]\n"
                 "  photoexpose check [diffusion|uniform|stripe|darkstage|inplane|gridconv|mass|symmetry|antisymmetry|all]\n"
                 "  photoexpose bytes <config>\n");
}

// Resolve a snapshot file name from the output directory and the time.
std::string snapshotName(const std::string &dir, double t) {
    char buf[512];
    std::snprintf(buf, sizeof buf, "%s/snapshot_%09.4f.txt", dir.c_str(), t);
    return std::string(buf);
}

int cmdRun(const std::string &cfgPath, const std::string &outOverride, bool quiet) {
    Config cfg = Config::load(cfgPath);
    if (!outOverride.empty()) cfg.outdir = outOverride;
    // Create the output directory if needed; ignore an existing one.
    {
        char cmd[1024];
        std::snprintf(cmd, sizeof cmd, "mkdir -p '%s'", cfg.outdir.c_str());
        if (std::system(cmd) != 0)
            std::fprintf(stderr, "warning: cannot create %s\n", cfg.outdir.c_str());
    }

    Simulation sim(cfg);

    if (!quiet) {
        std::fprintf(stdout,
                     "grid nx=%d nz=%d cells=%zu dx=%s dz=%s\n"
                     "initial_mass %s working_bytes %s\n",
                     sim.grid().nx, sim.grid().nz, sim.grid().cells(),
                     fmt(sim.grid().dx).c_str(), fmt(sim.grid().dz).c_str(),
                     fmt(sim.initialMass()).c_str(), fmt(sim.workingBytes()).c_str());
    }

    std::vector<Observation> obs;
    // Every explicit snapshot time is written once, even if several stages
    // share the same instant; profiles are written alongside the field.
    std::vector<char> written(cfg.snapshotTimes.size(), 0);

    // Cumulative end time of each stage, so the callback can report which
    // stage just finished and how many steps it used.
    std::vector<double> stageEnd;
    {
        double acc = 0.0;
        for (const auto &st : cfg.stages) { acc += st.duration; stageEnd.push_back(acc); }
    }
    std::size_t nextStageToReport = 0;

    auto onSnapshot = [&](Simulation &s) {
        Observation o = observe(s);
        obs.push_back(o);
        while (nextStageToReport < stageEnd.size() &&
               s.time() >= stageEnd[nextStageToReport] - 1e-9) {
            if (!quiet)
                std::printf("stage %zu/%zu end t=%s steps_stage=%g dt_stage=%s\n",
                            nextStageToReport + 1, stageEnd.size(), fmt(s.time()).c_str(),
                            s.lastStageSteps(), fmt(s.lastStageDt()).c_str());
            ++nextStageToReport;
        }
        if (!quiet) {
            std::printf("t=%s mass=%s drift=%s cure_frac=%s phi_minU=%s\n",
                        fmt(o.time).c_str(), fmt(o.mass).c_str(), fmt(o.drift).c_str(),
                        fmt(o.cureFraction).c_str(), fmt(o.minU).c_str());
        }
        for (std::size_t k = 0; k < cfg.snapshotTimes.size(); ++k) {
            if (written[k]) continue;
            if (std::fabs(cfg.snapshotTimes[k] - o.time) < 1e-9) {
                written[k] = 1;
                std::string path = snapshotName(cfg.outdir, cfg.snapshotTimes[k]);
                if (!writeField(path, s))
                    std::fprintf(stderr, "warning: cannot write %s\n", path.c_str());
                writeProfiles(cfg.outdir, s, o.time);
            }
        }
    };

    sim.runAll(onSnapshot);
    // If no snapshot time was requested, still emit the final profiles.
    if (cfg.snapshotTimes.empty()) writeProfiles(cfg.outdir, sim, sim.time());
    printObservations(obs, stdout);

    MassAccount m = sim.massAccount();
    double init = sim.initialMass();
    double relDrift = (init > 0.0) ? std::fabs(m.mass - init) / init : 0.0;
    std::printf("final_mass %s initial_mass %s rel_drift %.3e minU %.6e minV %.6e asym %.3e\n",
                fmt(m.mass).c_str(), fmt(init).c_str(), relDrift, m.minU, m.minV, m.maxAsymX);
    std::printf("steps %ld working_bytes %s peak_rss_bytes %s positivity_repairs %ld fallback %d\n",
                sim.steps(), fmt(sim.workingBytes()).c_str(), fmt(peakRssBytes()).c_str(),
                sim.positivityRepairs(), (int)sim.lastDiffusionFallback());
    return 0;
}

int cmdBytes(const std::string &cfgPath) {
    Config cfg = Config::load(cfgPath);
    Simulation sim(cfg);
    std::printf("cells %zu working_bytes %s\n", sim.grid().cells(), fmt(sim.workingBytes()).c_str());
    return 0;
}

} // namespace

int main(int argc, char **argv) {
    if (argc < 2) { usage(); return 2; }
    try {
        std::string cmd = argv[1];
        if (cmd == "check") {
            std::string which = argc >= 3 ? argv[2] : "all";
            if (which == "all") return runAllChecks();
            if (which == "diffusion") return runDiffusionCheck();
            if (which == "uniform") return runUniformCheck();
            if (which == "stripe") return runThinStripeCheck();
            if (which == "darkstage") return runDarkStageCheck();
            if (which == "inplane") return runInPlaneCheck();
            if (which == "gridconv") return runGridConvergenceCheck();
            if (which == "mass") return runInvarianceCheck("mass");
            if (which == "symmetry") return runInvarianceCheck("symmetry");
            if (which == "antisymmetry") return runInvarianceCheck("antisymmetry");
            usage();
            return 2;
        }
        if (cmd == "bytes") {
            if (argc < 3) { usage(); return 2; }
            return cmdBytes(argv[2]);
        }
        if (cmd == "run") {
            if (argc < 3) { usage(); return 2; }
            std::string outOverride;
            bool quiet = false;
            for (int i = 3; i < argc; ++i) {
                if (std::strcmp(argv[i], "--out") == 0 && i + 1 < argc) outOverride = argv[++i];
                else if (std::strcmp(argv[i], "--quiet") == 0) quiet = true;
                else { usage(); return 2; }
            }
            return cmdRun(argv[2], outOverride, quiet);
        }
        usage();
        return 2;
    } catch (const std::exception &e) {
        std::fprintf(stderr, "error: %s\n", e.what());
        return 1;
    }
}

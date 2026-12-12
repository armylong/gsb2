// Independent reference solver: cell-centered finite-volume on a fine radial
// grid for axisymmetric circular / concentric-two-material cases. It shares only
// the JSON/case model with the production triangular P1 FEM solver; the
// discretization, matrix structure and solve path are independent.

#include "moldcool/json.hpp"
#include "moldcool/case.hpp"
#include "moldcool/linalg.hpp"
#include "moldcool/mesh.hpp"

#include <algorithm>
#include <cmath>
#include <iostream>
#include <string>
#include <vector>

using namespace moldcool;

namespace {

struct RadialGrid {
    int N;
    std::vector<double> rf;   // N+1 face radii
    std::vector<double> rc;   // N cell-center radii
    std::vector<int> mat;     // material index per cell
    double R, r1;
    int ni;                   // face index of material interface
};

RadialGrid makeGrid(const Case& c) {
    const auto& ps = c.polar;
    RadialGrid g;
    g.R = ps.R; g.r1 = ps.interfaceR; g.N = ps.N;
    g.rf.assign(g.N + 1, 0.0);
    g.rc.assign(g.N, 0.0);
    g.mat.assign(g.N, 0);

    if (g.r1 <= 0.0) {
        for (int i = 0; i <= g.N; ++i) g.rf[i] = g.R * i / g.N;
        g.ni = -1;
        for (int i = 0; i < g.N; ++i) {
            g.rc[i] = 0.5 * (g.rf[i] + g.rf[i + 1]);
            g.mat[i] = c.materialIndexOf(ps.materialId);
        }
    } else {
        int n0 = std::max(1, static_cast<int>(std::lround(g.N * g.r1 / g.R)));
        n0 = std::min(n0, g.N - 1);
        int n1 = g.N - n0;
        g.ni = n0;
        for (int i = 0; i <= n0; ++i) g.rf[i] = g.r1 * i / n0;
        for (int i = 0; i <= n1; ++i) g.rf[n0 + i] = g.r1 + (g.R - g.r1) * i / n1;
        for (int i = 0; i < g.N; ++i) {
            g.rc[i] = 0.5 * (g.rf[i] + g.rf[i + 1]);
            g.mat[i] = (g.rc[i] < g.r1) ? c.materialIndexOf(ps.innerMaterial)
                                        : c.materialIndexOf(ps.outerMaterial);
        }
    }
    return g;
}

// Outer-wall outward heat rate W/m (per unit depth, full circumference).
double outerHeat(const Case& c, const RadialGrid& g, const std::vector<double>& T,
                 const BcSpec& bc) {
    const int last = g.N - 1;
    const double klast = c.materials[g.mat[last]].k;
    const double db = g.R - g.rc[last];
    const double Ab = 2.0 * kPi * g.R;
    if (bc.type == BcType::Adiabatic) return 0.0;
    if (bc.type == BcType::Dirichlet)
        return Ab * klast * (T[last] - bc.temperature) / db;
    if (bc.type == BcType::Robin)
        return Ab * (T[last] - bc.ambient) / (db / klast + 1.0 / bc.h);
    if (bc.type == BcType::Flux) return Ab * bc.flux;
    return 0.0;
}

double wallTemperature(const Case& c, const RadialGrid& g, const std::vector<double>& T,
                       const BcSpec& bc) {
    const int last = g.N - 1;
    const double klast = c.materials[g.mat[last]].k;
    const double db = g.R - g.rc[last];
    if (bc.type == BcType::Dirichlet) return bc.temperature;
    if (bc.type == BcType::Robin) {
        double qd = (T[last] - bc.ambient) / (db / klast + 1.0 / bc.h);
        return bc.ambient + qd / bc.h;
    }
    return T[last];
}

double probeTemperature(const Case& c, const RadialGrid& g, const std::vector<double>& T,
                        const BcSpec& bcOuter, const Vec2& p) {
    double r = std::hypot(p.x, p.y);
    if (r >= g.R - 1e-12) return wallTemperature(c, g, T, bcOuter);
    if (r <= g.rc[0]) return T[0];
    // Linear interpolation between neighbouring cell centres.
    for (int i = 0; i + 1 < g.N; ++i) {
        if (r >= g.rc[i] && r <= g.rc[i + 1]) {
            double f = (r - g.rc[i]) / (g.rc[i + 1] - g.rc[i]);
            return T[i] + f * (T[i + 1] - T[i]);
        }
    }
    return T[g.N - 1];
}

int runRef(const std::string& casePath, const std::string& outPath) {
    Case c = loadCase(casePath);
    if (!c.polar.enabled)
        throw std::runtime_error("moldref requires a 'polar_reference' block in the case");
    int outerGroup = -1;
    for (int i = 0; i < (int)c.groups.size(); ++i)
        if (c.groups[i].outer) { outerGroup = i; break; }
    if (outerGroup < 0) throw std::runtime_error("moldref needs an outer bc_group");
    const Condition& cond = c.groups[outerGroup].condition;

    RadialGrid g = makeGrid(c);
    const int N = g.N;

    std::vector<double> outTimes = c.times;
    if (outTimes.empty()) throw std::runtime_error("case has no output times");

    std::vector<double> ms = {0.0};
    for (const auto& ev : cond.events)
        if (ev.time <= outTimes.back() + 1e-9) ms.push_back(ev.time);
    for (double t : outTimes) ms.push_back(t);
    std::sort(ms.begin(), ms.end());
    ms.erase(std::unique(ms.begin(), ms.end(),
                         [](double a, double b) { return std::abs(a - b) <= 1e-10; }),
             ms.end());
    std::map<double, int> rowOf;
    for (int i = 0; i < (int)outTimes.size(); ++i) rowOf[outTimes[i]] = i;

    std::vector<double> T(N, c.tInitial);
    std::vector<double> qCum(outTimes.size(), 0.0); // cumulative is time-global
    double Qcum = 0.0;
    std::vector<double> rateRows(outTimes.size(), 0.0);
    std::vector<std::vector<double>> tempRows(outTimes.size(),
                                              std::vector<double>(c.probes.size(), 0.0));
    int steps = 0;

    auto record = [&](double t, int row) {
        BcSpec bc = cond.at(t);
        rateRows[row] = outerHeat(c, g, T, bc);
        qCum[row] = Qcum;
        for (int i = 0; i < (int)c.probes.size(); ++i)
            tempRows[row][i] = probeTemperature(c, g, T, bc, c.probes[i].p);
    };
    if (rowOf.count(0.0)) record(0.0, rowOf[0.0]);

    for (int mi = 0; mi + 1 < (int)ms.size(); ++mi) {
        double ta = ms[mi], tb = ms[mi + 1];
        if (tb - ta <= 1e-15) continue;
        BcSpec bc = cond.at(ta);
        int nSub = std::max(1, (int)std::ceil((tb - ta) / std::max(1e-12, c.polar.dtMax)));
        double h = (tb - ta) / nSub;

        std::vector<double> cap(N), low(N, 0), dia(N, 0), up(N, 0), src(N, 0);
        for (int i = 0; i < N; ++i) {
            double V = kPi * (g.rf[i + 1] * g.rf[i + 1] - g.rf[i] * g.rf[i]);
            const Material& m = c.materials[g.mat[i]];
            cap[i] = m.rho * m.cp * V;
        }
        for (int i = 0; i + 1 < N; ++i) {
            double rf = g.rf[i + 1];
            double dL = g.rc[i + 1] - rf;
            double dR = rf - g.rc[i];
            double ki = c.materials[g.mat[i]].k;
            double kj = c.materials[g.mat[i + 1]].k;
            double G = 2.0 * kPi * rf / (dR / ki + dL / kj);
            dia[i] += G; dia[i + 1] += G;
            up[i] = -G; low[i + 1] = -G;
        }
        // Outer boundary conductance / reservoir.
        const int last = N - 1;
        const double klast = c.materials[g.mat[last]].k;
        const double db = g.R - g.rc[last];
        double Gb = 0.0, res = 0.0;
        if (bc.type == BcType::Dirichlet) {
            Gb = 2.0 * kPi * g.R * klast / db;
            res = bc.temperature;
        } else if (bc.type == BcType::Robin) {
            Gb = 2.0 * kPi * g.R / (db / klast + 1.0 / bc.h);
            res = bc.ambient;
        } else if (bc.type == BcType::Flux) {
            src[last] += -2.0 * kPi * g.R * bc.flux;
        }
        dia[last] += Gb;

        double qOld = outerHeat(c, g, T, bc);
        for (int sub = 0; sub < nSub; ++sub) {
            std::vector<double> A_lo(N, 0), A_d(N, 0), A_up(N, 0), rhs(N, 0);
            for (int i = 0; i < N; ++i) {
                A_d[i] = cap[i] + c.polar.theta * h * dia[i];
                // The outer reservoir forcing and prescribed flux act only on
                // the outermost cell; internal cells have no boundary source.
                double fI = src[i] + (i == last ? Gb * res : 0.0);
                rhs[i] = cap[i] * T[i] - (1.0 - c.polar.theta) * h * dia[i] * T[i]
                         + h * fI;
            }
            for (int i = 0; i + 1 < N; ++i) {
                A_lo[i + 1] = c.polar.theta * h * low[i + 1];
                A_up[i] = c.polar.theta * h * up[i];
                // RHS uses the same off-diagonal L entries acting on old T.
                rhs[i] -= (1.0 - c.polar.theta) * h * up[i] * T[i + 1];
                rhs[i + 1] -= (1.0 - c.polar.theta) * h * low[i + 1] * T[i];
            }
            std::vector<double> Tnew;
            if (!thomasSolve(A_lo, A_d, A_up, rhs, Tnew))
                throw std::runtime_error("polar reference tridiagonal solve failed");
            T.swap(Tnew);
            ++steps;
            double qNew = outerHeat(c, g, T, bc);
            Qcum += h * 0.5 * (qOld + qNew);
            qOld = qNew;
        }
        auto it = rowOf.find(tb);
        if (it != rowOf.end()) {
            int row = it->second;
            rateRows[row] = outerHeat(c, g, T, cond.at(tb));
            qCum[row] = Qcum;
            BcSpec bcNow = cond.at(tb);
            for (int i = 0; i < (int)c.probes.size(); ++i)
                tempRows[row][i] = probeTemperature(c, g, T, bcNow, c.probes[i].p);
        }
    }

    Json out = Json::makeObject();
    out.set("format", "moldcool-reference/1");
    out.set("case", c.name);
    out.set("solver", "moldref-radial-fv-fine");
    Json timesJ = Json::makeArray();
    for (double t : outTimes) timesJ.push(Json(t));
    out.set("times", timesJ);
    Json ids = Json::makeArray();
    for (const auto& p : c.probes) ids.push(Json(p.id));
    out.set("probe_ids", ids);
    Json tempJ = Json::makeArray();
    for (const auto& row : tempRows) {
        Json rj = Json::makeArray();
        for (double v : row) rj.push(Json(v));
        tempJ.push(rj);
    }
    out.set("temperatures", tempJ);
    Json heat = Json::makeObject();
    Json rr = Json::makeArray();
    for (double v : rateRows) rr.push(Json(v));
    heat.set("total_outer_rate", rr);
    Json cc = Json::makeArray();
    for (double v : qCum) cc.push(Json(v));
    heat.set("total_outer_cumulative", cc);
    out.set("heat", heat);
    Json dg = Json::makeObject();
    dg.set("radial_cells", N);
    dg.set("time_steps", steps);
    dg.set("peak_rss_kib", peakRssKiB());
    out.set("diagnostics", dg);
    out.writeFile(outPath, 1);
    std::cout << "moldref: " << c.name << " radial cells=" << N << " steps=" << steps
              << " -> " << outPath << "\n";
    return 0;
}

} // namespace

int main(int argc, char** argv) {
    try {
        if (argc < 3) {
            std::cerr << "usage: moldref <case.json> --out <ref.json>\n";
            return 2;
        }
        std::string casePath = argv[1];
        std::string outPath;
        for (int i = 2; i < argc; ++i) {
            if (std::string(argv[i]) == "--out" && i + 1 < argc) outPath = argv[++i];
        }
        if (outPath.empty()) throw std::runtime_error("--out is required");
        return runRef(casePath, outPath);
    } catch (const std::exception& e) {
        std::cerr << "moldref: error: " << e.what() << "\n";
        return 1;
    }
}

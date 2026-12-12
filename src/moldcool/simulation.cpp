#include "moldcool/simulation.hpp"

#include "moldcool/linalg.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <limits>
#include <map>
#include <numeric>
#include <sstream>
#include <stdexcept>

namespace moldcool {

double groupHeatRate(const Case& c, const Mesh& m, int gi,
                     const std::vector<double>& T, const BcSpec& bc) {
    double Q = 0.0; // W/m per unit depth, outward-positive

    if (bc.type == BcType::Adiabatic) return 0.0;

    if (bc.type == BcType::Dirichlet) {
        // Conductive flux through the adjacent triangle: q_out = -k grad T . n.
        for (const Mesh::BEdge& be : m.bedge) {
            if (be.group != gi) continue;
            const auto& nd = m.tri[be.tri];
            double gx = 0.0, gy = 0.0;
            for (int k = 0; k < 3; ++k) {
                double Tv = T[nd[k]];
                gx += m.dNdx[be.tri][k] * Tv;
                gy += m.dNdy[be.tri][k] * Tv;
            }
            double kmat = c.materials[m.triMat[be.tri]].k;
            double qout = -kmat * (gx * be.nOut.x + gy * be.nOut.y);
            Q += qout * be.len;
        }
        return Q;
    }

    if (bc.type == BcType::Robin) {
        for (const Mesh::BEdge& be : m.bedge) {
            if (be.group != gi) continue;
            double Ts = 0.5 * (T[be.a] + T[be.b]);
            Q += bc.h * be.len * (Ts - bc.ambient);
        }
        return Q;
    }

    if (bc.type == BcType::Flux) {
        double L = 0.0;
        for (const Mesh::BEdge& be : m.bedge)
            if (be.group == gi) L += be.len;
        Q = bc.flux * L; // prescribed outward flux
        return Q;
    }
    return 0.0;
}

double internalEnergy(const Case& c, const Mesh& m, const std::vector<double>& T) {
    // U = sum_e rho cp A_e (T_i+T_j+T_k)/3, per unit depth, J/m.
    double U = 0.0;
    for (int t = 0; t < (int)m.tri.size(); ++t) {
        const Material& mat = c.materials[m.triMat[t]];
        const auto& nd = m.tri[t];
        double Tavg = (T[nd[0]] + T[nd[1]] + T[nd[2]]) / 3.0;
        U += mat.rho * mat.cp * m.triArea[t] * Tavg;
    }
    return U;
}

namespace {

struct Assembly {
    CsrMatrix K; // conduction + Robin
    CsrMatrix M; // volumetric heat capacity
    std::vector<double> f; // boundary forcing (per second? no: RHS load vector)
    std::vector<double> dirValue; // NaN for free nodes
};

// Assemble the semi-discrete system for one milestone interval whose BCs are
// resolved once (condition events are all milestones, so BCs are constant).
Assembly assembleSystem(const Case& c, const Mesh& m,
                        const std::vector<BcSpec>& bcs) {
    const int n = m.nNodes;
    CsrBuilder kb(n), mb(n);
    std::vector<double> f(n, 0.0);
    std::vector<double> dirValue(n, std::numeric_limits<double>::quiet_NaN());

    // Conduction stiffness + consistent heat-capacity mass.
    for (int t = 0; t < (int)m.tri.size(); ++t) {
        const auto& nd = m.tri[t];
        const double k = c.materials[m.triMat[t]].k;
        const double rc = c.materials[m.triMat[t]].rho * c.materials[m.triMat[t]].cp;
        const double A = m.triArea[t];
        const auto& gx = m.dNdx[t];
        const auto& gy = m.dNdy[t];
        for (int a = 0; a < 3; ++a) {
            for (int b = 0; b < 3; ++b) {
                double kab = k * A * (gx[a] * gx[b] + gy[a] * gy[b]);
                kb.add(nd[a], nd[b], kab);
            }
            // Consistent mass: rho cp A /12 * [[2,1,1],[1,2,1],[1,1,2]]
            for (int b = 0; b < 3; ++b) {
                double coef = (a == b) ? 2.0 : 1.0;
                mb.add(nd[a], nd[b], rc * A / 12.0 * coef);
            }
        }
    }

    // Boundary contributions.
    for (const Mesh::BEdge& be : m.bedge) {
        const BcSpec& bc = bcs[be.group];
        const double L = be.len;
        if (bc.type == BcType::Robin) {
            // K_rob += h L/6 [[2,1],[1,2]]; f += h Tamb L/2 each node.
            double hL6 = bc.h * L / 6.0;
            kb.add(be.a, be.a, 2.0 * hL6);
            kb.add(be.b, be.b, 2.0 * hL6);
            kb.add(be.a, be.b, hL6);
            kb.add(be.b, be.a, hL6);
            double load = bc.h * bc.ambient * L / 2.0;
            f[be.a] += load;
            f[be.b] += load;
        } else if (bc.type == BcType::Flux) {
            // Outward-positive prescribed flux: weak load is -q L/2 per node.
            double load = -bc.flux * L / 2.0;
            f[be.a] += load;
            f[be.b] += load;
        } else if (bc.type == BcType::Dirichlet) {
            for (int node : {be.a, be.b}) {
                if (std::isnan(dirValue[node])) {
                    dirValue[node] = bc.temperature;
                } else if (std::abs(dirValue[node] - bc.temperature) > 1e-9) {
                    throw std::runtime_error(
                        "node " + std::to_string(node) +
                        " lies at a junction of two Dirichlet groups with different temperatures");
                }
            }
        }
        // Adiabatic: no contribution and no heat statistics.
    }

    Assembly asy;
    asy.K = kb.build();
    asy.M = mb.build();
    asy.f = std::move(f);
    asy.dirValue = std::move(dirValue);
    return asy;
}

// Replace Dirichlet rows/columns of A by identity rows (symmetric), returning a
// matrix suitable for CG over all unknowns.
CsrMatrix makeEliminatedMatrix(const CsrMatrix& A, const std::vector<double>& dirValue) {
    CsrMatrix As = A; // copy
    const int n = As.n;
    for (int d = 0; d < n; ++d) {
        if (std::isnan(dirValue[d])) continue;
        // Row d -> identity.
        for (int k = As.rowPtr[d]; k < As.rowPtr[d + 1]; ++k) {
            if (As.colIdx[k] == d) As.val[k] = 1.0;
            else As.val[k] = 0.0;
        }
        // Zero column d in every other row.
        for (int i = 0; i < n; ++i) {
            if (i == d) continue;
            for (int k = As.rowPtr[i]; k < As.rowPtr[i + 1]; ++k) {
                if (As.colIdx[k] == d) { As.val[k] = 0.0; break; }
                if (As.colIdx[k] > d) break;
            }
        }
    }
    return As;
}

} // namespace

Result runSimulation(const Case& caseIn, const RunOptions& opt) {
    auto tStart = std::chrono::steady_clock::now();

    Case c = caseIn; // copy so CLI overrides do not mutate caller's case
    if (opt.meshMaxEdge > 0.0) c.meshMaxEdge = opt.meshMaxEdge;
    if (opt.dtMax > 0.0) c.dtMax = opt.dtMax;
    if (opt.theta > 0.0) c.theta = opt.theta;
    if (opt.cgTol > 0.0) c.cgTol = opt.cgTol;
    if (opt.cgMaxIter > 0) c.cgMaxIter = opt.cgMaxIter;

    std::vector<double> outTimes = opt.times.empty() ? c.times : opt.times;
    std::sort(outTimes.begin(), outTimes.end());
    outTimes.erase(std::unique(outTimes.begin(), outTimes.end()), outTimes.end());
    if (outTimes.empty()) throw std::runtime_error("no output times requested");
    const double Tmax = outTimes.back();

    // ---- Milestones: 0, every condition event (all groups), every output t ----
    std::vector<double> ms = {0.0};
    for (const BcGroup& g : c.groups)
        for (const BcEvent& ev : g.condition.events)
            if (ev.time >= -1e-12 && ev.time <= Tmax + 1e-9) ms.push_back(ev.time);
    for (double t : outTimes) ms.push_back(t);
    std::sort(ms.begin(), ms.end());
    ms.erase(std::unique(ms.begin(), ms.end(),
                         [](double a, double b) { return std::abs(a - b) <= 1e-10; }),
             ms.end());
    // Snap the final milestone exactly to Tmax so the last record is reached.
    if (ms.back() < Tmax) ms.push_back(Tmax);

    std::map<double, int> rowOfTime;
    for (int i = 0; i < (int)outTimes.size(); ++i) rowOfTime[outTimes[i]] = i;

    Mesh mesh = buildMesh(c);
    const int n = mesh.nNodes;
    const int nP = static_cast<int>(c.probes.size());
    const int nG = static_cast<int>(c.groups.size());
    const int nT = static_cast<int>(outTimes.size());

    std::vector<Mesh::Location> locs(nP);
    std::vector<int> probeStatus(nP, 0);
    for (int i = 0; i < nP; ++i) {
        locs[i] = mesh.locate(c.probes[i].p);
        if (locs[i].kind == Mesh::Location::Void) probeStatus[i] = 1;
    }

    Result res;
    res.name = c.name;
    res.times = outTimes;
    res.probeIds.resize(nP);
    res.probeGroups.resize(nP);
    for (int i = 0; i < nP; ++i) {
        res.probeIds[i] = c.probes[i].id;
        res.probeGroups[i] = c.probes[i].group;
    }
    res.temperatures.assign(nT, std::vector<double>(nP, std::numeric_limits<double>::quiet_NaN()));
    res.outerRate.assign(nT, 0.0);
    res.outerCumulative.assign(nT, 0.0);
    res.groups.resize(nG);
    for (int g = 0; g < nG; ++g) {
        res.groups[g].id = c.groups[g].id;
        res.groups[g].outer = c.groups[g].outer;
        double L = 0.0;
        for (const Mesh::BEdge& be : mesh.bedge) if (be.group == g) L += be.len;
        res.groups[g].length = L;
        res.groups[g].rate.assign(nT, 0.0);
        res.groups[g].cumulative.assign(nT, 0.0);
    }

    std::vector<double> T(n, c.tInitial);
    std::vector<double> qCum(nG, 0.0);
    long long cgIters = 0;
    int cgMaxUsed = 0;
    int steps = 0;
    int intervals = 0;

    auto recordAt = [&](double t, int row) {
        for (int i = 0; i < nP; ++i) {
            if (probeStatus[i] == 0)
                res.temperatures[row][i] = mesh.eval(T, locs[i]);
            else
                res.temperatures[row][i] = std::numeric_limits<double>::quiet_NaN();
        }
        double outerQ = 0.0, outerQC = 0.0;
        for (int g = 0; g < nG; ++g) {
            BcSpec bc = c.groups[g].condition.at(t);
            double q = groupHeatRate(c, mesh, g, T, bc);
            res.groups[g].rate[row] = q;
            res.groups[g].cumulative[row] = qCum[g];
            if (c.groups[g].outer) { outerQ += q; outerQC += qCum[g]; }
        }
        res.outerRate[row] = outerQ;
        res.outerCumulative[row] = outerQC;
    };

    // t = 0 record.
    if (rowOfTime.count(0.0)) recordAt(0.0, rowOfTime[0.0]);

    for (int mi = 0; mi + 1 < (int)ms.size(); ++mi) {
        double ta = ms[mi], tb = ms[mi + 1];
        if (tb - ta <= 1e-15) continue;
        ++intervals;

        std::vector<BcSpec> bcs(nG);
        for (int g = 0; g < nG; ++g) bcs[g] = c.groups[g].condition.at(ta);

        Assembly asy = assembleSystem(c, mesh, bcs);
        // Build CN LHS A = M + theta h K per substep h (h fixed within interval).
        int nSub = std::max(1, static_cast<int>(std::ceil((tb - ta) / std::max(1e-12, c.dtMax))));
        double h = (tb - ta) / nSub;

        CsrBuilder ab(n);
        const CsrMatrix& K = asy.K;
        const CsrMatrix& M = asy.M;
        for (int i = 0; i < n; ++i) {
            for (int kk = M.rowPtr[i]; kk < M.rowPtr[i + 1]; ++kk)
                ab.add(i, M.colIdx[kk], M.val[kk]);
            for (int kk = K.rowPtr[i]; kk < K.rowPtr[i + 1]; ++kk)
                ab.add(i, K.colIdx[kk], c.theta * h * K.val[kk]);
        }
        CsrMatrix A = ab.build();
        CsrMatrix Asys = makeEliminatedMatrix(A, asy.dirValue);

        // Heat rates at interval start for trapezoid accumulation.
        std::vector<double> qOld(nG);
        for (int g = 0; g < nG; ++g) qOld[g] = groupHeatRate(c, mesh, g, T, bcs[g]);

        std::vector<double> KT(n), MT(n), rhs(n), x(n);
        for (int sub = 0; sub < nSub; ++sub) {
            K.matVec(T, KT);
            M.matVec(T, MT);
            for (int i = 0; i < n; ++i)
                rhs[i] = MT[i] - (1.0 - c.theta) * h * KT[i] + h * asy.f[i];

            // Dirichlet elimination against the original CN matrix A.
            for (int d = 0; d < n; ++d) {
                if (std::isnan(asy.dirValue[d])) continue;
                double gv = asy.dirValue[d];
                for (int i = 0; i < n; ++i) {
                    if (i == d) continue;
                    double aid = A.get(i, d);
                    if (aid != 0.0) rhs[i] -= aid * gv;
                }
                rhs[d] = gv;
            }

            x = T; // warm start
            CgResult cr = cgSolve(Asys, x, rhs, c.cgTol, c.cgMaxIter);
            cgIters += cr.iterations;
            cgMaxUsed = std::max(cgMaxUsed, cr.iterations);
            if (!cr.converged) {
                throw std::runtime_error(
                    "CG did not converge at t=" + std::to_string(ta + sub * h) +
                    " residual=" + std::to_string(cr.residual));
            }
            for (int d = 0; d < n; ++d)
                if (!std::isnan(asy.dirValue[d])) x[d] = asy.dirValue[d];
            T.swap(x);
            ++steps;

            std::vector<double> qNew(nG);
            for (int g = 0; g < nG; ++g) qNew[g] = groupHeatRate(c, mesh, g, T, bcs[g]);
            for (int g = 0; g < nG; ++g) qCum[g] += h * 0.5 * (qOld[g] + qNew[g]);
            qOld = std::move(qNew);
        }

        auto it = rowOfTime.find(tb);
        if (it != rowOfTime.end()) recordAt(tb, it->second);
    }

    res.energy.U0 = internalEnergy(c, mesh, std::vector<double>(n, c.tInitial));
    res.energy.U1 = internalEnergy(c, mesh, T);
    res.energy.deltaU = res.energy.U1 - res.energy.U0;
    res.energy.qAllCum = std::accumulate(qCum.begin(), qCum.end(), 0.0);
    res.energy.residual = res.energy.deltaU + res.energy.qAllCum;
    double scale = std::max(std::abs(res.energy.qAllCum),
                            std::max(std::abs(res.energy.deltaU), 1.0));
    res.energy.relativeResidual = std::abs(res.energy.residual) / scale;

    res.diag.nodes = mesh.nNodes;
    res.diag.triangles = (int)mesh.tri.size();
    res.diag.boundaryEdges = (int)mesh.bedge.size();
    res.diag.intervals = intervals;
    res.diag.steps = steps;
    res.diag.cgIterations = cgIters;
    res.diag.cgMaxIterUsed = cgMaxUsed;
    res.diag.solveSeconds = std::chrono::duration<double>(
        std::chrono::steady_clock::now() - tStart).count();
    res.diag.peakRssKiB = peakRssKiB();
    res.diag.probeStatus = probeStatus;

    return res;
}

Json resultToJson(const Case& c, const Result& r) {
    Json j = Json::makeObject();
    j.set("format", "moldcool-result/1");
    j.set("case", r.name);
    j.set("solver", "moldcool-fem-p1-cn");
    Json units = Json::makeObject();
    units.set("length", "m");
    units.set("temperature", "degC");
    units.set("time", "s");
    units.set("heat_rate", "W/m (per unit depth, outward positive)");
    units.set("heat_energy", "J/m (per unit depth)");
    j.set("units", units);

    j.set("n_times", (int)r.times.size());
    j.set("n_probes", (int)r.probeIds.size());
    Json tj = Json::makeArray();
    for (double t : r.times) tj.push(Json(t));
    j.set("times", std::move(tj));

    Json pj = Json::makeArray();
    for (size_t i = 0; i < r.probeIds.size(); ++i) {
        Json p = Json::makeObject();
        p.set("id", r.probeIds[i]);
        p.set("group", r.probeGroups[i]);
        p.set("status", r.diag.probeStatus[i] == 0 ? "ok" : "void");
        pj.push(std::move(p));
    }
    j.set("probes", std::move(pj));
    Json ids = Json::makeArray();
    for (const auto& id : r.probeIds) ids.push(Json(id));
    j.set("probe_ids", std::move(ids));

    Json temp = Json::makeArray();
    for (const auto& row : r.temperatures) {
        Json rowj = Json::makeArray();
        for (double v : row) {
            if (std::isfinite(v)) rowj.push(Json(v));
            else rowj.push(Json(nullptr));
        }
        temp.push(std::move(rowj));
    }
    j.set("temperatures", std::move(temp));

    Json heat = Json::makeObject();
    Json orr = Json::makeArray();
    for (double v : r.outerRate) orr.push(Json(v));
    heat.set("total_outer_rate", std::move(orr));
    Json oc = Json::makeArray();
    for (double v : r.outerCumulative) oc.push(Json(v));
    heat.set("total_outer_cumulative", std::move(oc));

    Json gj = Json::makeArray();
    for (const GroupSeries& g : r.groups) {
        Json go = Json::makeObject();
        go.set("id", g.id);
        go.set("outer", g.outer);
        go.set("boundary_length_m", g.length);
        Json rr = Json::makeArray();
        for (double v : g.rate) rr.push(Json(v));
        go.set("rate", std::move(rr));
        Json cc = Json::makeArray();
        for (double v : g.cumulative) cc.push(Json(v));
        go.set("cumulative", std::move(cc));
        gj.push(std::move(go));
    }
    heat.set("groups", std::move(gj));
    j.set("heat", std::move(heat));

    Json eb = Json::makeObject();
    eb.set("initial_internal_energy_J_per_m", r.energy.U0);
    eb.set("final_internal_energy_J_per_m", r.energy.U1);
    eb.set("delta_internal_energy_J_per_m", r.energy.deltaU);
    eb.set("boundary_heat_cumulative_all_groups_J_per_m", r.energy.qAllCum);
    eb.set("residual_J_per_m", r.energy.residual);
    eb.set("relative_residual", r.energy.relativeResidual);
    j.set("energy_balance", std::move(eb));

    Json dg = Json::makeObject();
    dg.set("nodes", r.diag.nodes);
    dg.set("triangles", r.diag.triangles);
    dg.set("boundary_edges", r.diag.boundaryEdges);
    dg.set("milestone_intervals", r.diag.intervals);
    dg.set("time_steps", r.diag.steps);
    dg.set("cg_iterations_total", (long long)r.diag.cgIterations);
    dg.set("cg_iterations_max", r.diag.cgMaxIterUsed);
    dg.set("solve_seconds", r.diag.solveSeconds);
    dg.set("peak_rss_kib", r.diag.peakRssKiB);
    j.set("diagnostics", std::move(dg));

    return j;
}

void writeResultJson(const std::string& path, const Case& c, const Result& r) {
    Json j = resultToJson(c, r);
    j.writeFile(path, 1);
}

} // namespace moldcool

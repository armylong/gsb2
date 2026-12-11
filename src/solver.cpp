#include "filtersand/solver.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>
#include <stdexcept>

namespace fs {

double diffusionTime(const Config& config) {
    double best = std::numeric_limits<double>::infinity();
    for (const auto& layer : config.layers) {
        const double D = layer.molecular_diffusivity;
        if (D > 0.0) best = std::min(best, layer.length * layer.length / D);
    }
    return best;
}

namespace {

struct Accumulators {
    double cumulative_in = 0.0;
    double cumulative_out = 0.0;
    double inlet_volume = 0.0;
    double outlet_volume = 0.0;
    std::vector<double> face_mass;
};

}  // namespace

struct ColumnSolver::Impl {
    struct CellInfo {
        int layer = 0;
        double dx = 0.0;
        double area = 1.0;
        double phi = 0.0;
        double rho = 0.0;
    };

    explicit Impl(Config cfg_in) : owned(std::move(cfg_in)), config(owned) { build(); }

    Config owned;
    const Config& config;

    int cells = 0;
    std::vector<CellInfo> cell;
    std::vector<double> x;
    std::vector<int> plane_face;  // face index of each layer plane

    std::vector<double> c;
    std::vector<double> qs;
    std::vector<double> c_old;
    std::vector<double> qs_old;

    std::vector<double> face_conductance;
    std::vector<double> face_flow;
    std::vector<double> face_mass;

    std::vector<double> residual;
    std::vector<double> jac_diag;
    std::vector<double> jac_lower;
    std::vector<double> jac_upper;
    std::vector<double> thomas_cp;
    std::vector<double> thomas_dp;
    std::vector<double> delta;
    std::vector<double> trial;

    // Trial state used by the step-doubling controller.
    std::vector<double> c_full;
    std::vector<double> qs_full;
    std::vector<double> c_saved;
    std::vector<double> qs_saved;
    std::vector<double> face_saved;

    Accumulators acc;
    std::vector<LayerInventory> layer_inventory;
    double current_mass = 0.0;

    double initial_mass = 0.0;
    double mass_scale = 1.0;
    double concentration_scale = 1.0;
    double current_time = 0.0;
    double current_flow = 0.0;
    double current_inlet_concentration = 0.0;
    double next_dt = 0.0;

    RunStats stats;
    std::vector<Snapshot> snapshots;
    std::vector<double> output_times;
    std::vector<double> profile_times;
    std::size_t next_output = 0;
    std::size_t next_profile = 0;

    SnapshotCallback snapshot_callback;
    ProfileCallback profile_callback;

    void build() {
        for (std::size_t li = 0; li < config.layers.size(); ++li) {
            const auto& layer = config.layers[li];
            const double dx = layer.length / static_cast<double>(layer.cells);
            if (li > 0) plane_face.push_back(static_cast<int>(cell.size()));
            for (int i = 0; i < layer.cells; ++i) {
                CellInfo info;
                info.layer = static_cast<int>(li);
                info.dx = dx;
                info.area = layer.area > 0.0 ? layer.area : 1.0;
                info.phi = layer.porosity;
                info.rho = layer.bulk_density;
                cell.push_back(info);
            }
        }
        cells = static_cast<int>(cell.size());
        const auto n = static_cast<std::size_t>(cells);

        x.resize(n);
        c.resize(n);
        qs.resize(n);
        c_old.resize(n);
        qs_old.resize(n);
        int gi = 0;
        double offset = 0.0;
        for (const auto& layer : config.layers) {
            const double dx = layer.length / static_cast<double>(layer.cells);
            for (int i = 0; i < layer.cells; ++i) {
                x[static_cast<std::size_t>(gi)] = offset + (i + 0.5) * dx;
                c[static_cast<std::size_t>(gi)] = layer.initial_water;
                qs[static_cast<std::size_t>(gi)] = layer.initial_slow;
                ++gi;
            }
            offset += layer.length;
        }
        c_old = c;
        qs_old = qs;
        residual.assign(n, 0.0);
        jac_diag.assign(n, 0.0);
        jac_lower.assign(n, 0.0);
        jac_upper.assign(n, 0.0);
        thomas_cp.assign(n, 0.0);
        thomas_dp.assign(n, 0.0);
        delta.assign(n, 0.0);
        trial.assign(n, 0.0);
        c_full.assign(n, 0.0);
        qs_full.assign(n, 0.0);
        c_saved.assign(n, 0.0);
        qs_saved.assign(n, 0.0);

        face_conductance.assign(n + 1, 0.0);
        face_flow.assign(n + 1, 0.0);
        face_mass.assign(n + 1, 0.0);
        face_saved.assign(n + 1, 0.0);
        acc.face_mass.assign(n + 1, 0.0);

        plane_face.insert(plane_face.begin(), 0);
        plane_face.push_back(cells);

        current_time = config.schedule.front().time;
        loadSchedule(current_time);
        updateFaces();
        updateLayerInventory();
        initial_mass = current_mass;
        // Scale for relative balance errors: the initial inventory, or the
        // largest amount that could be admitted (so an initially empty column
        // still gets a meaningful denominator).
        mass_scale = initial_mass;
        double admitted = 0.0;
        for (std::size_t k = 0; k + 1 < config.schedule.size(); ++k) {
            admitted += config.schedule[k].flow * config.schedule[k].inlet_concentration *
                        (config.schedule[k + 1].time - config.schedule[k].time);
        }
        admitted += config.schedule.back().flow * config.schedule.back().inlet_concentration *
                    std::max(0.0, config.end_time - config.schedule.back().time);
        mass_scale = std::max(mass_scale, admitted);
        if (!(mass_scale > 0.0)) mass_scale = 1.0;
        concentration_scale = 0.0;
        for (double v : c) concentration_scale = std::max(concentration_scale, std::fabs(v));
        for (const auto& p : config.schedule) {
            concentration_scale = std::max(concentration_scale, p.inlet_concentration);
        }
        concentration_scale = std::max(concentration_scale, 1e-300);

        buildOutputTimes();
    }

    void buildOutputTimes() {
        output_times.clear();
        if (!config.output.times.empty()) {
            output_times = config.output.times;
        } else if (config.output.count > 0) {
            const int count = config.output.count;
            output_times.resize(static_cast<std::size_t>(count));
            for (int i = 0; i < count; ++i) {
                output_times[static_cast<std::size_t>(i)] =
                    count == 1 ? config.end_time
                               : config.end_time * static_cast<double>(i) /
                                     static_cast<double>(count - 1);
            }
        }
        std::sort(output_times.begin(), output_times.end());
        output_times.erase(std::unique(output_times.begin(), output_times.end()), output_times.end());
        profile_times = config.output.profile_times;
        std::sort(profile_times.begin(), profile_times.end());
        profile_times.erase(std::unique(profile_times.begin(), profile_times.end()), profile_times.end());
        next_output = 0;
        next_profile = 0;
    }

    void loadSchedule(double t) {
        current_flow = 0.0;
        current_inlet_concentration = 0.0;
        for (const auto& p : config.schedule) {
            if (t >= p.time - 1e-15) {
                current_flow = p.flow;
                current_inlet_concentration = p.inlet_concentration;
            } else {
                break;
            }
        }
    }

    void updateFaces() {
        const double Q = current_flow;
        for (double& v : face_flow) v = Q;
        for (double& g : face_conductance) g = 0.0;
        for (int f = 1; f < cells; ++f) {
            const auto idx = static_cast<std::size_t>(f);
            const CellInfo& left = cell[idx - 1];
            const CellInfo& right = cell[idx];
            const auto& ll = config.layers[static_cast<std::size_t>(left.layer)];
            const auto& rl = config.layers[static_cast<std::size_t>(right.layer)];
            const double area = 0.5 * (left.area + right.area);
            const double u = area > 0.0 ? Q / area : 0.0;
            const double Dl = ll.porosity * (ll.molecular_diffusivity + ll.dispersivity * std::fabs(u));
            const double Dr = rl.porosity * (rl.molecular_diffusivity + rl.dispersivity * std::fabs(u));
            // A side with zero transport coefficient blocks diffusive exchange.
            if (Dl > 0.0 && Dr > 0.0) {
                const double resistance = 0.5 * left.dx / Dl + 0.5 * right.dx / Dr;
                face_conductance[idx] = area / resistance;
            }
        }
        face_conductance[0] = 0.0;
        face_conductance[static_cast<std::size_t>(cells)] = 0.0;
    }

    double slowLambda(int i, double ci) const {
        const auto idx = static_cast<std::size_t>(i);
        const CellInfo& info = cell[idx];
        const auto& layer = config.layers[static_cast<std::size_t>(info.layer)];
        if (layer.slow_rate <= 0.0) return 0.0;
        const double capacity = info.phi + info.rho * layer.fast.derivative(ci);
        const double slow_capacity = info.rho * layer.slow.derivative(ci);
        const double denom = capacity > 0.0 ? capacity : info.phi;
        return layer.slow_rate * (1.0 + slow_capacity / std::max(denom, 1e-300));
    }

    struct StepStorageTerms {
        double e = 1.0;
        double qslow = 0.0;
        double stor = 0.0;
        double diag_extra = 0.0;
    };

    StepStorageTerms storageTerms(int i, const double* cn, double h) const {
        const auto idx = static_cast<std::size_t>(i);
        const CellInfo& info = cell[idx];
        const auto& layer = config.layers[static_cast<std::size_t>(info.layer)];
        const double vol = info.area * info.dx;
        StepStorageTerms t;
        const double lambda = slowLambda(i, cn[idx]);
        t.e = lambda > 0.0 ? std::exp(-lambda * h) : 1.0;
        t.qslow = t.e * qs_old[idx] + (1.0 - t.e) * layer.slow.value(cn[idx]);
        t.stor = vol * (info.phi * (cn[idx] - c_old[idx]) +
                        info.rho * (layer.fast.value(cn[idx]) - layer.fast.value(c_old[idx])) +
                        info.rho * (t.qslow - qs_old[idx]));
        t.diag_extra = vol * (info.phi + info.rho * layer.fast.derivative(cn[idx]) +
                              info.rho * (1.0 - t.e) * layer.slow.derivative(cn[idx]));
        return t;
    }

    // Limited second-order reconstruction of the value on the downstream face
    // of cell `up`.  A minmod slope keeps the face value between the two
    // neighbouring cell values, preserving non-negativity and preventing
    // oscillations at sharp fronts.  config.spatial_order == 1 gives plain
    // first-order upwinding.
    static double minmod(double a, double b) {
        if (a > 0.0 && b > 0.0) return std::min(a, b);
        if (a < 0.0 && b < 0.0) return std::max(a, b);
        return 0.0;
    }

    double reconstructedFaceValue(const double* cn, int up) const {
        if (config.spatial_order < 2) return cn[up];
        if (up < 1) return cn[up];
        const double backward = cn[up] - cn[up - 1];
        const double downstream = (up + 1 < cells) ? cn[up + 1] : cn[up];
        const double forward = downstream - cn[up];
        double value = cn[up] + 0.5 * minmod(backward, forward);
        const double lo = std::min(cn[up], downstream);
        const double hi = std::max(cn[up], downstream);
        value = std::min(std::max(value, lo), hi);
        return std::max(value, 0.0);
    }

    // Advective mass flux through interior face f, from cell f-1 into cell f.
    // Implicit part is plain upwinding on `cn`; the limited second-order
    // difference is lagged to the start of the step (deferred correction).
    double advectiveFaceFlux(const double* cn, int f) const {
        const auto idx = static_cast<std::size_t>(f);
        const double implicit_part = face_flow[idx] * cn[static_cast<std::size_t>(f - 1)];
        return implicit_part + laggedAdvectiveCorrectionFace(f);
    }

    // Limited second-order flux increment through face f, evaluated at the
    // start of the current step and held constant over the step.
    double laggedAdvectiveCorrectionFace(int f) const {
        if (config.spatial_order < 2 || f <= 0 || f >= cells) return 0.0;
        const double* co = c_old.data();
        const double second = face_flow[static_cast<std::size_t>(f)] * reconstructedFaceValue(co, f - 1);
        const double first = face_flow[static_cast<std::size_t>(f)] * co[static_cast<std::size_t>(f - 1)];
        return second - first;
    }


    void computeResidual(const double* cn, double h) {
        for (int i = 0; i < cells; ++i) {
            const auto idx = static_cast<std::size_t>(i);
            const StepStorageTerms t = storageTerms(i, cn, h);
            // Advection: implicit first-order upwind (keeps the Jacobian
            // tridiagonal and the solve positivity preserving) plus a lagged
            // limited second-order correction evaluated at the start of the
            // step.  The correction is constant within the step, so it does
            // not change the Jacobian or the monotonicity of the update.
            const double inflow =
                (i > 0 ? advectiveFaceFlux(cn, i) : current_flow * current_inlet_concentration);
            const double outflow =
                (i + 1 < cells ? advectiveFaceFlux(cn, i + 1) : current_flow * cn[idx]);
            double diffusive = 0.0;
            if (i > 0) diffusive += face_conductance[idx] * (cn[idx - 1] - cn[idx]);
            if (i + 1 < cells) diffusive += face_conductance[idx + 1] * (cn[idx + 1] - cn[idx]);
            residual[idx] = t.stor - h * ((inflow - outflow) + diffusive);
        }
    }

    void assemble(const double* cn, double h) {
        computeResidual(cn, h);
        for (int i = 0; i < cells; ++i) {
            const auto idx = static_cast<std::size_t>(i);
            const StepStorageTerms t = storageTerms(i, cn, h);
            const double flow_up = (i == 0) ? current_flow : face_flow[idx];
            const double g_up = (i > 0) ? face_conductance[idx] : 0.0;
            const double g_down = (i + 1 < cells) ? face_conductance[idx + 1] : 0.0;
            jac_diag[idx] = t.diag_extra + h * (flow_up + g_up + g_down);
            jac_lower[idx] = i > 0 ? -h * (face_flow[idx] + face_conductance[idx]) : 0.0;
            jac_upper[idx] = i + 1 < cells ? -h * face_conductance[idx + 1] : 0.0;
        }
    }

    bool solveTridiagonal() {
        const int n = cells;
        const auto un = static_cast<std::size_t>(n);
        double denom = jac_diag[0];
        if (std::fabs(denom) < 1e-300) return false;
        thomas_cp[0] = jac_upper[0] / denom;
        thomas_dp[0] = -residual[0] / denom;
        for (int i = 1; i < n; ++i) {
            const auto idx = static_cast<std::size_t>(i);
            denom = jac_diag[idx] - jac_lower[idx] * thomas_cp[idx - 1];
            if (std::fabs(denom) < 1e-300) return false;
            thomas_cp[idx] = (i + 1 < n ? jac_upper[idx] / denom : 0.0);
            thomas_dp[idx] = (-residual[idx] - jac_lower[idx] * thomas_dp[idx - 1]) / denom;
        }
        delta[un - 1] = thomas_dp[un - 1];
        for (int i = n - 2; i >= 0; --i) {
            const auto idx = static_cast<std::size_t>(i);
            delta[idx] = thomas_dp[idx] - thomas_cp[idx] * delta[idx + 1];
        }
        return true;
    }

    // One implicit step of length h from the current state.  Returns success.
    bool stepOnce(double h) {
        const auto n = static_cast<std::size_t>(cells);
        std::copy(c.begin(), c.end(), c_old.begin());
        std::copy(qs.begin(), qs.end(), qs_old.begin());
        for (std::size_t i = 0; i < n; ++i) trial[i] = c_old[i];

        double mass_tol = 0.0;
        for (const auto& info : cell) {
            mass_tol = std::max(mass_tol,
                                info.area * info.dx * (info.phi + info.rho * 1e-12));
        }
        mass_tol *= concentration_scale;
        mass_tol = std::max(mass_tol * 1e-13, 1e-300);

        bool converged = false;
        double last_residual = std::numeric_limits<double>::infinity();
        const int max_iter = std::max(1, config.newton_max_iterations);
        for (int iter = 0; iter < max_iter; ++iter) {
            assemble(trial.data(), h);
            if (!solveTridiagonal()) return false;
            double alpha = 1.0;
            for (std::size_t i = 0; i < n; ++i) {
                const double d = delta[i];
                if (d < 0.0) {
                    const double limit = trial[i] / (-d);
                    alpha = std::min(alpha, 0.99 * limit);
                }
            }
            if (!(alpha > 0.0)) alpha = 1e-12;
            double max_change = 0.0;
            for (std::size_t i = 0; i < n; ++i) {
                const double d = alpha * delta[i];
                trial[i] += d;
                max_change = std::max(max_change, std::fabs(d));
            }
            ++stats.newton_iterations;
            computeResidual(trial.data(), h);
            last_residual = 0.0;
            for (std::size_t i = 0; i < n; ++i) {
                last_residual = std::max(last_residual, std::fabs(residual[i]));
            }
            if (last_residual <= mass_tol) {
                converged = true;
                break;
            }
            if (max_change <= config.newton_relative_tolerance * concentration_scale &&
                last_residual <= 1e-10 * mass_scale * concentration_scale) {
                converged = true;
                break;
            }
        }
        if (!converged) {
            ++stats.newton_failures;
            return false;
        }

        for (std::size_t i = 0; i < n; ++i) {
            const auto& info = cell[i];
            const auto& layer = config.layers[static_cast<std::size_t>(info.layer)];
            const double lambda = slowLambda(static_cast<int>(i), trial[i]);
            const double e = lambda > 0.0 ? std::exp(-lambda * h) : 1.0;
            double newq = e * qs_old[i] + (1.0 - e) * layer.slow.value(trial[i]);
            if (newq < 0.0) newq = 0.0;
            c[i] = trial[i];
            qs[i] = newq;
            stats.min_concentration = std::min(stats.min_concentration, c[i]);
            stats.min_slow_sorbed = std::min(stats.min_slow_sorbed, qs[i]);
        }
        recordStep(h);
        return true;
    }

    // O(cells) bookkeeping after a step: cumulative masses plus the exact
    // layer inventories, which depend only on the current state and can be
    // reused by every snapshot at this time.
    void recordStep(double h) {
        const auto last = static_cast<std::size_t>(cells - 1);
        const double in_mass = current_flow * current_inlet_concentration * h;
        const double out_mass = current_flow * c[last] * h;
        acc.cumulative_in += in_mass;
        acc.cumulative_out += out_mass;
        acc.inlet_volume += current_flow * h;
        acc.outlet_volume += current_flow * h;
        acc.face_mass[0] += in_mass;
        acc.face_mass[static_cast<std::size_t>(cells)] += out_mass;
        for (int f = 1; f < cells; ++f) {
            const auto idx = static_cast<std::size_t>(f);
            // Net downward mass crossing this face: advective (limited
            // upstream reconstruction) plus dispersive (gradient across it).
            const double flux = advectiveFaceFlux(c.data(), f) +
                                face_conductance[idx] * (c[idx - 1] - c[idx]);
            acc.face_mass[idx] += flux * h;
        }
        updateLayerInventory();
    }

    // Layer inventories are recomputed once per accepted step instead of once
    // per snapshot: with 50,000 cells and 10,000 output times this keeps the
    // bookkeeping linear in the number of steps and makes snapshot creation
    // independent of the cell count.
    void updateLayerInventory() {
        layer_inventory.assign(config.layers.size(), LayerInventory{});
        for (int i = 0; i < cells; ++i) {
            const auto idx = static_cast<std::size_t>(i);
            const auto& info = cell[idx];
            const auto& layer = config.layers[static_cast<std::size_t>(info.layer)];
            const double vol = info.area * info.dx;
            LayerInventory& inv = layer_inventory[static_cast<std::size_t>(info.layer)];
            inv.water += vol * layer.porosity * c[idx];
            inv.fast += vol * layer.bulk_density * layer.fast.value(c[idx]);
            inv.slow += vol * layer.bulk_density * qs[idx];
        }
        current_mass = 0.0;
        for (const auto& inv : layer_inventory) current_mass += inv.total();
    }

    void saveState() {
        c_saved = c;
        qs_saved = qs;
        face_saved = acc.face_mass;
    }

    void restoreState() {
        c = c_saved;
        qs = qs_saved;
    }

    void saveAccumulators(Accumulators& out) {
        out.cumulative_in = acc.cumulative_in;
        out.cumulative_out = acc.cumulative_out;
        out.inlet_volume = acc.inlet_volume;
        out.outlet_volume = acc.outlet_volume;
        out.face_mass = acc.face_mass;
    }

    void restoreAccumulators(const Accumulators& in) {
        acc.cumulative_in = in.cumulative_in;
        acc.cumulative_out = in.cumulative_out;
        acc.inlet_volume = in.inlet_volume;
        acc.outlet_volume = in.outlet_volume;
        acc.face_mass = in.face_mass;
    }

    double inventoryTotal() const { return current_mass; }

    Snapshot makeSnapshot(double t, bool profiles) const {
        Snapshot s;
        s.time = t;
        s.effluent_concentration = c[static_cast<std::size_t>(cells - 1)];
        s.outlet_mass_rate = current_flow * s.effluent_concentration;
        s.flow = current_flow;
        s.cumulative_in = acc.cumulative_in;
        s.cumulative_out = acc.cumulative_out;
        s.inlet_volume = acc.inlet_volume;
        s.outlet_volume = acc.outlet_volume;
        s.layers = layer_inventory;
        for (const auto& inv : s.layers) {
            s.total_water += inv.water;
            s.total_fast += inv.fast;
            s.total_slow += inv.slow;
        }
        s.total_mass = s.total_water + s.total_fast + s.total_slow;
        const double discrepancy =
            (s.total_mass - initial_mass) - (acc.cumulative_in - acc.cumulative_out);
        const double reference = std::max(std::max(std::fabs(s.total_mass), std::fabs(initial_mass)),
                                          std::max(std::fabs(acc.cumulative_in),
                                                   std::fabs(acc.cumulative_out)));
        s.balance_error = std::fabs(discrepancy) / std::max(reference, 1e-300);
        s.interface_cumulative.clear();
        for (int f : plane_face) s.interface_cumulative.push_back(acc.face_mass[static_cast<std::size_t>(f)]);
        if (profiles) {
            s.has_profiles = true;
            s.x = x;
            const auto n = static_cast<std::size_t>(cells);
            s.water_concentration.resize(n);
            s.fast_sorbed.resize(n);
            s.slow_sorbed.resize(n);
            for (std::size_t i = 0; i < n; ++i) {
                const auto& layer = config.layers[static_cast<std::size_t>(cell[i].layer)];
                s.water_concentration[i] = c[i];
                s.fast_sorbed[i] = layer.fast.value(c[i]);
                s.slow_sorbed[i] = qs[i];
            }
        }
        return s;
    }

    void emit(double t) {
        const bool profile = next_profile < profile_times.size() &&
                             std::fabs(profile_times[next_profile] - t) <= 1e-12;
        Snapshot s = makeSnapshot(t, profile);
        ++next_output;
        if (profile) ++next_profile;
        if (snapshot_callback) snapshot_callback(s);
        if (profile && profile_callback) profile_callback(s);
        snapshots.push_back(std::move(s));
    }

    void emitUpTo(double t) {
        while (next_output < output_times.size() && output_times[next_output] <= t + 1e-12) {
            emit(output_times[next_output]);
        }
        while (next_profile < profile_times.size() && profile_times[next_profile] <= t + 1e-12) {
            const double pt = profile_times[next_profile];
            if (next_output < output_times.size() &&
                std::fabs(output_times[next_output] - pt) <= 1e-12) {
                break;  // emitted together with the ordinary snapshot
            }
            Snapshot s = makeSnapshot(pt, true);
            ++next_profile;
            if (snapshot_callback) snapshot_callback(s);
            if (profile_callback) profile_callback(s);
            snapshots.push_back(std::move(s));
        }
    }

    double nextEventTime(double t) const {
        double next = config.end_time;
        for (const auto& p : config.schedule) {
            if (p.time > t + 1e-15) {
                next = std::min(next, p.time);
                break;
            }
        }
        if (next_output < output_times.size() && output_times[next_output] > t + 1e-15) {
            next = std::min(next, output_times[next_output]);
        }
        if (next_profile < profile_times.size() && profile_times[next_profile] > t + 1e-15) {
            next = std::min(next, profile_times[next_profile]);
        }
        return next;
    }

    double advectiveLimit() const {
        if (current_flow <= 0.0) return std::numeric_limits<double>::infinity();
        double limit = std::numeric_limits<double>::infinity();
        for (const auto& info : cell) {
            const double u = current_flow / std::max(info.area, 1e-300);
            limit = std::min(limit, config.cfl * info.dx / u);
        }
        return limit;
    }

    double diffusiveLimit() const {
        double limit = std::numeric_limits<double>::infinity();
        for (const auto& info : cell) {
            const auto& layer = config.layers[static_cast<std::size_t>(info.layer)];
            const double u = current_flow / std::max(info.area, 1e-300);
            const double D = layer.molecular_diffusivity + layer.dispersivity * std::fabs(u);
            if (D > 0.0) limit = std::min(limit, config.diffusion_cfl * info.dx * info.dx / D);
        }
        return limit;
    }

    double initialStep(double t) const {
        double dt = nextEventTime(t) - t;
        dt = std::min(dt, advectiveLimit());
        dt = std::min(dt, diffusiveLimit());
        if (config.max_step > 0.0) dt = std::min(dt, config.max_step);
        if (!(dt > 0.0)) dt = 1e-12 * std::max(std::fabs(t), 1.0);
        return dt;
    }

    // Error measure for step doubling: maximum relative difference of the
    // mobile concentration between one full step and two half steps.
    double stepError(const std::vector<double>& a) const {
        double err = 0.0;
        const double scale = std::max(concentration_scale, 1e-300);
        for (std::size_t i = 0; i < a.size(); ++i) {
            err = std::max(err, std::fabs(a[i] - c[i]) / scale);
        }
        return err;
    }

    bool tryAdvance(double dt) {
        // Attempt A: single full step.
        saveState();
        Accumulators saved;
        saveAccumulators(saved);
        if (!stepOnce(dt)) return false;
        c_full = c;
        qs_full = qs;
        restoreState();
        restoreAccumulators(saved);
        // Attempt B: two half steps.
        if (!stepOnce(0.5 * dt)) return false;
        if (!stepOnce(0.5 * dt)) return false;
        return true;
    }

    void run() {
        double t = config.schedule.front().time;
        current_time = t;
        loadSchedule(t);
        updateFaces();
        emitUpTo(t);
        double dt = initialStep(t);
        double dt_cap = std::numeric_limits<double>::infinity();
        if (config.max_step > 0.0) dt_cap = config.max_step;
        const double tolerance = std::max(config.time_tolerance, 1e-12);
        const double growth = std::max(1.05, config.max_step_growth);
        const bool adaptive = config.adaptive_time;

        while (t < config.end_time - 1e-15) {
            const double event = nextEventTime(t);
            double remaining = event - t;
            if (!(remaining > 0.0)) {
                // Guard against floating point stalling exactly on an event.
                remaining = std::min(1e-12 * std::max(std::fabs(t), 1.0), config.end_time - t);
                if (!(remaining > 0.0)) break;
            }
            double h = std::min(dt, remaining);
            if (!adaptive) {
                // Fixed-step mode still honours the stability limits.
                h = std::min(h, advectiveLimit());
                h = std::min(h, diffusiveLimit());
            }
            if (config.max_step > 0.0) h = std::min(h, config.max_step);
            if (!(h > 0.0)) break;

            bool accepted = false;
            double error = 0.0;
            for (int attempt = 0; attempt < 80; ++attempt) {
                saveState();
                Accumulators saved;
                saveAccumulators(saved);
                if (adaptive) {
                    if (!tryAdvance(h)) {
                        restoreState();
                        restoreAccumulators(saved);
                        ++stats.rejected_steps;
                        h *= 0.5;
                        if (!(h > 0.0)) break;
                        continue;
                    }
                    error = stepError(c_full);
                } else {
                    if (!stepOnce(h)) {
                        restoreState();
                        restoreAccumulators(saved);
                        ++stats.rejected_steps;
                        h *= 0.5;
                        if (!(h > 0.0)) break;
                        continue;
                    }
                }
                if (!adaptive || error <= tolerance ||
                    h <= 1e-12 * std::max(std::fabs(t), 1.0)) {
                    accepted = true;
                    break;
                }
                restoreState();
                restoreAccumulators(saved);
                ++stats.rejected_steps;
                double shrink = 0.9 * std::sqrt(tolerance / std::max(error, 1e-300));
                shrink = std::min(0.9, std::max(0.1, shrink));
                h *= shrink;
                if (!(h > 0.0)) break;
            }
            if (!accepted) throw std::runtime_error("time step failed to converge");

            stats.min_relative_time_error =
                stats.steps == 0 ? error : std::min(stats.min_relative_time_error, error);
            stats.max_relative_time_error = std::max(stats.max_relative_time_error, error);
            t += h;
            if (config.end_time - t <= 1e-13 * std::max(1.0, config.end_time)) t = config.end_time;
            current_time = t;
            loadSchedule(t);
            updateFaces();
            ++stats.steps;
            stats.min_time_step = stats.steps == 1 ? h : std::min(stats.min_time_step, h);
            stats.max_time_step = std::max(stats.max_time_step, h);
            if (adaptive) {
                if (error <= 0.0) {
                    dt = std::min(h * growth, dt_cap);
                } else {
                    const double factor = std::min(growth, std::max(0.5, 0.9 * std::sqrt(tolerance / error)));
                    dt = h * factor;
                }
                if (dt_cap < std::numeric_limits<double>::infinity()) dt = std::min(dt, dt_cap);
            }
            emitUpTo(t);
        }
        emitUpTo(config.end_time);
        if (snapshots.empty() || snapshots.back().time < config.end_time - 1e-12) {
            Snapshot s = makeSnapshot(config.end_time, false);
            if (snapshot_callback) snapshot_callback(s);
            snapshots.push_back(std::move(s));
        }
        for (const auto& s : snapshots) {
            stats.max_balance_error = std::max(stats.max_balance_error, s.balance_error);
        }
    }
};

ColumnSolver::ColumnSolver(const Config& config) : impl_(new Impl(config)) {}

ColumnSolver::~ColumnSolver() { delete impl_; }

void ColumnSolver::setSnapshotCallback(SnapshotCallback callback) {
    impl_->snapshot_callback = std::move(callback);
}

void ColumnSolver::setProfileCallback(ProfileCallback callback) {
    impl_->profile_callback = std::move(callback);
}

void ColumnSolver::run() { impl_->run(); }

const std::vector<Snapshot>& ColumnSolver::snapshots() const noexcept { return impl_->snapshots; }

const RunStats& ColumnSolver::stats() const noexcept { return impl_->stats; }

const Config& ColumnSolver::config() const noexcept { return impl_->config; }

int ColumnSolver::cells() const noexcept { return impl_->cells; }

double ColumnSolver::initialMass() const noexcept { return impl_->initial_mass; }

double ColumnSolver::currentMass() const noexcept { return impl_->inventoryTotal(); }

double ColumnSolver::massScale() const noexcept { return impl_->mass_scale; }

double ColumnSolver::balanceError() const noexcept {
    const double stored = impl_->inventoryTotal();
    const double discrepancy = (stored - impl_->initial_mass) -
                               (impl_->acc.cumulative_in - impl_->acc.cumulative_out);
    return std::fabs(discrepancy) / std::max(impl_->mass_scale, 1e-300);
}

std::size_t ColumnSolver::workspaceBytes() const noexcept {
    const auto n = static_cast<std::size_t>(impl_->cells);
    const auto n1 = n + 1;
    std::size_t bytes = impl_->cell.size() * sizeof(Impl::CellInfo);
    bytes += impl_->plane_face.size() * sizeof(int);
    // N-length double vectors.
    const std::size_t per_cell_vectors = 20;
    bytes += per_cell_vectors * n * sizeof(double);
    // (N+1)-length double vectors: conductance, flow, mass, saved mass,
    // accumulated face mass.
    const std::size_t per_face_vectors = 5;
    bytes += per_face_vectors * n1 * sizeof(double);
    bytes += impl_->layer_inventory.size() * sizeof(LayerInventory);
    bytes += impl_->output_times.size() * sizeof(double);
    bytes += impl_->profile_times.size() * sizeof(double);
    return bytes;
}

}  // namespace fs

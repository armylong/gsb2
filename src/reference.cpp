#include "thermal/reference.hpp"
#include "thermal/angle.hpp"

#include <complex>
#include <cmath>
#include <stdexcept>

namespace thermal {

FourierProfile solveFourierUniform(const SimConfig& cfg, int n_max, int grid_points) {
    if (!cfg.regions.empty() || cfg.seam.enabled || cfg.materials.size() != 1)
        throw std::runtime_error("Fourier reference requires a single uniform material");
    if (cfg.loss.emissivity != 0.0)
        throw std::runtime_error("Fourier reference requires linear loss (emissivity=0)");
    if (cfg.belt.shape != "tophat")
        throw std::runtime_error("Fourier reference currently supports the tophat belt");

    const MaterialProps& m = cfg.materials[0];
    const double ri = cfg.r_in_m, ro = cfg.r_out_m, h = cfg.thickness_m;
    const double Ctheta = m.rho * m.cp * 0.5 * (ro * ro - ri * ri) * h;  // J/(K rad)
    const double Kc = m.k * h * std::log(ro / ri);                        // W/K
    const double Gtheta = cfg.loss.h_conv *
                           ((ro * ro - ri * ri) + h * (ri + ro));         // W/(K rad)
    const double Omega = TWO_PI / cfg.period_s;
    const double Aq = (cfg.belt.surface == "top")
        ? 0.5 * (ro * ro - ri * ri) : ro * h;                            // m^2/rad
    const double q0 = cfg.belt.flux_w_m2;
    const double th = deg2rad(cfg.belt.center_deg);
    const double hw = deg2rad(cfg.belt.half_width_deg);
    const double Ta = cfg.loss.t_ambient_K;

    // Fourier coefficients qhat_n of the per-radian source density.
    auto qhat = [&](int n) -> std::complex<double> {
        if (n == 0) return {q0 * Aq * hw / PI, 0.0};  // P/(2pi)
        const double amp = q0 * Aq * std::sin(n * hw) / (PI * n);
        return std::complex<double>(amp * std::cos(-n * th),
                                    amp * std::sin(-n * th));
    };
    auto uhat = [&](int n) -> std::complex<double> {
        const std::complex<double> denom(
            Gtheta + Kc * n * n,
            Ctheta * Omega * n);
        return qhat(n) / denom;
    };

    FourierProfile prof;
    prof.theta_deg.resize(grid_points);
    prof.T_K.resize(grid_points);
    int imax = 0;
    double tmax = -1e300;
    for (int g = 0; g < grid_points; ++g) {
        const double theta = TWO_PI * g / grid_points;
        std::complex<double> u = uhat(0);
        for (int n = 1; n <= n_max; ++n) {
            std::complex<double> term = uhat(n) *
                std::complex<double>(std::cos(n * theta), std::sin(n * theta));
            u += term + std::conj(uhat(n)) *
                std::complex<double>(std::cos(-n * theta), std::sin(-n * theta));
        }
        const double T = Ta + u.real();
        prof.theta_deg[g] = rad2deg(theta);
        prof.T_K[g] = T;
        if (T > tmax) { tmax = T; imax = g; }
    }

    // Parabolic sub-grid peak (circular).
    const double y0 = prof.T_K[imax];
    const double ym = prof.T_K[(imax - 1 + grid_points) % grid_points];
    const double yp = prof.T_K[(imax + 1) % grid_points];
    const double denom = ym - 2.0 * y0 + yp;
    double delta = 0.0;
    if (std::fabs(denom) > 1e-30)
        delta = std::max(-1.0, std::min(1.0, 0.5 * (ym - yp) / denom));
    const double stepDeg = 360.0 / grid_points;
    prof.peak_angle_deg = norm360((imax + delta) * stepDeg);
    prof.peak_T_K = y0 + 0.5 * (ym - 2.0 * y0 + yp) * delta * delta;
    return prof;
}

FieldPeak solverLabFieldPeak(const RunResult& res) {
    const SimConfig& c = res.cfg;
    const int N = res.N;
    const double da = TWO_PI / N;
    // At the final cycle boundary the accumulated rotation is an integer
    // number of turns, so lab angle of cell j centre = table centre + mount.
    std::vector<double> labDeg(N);
    int imax = 0;
    for (int j = 0; j < N; ++j) {
        const double aTable = rad2deg((j + 0.5) * da);
        labDeg[j] = norm360(aTable + c.mount_deg);
        if (res.T[j] > res.T[imax]) imax = j;
    }
    const double y0 = res.T[imax];
    const double ym = res.T[(imax - 1 + N) % N];
    const double yp = res.T[(imax + 1) % N];
    const double denom = ym - 2.0 * y0 + yp;
    double delta = 0.0;
    if (std::fabs(denom) > 1e-30)
        delta = std::max(-1.0, std::min(1.0, 0.5 * (ym - yp) / denom));
    const double stepDeg = 360.0 / N;
    FieldPeak pk;
    // Peak index coordinate in the cell-centre angle grid (centres at
    // (j+0.5)*step in table frame; adding mount rotates to lab).
    pk.angle_deg = norm360((imax + 0.5 + delta) * stepDeg + c.mount_deg);
    pk.T_K = y0;
    return pk;
}

ProfileCompare compareUniformProfiles(const RunResult& res,
                                      const FourierProfile& ref) {
    ProfileCompare cmp;
    const int Q = static_cast<int>(ref.theta_deg.size());
    double se = 0.0;
    for (int g = 0; g < Q; ++g) {
        const double Ts = sampleFieldPeriodic(res.T, res.N, TWO_PI / res.N,
                                              ref.theta_deg[g] - res.cfg.mount_deg);
        const double d = Ts - ref.T_K[g];
        cmp.max_abs_T_K = std::max(cmp.max_abs_T_K, std::fabs(d));
        se += d * d;
    }
    cmp.rms_T_K = std::sqrt(se / Q);
    FieldPeak sp = solverLabFieldPeak(res);
    cmp.peak_angle_err_deg = angleErrorDeg(sp.angle_deg, ref.peak_angle_deg);
    cmp.peak_T_rel_err = std::fabs(sp.T_K - ref.peak_T_K) / ref.peak_T_K;
    return cmp;
}

}  // namespace thermal

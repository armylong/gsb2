// models.cpp — built-in reaction kinetics and initial conditions.
#include "models.hpp"
#include <random>

namespace rd {

namespace {

void setBaseline(Vec& u, const Grid& g, int ns, const Vec& base) {
    u.assign(static_cast<size_t>(g.nNodes()) * ns, 0.0);
    for (int id = 0; id < g.nNodes(); ++id)
        for (int s = 0; s < ns; ++s)
            u[static_cast<size_t>(id) * ns + s] =
                base[std::min(s, static_cast<int>(base.size()) - 1)];
}

void addUniformNoise(Vec& u, const Grid& g, int ns, double amp, uint64_t seed) {
    if (amp <= 0.0) return;
    std::mt19937_64 rng(seed);
    std::uniform_real_distribution<double> dist(-amp, amp);
    for (int id = 0; id < g.nNodes(); ++id)
        for (int s = 0; s < ns; ++s)
            u[static_cast<size_t>(id) * ns + s] += dist(rng);
}

// Seed a localized patch (square or circle) with a two-species state.
void seedPatch(Vec& u, const Grid& g, int ns, const Config& cfg,
               double uPatch, double vPatch) {
    const std::string shape = cfg.getStr("seed_shape", "square");
    const double cx = cfg.getDouble("seed_x", 0.5) * g.Lx;
    const double cy = cfg.getDouble("seed_y", 0.5) * g.Ly;
    const double half = cfg.getDouble("seed_half", 0.06) * std::min(g.Lx, g.Ly);
    const double rad = cfg.getDouble("seed_radius", 0.08) * std::min(g.Lx, g.Ly);
    const double amp = cfg.getDouble("seed_noise", 0.05);
    uint64_t seed = static_cast<uint64_t>(cfg.getInt("seed", 12345));
    std::mt19937_64 rng(seed + 777);
    std::uniform_real_distribution<double> dist(-amp, amp);

    for (int i = 0; i < g.nx; ++i) {
        for (int j = 0; j < g.ny; ++j) {
            double x = g.x(i), y = g.y(j);
            bool inside;
            if (shape == "circle" || shape == "disk") {
                double dx = x - cx, dy = y - cy;
                inside = (dx * dx + dy * dy) <= rad * rad;
            } else {
                inside = std::fabs(x - cx) <= half && std::fabs(y - cy) <= half;
            }
            if (!inside) continue;
            int b = g.id(i, j) * ns;
            u[b + 0] = uPatch + dist(rng);
            if (ns > 1) u[b + 1] = vPatch + dist(rng);
            for (int s = 2; s < ns; ++s) u[b + s] = 0.0;
        }
    }
}

// Smooth sinusoidal perturbation (used by the conservation showcase).
void smoothInit(Vec& u, const Grid& g, int ns, const Config& cfg) {
    Vec base = cfg.getVec("u0", {1.0, 0.0});
    setBaseline(u, g, ns, base);
    double amp0 = cfg.getDouble("smooth_amp_u", 0.25);
    double amp1 = cfg.getDouble("smooth_amp_v", 0.15);
    for (int i = 0; i < g.nx; ++i) {
        for (int j = 0; j < g.ny; ++j) {
            double xn = g.x(i) / g.Lx;
            double yn = g.y(j) / g.Ly;
            int b = g.id(i, j) * ns;
            u[b + 0] += amp0 * std::sin(2.0 * PI * xn) * std::sin(2.0 * PI * yn);
            if (ns > 1)
                u[b + 1] += amp1 * std::cos(2.0 * PI * xn) * std::cos(2.0 * PI * yn);
        }
    }
}

void genericInit(const Model& m, const Grid& g, const Config& cfg, Vec& u) {
    const std::string init = cfg.getStr("init", "noise");
    uint64_t seed = static_cast<uint64_t>(cfg.getInt("seed", 12345));
    double noise = cfg.getDouble("noise_amp", 0.0);

    if (init == "gs_seed") {
        setBaseline(u, g, m.ns, {1.0, 0.0});
        seedPatch(u, g, m.ns, cfg, 0.5, 0.25);
        addUniformNoise(u, g, m.ns, noise > 0 ? noise : 0.01, seed);
        return;
    }
    if (init == "patch") {
        Vec base = cfg.getVec("u0", {0.0, 0.0});
        setBaseline(u, g, m.ns, base);
        seedPatch(u, g, m.ns, cfg,
                   cfg.getDouble("patch_u", 1.0), cfg.getDouble("patch_v", 1.0));
        addUniformNoise(u, g, m.ns, noise, seed);
        return;
    }
    if (init == "smooth") {
        smoothInit(u, g, m.ns, cfg);
        addUniformNoise(u, g, m.ns, noise, seed);
        return;
    }
    if (init == "circle") {
        Vec base = cfg.getVec("u0", {-1.0});
        setBaseline(u, g, m.ns, base);
        seedPatch(u, g, m.ns, cfg, cfg.getDouble("patch_u", 1.0),
                  cfg.getDouble("patch_v", 1.0));
        return;
    }
    // "uniform" / "noise" / default: baseline per species plus optional noise.
    Vec base = cfg.getVec("u0", {0.0, 0.0});
    setBaseline(u, g, m.ns, base);
    addUniformNoise(u, g, m.ns, noise, seed);
}

// ---------------------------------------------------------------------------
// Gray-Scott:  u_t = Du dL u - u v^2 + F(1-u)
//              v_t = Dv dL v + u v^2 - (F+k) v
// `reaction_scale` multiplies the whole kinetics (stiffness knob).
// ---------------------------------------------------------------------------
struct GrayScottModel : Model {
    double Du, Dv, F, k, rs;
    explicit GrayScottModel(const Config& c)
        : Du(c.getDouble("Du", 0.05)), Dv(c.getDouble("Dv", 0.025)),
          F(c.getDouble("F", 0.037)), k(c.getDouble("k", 0.060)),
          rs(c.getDouble("reaction_scale", 1.0)) {
        name = "gray_scott";
        ns = 2;
        species = {"u", "v"};
    }
    Vec diffusivity() const override { return {Du, Dv}; }
    void reaction(const double* u, double, double, double, double* f) const override {
        double U = u[0], V = u[1];
        double uv2 = U * V * V;
        f[0] = rs * (-uv2 + F * (1.0 - U));
        f[1] = rs * (uv2 - (F + k) * V);
    }
    void reactionJac(const double* u, double, double, double, double* J) const override {
        double U = u[0], V = u[1];
        J[0] = rs * (-V * V - F);
        J[1] = rs * (-2.0 * U * V);
        J[2] = rs * (V * V);
        J[3] = rs * (2.0 * U * V - (F + k));
    }
    void initialize(const Grid& g, const Config& c, Vec& u) const override {
        genericInit(*this, g, c, u);
    }
};

// ---------------------------------------------------------------------------
// Brusselator: u_t = Du dL u + A - (B+1)u + u^2 v
//              v_t = Dv dL v + B u - u^2 v
// ---------------------------------------------------------------------------
struct BrusselatorModel : Model {
    double Du, Dv, A, B, rs;
    explicit BrusselatorModel(const Config& c)
        : Du(c.getDouble("Du", 0.08)), Dv(c.getDouble("Dv", 0.4)),
          A(c.getDouble("A", 2.0)), B(c.getDouble("B", 4.6)),
          rs(c.getDouble("reaction_scale", 1.0)) {
        name = "brusselator";
        ns = 2;
        species = {"u", "v"};
    }
    Vec diffusivity() const override { return {Du, Dv}; }
    void reaction(const double* u, double, double, double, double* f) const override {
        double U = u[0], V = u[1];
        double u2v = U * U * V;
        f[0] = rs * (A - (B + 1.0) * U + u2v);
        f[1] = rs * (B * U - u2v);
    }
    void reactionJac(const double* u, double, double, double, double* J) const override {
        double U = u[0], V = u[1];
        J[0] = rs * (-(B + 1.0) + 2.0 * U * V);
        J[1] = rs * (U * U);
        J[2] = rs * (B - 2.0 * U * V);
        J[3] = rs * (-U * U);
    }
    void initialize(const Grid& g, const Config& c, Vec& u) const override {
        Config cc = c;
        if (!cc.has("u0")) cc.kv["u0"] = fmtDouble(A) + "," + fmtDouble(B / A);
        if (!cc.has("init")) cc.kv["init"] = "noise";
        if (!cc.has("noise_amp")) cc.kv["noise_amp"] = "0.02";
        genericInit(*this, g, cc, u);
    }
};

// ---------------------------------------------------------------------------
// Schnakenberg (activator-substrate):
//   u_t = Du dL u + a - u + u^2 v
//   v_t = Dv dL v + b - u^2 v
// ---------------------------------------------------------------------------
struct SchnakenbergModel : Model {
    double Du, Dv, a, b, rs;
    explicit SchnakenbergModel(const Config& c)
        : Du(c.getDouble("Du", 0.05)), Dv(c.getDouble("Dv", 1.0)),
          a(c.getDouble("a", 0.1)), b(c.getDouble("b", 0.9)),
          rs(c.getDouble("reaction_scale", 1.0)) {
        name = "schnakenberg";
        ns = 2;
        species = {"u", "v"};
    }
    Vec diffusivity() const override { return {Du, Dv}; }
    void reaction(const double* u, double, double, double, double* f) const override {
        double U = u[0], V = u[1];
        double u2v = U * U * V;
        f[0] = rs * (a - U + u2v);
        f[1] = rs * (b - u2v);
    }
    void reactionJac(const double* u, double, double, double, double* J) const override {
        double U = u[0], V = u[1];
        J[0] = rs * (-1.0 + 2.0 * U * V);
        J[1] = rs * (U * U);
        J[2] = rs * (-2.0 * U * V);
        J[3] = rs * (-U * U);
    }
    void initialize(const Grid& g, const Config& c, Vec& u) const override {
        double ust = a + b;
        double vst = b / (ust * ust);
        Config cc = c;
        if (!cc.has("u0")) cc.kv["u0"] = fmtDouble(ust) + "," + fmtDouble(vst);
        if (!cc.has("init")) cc.kv["init"] = "noise";
        if (!cc.has("noise_amp")) cc.kv["noise_amp"] = "0.05";
        genericInit(*this, g, cc, u);
    }
};

// ---------------------------------------------------------------------------
// Fitzhugh-Nagumo excitable medium:
//   u_t = Du dL u + u - u^3/3 - v + I
//   v_t = Dv dL v + eps*(u + a - b v)
// ---------------------------------------------------------------------------
struct FHNModel : Model {
    double Du, Dv, a, b, eps, I, rs;
    explicit FHNModel(const Config& c)
        : Du(c.getDouble("Du", 0.02)), Dv(c.getDouble("Dv", 0.0)),
          a(c.getDouble("a", 0.0)), b(c.getDouble("b", 0.5)),
          eps(c.getDouble("eps", 0.04)), I(c.getDouble("I", 0.0)),
          rs(c.getDouble("reaction_scale", 1.0)) {
        name = "fitzhugh_nagumo";
        ns = 2;
        species = {"u", "v"};
    }
    Vec diffusivity() const override { return {Du, Dv}; }
    void reaction(const double* u, double, double, double, double* f) const override {
        double U = u[0], V = u[1];
        f[0] = rs * (U - U * U * U / 3.0 - V + I);
        f[1] = rs * (eps * (U + a - b * V));
    }
    void reactionJac(const double* u, double, double, double, double* J) const override {
        double U = u[0];
        J[0] = rs * (1.0 - U * U);
        J[1] = rs * (-1.0);
        J[2] = rs * (eps);
        J[3] = rs * (-eps * b);
    }
    void initialize(const Grid& g, const Config& c, Vec& u) const override {
        Config cc = c;
        if (!cc.has("init")) cc.kv["init"] = "patch";
        if (!cc.has("u0")) cc.kv["u0"] = "-0.5,-0.3";
        if (!cc.has("patch_u")) cc.kv["patch_u"] = "1.2";
        if (!cc.has("patch_v")) cc.kv["patch_v"] = "0.0";
        if (!cc.has("seed_half")) cc.kv["seed_half"] = "0.10";
        genericInit(*this, g, cc, u);
    }
};

// ---------------------------------------------------------------------------
// Reversible two-species network A <-> B with stiffness K:
//   u_t = Du dL u - K (u - v)
//   v_t = Dv dL v + K (u - v)
// Reaction conserves u+v exactly; with Neumann/periodic diffusion the whole
// system conserves total mass to machine precision. K is the stiffness knob
// used by the convergence/stress/benchmark experiments.
// ---------------------------------------------------------------------------
struct ReversibleModel : Model {
    double Du, Dv, K;
    explicit ReversibleModel(const Config& c)
        : Du(c.getDouble("Du", 0.2)), Dv(c.getDouble("Dv", 0.2)),
          K(c.getDouble("K", 1.0e4)) {
        name = "reversible";
        ns = 2;
        species = {"u", "v"};
    }
    Vec diffusivity() const override { return {Du, Dv}; }
    void reaction(const double* u, double, double, double, double* f) const override {
        double r = K * (u[0] - u[1]);
        f[0] = -r;
        f[1] = r;
    }
    void reactionJac(const double*, double, double, double, double* J) const override {
        J[0] = -K;
        J[1] = K;
        J[2] = K;
        J[3] = -K;
    }
    void initialize(const Grid& g, const Config& c, Vec& u) const override {
        const std::string init = c.getStr("init", "smooth");
        Config cc = c;
        if (!cc.has("init")) cc.kv["init"] = init;
        if (!cc.has("u0")) cc.kv["u0"] = "1.0,0.0";
        genericInit(*this, g, cc, u);
    }
};

} // namespace

std::unique_ptr<Model> makeModel(const Config& cfg) {
    std::string kind = cfg.getStr("case", "gray_scott");
    std::transform(kind.begin(), kind.end(), kind.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    if (kind == "gray_scott" || kind == "gs")
        return std::make_unique<GrayScottModel>(cfg);
    if (kind == "brusselator" || kind == "brussel")
        return std::make_unique<BrusselatorModel>(cfg);
    if (kind == "schnakenberg" || kind == "schnak")
        return std::make_unique<SchnakenbergModel>(cfg);
    if (kind == "fitzhugh_nagumo" || kind == "fhn" || kind == " FitzHugh")
        return std::make_unique<FHNModel>(cfg);
    if (kind == "reversible" || kind == "reversible_reaction" || kind == "ab")
        return std::make_unique<ReversibleModel>(cfg);
    fail("unknown case/model '" + kind +
         "': supported: gray_scott, brusselator, schnakenberg, fitzhugh_nagumo, "
         "reversible");
}

void fillRandomNoise(Vec& u, const Grid& g, int ns, double amp, uint64_t seed) {
    addUniformNoise(u, g, ns, amp, seed);
}

} // namespace rd

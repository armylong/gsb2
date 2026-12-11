#include "input.h"
#include <cmath>
#include <fstream>
#include <sstream>
#include <stdexcept>

namespace heat1d {

double Case::total_thickness() const {
    double L = 0.0;
    for (const auto& l : layers) L += l.thickness;
    return L;
}

double BC::eval(double t) const {
    const double pi = 3.14159265358979323846;
    if (mode == "sine")
        return v0 + v1 * std::sin(2.0 * pi * t / v2);
    if (mode == "step")
        return t < v2 ? v0 : v1;
    if (mode == "pulse") // t ∈ [v1, v2) 时为 v0，否则为 0
        return (t >= v1 && t < v2) ? v0 : 0.0;
    return v0; // const
}

namespace {

std::vector<std::string> tokenize(const std::string& line) {
    std::vector<std::string> tok;
    std::istringstream iss(line);
    std::string w;
    while (iss >> w) tok.push_back(w);
    return tok;
}

BCType parse_bc_type(const std::string& s) {
    if (s == "dirichlet" || s == "temp") return BCType::DIRICHLET;
    if (s == "flux")                      return BCType::FLUX;
    if (s == "insulated" || s == "adiabatic") return BCType::INSULATED;
    if (s == "robin" || s == "convection")    return BCType::ROBIN;
    throw std::runtime_error("unknown boundary type: " + s);
}

// 解析边界行：bc left <type> [mode] v0 [v1 v2]
// Robin: bc left robin h [mode] v0 [v1 v2]
BC parse_bc(const std::vector<std::string>& tok) {
    BC b;
    b.type = parse_bc_type(tok[2]);
    size_t p = 3;
    if (b.type == BCType::ROBIN) {
        b.h = std::stod(tok[p++]);
    }
    // 下一个 token 若为字母开头则是模式名
    if (p < tok.size() && std::isalpha(static_cast<unsigned char>(tok[p][0])))
        b.mode = tok[p++];
    if (p < tok.size()) b.v0 = std::stod(tok[p++]);
    if (p < tok.size()) b.v1 = std::stod(tok[p++]);
    if (p < tok.size()) b.v2 = std::stod(tok[p++]);
    if (b.type == BCType::INSULATED) { b.mode = "const"; b.v0 = 0.0; }
    return b;
}

} // namespace

Case parse_input(const std::string& path) {
    std::ifstream in(path);
    if (!in) throw std::runtime_error("cannot open input: " + path);

    Case c;
    std::string line;
    int lineno = 0;
    while (std::getline(in, line)) {
        ++lineno;
        auto pos = line.find('#');
        if (pos != std::string::npos) line.erase(pos);
        auto tok = tokenize(line);
        if (tok.empty()) continue;

        auto fail = [&](const std::string& msg) {
            throw std::runtime_error(path + ":" + std::to_string(lineno)
                                     + ": " + msg);
        };
        try {
            const std::string& k = tok[0];
            if (k == "title") {
                // 取第一个引号与最后一个引号之间的内容；无引号则拼接其余 token
                const auto q1 = line.find('"');
                if (q1 != std::string::npos) {
                    const auto q2 = line.rfind('"');
                    c.title = (q2 > q1) ? line.substr(q1 + 1, q2 - q1 - 1)
                                        : line.substr(q1 + 1);
                } else if (tok.size() > 1) {
                    c.title = tok[1];
                }
            } else if (k == "layer") {
                // layer thickness k rho_c [n_cells] [stretch] [qv]
                if (tok.size() < 4) fail("layer needs >= 3 numbers");
                Layer L;
                L.thickness = std::stod(tok[1]);
                L.k         = std::stod(tok[2]);
                L.rho_c     = std::stod(tok[3]);
                if (tok.size() > 4) L.n_cells = std::stoi(tok[4]);
                if (tok.size() > 5) L.stretch = std::stod(tok[5]);
                if (tok.size() > 6) L.qv = std::stod(tok[6]);
                c.layers.push_back(L);
            } else if (k == "bc") {
                if (tok.size() < 3) fail("bc needs side and type");
                if (tok[1] == "left")       c.left = parse_bc(tok);
                else if (tok[1] == "right") c.right = parse_bc(tok);
                else fail("bc side must be left/right");
            } else if (k == "dt")       c.dt = std::stod(tok[1]);
            else if (k == "t_end")      c.t_end = std::stod(tok[1]);
            else if (k == "theta")      c.theta = std::stod(tok[1]);
            else if (k == "T_init")     c.T_init = std::stod(tok[1]);
            else if (k == "steady_start") c.steady_start = (tok[1] != "0");
            else if (k == "steady")     c.steady = (tok[1] != "0");
            else if (k == "snapshots")  c.n_snapshots = std::stoi(tok[1]);
            else if (k == "out_snapshot") c.snapshot_path = tok[1];
            else if (k == "out_energy")   c.energy_path = tok[1];
            else fail("unknown keyword: " + k);
        } catch (const std::exception& e) {
            fail(std::string("parse error: ") + e.what());
        }
    }

    if (c.layers.empty())
        throw std::runtime_error("input has no layer definitions");
    // 未指定网格数时默认每层 4 个单元
    for (auto& L : c.layers)
        if (L.n_cells <= 0) L.n_cells = 4;
    if (!(c.theta >= 0.0 && c.theta <= 1.0))
        throw std::runtime_error("theta must be in [0,1]");
    if (!c.steady && (!(c.dt > 0.0) || !(c.t_end > 0.0)))
        throw std::runtime_error("transient case needs positive dt and t_end");
    return c;
}

} // namespace heat1d

#include "output.h"
#include <fstream>
#include <iomanip>
#include <iostream>

namespace heat1d {

void write_snapshot(const Solver& s, const std::string& path) {
    std::ofstream out(path);
    if (!out) throw std::runtime_error("cannot write snapshot: " + path);
    out << "x,T,layer\n";
    out << std::setprecision(10);
    const auto& m = s.mesh();
    const auto& T = s.temperature();
    for (int i = 0; i < m.n; ++i)
        out << m.xc[i] << ',' << T[i] << ',' << m.layer_of[i] << '\n';
}

void write_energy_log(const Solver& s, const std::string& path) {
    std::ofstream out(path);
    if (!out) throw std::runtime_error("cannot write energy log: " + path);
    out << "t,E,q_left,q_right,cum_input,balance_res\n";
    out << std::setprecision(10);
    for (const auto& r : s.energy_log()) {
        out << r.t << ',' << r.E << ',' << r.q_left << ',' << r.q_right
            << ',' << r.cum_input << ',' << r.balance_res << '\n';
    }
}

void print_summary(const Solver& s) {
    const auto& m = s.mesh();
    const auto& log = s.energy_log();
    std::cout << "cells=" << m.n
              << "  T range=[" << s.T_min_seen() << ", " << s.T_max_seen() << "]\n";
    if (!log.empty()) {
        const auto& last = log.back();
        std::cout << "t=" << last.t
                  << "  E=" << last.E
                  << "  qL=" << last.q_left
                  << "  qR=" << last.q_right
                  << "  balance_res=" << last.balance_res << '\n';
    }
}

} // namespace heat1d

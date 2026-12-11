#pragma once
#include "solver.h"
#include <string>

namespace heat1d {

// 写温度快照 CSV：x, T, layer
void write_snapshot(const Solver& s, const std::string& path);

// 写能量收支 CSV：t, E, q_left, q_right, cum_input, balance_res
void write_energy_log(const Solver& s, const std::string& path);

// 控制台摘要
void print_summary(const Solver& s);

} // namespace heat1d

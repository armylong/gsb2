#pragma once
#include <string>

#include "beam/solver.hpp"

namespace beam {
// JSON front-end used by the CLI and tests.
bool problemFromJson(const std::string& text, Problem& pb, std::string& err);
std::string solutionToJson(const Problem& pb, const Solution& sol);
std::string problemToJson(const Problem& pb);
}  // namespace beam

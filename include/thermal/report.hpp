#pragma once

#include "thermal/solver.hpp"
#include <string>

namespace thermal {

/// Write ledger CSV, long-format trace CSV and a JSON summary into out_dir.
/// `tag` is used as a file-name suffix. Returns the summary JSON text.
std::string writeRunOutputs(const RunResult& res, const std::string& out_dir,
                            const std::string& tag);

/// Small JSON string escaper.
std::string jsonEscape(const std::string& s);

}  // namespace thermal

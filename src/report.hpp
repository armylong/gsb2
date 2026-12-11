// Report serialization: machine-readable JSON and a human-readable text report.
#pragma once

#include "engine.hpp"

#include <string>

namespace pcal {

Json buildReportJson(const JobConfig& cfg, const JobResult& result);
std::string renderTextReport(const JobConfig& cfg, const JobResult& result);

}  // namespace pcal

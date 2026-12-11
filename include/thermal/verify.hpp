#pragma once

#include <string>

namespace thermal {

struct VerifyOptions {
    bool quick = false;
    std::string out_dir = "output/verify";
    std::string config_dir;  // optional override for shipped configs
};

/// Run the full acceptance / verification battery.  Prints a human-readable
/// report and writes verify_report.json into out_dir.  Returns 0 iff every
/// gate passes.
int runVerify(const VerifyOptions& opt);

/// Run two configurations that must describe the same physical experiment
/// under different angle numberings and compare sequences + ledger.
int runEquivalence(const std::string& configA, const std::string& configB,
                   const std::string& outDir);

}  // namespace thermal

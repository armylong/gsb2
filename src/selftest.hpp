// Built-in verification: randomized accuracy, 95% interval coverage over many
// known-truth calibrations, identifiability geometry, coordinate-scale
// invariance and batch/order independence. No external dependencies.
#pragma once

#include <cstdint>

namespace pcal {

// Runs all self tests. Returns 0 when every assertion passes.
int runSelfTests(int mcRuns, uint64_t seed);

}  // namespace pcal

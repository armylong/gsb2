#pragma once

#include <string>

namespace mem {
// Compute the lowest generalized eigenfrequencies of the clamped membrane
// (K phi = lambda M phi) via block subspace iteration with a sparse K
// factorization. Prints a table and returns a process exit code.
int runEigen(const std::string& configPath, int modes);
}  // namespace mem

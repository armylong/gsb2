#pragma once
// experiments.hpp — high-level commands: built-in self test, convergence
// study, performance benchmark, pattern gallery, phase-field demo and the
// generic config-file runner.
#include "rd_common.hpp"

namespace rd {

// --- command entry points (return process exit code) ---
int cmdSelftest(bool quick);
int cmdConvergence(bool quick);
int cmdBench();
int cmdPatterns(bool quick);
int cmdPhaseField(bool quick);
int cmdStress();
int cmdRun(const std::string& configPath, const std::vector<std::string>& overrides,
           const std::string& outDir);

// --- reusable pieces ---
// Randomized oracle checks for the banded/Thomas/cyclic/dense linear algebra.
// Returns the number of failed checks (0 = all pass).
int runLinalgTests();

// Resolve a path relative to the current working directory or, if that does
// not exist, relative to the repository root inferred from the executable.
std::string resolveRepoPath(const std::string& rel);

// Run one simulation from a fully parsed Config; writes diagnostics and
// snapshots into outDir. Returns 0 on success.
int runSimulation(const Config& cfg, const std::string& outDir);

} // namespace rd

#pragma once

#include "config.hpp"
#include <string>
#include <vector>
#include <cstdint>

namespace mem {

struct FreqReport {
  int index = 0;
  double fHz = 0.0;
  std::string status;        // ok | factorization_failed | nonfinite_solution | ...
  std::string message;
  double relResidual = 0.0;
  long long resultRows = 0;  // probe rows written for this frequency
  double maxDofAmp = 0.0;    // max |W| over all free DOFs and cases
};

struct BatchReport {
  std::string name;
  std::string outDir;
  int nFrequencies = 0;
  int nOk = 0;
  int nFailed = 0;
  int nCases = 0;            // max number of cases across entries
  int nProbes = 0;
  int nPairs = 0;
  long long resultRows = 0;
  long long pairRows = 0;
  double elapsedSec = 0.0;
  long long peakRssRaw = 0;  // getrusage ru_maxrss
  std::string rssUnits;      // "bytes" (macOS) or "kilobytes" (Linux)
  double peakRssMib = 0.0;
  int nDof = 0;
  int nCells = 0;
  int nUsedNodes = 0;
  int nClampedNodes = 0;
  double hMin = 0.0, hMax = 0.0;
  std::vector<FreqReport> freqs;
  std::vector<std::string> files;
  bool allOk() const { return nFailed == 0; }
};

// Run the full sweep batch: build mesh + element data once, solve every
// frequency (all its load cases with one factorization), stream CSV outputs,
// and write summary.json. A single frequency failure is recorded and the next
// frequency is still processed. Fatal setup errors throw ConfigError/
// std::runtime_error.
BatchReport runBatch(const Config& cfg, const std::string& outDir);

// Peak resident set size of this process via getrusage (platform units).
long long peakRssBytesApprox();

}  // namespace mem

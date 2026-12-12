// Packed problem blob reader/writer.  See README.md, section "Blob format".
#ifndef CHAINOPT_BLOB_H
#define CHAINOPT_BLOB_H

#include <cstddef>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace chainopt {

constexpr uint32_t kMagic = 0x504f4743u;  // bytes 'C','G','O','P'
constexpr uint32_t kVersion = 2;

// One selectable (machine, duration, cost) alternative for one operation.
struct Option {
  int32_t machine = 0;   // index into machines
  int32_t duration = 0;  // positive, in minutes
  int64_t cost = 0;      // >= 0
};

// Per-machine availability.
//   period > 0:  `intervals` repeat every `period` minutes; each interval must
//                lie in [0, period).  No intervals means "never available".
//   period == 0: no repetition.  No intervals means "always available"; one
//                interval means available only inside that absolute interval.
struct MachineSpec {
  int64_t period = 0;
  std::vector<std::pair<int64_t, int64_t>> intervals;
};

// One allowed connection between consecutive operations: the upstream
// operation ran on `from`, the downstream one runs on `to`, and at least
// `gap` minutes pass between upstream finish and downstream start.
struct Transition {
  int32_t from = 0;
  int32_t to = 0;
  int64_t gap = 0;
};

struct Problem {
  int64_t start = 0;     // default start (co_earliest_finish / co_min_cost)
  int64_t deadline = 0;  // default deadline (same)
  std::vector<MachineSpec> machines;
  std::vector<std::vector<Option>> ops;
  // When false, every machine pair may follow every other machine with a
  // zero gap.  When true, `transitions` lists every allowed pair; a pair that
  // is absent is forbidden, and an empty list forbids every boundary.
  bool transitionsExplicit = false;
  std::vector<Transition> transitions;
};

class BlobError : public std::runtime_error {
 public:
  explicit BlobError(const std::string& m) : std::runtime_error(m) {}
};

// Parse and validate a packed blob.  Throws BlobError on malformed input.
Problem parse_blob(const void* data, size_t len);

// Serialize a problem to a packed blob.
std::vector<uint8_t> encode_blob(const Problem& p);

}  // namespace chainopt

#endif  // CHAINOPT_BLOB_H

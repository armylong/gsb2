// Core solver.  Immutable after build; query batches run concurrently.
#ifndef CHAINOPT_ENGINE_H
#define CHAINOPT_ENGINE_H

#include <cstdint>
#include <limits>
#include <string>
#include <vector>

#include "blob.h"
#include "chainopt/chainopt.h"

namespace chainopt {

constexpr int64_t kInf = (std::numeric_limits<int64_t>::max)() / 4;
constexpr int64_t kMaxTime = int64_t(1) << 52;

enum Status : uint8_t {
  kOk = 0,
  kEmptyChain = 1,
  kNoFeasibleChain = 2,
  kNoPathInWindow = 3,
  kInvalidInput = 4,
  kResourceLimit = 5,
};

enum Reason : uint8_t {
  kReasonNone = 0,
  kReasonDependency = 1,
  kReasonNoUsableOption = 2,
  kReasonStart = 3,
  kReasonDeadline = 4,
};

// One Pareto-optimal partial chain ending with `option`.  After a layer is
// ranked, a label's index equals its lexicographic rank, so `parent` doubles
// as the parent rank for deterministic tie-breaking.  24 bytes.
struct Label {
  int64_t finish;
  int64_t cost;
  int32_t parent;  // index into the previous layer, -1 on the first layer
  int32_t option;  // global option id
  int32_t first;   // global option id of the chain's first operation
};

struct Candidate {
  int64_t finish;
  int64_t cost;
  int32_t parent;
  int32_t option;
  int32_t first;
};

struct QueryResult {
  uint8_t status = kNoPathInWindow;
  uint8_t reason = kReasonNone;
  int64_t cost = -1;
  int64_t finish = -1;
  int64_t bestFinish = -1;  // earliest possible finish, deadline ignored
  int32_t first = -1;
  int32_t last = -1;
  int32_t conflictOp = -1;
};

struct EngineStats {
  int64_t groups = 0;
  int64_t layers = 0;
  int64_t labelsKept = 0;
  int64_t labelsDropped = 0;
  int64_t maxFrontier = 0;
  int64_t tableBytes = 0;
  int64_t conflicts = 0;
};

class Engine {
 public:
  static Engine* build(const Problem& p, const co_options* opts,
                       std::string* err);
  ~Engine() = default;

  int64_t numOps() const { return numOps_; }
  int64_t numOptions() const { return static_cast<int64_t>(optOption_.size()); }
  int64_t numMachines() const { return numMachines_; }
  int64_t numBoundaries() const { return numOps_ > 0 ? numOps_ - 1 : 0; }
  int64_t defaultStart() const { return start_; }
  int64_t defaultDeadline() const { return deadline_; }
  int32_t structuralConflict() const { return structuralConflict_; }
  uint8_t structuralReason() const { return structuralReason_; }
  int64_t memoryBudget() const { return memoryBudget_; }
  int64_t maxLabels() const { return maxLabels_; }
  int32_t threads() const { return threads_; }
  bool periodicMode() const { return periodic_; }
  int64_t period() const { return shiftPeriod_; }

  // Answers n (start, deadline) queries.  Output has room for n results.
  // Thread-safe and deterministic: the answer never depends on the number of
  // worker threads or on batching.
  void runBatch(const int64_t* starts, const int64_t* deadlines, int64_t n,
                QueryResult* out, EngineStats* stats) const;

  // Reconstructs one canonical chain.  Returns 0 or a negative co_error.
  int explain(int64_t start, int64_t deadline, int32_t* out, int64_t capacity,
              int64_t* outLen) const;

  // Earliest finish / minimum cost from the blob's default start, deadline
  // ignored.  Return -1 when no chain exists.
  int64_t earliestFinish(Reason* why) const;
  int64_t minCost() const;

 private:
  struct MachineView {
    int64_t period = 0;
    bool always = false;
    bool never = false;
    std::vector<int64_t> wa, wb;
  };

  struct OptionView {
    int32_t machine;
    int32_t duration;
    int64_t cost;
  };

  struct Workspace {
    std::vector<Candidate> cand;
    std::vector<Label> layer;
    std::vector<Label> final;
    std::vector<Label> hist;
    std::vector<int64_t> histOff;
    std::vector<int32_t> grouped;
    std::vector<int32_t> machineOff;
  };

  Engine() = default;
  bool init(const Problem& p, const co_options* opts, std::string* err);
  void detectStructural();

  int64_t nextStart(int32_t machine, int64_t ready, int64_t dur) const;
  int64_t gapOf(int32_t from, int32_t to) const;

  // Forward DP from `baseStart`, deadline cut off at kMaxTime.  On kOk the
  // final frontier is in ws.layer.  Never uses shared mutable state.
  Status runDp(int64_t baseStart, int64_t deadlineLimit, bool keepHistory,
               Workspace& ws, EngineStats* stats) const;

  // Prunes `cand` (candidates for one machine) and appends survivors.
  // Returns false when the layer would exceed `cap` labels.
  static bool pruneInto(std::vector<Candidate>& cand, std::vector<Label>& layer,
                        EngineStats* stats, int64_t cap);
  // Sorts a layer so each label's index equals its lexicographic rank.
  static void rankLayer(std::vector<Label>& layer);
  // Global Pareto reduction: sorted by finish, cost strictly decreasing.
  static void reduceFinal(const std::vector<Label>& layer,
                          std::vector<Label>& out);

  int64_t start_ = 0;
  int64_t deadline_ = 0;
  int64_t numMachines_ = 0;
  int64_t numOps_ = 0;
  bool transAll_ = true;
  bool explicitTransitions_ = false;
  int32_t structuralConflict_ = -1;
  uint8_t structuralReason_ = kReasonNone;
  bool periodic_ = false;
  int64_t shiftPeriod_ = 1;

  std::vector<MachineView> machines_;
  std::vector<int64_t> optOff_;        // N + 1, offsets into OptionView
  std::vector<int64_t> optOrderOff_;   // N + 1, offsets into optOrder_
  std::vector<int32_t> optOrder_;      // options sorted by machine within op
  std::vector<OptionView> optOption_;
  std::vector<uint8_t> optUsable_;
  std::vector<int64_t> transGap_;      // K * K, -1 when forbidden

  int32_t threads_ = 1;
  int64_t memoryBudget_ = int64_t(128) << 20;
  int64_t maxLabels_ = 0;  // per-workspace Pareto label cap
};

}  // namespace chainopt

#endif  // CHAINOPT_ENGINE_H

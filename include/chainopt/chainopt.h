// chainopt - deterministic minimum-cost process-chain selection.
//
// C ABI, plain C++17, no third-party dependencies.  Build a problem once
// from a packed blob, then answer any number of (start, deadline) queries
// concurrently.  See README.md for the blob layout and the exact semantics.
#ifndef CHAINOPT_CHAINOPT_H
#define CHAINOPT_CHAINOPT_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Per-query outcome.  CO_OK and CO_EMPTY_CHAIN are the successful ones.
enum co_status {
  CO_OK = 0,                 // a complete chain exists and fits the deadline
  CO_EMPTY_CHAIN = 1,        // the work order has zero operations
  CO_NO_FEASIBLE_CHAIN = 2,  // no chain exists for any start time
  CO_NO_PATH_IN_WINDOW = 3,  // a chain exists, but not for this start/deadline
  CO_RESOURCE_LIMIT = 4      // exact answer exceeds the DP memory budget
};

// Reason code, meaningful for the two unsuccessful statuses.
enum co_reason {
  CO_REASON_NONE = 0,
  CO_REASON_DEPENDENCY_CONFLICT = 1,  // adjacent operations cannot connect
  CO_REASON_NO_USABLE_OPTION = 2,     // no option can ever run on a machine
  CO_REASON_START_CONSTRAINT = 3,     // options exist, none start at/after start
  CO_REASON_DEADLINE_CONSTRAINT = 4   // chains exist, none finish in time
};

// Error codes (negative) returned by functions that can fail outright.
enum co_error {
  CO_ERR_INVALID = -1,          // malformed arguments
  CO_ERR_CAPACITY = -2,         // output buffer too small
  CO_ERR_NOT_APPLICABLE = -3,   // e.g. explain on an infeasible query
  CO_ERR_MEMORY_LIMIT = -4,     // DP table would exceed the memory budget
  CO_ERR_INTERNAL = -5
};

typedef struct co_handle co_handle;

typedef struct co_options {
  int32_t threads;        // worker threads; 0 = choose automatically
  int64_t memory_budget;  // bytes for DP tables; 0 = default (128 MiB)
} co_options;

typedef struct co_stats {
  int64_t groups;         // distinct DP runs performed for the last batch
  int64_t layers;         // total layers processed over all runs
  int64_t labels_kept;    // total Pareto labels retained
  int64_t labels_dropped; // candidates pruned
  int64_t max_frontier;   // largest per-layer label count seen
  int64_t table_bytes;    // peak DP-table bytes held at once
  int64_t conflicts;      // queries answered with a structural conflict
} co_stats;

// Build an immutable optimizer from a packed blob (see README "Blob format").
// Returns NULL on failure and, when errbuf_len > 0, writes a NUL-terminated
// message into errbuf.  `opts` may be NULL.
co_handle* co_build(const void* blob, size_t blob_len, const co_options* opts,
                    char* errbuf, size_t errbuf_len);
co_handle* co_build_ex(const void* blob, size_t blob_len, const co_options* opts,
                       co_stats* stats_out, char* errbuf, size_t errbuf_len);

void co_free(co_handle* h);

int64_t co_num_ops(const co_handle* h);
int64_t co_num_options(const co_handle* h);
int64_t co_num_machines(const co_handle* h);
int64_t co_num_boundaries(const co_handle* h);
// First operation index at which the transition graph has no connection,
// or -1 when the graph is connected.  Independent of start/deadline.
int32_t co_structural_conflict(const co_handle* h);
// Finish time of the earliest chain from the blob's default start, or -1.
int64_t co_earliest_finish(const co_handle* h);
// Minimum total cost ignoring the deadline, or -1 when infeasible.
int64_t co_min_cost(const co_handle* h);
const char* co_version(void);

// Answer n queries.  Every output array has room for n elements.
//   start/deadline : int64 minutes, non-negative
//   status/reason  : uint8, see the enums above.  CO_RESOURCE_LIMIT means the
//                    per-layer Pareto frontier outgrew `memory_budget`; the
//                    query is answered without a guess instead of silently
//                    returning a suboptimal chain.
//   cost           : int64, total cost; -1 unless OK/EMPTY_CHAIN
//   finish         : int64, finish time; start for EMPTY_CHAIN; -1 otherwise
//   best_finish    : int64, earliest possible finish for this start with no
//                    deadline (useful to explain a deadline failure); -1 when
//                    the work order is empty or infeasible
//   first/last     : int32, global option ids of the first/last operation;
//                    -1 unless OK
//   conflict_op    : int32, operation index of a structural conflict; else -1
//   conflict_op    : int32, operation index for structural failures; else -1
// The handle is immutable; concurrent calls are safe as long as each call
// uses its own output arrays.  Results are deterministic and independent of
// the thread count, and a batch result always equals the same queries run
// one at a time.
int co_query_batch(const co_handle* h, const int64_t* starts,
                   const int64_t* deadlines, int64_t n, uint8_t* status,
                   uint8_t* reason, int64_t* cost, int64_t* finish,
                   int64_t* best_finish, int32_t* first, int32_t* last,
                   int32_t* conflict_op, co_stats* stats_out);

// Single-query convenience wrapper; identical to a batch of one.
int co_query_one(const co_handle* h, int64_t start, int64_t deadline,
                 uint8_t* status, uint8_t* reason, int64_t* cost,
                 int64_t* finish, int64_t* best_finish, int32_t* first,
                 int32_t* last, int32_t* conflict_op);

// Reconstruct the canonical chain for one query.  `out` has room for
// `capacity` int32 option ids.  On success writes the chain length into
// out_len (0 for EMPTY_CHAIN).  For equally cheap and equally early chains
// the lexicographically smallest sequence of global option ids is returned.
// Returns 0 on success, or a negative co_error.
int co_explain(const co_handle* h, int64_t start, int64_t deadline,
               int32_t* out, int64_t capacity, int64_t* out_len);

#ifdef __cplusplus
}  // extern "C"
#endif

#endif  // CHAINOPT_CHAINOPT_H

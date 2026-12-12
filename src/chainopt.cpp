// C ABI on top of the C++ engine.
#include "chainopt/chainopt.h"

#include <cstring>
#include <new>
#include <string>

#include "blob.h"
#include "engine.h"

using namespace chainopt;

struct co_handle {
  Engine* engine = nullptr;
};

namespace {

void setError(char* buf, size_t len, const std::string& msg) {
  if (!buf || len == 0) return;
  const size_t n = msg.size() < len - 1 ? msg.size() : len - 1;
  std::memcpy(buf, msg.data(), n);
  buf[n] = '\0';
}

uint8_t mapStatus(Status s) {
  switch (s) {
    case kOk:
      return CO_OK;
    case kEmptyChain:
      return CO_EMPTY_CHAIN;
    case kNoFeasibleChain:
      return CO_NO_FEASIBLE_CHAIN;
    case kResourceLimit:
      return CO_RESOURCE_LIMIT;
    case kNoPathInWindow:
    case kInvalidInput:
    default:
      return CO_NO_PATH_IN_WINDOW;
  }
}

uint8_t mapReason(Reason r) { return static_cast<uint8_t>(r); }

void fillStats(const EngineStats& s, co_stats* out) {
  if (!out) return;
  out->groups = s.groups;
  out->layers = s.layers;
  out->labels_kept = s.labelsKept;
  out->labels_dropped = s.labelsDropped;
  out->max_frontier = s.maxFrontier;
  out->table_bytes = s.tableBytes;
  out->conflicts = s.conflicts;
}

}  // namespace

extern "C" {

co_handle* co_build_ex(const void* blob, size_t blob_len, const co_options* opts,
                       co_stats* stats_out, char* errbuf, size_t errbuf_len) {
  if (errbuf && errbuf_len) errbuf[0] = '\0';
  std::string err;
  Problem p;
  try {
    p = parse_blob(blob, blob_len);
  } catch (const std::exception& e) {
    setError(errbuf, errbuf_len, e.what());
    return nullptr;
  }
  Engine* e = nullptr;
  try {
    e = Engine::build(p, opts, &err);
  } catch (const std::bad_alloc&) {
    setError(errbuf, errbuf_len, "out of memory while building the problem");
    return nullptr;
  } catch (const std::exception& ex) {
    setError(errbuf, errbuf_len, ex.what());
    return nullptr;
  }
  if (!e) {
    setError(errbuf, errbuf_len, err.empty() ? "failed to build problem" : err);
    return nullptr;
  }
  co_handle* h = new (std::nothrow) co_handle();
  if (!h) {
    delete e;
    setError(errbuf, errbuf_len, "out of memory");
    return nullptr;
  }
  h->engine = e;
  if (stats_out) std::memset(stats_out, 0, sizeof(*stats_out));
  return h;
}

co_handle* co_build(const void* blob, size_t blob_len, const co_options* opts,
                    char* errbuf, size_t errbuf_len) {
  return co_build_ex(blob, blob_len, opts, nullptr, errbuf, errbuf_len);
}

void co_free(co_handle* h) {
  if (!h) return;
  delete h->engine;
  delete h;
}

int64_t co_num_ops(const co_handle* h) { return h ? h->engine->numOps() : 0; }
int64_t co_num_options(const co_handle* h) {
  return h ? h->engine->numOptions() : 0;
}
int64_t co_num_machines(const co_handle* h) {
  return h ? h->engine->numMachines() : 0;
}
int64_t co_num_boundaries(const co_handle* h) {
  return h ? h->engine->numBoundaries() : 0;
}
int32_t co_structural_conflict(const co_handle* h) {
  return h ? h->engine->structuralConflict() : -1;
}
int64_t co_earliest_finish(const co_handle* h) {
  return h ? h->engine->earliestFinish(nullptr) : -1;
}
int64_t co_min_cost(const co_handle* h) {
  return h ? h->engine->minCost() : -1;
}
const char* co_version(void) { return "chainopt 1.0.0"; }

int co_query_batch(const co_handle* h, const int64_t* starts,
                   const int64_t* deadlines, int64_t n, uint8_t* status,
                   uint8_t* reason, int64_t* cost, int64_t* finish,
                   int64_t* best_finish, int32_t* first, int32_t* last,
                   int32_t* conflict_op, co_stats* stats_out) {
  if (!h || n < 0) return CO_ERR_INVALID;
  if (n == 0) {
    if (stats_out) std::memset(stats_out, 0, sizeof(*stats_out));
    return 0;
  }
  if (!starts || !deadlines || !status || !reason || !cost || !finish ||
      !best_finish || !first || !last || !conflict_op) {
    return CO_ERR_INVALID;
  }
  std::vector<QueryResult> results(static_cast<size_t>(n));
  EngineStats st;
  h->engine->runBatch(starts, deadlines, n, results.data(), &st);
  for (int64_t i = 0; i < n; ++i) {
    const QueryResult& r = results[static_cast<size_t>(i)];
    status[i] = mapStatus(static_cast<Status>(r.status));
    reason[i] = mapReason(static_cast<Reason>(r.reason));
    cost[i] = r.cost;
    finish[i] = r.finish;
    best_finish[i] = r.bestFinish;
    first[i] = r.first;
    last[i] = r.last;
    conflict_op[i] = r.conflictOp;
  }
  fillStats(st, stats_out);
  return 0;
}

int co_query_one(const co_handle* h, int64_t start, int64_t deadline,
                 uint8_t* status, uint8_t* reason, int64_t* cost,
                 int64_t* finish, int64_t* best_finish, int32_t* first,
                 int32_t* last, int32_t* conflict_op) {
  uint8_t s, r;
  int64_t c, f, bf;
  int32_t fi, la, co;
  const int rc = co_query_batch(h, &start, &deadline, 1, &s, &r, &c, &f, &bf,
                                &fi, &la, &co, nullptr);
  if (rc != 0) return rc;
  if (status) *status = s;
  if (reason) *reason = r;
  if (cost) *cost = c;
  if (finish) *finish = f;
  if (best_finish) *best_finish = bf;
  if (first) *first = fi;
  if (last) *last = la;
  if (conflict_op) *conflict_op = co;
  return 0;
}

int co_explain(const co_handle* h, int64_t start, int64_t deadline,
               int32_t* out, int64_t capacity, int64_t* out_len) {
  if (!h || !out_len) return CO_ERR_INVALID;
  if (capacity < 0) return CO_ERR_INVALID;
  if (capacity > 0 && !out) return CO_ERR_INVALID;
  return h->engine->explain(start, deadline, out, capacity, out_len);
}

}  // extern "C"

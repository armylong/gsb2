// db.cpp — public facade.
#include "tsdb/tsdb.h"
#include "tsdb/engine.h"

namespace tsdb {

DB::DB(std::unique_ptr<detail::Engine> e) : engine_(std::move(e)) {}

std::unique_ptr<DB> DB::Open(const Options& opts, CrashHooks* hooks) {
  return std::unique_ptr<DB>(
      new DB(detail::Engine::Open(opts, hooks)));
}

DB::~DB() = default;

uint64_t DB::Put(const std::string& series, int64_t ts,
                 const std::string& value) {
  Point p{series, ts, value};
  return engine_->Put(p);
}

uint64_t DB::PutBatch(const std::vector<Point>& points) {
  return engine_->PutBatch(points);
}

uint64_t DB::DeleteRange(const std::string& series, int64_t t0, int64_t t1) {
  return engine_->DeleteRange(series, t0, t1);
}

std::vector<Point> DB::Range(const std::string& series, int64_t t0,
                             int64_t t1) const {
  return engine_->Range(series, t0, t1);
}

std::optional<std::string> DB::Get(const std::string& series,
                                   int64_t ts) const {
  return engine_->Get(series, ts);
}

void DB::Flush() { engine_->Flush(); }
void DB::CompactAll() { engine_->CompactAll(); }
void DB::WaitIdle() { engine_->WaitIdle(); }
Stats DB::GetStats() const { return engine_->GetStats(); }
void DB::Close() { engine_->Close(); }
void DB::Abort() { engine_->Abort(); }

}  // namespace tsdb

#include <memory>

#include "cursor.h"
#include "engine.h"
#include "kv/kv.h"

namespace kv {

struct DB::Impl {
  internal::DBImpl engine;
};


struct Cursor::Impl {
  Impl(internal::DBImpl* db, internal::Snapshot snap,
       std::shared_ptr<DB::Impl> owner)
      : guard(db, snap.seq),
        cur(new internal::SnapshotCursor(db, snap)),
        db_owner(std::move(owner)) {}
  internal::SnapshotGuard guard;
  std::unique_ptr<internal::SnapshotCursor> cur;
  std::shared_ptr<DB::Impl> db_owner;
};

DB::DB() = default;
DB::~DB() = default;

Status DB::Open(const std::string& path, const Options& options,
                std::unique_ptr<DB>* out) {
  auto impl = std::make_shared<DB::Impl>();
  Status s = impl->engine.Open(path, options);
  if (!s.ok()) return s;
  std::unique_ptr<DB> db(new DB());
  db->impl_ = std::move(impl);
  *out = std::move(db);
  return Status::OK();
}

Status DB::Put(std::string_view key, std::string_view value) {
  return impl_->engine.Put(key, value);
}
Status DB::Delete(std::string_view key) { return impl_->engine.Delete(key); }
Status DB::Write(const WriteBatch& batch) { return impl_->engine.Write(batch); }
Status DB::Get(std::string_view key, std::string* value) const {
  return impl_->engine.Get(key, value);
}

std::unique_ptr<Cursor> DB::NewCursor(const ScanOptions& options) const {
  internal::Snapshot snap = impl_->engine.CaptureAndRegister();
  std::unique_ptr<Cursor::Impl> holder(
      new Cursor::Impl(&impl_->engine, snap, impl_));
  Status s = holder->cur->Init(options);
  std::unique_ptr<Cursor> out(new Cursor(std::move(holder)));
  out->status_ = s;
  return out;
}

std::unique_ptr<Cursor> DB::NewCursor(const ScanOptions& options,
                                      Status* status) const {
  std::unique_ptr<Cursor> cur = NewCursor(options);
  *status = cur ? cur->status() : Status::IOError("cursor creation failed");
  return cur;
}

Status DB::Scan(const ScanOptions& options, const ScanCallback& callback) const {
  std::unique_ptr<Cursor> cur = NewCursor(options);
  Status s = cur->status();
  if (!s.ok()) return s;
  while (cur->Valid()) {
    if (!callback(cur->key(), cur->value())) break;
    cur->Next();
  }
  return cur->status();
}

Status DB::Compact() { return impl_->engine.Compact(); }
Status DB::Sync() { return impl_->engine.Sync(); }
Stats DB::GetStats() const { return impl_->engine.GetStats(); }
Status DB::Verify(std::string* report) const { return impl_->engine.Verify(report); }

// ---- Cursor ---------------------------------------------------------------

Cursor::Cursor(std::unique_ptr<Impl> impl) : impl_(std::move(impl)) {}
Cursor::~Cursor() = default;
Cursor::Cursor(Cursor&&) noexcept = default;
Cursor& Cursor::operator=(Cursor&&) noexcept = default;

bool Cursor::Valid() const { return impl_ && impl_->cur->Valid(); }
std::string_view Cursor::key() const { return impl_->cur->key(); }
std::string_view Cursor::value() const { return impl_->cur->value(); }
void Cursor::SeekToFirst() { impl_->cur->SeekToFirst(); }
void Cursor::SeekToLast() { impl_->cur->SeekToLast(); }
void Cursor::Seek(std::string_view target) { impl_->cur->Seek(target); }
void Cursor::Next() { impl_->cur->Next(); }
void Cursor::Prev() { impl_->cur->Prev(); }
Status Cursor::status() const {
  Status s = impl_->cur->status();
  if (!s.ok()) return s;
  return status_;
}

}  // namespace kv

#include "kv/kv.h"

namespace kv {

Status Status::NotFound() { return Status(kNotFound, "not found"); }
Status Status::Corruption(std::string m) { return Status(kCorruption, std::move(m)); }
Status Status::IOError(std::string m) { return Status(kIOError, std::move(m)); }
Status Status::InvalidArgument(std::string m) { return Status(kInvalidArgument, std::move(m)); }
Status Status::NotSupported(std::string m) { return Status(kNotSupported, std::move(m)); }

std::string Status::ToString() const {
  switch (code_) {
    case kOk: return "OK";
    case kNotFound: return "NotFound: " + msg_;
    case kCorruption: return "Corruption: " + msg_;
    case kIOError: return "IOError: " + msg_;
    case kInvalidArgument: return "InvalidArgument: " + msg_;
    case kNotSupported: return "NotSupported: " + msg_;
  }
  return "Unknown";
}

void WriteBatch::Put(std::string_view k, std::string_view v) {
  ops_.push_back(Op{false, std::string(k), std::string(v)});
}
void WriteBatch::Delete(std::string_view k) {
  ops_.push_back(Op{true, std::string(k), std::string()});
}
void WriteBatch::Clear() { ops_.clear(); }

}  // namespace kv

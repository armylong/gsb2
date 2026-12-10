// Write-ahead log: format, append, replay and torn-tail handling.
//
// Entry layout (little endian; see FORMAT.md):
//   u32 magic "WLE1", u8 type, u8 rsv[3], u64 a, u64 b, u64 c, u32 n,
//   body (type-dependent), u32 crc over every preceding byte of the entry.
// Types:
//   Batch (1)   a=seq b=batch_id c=fingerprint n=nrec
//               body = nrec * RecordInput (45 bytes each)
//   Pin   (2)   a=report_id b=seq c=generation  n=0
//   Retire(3)   a=report_id                     n=0
// The body length is implied by (type, n), so a torn trailing entry shows up
// as a short read or bad CRC; replay truncates to the last complete entry.
#include "impl.h"

#include <cstdio>
#include <cstring>

namespace calibdb {
namespace {

constexpr u32 kEntryMagic = 0x574C4531u;  // "WLE1"
constexpr std::size_t kHeaderBytes = 36;
constexpr std::size_t kRecordBytes = 45;

enum : std::uint8_t { kTypeBatch = 1, kTypePin = 2, kTypeRetire = 3 };

void put_record(std::vector<std::uint8_t>& e, const RecordInput& r) {
  codec::put_u64(e, r.id);
  codec::put_u32(e, r.device);
  codec::put_u8(e, static_cast<u8>(r.op));
  codec::put_i64(e, r.vt_start);
  codec::put_i64(e, r.vt_end);
  codec::put_i64(e, r.txn_time);
  codec::put_u64(e, r.target);
}

bool get_record(codec::Reader& r, RecordInput& in) {
  std::uint8_t op = 0;
  if (!r.u64(in.id) || !r.u32(in.device) || !r.u8(op) || !r.i64(in.vt_start) ||
      !r.i64(in.vt_end) || !r.i64(in.txn_time) || !r.u64(in.target)) {
    return false;
  }
  if (op > static_cast<std::uint8_t>(Op::Revoke)) return false;
  in.op = static_cast<Op>(op);
  return true;
}

std::vector<std::uint8_t> header(std::uint8_t type, u64 a, u64 b, u64 c,
                                 u32 n) {
  std::vector<std::uint8_t> e;
  e.reserve(kHeaderBytes);
  codec::put_u32(e, kEntryMagic);
  codec::put_u8(e, type);
  codec::put_u8(e, 0);
  codec::put_u8(e, 0);
  codec::put_u8(e, 0);
  codec::put_u64(e, a);
  codec::put_u64(e, b);
  codec::put_u64(e, c);
  codec::put_u32(e, n);
  return e;
}

void append_entry(io::AppendFile& log, std::vector<std::uint8_t>& entry) {
  u32 crc = codec::crc32(entry);
  codec::put_u32(entry, crc);
  log.append(entry.data(), entry.size());
  if (g_wal_fault_hook) g_wal_fault_hook();
  log.sync();
}

}  // namespace

// Decode one record from a WAL body; declared here so replay can use it.
bool decode_wal_record(codec::Reader& r, RecordInput& in) {
  return get_record(r, in);
}

std::size_t wal_header_bytes() { return kHeaderBytes; }
std::size_t wal_record_bytes() { return kRecordBytes; }
std::size_t wal_body_bytes(std::uint8_t type, u32 n) {
  switch (type) {
    case kTypeBatch:
      return static_cast<std::size_t>(n) * kRecordBytes;
    case kTypePin:
    case kTypeRetire:
      return 0;
    default:
      return ~std::size_t{0};
  }
}
bool wal_is_batch(std::uint8_t type) { return type == kTypeBatch; }
bool wal_is_pin(std::uint8_t type) { return type == kTypePin; }
bool wal_is_retire(std::uint8_t type) { return type == kTypeRetire; }

void Store::Impl::append_wal_batch(u64 seq, u64 batch_id, u64 fp,
                                   const std::vector<RecordInput>& records) {
  std::vector<std::uint8_t> e =
      header(kTypeBatch, seq, batch_id, fp, static_cast<u32>(records.size()));
  e.reserve(kHeaderBytes + records.size() * kRecordBytes + 4);
  for (const RecordInput& r : records) put_record(e, r);
  append_entry(*log, e);
}

void Store::Impl::append_wal_pin(u64 report_id, u64 seq, u64 generation) {
  std::vector<std::uint8_t> e = header(kTypePin, report_id, seq, generation, 0);
  append_entry(*log, e);
}

void Store::Impl::append_wal_retire(u64 report_id) {
  std::vector<std::uint8_t> e = header(kTypeRetire, report_id, 0, 0, 0);
  append_entry(*log, e);
}

void Store::Impl::open_wal() {
  log = std::make_unique<io::AppendFile>();
  log->open(wal_path);
}

void Store::Impl::reset_wal_locked() {
  if (!log) open_wal();
  log->truncate(0);
  log->sync();
}

void Store::Impl::truncate_wal(u64 bytes) {
  if (!log) return;
  log->truncate(bytes);
  log->sync();
}

}  // namespace calibdb

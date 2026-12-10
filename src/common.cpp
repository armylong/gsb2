#include "impl.h"

namespace calibdb {

u64 pack_location(u32 device, u32 version) {
  return (static_cast<u64>(device) << 32) | version;
}

u32 location_device(u64 loc) { return static_cast<u32>(loc >> 32); }

u32 location_version(u64 loc) { return static_cast<u32>(loc & 0xFFFFFFFFull); }

u64 fingerprint_of(const Batch& b) {
  std::vector<std::uint8_t> buf;
  buf.reserve(b.records.size() * 32 + 16);
  codec::put_u64(buf, b.id);
  codec::put_u64(buf, static_cast<u64>(b.records.size()));
  for (const RecordInput& r : b.records) {
    codec::put_u64(buf, r.id);
    codec::put_u32(buf, r.device);
    codec::put_u8(buf, static_cast<u8>(r.op));
    codec::put_i64(buf, r.vt_start);
    codec::put_i64(buf, r.vt_end);
    codec::put_i64(buf, r.txn_time);
    codec::put_u64(buf, r.target);
  }
  u64 h = codec::crc32(buf);
  h = h * 0x9E3779B97F4A7C15ull + b.records.size();
  return h ? h : 1;  // 0 is reserved for "absent"
}

}  // namespace calibdb

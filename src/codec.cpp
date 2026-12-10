// codec.cpp — binary formats: records, segments, sparse index, manifests.
//
// Every persistent container is self-describing and CRC-checked at both ends
// so that truncation at any offset and single-bit flips are always detected.
#include "tsdb/internal.h"

#include <array>
#include <cstring>
#include <utility>

namespace tsdb {

namespace {
struct CrcTable {
  std::array<uint32_t, 256> v{};
  constexpr CrcTable() {
    constexpr uint32_t poly = 0x82F63B78u;  // Castagnoli
    for (uint32_t i = 0; i < 256; ++i) {
      uint32_t c = i;
      for (int k = 0; k < 8; ++k) c = (c >> 1) ^ (poly & (0u - (c & 1u)));
      v[i] = c;
    }
  }
};
constexpr CrcTable kCrcTable;

uint32_t GetCrc(const void* d, size_t n, uint32_t seed) {
  uint32_t c = seed ^ 0xFFFFFFFFu;
  const uint8_t* p = static_cast<const uint8_t*>(d);
  for (size_t i = 0; i < n; ++i) c = kCrcTable.v[(c ^ p[i]) & 0xFF] ^ (c >> 8);
  return c ^ 0xFFFFFFFFu;
}
}  // namespace

uint32_t Crc32c(const void* data, size_t len, uint32_t seed) {
  return GetCrc(data, len, seed);
}
uint32_t Crc32c(const std::string& s) { return GetCrc(s.data(), s.size(), 0); }

namespace detail {
namespace {

void PutU32(std::string* s, uint32_t v) {
  char b[4];
  std::memcpy(b, &v, 4);
  s->append(b, 4);
}
void PutU64(std::string* s, uint64_t v) {
  char b[8];
  std::memcpy(b, &v, 8);
  s->append(b, 8);
}
bool GetU32(const std::string& s, size_t off, uint32_t* v) {
  if (off + 4 > s.size()) return false;
  std::memcpy(v, s.data() + off, 4);
  return true;
}
bool GetU64(const std::string& s, size_t off, uint64_t* v) {
  if (off + 8 > s.size()) return false;
  std::memcpy(v, s.data() + off, 8);
  return true;
}
bool GetBytes(const std::string& s, size_t* off, std::string* out) {
  uint32_t n = 0;
  if (!GetU32(s, *off, &n)) return false;
  *off += 4;
  if (n > s.size() - *off) return false;
  out->assign(s.data() + *off, n);
  *off += n;
  return true;
}
void PutBytes(std::string* s, const std::string& v) {
  PutU32(s, static_cast<uint32_t>(v.size()));
  s->append(v);
}

constexpr size_t kRecHdr = 8;  // body_len + body_crc

std::string EncodeRecBody(const Rec& r) {
  std::string b;
  PutU32(&b, static_cast<uint32_t>(r.type));
  PutU64(&b, r.lsn);
  PutBytes(&b, r.series);
  PutU64(&b, static_cast<uint64_t>(r.ts));
  if (r.type == RecType::kPoint) {
    PutBytes(&b, r.value.value_or(std::string()));
  } else if (r.type == RecType::kTomb) {
    PutU64(&b, static_cast<uint64_t>(r.end_ts.value_or(r.ts)));
  }
  return b;
}

bool DecodeRecBody(const std::string& b, Rec* out) {
  size_t off = 0;
  uint32_t t = 0;
  if (!GetU32(b, off, &t) || t > 2) return false;
  off += 4;
  uint64_t l = 0;
  if (!GetU64(b, off, &l)) return false;
  off += 8;
  out->type = static_cast<RecType>(t);
  out->lsn = l;
  out->end_ts.reset();
  out->value.reset();
  if (!GetBytes(b, &off, &out->series)) return false;
  uint64_t ts = 0;
  if (!GetU64(b, off, &ts)) return false;
  off += 8;
  out->ts = static_cast<int64_t>(ts);
  if (out->type == RecType::kPoint) {
    std::string v;
    if (!GetBytes(b, &off, &v)) return false;
    out->value = std::move(v);
  } else if (out->type == RecType::kTomb) {
    uint64_t e = 0;
    if (!GetU64(b, off, &e)) return false;
    off += 8;
    out->end_ts = static_cast<int64_t>(e);
  }
  return off == b.size();
}

std::string EncodeSegmentRecImpl(const Rec& r);

std::string WrapRec(const std::string& body) {
  std::string enc;
  PutU32(&enc, static_cast<uint32_t>(body.size()));
  PutU32(&enc, Crc32c(body));
  enc.append(body);
  return enc;
}

std::string EncodeSegmentRecImpl(const Rec& r) { return WrapRec(EncodeRecBody(r)); }

// Parses one length-prefixed record starting at *p; advances *p.
bool ParseWrappedRec(const std::string& data, size_t* p, size_t end, Rec* out) {
  if (end - *p < kRecHdr) return false;
  uint32_t blen = 0, bcrc = 0;
  std::memcpy(&blen, data.data() + *p, 4);
  std::memcpy(&bcrc, data.data() + *p + 4, 4);
  *p += kRecHdr;
  if (blen > end - *p) return false;
  if (Crc32c(data.data() + *p, blen) != bcrc) return false;
  std::string body(data.data() + *p, blen);
  *p += blen;
  return DecodeRecBody(body, out);
}

}  // namespace

std::string EncodeRecImpl(const Rec& r) { return EncodeSegmentRecImpl(r); }

bool DecodeRecImpl(const char* buf, size_t len, Rec* out) {
  if (len < kRecHdr) return false;
  uint32_t blen = 0, bcrc = 0;
  std::memcpy(&blen, buf, 4);
  std::memcpy(&bcrc, buf + 4, 4);
  if (blen != len - kRecHdr) return false;
  if (Crc32c(buf + kRecHdr, blen) != bcrc) return false;
  std::string body(buf + kRecHdr, blen);
  return DecodeRecBody(body, out);
}

// ---------------------------------------------------------------------------
// Segment: [52-byte header incl crc][records][body_crc u32][end magic u32]
// header: magic, version, min_lsn, max_lsn, body_len, body_crc, n_recs, crc
// ---------------------------------------------------------------------------
std::string EncodeSegment(const std::vector<Rec>& recs, uint64_t min_lsn,
                          uint64_t max_lsn) {
  std::string body;
  for (const auto& r : recs) body.append(WrapRec(EncodeRecBody(r)));
  uint32_t body_crc = Crc32c(body);
  // Fixed 52-byte header: magic, version, min/max lsn, body length, body
  // crc, record count, header crc. Series bounds live in the manifest.
  std::string hdr;
  PutU32(&hdr, kSegMagic);
  PutU32(&hdr, kSegVersion);
  PutU64(&hdr, min_lsn);
  PutU64(&hdr, max_lsn);
  PutU64(&hdr, body.size());
  PutU64(&hdr, body_crc);
  PutU64(&hdr, static_cast<uint64_t>(recs.size()));
  static_assert(kSegHeaderBytes == 52, "segment header size");
  uint32_t hcrc = Crc32c(hdr);
  PutU32(&hdr, hcrc);
  std::string out = hdr;
  out.append(body);
  PutU32(&out, body_crc);
  PutU32(&out, kSegEndMagic);
  return out;
}

bool DecodeSegment(const std::string& data, std::vector<Rec>* recs,
                   uint64_t* min_lsn, uint64_t* max_lsn, uint64_t* n_recs,
                   std::string* err) {
  auto fail = [&](const char* m) {
    if (err) *err = m;
    return false;
  };
  if (data.size() < kSegHeaderBytes + 8) return fail("segment too short");
  uint32_t hcrc = 0;
  if (!GetU32(data, kSegHeaderCrcAt, &hcrc)) return fail("segment header");
  if (hcrc != Crc32c(data.data(), kSegHeaderCrcAt)) return fail("segment header crc");
  uint32_t magic = 0, version = 0;
  uint64_t mn = 0, mx = 0, blen = 0, bcrc = 0, nrec = 0;
  if (!GetU32(data, 0, &magic) || magic != kSegMagic) return fail("segment magic");
  if (!GetU32(data, 4, &version) || version > kSegVersion) return fail("segment version");
  size_t hoff = 8;
  if (!GetU64(data, hoff, &mn)) return fail("segment min_lsn");
  hoff += 8;
  if (!GetU64(data, hoff, &mx)) return fail("segment max_lsn");
  hoff += 8;
  if (!GetU64(data, hoff, &blen)) return fail("segment body length");
  hoff += 8;
  if (!GetU64(data, hoff, &bcrc)) return fail("segment body crc field");
  hoff += 8;
  if (!GetU64(data, hoff, &nrec)) return fail("segment record count");
  if (blen > data.size() || kSegHeaderBytes + blen + 8 != data.size())
    return fail("segment length mismatch");
  if (Crc32c(data.data() + kSegHeaderBytes, static_cast<size_t>(blen)) !=
      static_cast<uint32_t>(bcrc))
    return fail("segment body crc");
  {
    uint32_t f_crc = 0, f_magic = 0;
    if (!GetU32(data, data.size() - 8, &f_crc) || f_crc != static_cast<uint32_t>(bcrc))
      return fail("segment footer crc");
    if (!GetU32(data, data.size() - 4, &f_magic) || f_magic != kSegEndMagic)
      return fail("segment footer magic");
  }
  recs->clear();
  if (nrec > blen / kRecHdr + 1) return fail("segment count implausible");
  recs->reserve(static_cast<size_t>(nrec));
  size_t p = kSegHeaderBytes;
  size_t end = kSegHeaderBytes + static_cast<size_t>(blen);
  for (uint64_t i = 0; i < nrec; ++i) {
    Rec r;
    if (!ParseWrappedRec(data, &p, end, &r)) return fail("segment record");
    recs->push_back(std::move(r));
  }
  if (p != end) return fail("segment trailing records");
  *min_lsn = mn;
  *max_lsn = mx;
  *n_recs = nrec;
  return true;
}

// ---------------------------------------------------------------------------
// Sparse index: [32-byte header][entries][body crc][end magic]
// entry = series bytes + u64 ordinal
// ---------------------------------------------------------------------------
std::string EncodeIndex(const std::vector<Rec>& recs,
                        std::vector<IndexEntry>* entries_out) {
  std::vector<IndexEntry> entries;
  for (size_t i = 0; i < recs.size(); ++i) {
    if (entries.empty() || entries.back().series != recs[i].series)
      entries.push_back({recs[i].series, static_cast<uint64_t>(i)});
  }
  if (entries_out) *entries_out = entries;
  std::string body;
  for (const auto& e : entries) {
    PutBytes(&body, e.series);
    PutU64(&body, e.ordinal);
  }
  std::string hdr;
  PutU32(&hdr, kIdxMagic);
  PutU32(&hdr, kIdxVersion);
  PutU64(&hdr, body.size());
  PutU64(&hdr, static_cast<uint64_t>(entries.size()));
  PutU32(&hdr, Crc32c(body));
  while (hdr.size() < kIdxHeaderCrcAt) hdr.push_back('\0');
  static_assert(kIdxHeaderBytes == 32, "index header size");
  std::string pre = hdr;
  uint32_t hcrc = Crc32c(pre);
  std::string out = pre;
  PutU32(&out, hcrc);
  out.append(body);
  PutU32(&out, Crc32c(body));
  PutU32(&out, kIdxEndMagic);
  return out;
}

bool DecodeIndex(const std::string& data, std::vector<IndexEntry>* out,
                 std::string* err) {
  auto fail = [&](const char* m) {
    if (err) *err = m;
    return false;
  };
  if (data.size() < kIdxHeaderBytes + 4) return fail("index too short");
  uint32_t hcrc = 0;
  if (!GetU32(data, kIdxHeaderCrcAt, &hcrc)) return fail("index header");
  if (hcrc != Crc32c(data.data(), kIdxHeaderCrcAt)) return fail("index header crc");
  uint32_t magic = 0, ver = 0, bcrc = 0;
  uint64_t blen = 0, n = 0;
  if (!GetU32(data, 0, &magic) || magic != kIdxMagic) return fail("index magic");
  if (!GetU32(data, 4, &ver) || ver > kIdxVersion) return fail("index version");
  if (!GetU64(data, 8, &blen)) return fail("index body length");
  if (!GetU64(data, 16, &n)) return fail("index count");
  if (!GetU32(data, 24, &bcrc)) return fail("index body crc field");
  if (blen > data.size() || kIdxHeaderBytes + blen + 8 != data.size())
    return fail("index length");
  if (Crc32c(data.data() + kIdxHeaderBytes, static_cast<size_t>(blen)) != bcrc)
    return fail("index body crc");
  uint32_t end_crc = 0, end_magic = 0;
  if (!GetU32(data, data.size() - 8, &end_crc) ||
      end_crc != Crc32c(data.data() + kIdxHeaderBytes, static_cast<size_t>(blen)))
    return fail("index end crc");
  if (!GetU32(data, data.size() - 4, &end_magic) || end_magic != kIdxEndMagic)
    return fail("index end magic");
  out->clear();
  size_t p = kIdxHeaderBytes;
  size_t end = kIdxHeaderBytes + static_cast<size_t>(blen);
  std::string body = data.substr(kIdxHeaderBytes, static_cast<size_t>(blen));
  size_t bo = 0;
  for (uint64_t i = 0; i < n; ++i) {
    IndexEntry e;
    if (!GetBytes(body, &bo, &e.series)) return fail("index entry");
    if (!GetU64(body, bo, &e.ordinal)) return fail("index ordinal");
    bo += 8;
    out->push_back(std::move(e));
  }
  if (bo != body.size()) return fail("index trailing bytes");
  (void)p;
  (void)end;
  return true;
}

// ---------------------------------------------------------------------------
// Manifest layout:
//  [magic u32][ver u32][gen u64][wal_floor u64][last_lsn u64]
//  [tomb_horizon u64][nseg u64][entries...]
//  [gen u64][nseg u64][body_crc u32][tail_crc u32]   (24-byte tail)
// entries: level u32, id, min_lsn u64, max_lsn u64, size u64, n_recs u64,
//          min_series, max_series
// ---------------------------------------------------------------------------
std::string EncodeManifest(const Manifest& m) {
  std::string s;
  PutU32(&s, kManMagic);
  PutU32(&s, kManVersion);
  PutU64(&s, m.generation);
  PutU64(&s, m.wal_floor);
  PutU64(&s, m.last_lsn);
  PutU64(&s, m.tombstone_horizon);
  PutU64(&s, m.segments.size());
  for (const auto& e : m.segments) {
    PutU32(&s, static_cast<uint32_t>(e.level));
    PutBytes(&s, e.id);
    PutU64(&s, e.min_lsn);
    PutU64(&s, e.max_lsn);
    PutU64(&s, e.size);
    PutU64(&s, e.n_recs);
    PutBytes(&s, e.min_series);
    PutBytes(&s, e.max_series);
  }
  std::string tail;
  PutU64(&tail, m.generation);
  PutU64(&tail, m.segments.size());
  PutU32(&tail, Crc32c(s));
  std::string full = s;
  full.append(tail);
  PutU32(&full, Crc32c(full));
  return full;
}

bool DecodeManifest(const std::string& data, Manifest* out, std::string* err) {
  auto fail = [&](const char* m) {
    if (err) *err = m;
    return false;
  };
  if (data.size() < kManHeaderBytes + kManTailBytes) return fail("manifest too short");
  {
    std::string pre = data.substr(0, data.size() - 4);
    uint32_t stored = 0;
    if (!GetU32(data, data.size() - 4, &stored)) return fail("manifest crc field");
    if (stored != Crc32c(pre)) return fail("manifest crc");
  }
  size_t tail_off = data.size() - kManTailBytes;
  uint64_t tgen = 0, tn = 0;
  uint32_t tcrc = 0;
  if (!GetU64(data, tail_off, &tgen)) return fail("manifest tail gen");
  if (!GetU64(data, tail_off + 8, &tn)) return fail("manifest tail count");
  if (!GetU32(data, tail_off + 16, &tcrc)) return fail("manifest tail crc");
  if (tcrc != Crc32c(data.data(), tail_off)) return fail("manifest body crc");
  uint32_t magic = 0, ver = 0;
  uint64_t gen = 0, floor = 0, last = 0, horizon = 0, n = 0;
  if (!GetU32(data, 0, &magic) || magic != kManMagic) return fail("manifest magic");
  if (!GetU32(data, 4, &ver) || ver != kManVersion) return fail("manifest version");
  if (!GetU64(data, 8, &gen) || gen != tgen) return fail("manifest gen mismatch");
  if (!GetU64(data, 16, &floor)) return fail("manifest wal_floor");
  if (!GetU64(data, 24, &last)) return fail("manifest last_lsn");
  if (!GetU64(data, 32, &horizon)) return fail("manifest horizon");
  if (!GetU64(data, 40, &n) || n != tn) return fail("manifest count mismatch");
  if (n > data.size() / 20) return fail("manifest count implausible");
  if (last < floor) return fail("manifest floor above last_lsn");
  size_t o = kManHeaderBytes;
  out->generation = gen;
  out->wal_floor = floor;
  out->last_lsn = last;
  out->tombstone_horizon = horizon;
  out->segments.clear();
  out->segments.reserve(static_cast<size_t>(n));
  for (uint64_t i = 0; i < n; ++i) {
    SegmentInfo e;
    uint32_t lvl = 0;
    if (!GetU32(data, o, &lvl)) return fail("manifest level");
    o += 4;
    e.level = static_cast<int>(lvl);
    if (e.level < 0 || e.level > 32) return fail("manifest bad level");
    if (!GetBytes(data, &o, &e.id) || !GetU64(data, o, &e.min_lsn)) return fail("manifest entry");
    o += 8;
    if (!GetU64(data, o, &e.max_lsn)) return fail("manifest max_lsn");
    o += 8;
    if (!GetU64(data, o, &e.size)) return fail("manifest size");
    o += 8;
    if (!GetU64(data, o, &e.n_recs)) return fail("manifest n_recs");
    o += 8;
    if (!GetBytes(data, &o, &e.min_series) || !GetBytes(data, &o, &e.max_series))
      return fail("manifest series bounds");
    if (e.min_lsn > e.max_lsn) return fail("manifest lsn range");
    out->segments.push_back(std::move(e));
  }
  if (o != tail_off) return fail("manifest length mismatch");
  return true;
}

}  // namespace detail

std::string EncodeRec(const Rec& r) { return detail::EncodeRecImpl(r); }
bool DecodeRec(const char* buf, size_t len, Rec* out) {
  return detail::DecodeRecImpl(buf, len, out);
}

}  // namespace tsdb

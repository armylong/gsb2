#include "blob.h"

#include <cstring>

namespace chainopt {
namespace {

class Cursor {
 public:
  Cursor(const uint8_t* p, size_t n) : p_(p), n_(n) {}

  size_t remaining() const { return n_ - off_; }

  void need(size_t k, const char* what) const {
    if (remaining() < k) {
      throw BlobError(std::string("truncated blob while reading ") + what);
    }
  }

  uint32_t u32(const char* what) {
    need(4, what);
    uint32_t v;
    std::memcpy(&v, p_ + off_, 4);
    off_ += 4;
    return v;
  }

  int64_t i64(const char* what) {
    need(8, what);
    int64_t v;
    std::memcpy(&v, p_ + off_, 8);
    off_ += 8;
    return v;
  }

 private:
  const uint8_t* p_;
  size_t n_;
  size_t off_ = 0;
};

void put_u32(std::vector<uint8_t>& out, uint32_t v) {
  uint8_t b[4];
  std::memcpy(b, &v, 4);
  out.insert(out.end(), b, b + 4);
}

void put_i64(std::vector<uint8_t>& out, int64_t v) {
  uint8_t b[8];
  std::memcpy(b, &v, 8);
  out.insert(out.end(), b, b + 8);
}

}  // namespace

Problem parse_blob(const void* data, size_t len) {
  if (!data || len < 8) throw BlobError("blob is empty or too short");
  Cursor c(static_cast<const uint8_t*>(data), len);
  if (c.u32("magic") != kMagic) {
    throw BlobError("bad magic: not a chainopt blob");
  }
  uint32_t version = c.u32("version");
  if (version != kVersion) {
    throw BlobError("unsupported blob version " + std::to_string(version));
  }

  Problem p;
  p.start = c.i64("start");
  p.deadline = c.i64("deadline");
  if (p.start < 0) throw BlobError("negative start time");

  uint32_t nm = c.u32("machine count");
  // Every machine needs at least 12 bytes (period + window count).
  if (nm > c.remaining() / 12) throw BlobError("machine count out of range");
  p.machines.resize(nm);
  for (uint32_t m = 0; m < nm; ++m) {
    MachineSpec& ms = p.machines[m];
    ms.period = c.i64("machine period");
    if (ms.period < 0) throw BlobError("negative machine period");
    uint32_t ni = c.u32("machine window count");
    // Every window needs 16 bytes; reject before allocating so a corrupt
    // count cannot force a huge reservation.
    if (ni > c.remaining() / 16) {
      throw BlobError("machine window count out of range");
    }
    ms.intervals.reserve(ni);
    int64_t prevEnd = -1;
    for (uint32_t k = 0; k < ni; ++k) {
      int64_t a = c.i64("window start");
      int64_t b = c.i64("window end");
      if (a < 0) throw BlobError("negative window start");
      if (b <= a) throw BlobError("empty or inverted machine window");
      if (ms.period > 0) {
        if (b > ms.period) throw BlobError("window exceeds machine period");
        if (a < prevEnd) throw BlobError("machine windows overlap or unsorted");
      } else {
        if (ni > 1) {
          throw BlobError("non-periodic machine may have at most one window");
        }
      }
      prevEnd = b;
      ms.intervals.emplace_back(a, b);
    }
  }

  uint32_t nops = c.u32("operation count");
  // Every operation needs at least 4 bytes (its option count).
  if (nops > c.remaining() / 4) {
    throw BlobError("operation count out of range");
  }
  p.ops.resize(nops);
  for (uint32_t i = 0; i < nops; ++i) {
    uint32_t no = c.u32("option count");
    // Every option needs 16 bytes; reject before allocating.
    if (no == 0 || no > c.remaining() / 16) {
      throw BlobError("operation " + std::to_string(i) + " has a bad option count");
    }
    std::vector<Option>& os = p.ops[i];
    os.resize(no);
    for (uint32_t j = 0; j < no; ++j) {
      uint32_t mach = c.u32("option machine");
      uint32_t dur = c.u32("option duration");
      int64_t cost = c.i64("option cost");
      if (mach >= nm) {
        throw BlobError("operation " + std::to_string(i) +
                        " references an unknown machine");
      }
      if (dur == 0 || dur > 0x7fffffffu) throw BlobError("bad option duration");
      if (cost < 0) throw BlobError("negative option cost");
      os[j].machine = static_cast<int32_t>(mach);
      os[j].duration = static_cast<int32_t>(dur);
      os[j].cost = cost;
    }
  }

  uint32_t explicitFlag = c.u32("transition flag");
  if (explicitFlag > 1) throw BlobError("bad transition flag");
  p.transitionsExplicit = explicitFlag == 1;
  uint64_t nt = c.u32("transition count");
  if (nt > c.remaining() / 16) {
    throw BlobError("transition count out of range");
  }
  p.transitions.resize(static_cast<size_t>(nt));
  for (uint64_t k = 0; k < nt; ++k) {
    Transition& t = p.transitions[static_cast<size_t>(k)];
    uint32_t a = c.u32("transition from");
    uint32_t b = c.u32("transition to");
    int64_t g = c.i64("transition gap");
    if (a >= nm || b >= nm) {
      throw BlobError("transition references an unknown machine");
    }
    if (g < 0) throw BlobError("negative transition gap");
    t.from = static_cast<int32_t>(a);
    t.to = static_cast<int32_t>(b);
    t.gap = g;
  }
  if (c.remaining() != 0) throw BlobError("trailing bytes after blob payload");
  return p;
}

std::vector<uint8_t> encode_blob(const Problem& p) {
  std::vector<uint8_t> out;
  out.reserve(64);
  put_u32(out, kMagic);
  put_u32(out, kVersion);
  put_i64(out, p.start);
  put_i64(out, p.deadline);
  put_u32(out, static_cast<uint32_t>(p.machines.size()));
  for (const MachineSpec& ms : p.machines) {
    put_i64(out, ms.period);
    put_u32(out, static_cast<uint32_t>(ms.intervals.size()));
    for (const auto& iv : ms.intervals) {
      put_i64(out, iv.first);
      put_i64(out, iv.second);
    }
  }
  put_u32(out, static_cast<uint32_t>(p.ops.size()));
  for (const auto& os : p.ops) {
    put_u32(out, static_cast<uint32_t>(os.size()));
    for (const Option& o : os) {
      put_u32(out, static_cast<uint32_t>(o.machine));
      put_u32(out, static_cast<uint32_t>(o.duration));
      put_i64(out, o.cost);
    }
  }
  put_u32(out, p.transitionsExplicit ? 1u : 0u);
  put_u32(out, static_cast<uint32_t>(p.transitions.size()));
  for (const Transition& t : p.transitions) {
    put_u32(out, static_cast<uint32_t>(t.from));
    put_u32(out, static_cast<uint32_t>(t.to));
    put_i64(out, t.gap);
  }
  return out;
}

}  // namespace chainopt

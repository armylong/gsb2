#include "av/codec.hpp"

#include "av/crc32.hpp"
#include "av/sha256.hpp"

#include <algorithm>
#include <array>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <string_view>

namespace av {

// ---------- ByteWriter / ByteReader ----------

void ByteWriter::u16(uint16_t v) {
  buf_.push_back(static_cast<char>(v & 0xFF));
  buf_.push_back(static_cast<char>((v >> 8) & 0xFF));
}

void ByteWriter::u32(uint32_t v) {
  buf_.push_back(static_cast<char>(v & 0xFF));
  buf_.push_back(static_cast<char>((v >> 8) & 0xFF));
  buf_.push_back(static_cast<char>((v >> 16) & 0xFF));
  buf_.push_back(static_cast<char>((v >> 24) & 0xFF));
}

void ByteWriter::u64(uint64_t v) {
  for (int i = 0; i < 8; ++i) buf_.push_back(static_cast<char>((v >> (8 * i)) & 0xFF));
}

uint8_t ByteReader::u8() {
  if (!ok_ || pos_ + 1 > b_.size()) { ok_ = false; return 0; }
  return static_cast<uint8_t>(b_[pos_++]);
}

uint16_t ByteReader::u16() {
  if (!ok_ || pos_ + 2 > b_.size()) { ok_ = false; return 0; }
  uint16_t v = static_cast<uint16_t>(static_cast<uint8_t>(b_[pos_])) |
               (static_cast<uint16_t>(static_cast<uint8_t>(b_[pos_ + 1])) << 8);
  pos_ += 2;
  return v;
}

uint32_t ByteReader::u32() {
  if (!ok_ || pos_ + 4 > b_.size()) { ok_ = false; return 0; }
  uint32_t v = 0;
  for (int i = 0; i < 4; ++i) v |= static_cast<uint32_t>(static_cast<uint8_t>(b_[pos_ + i])) << (8 * i);
  pos_ += 4;
  return v;
}

uint64_t ByteReader::u64() {
  if (!ok_ || pos_ + 8 > b_.size()) { ok_ = false; return 0; }
  uint64_t v = 0;
  for (int i = 0; i < 8; ++i) v |= static_cast<uint64_t>(static_cast<uint8_t>(b_[pos_ + i])) << (8 * i);
  pos_ += 8;
  return v;
}

std::string ByteReader::str() {
  uint32_t len = u32();
  if (!ok_ || pos_ + len > b_.size()) { ok_ = false; return {}; }
  std::string s = b_.substr(pos_, len);
  pos_ += len;
  return s;
}

std::string toHex(const uint8_t* p, size_t n) {
  static const char h[] = "0123456789abcdef";
  std::string out(n * 2, '0');
  for (size_t i = 0; i < n; ++i) {
    out[i * 2] = h[p[i] >> 4];
    out[i * 2 + 1] = h[p[i] & 0x0F];
  }
  return out;
}

std::string fromHex(const std::string& hex) {
  if (hex.size() % 2 != 0) return {};
  auto nib = [](char c) -> int {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
  };
  std::string out;
  out.resize(hex.size() / 2);
  for (size_t i = 0; i < out.size(); ++i) {
    int hi = nib(hex[i * 2]);
    int lo = nib(hex[i * 2 + 1]);
    if (hi < 0 || lo < 0) return {};
    out[i] = static_cast<char>((hi << 4) | lo);
  }
  return out;
}

void validateName(const std::string& name) {
  if (name.empty()) throw Error(ErrCode::Invalid, "asset name must not be empty");
  if (name.size() > 1024) throw Error(ErrCode::Invalid, "asset name too long (>1024)");
  for (char c : name) {
    unsigned char uc = static_cast<unsigned char>(c);
    if (uc == 0 || c == '\n' || c == '\r')
      throw Error(ErrCode::Invalid, "asset name contains NUL or line break");
  }
  if (name[0] == '/') throw Error(ErrCode::Invalid, "asset name must not start with '/'");
}

// ---------- Manifest ----------

const Entry* Manifest::find(std::string_view name) const {
  size_t lo = 0, hi = entries.size();
  while (lo < hi) {
    size_t mid = lo + (hi - lo) / 2;
    if (entries[mid].name.compare(name) < 0)
      lo = mid + 1;
    else
      hi = mid;
  }
  if (lo < entries.size() && entries[lo].name.compare(name) == 0) return &entries[lo];
  return nullptr;
}

static bool startsWith(std::string_view s, std::string_view p) {
  return s.size() >= p.size() && s.compare(0, p.size(), p) == 0;
}

Page Manifest::prefixPage(std::string_view prefix, const std::string& cursor,
                          size_t limit) const {
  if (limit == 0) limit = 100;
  if (limit > 10000) limit = 10000;

  std::string after;
  if (!cursor.empty()) {
    after = fromHex(cursor);
    if (after.empty()) throw Error(ErrCode::Invalid, "invalid pagination cursor");
  }

  auto it = entries.begin();
  if (!prefix.empty()) {
    it = std::lower_bound(entries.begin(), entries.end(), prefix,
                          [](const Entry& e, std::string_view key) {
                            return e.name.compare(key) < 0;
                          });
  }
  if (!after.empty()) {
    auto itAfter = std::upper_bound(entries.begin(), entries.end(), after,
                                    [](const std::string& key, const Entry& e) {
                                      return key < e.name;
                                    });
    if (itAfter > it) it = itAfter;
  }

  Page page;
  for (; it != entries.end(); ++it) {
    if (!startsWith(it->name, prefix)) break;
    if (page.items.size() >= limit) {
      page.hasMore = true;
      break;
    }
    page.items.push_back(*it);
  }
  if (page.hasMore && !page.items.empty()) {
    const std::string& last = page.items.back().name;
    page.nextCursor = toHex(reinterpret_cast<const uint8_t*>(last.data()), last.size());
  }
  return page;
}

namespace {
constexpr char kMagic[4] = {'A', 'V', 'M', 'F'};
constexpr uint16_t kVersion = 1;
}  // namespace

std::string Manifest::encode() const {
  ByteWriter w;
  w.raw(kMagic, 4);
  w.u16(kVersion);
  w.u64(id);
  w.u64(parentId);
  w.u64(createdAtMs);
  w.u32(static_cast<uint32_t>(ops.size()));
  for (const Op& op : ops) {
    w.u8(static_cast<uint8_t>(op.type));
    w.str(op.name);
    if (op.type == OpType::Rename) {
      w.str(op.newName);
    } else if (op.type == OpType::Put) {
      w.str(op.blob);
      w.u64(op.size);
    }
  }
  w.u32(static_cast<uint32_t>(entries.size()));
  for (const Entry& e : entries) {
    w.str(e.name);
    w.str(e.blob);
    w.u64(e.size);
  }
  std::string body = w.take();
  uint32_t crc = crc32Ieee(body.data(), body.size());
  ByteWriter out;
  out.raw(body.data(), body.size());
  out.u32(crc);
  return out.take();
}

std::shared_ptr<Manifest> Manifest::decode(const std::string& bytes) {
  if (bytes.size() < 8) throw Error(ErrCode::Corrupt, "manifest too short");
  if (std::memcmp(bytes.data(), kMagic, 4) != 0)
    throw Error(ErrCode::Corrupt, "bad manifest magic");
  uint16_t version = static_cast<uint16_t>(static_cast<uint8_t>(bytes[4]) |
                                           (static_cast<uint8_t>(bytes[5]) << 8));
  if (version != kVersion) throw Error(ErrCode::Corrupt, "unsupported manifest version");
  uint32_t storedCrc = 0;
  for (int i = 0; i < 4; ++i)
    storedCrc |= static_cast<uint32_t>(static_cast<uint8_t>(bytes[bytes.size() - 4 + i]))
                 << (8 * i);
  uint32_t actualCrc = crc32Ieee(bytes.data(), bytes.size() - 4);
  if (storedCrc != actualCrc) throw Error(ErrCode::Corrupt, "manifest CRC mismatch");

  // Decode the body excluding the CRC trailer.
  std::string body = bytes.substr(0, bytes.size() - 4);
  ByteReader br(body);
  br.u8(); br.u8(); br.u8(); br.u8();  // magic
  br.u16();                            // version
  auto m = std::make_shared<Manifest>();
  m->id = br.u64();
  m->parentId = br.u64();
  m->createdAtMs = br.u64();
  uint32_t opCount = br.u32();
  if (opCount > 1000000) throw Error(ErrCode::Corrupt, "manifest op count absurd");
  m->ops.reserve(opCount);
  for (uint32_t i = 0; i < opCount; ++i) {
    Op op;
    uint8_t t = br.u8();
    op.name = br.str();
    if (t == static_cast<uint8_t>(OpType::Rename)) {
      op.type = OpType::Rename;
      op.newName = br.str();
    } else if (t == static_cast<uint8_t>(OpType::Put)) {
      op.type = OpType::Put;
      op.blob = br.str();
      op.size = br.u64();
    } else if (t == static_cast<uint8_t>(OpType::Delete)) {
      op.type = OpType::Delete;
    } else {
      throw Error(ErrCode::Corrupt, "unknown op type in manifest");
    }
    m->ops.push_back(std::move(op));
  }
  uint32_t entryCount = br.u32();
  if (entryCount > 10000000) throw Error(ErrCode::Corrupt, "manifest entry count absurd");
  m->entries.reserve(entryCount);
  for (uint32_t i = 0; i < entryCount; ++i) {
    Entry e;
    e.name = br.str();
    e.blob = br.str();
    e.size = br.u64();
    if (e.blob.size() != 64) throw Error(ErrCode::Corrupt, "bad blob id in manifest");
    m->entries.push_back(std::move(e));
  }
  if (!br.ok() || !br.eof()) throw Error(ErrCode::Corrupt, "manifest decode overrun");
  return m;
}

std::string releaseFileName(uint64_t id) {
  char buf[32];
  std::snprintf(buf, sizeof(buf), "%020llu.manifest", static_cast<unsigned long long>(id));
  return buf;
}

std::string releasePath(const std::string& root, uint64_t id) {
  return root + "/releases/" + releaseFileName(id);
}

uint64_t parseReleaseFileName(const std::string& fileName) {
  const std::string suffix = ".manifest";
  if (fileName.size() <= suffix.size()) return 0;
  if (fileName.compare(fileName.size() - suffix.size(), suffix.size(), suffix) != 0) return 0;
  std::string num = fileName.substr(0, fileName.size() - suffix.size());
  if (num.empty() || num.size() > 20) return 0;
  for (char c : num) if (c < '0' || c > '9') return 0;
  return std::strtoull(num.c_str(), nullptr, 10);
}

std::shared_ptr<Manifest> buildRelease(const Manifest& parent,
                                      const std::vector<Op>& inputOps,
                                      uint64_t newId, uint64_t createdAtMs) {
  auto m = std::make_shared<Manifest>();
  m->id = newId;
  m->parentId = parent.id;
  m->createdAtMs = createdAtMs;

  std::map<std::string, Entry> cur;
  for (const Entry& e : parent.entries) cur.emplace(e.name, e);

  m->ops.reserve(inputOps.size());
  for (const Op& in : inputOps) {
    Op op = in;
    validateName(op.name);
    if (op.type == OpType::Put) {
      op.blob = Sha256::hex(op.content);
      op.size = op.content.size();
      cur[op.name] = Entry{op.name, op.blob, op.size};
    } else if (op.type == OpType::Rename) {
      validateName(op.newName);
      if (op.name == op.newName) {
        // No-op rename: keep the entry, record the op.
      } else {
        auto it = cur.find(op.name);
        if (it == cur.end())
          throw Error(ErrCode::Invalid, "rename source not found in release " +
                                            std::to_string(parent.id) + ": " + op.name);
        Entry e = it->second;
        cur.erase(it);
        e.name = op.newName;
        cur[op.newName] = e;  // rename over an existing destination replaces it
      }
    } else if (op.type == OpType::Delete) {
      if (cur.erase(op.name) == 0)
        throw Error(ErrCode::Invalid, "delete target not found in release " +
                                          std::to_string(parent.id) + ": " + op.name);
    } else {
      throw Error(ErrCode::Invalid, "unknown op type");
    }
    m->ops.push_back(std::move(op));
  }

  m->entries.reserve(cur.size());
  for (const auto& [name, e] : cur) m->entries.push_back(e);  // map is name-sorted
  return m;
}

}  // namespace av

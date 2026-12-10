#include "av/wal.hpp"

#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cstring>
#include <filesystem>

#include "av/crc32.hpp"
#include "av/fsutil.hpp"

namespace av {

Wal::Wal(std::string path) : path_(std::move(path)) {
  std::string parent = std::filesystem::path(path_).parent_path().string();
  if (!parent.empty()) fs::mkdirs(parent);
  openAppend();
}

Wal::~Wal() {
  if (fd_ >= 0) ::close(fd_);
}

static void writeAll(int fd, const char* data, size_t len) {
  size_t off = 0;
  while (off < len) {
    ssize_t n = ::write(fd, data + off, len - off);
    if (n < 0) {
      if (errno == EINTR) continue;
      throw Error(ErrCode::Io, std::string("wal write failed: ") + std::strerror(errno));
    }
    off += static_cast<size_t>(n);
  }
}

void Wal::openAppend() {
  if (fd_ >= 0) ::close(fd_);
  fd_ = ::open(path_.c_str(), O_RDWR | O_CREAT | O_APPEND, 0644);
  if (fd_ < 0) throw Error(ErrCode::Io, "cannot open wal " + path_ + ": " + std::strerror(errno));
}

std::string Wal::encodeFrame(const Record& rec, uint8_t type) {
  ByteWriter payload;
  payload.u64(rec.id);
  payload.u64(rec.parentId);
  payload.u64(rec.createdAtMs);
  payload.u32(rec.opCount);
  payload.str(rec.manifestFile);
  std::string p = payload.take();

  std::string covered;
  covered.reserve(1 + p.size());
  covered.push_back(static_cast<char>(type));
  covered += p;
  uint32_t crc = crc32Ieee(covered.data(), covered.size());

  ByteWriter frame;
  frame.u32(static_cast<uint32_t>(p.size()));
  frame.u32(crc);
  frame.u8(type);
  frame.raw(p.data(), p.size());
  return frame.take();
}

static Wal::Record recordFromManifest(const Manifest& m) {
  Wal::Record r;
  r.type = Wal::kCommit;
  r.id = m.id;
  r.parentId = m.parentId;
  r.createdAtMs = m.createdAtMs;
  r.opCount = static_cast<uint32_t>(m.ops.size());
  r.manifestFile = releaseFileName(m.id);
  return r;
}

void Wal::appendFrame(const std::string& frame) {
  writeAll(fd_, frame.data(), frame.size());
  if (::fsync(fd_) != 0)
    throw Error(ErrCode::Io, std::string("wal fsync failed: ") + std::strerror(errno));
}

void Wal::appendCommit(const Manifest& m) {
  Record rec = recordFromManifest(m);

  // Deterministic torn-append injection: land a prefix of the frame and die.
  if (crash::active("torn_wal")) {
    std::string frame = encodeFrame(rec, kCommit);
    size_t prefix = frame.size() < 5 ? frame.size() : 5;
    writeAll(fd_, frame.data(), prefix);
    crash::die();
  }

  appendFrame(encodeFrame(rec, kCommit));
  head_ = rec;
}

void Wal::writeCheckpoint(const Record& rec) {
  std::string frame = encodeFrame(rec, kCheckpoint);
  // Atomic replace of the log file.
  fs::writeFileAtomic(path_, frame);
  // Our append fd points at the old inode; reopen so future appends hit the
  // replacement file.
  openAppend();
  head_ = rec;
}

uint64_t Wal::sizeBytes() const {
  struct stat st;
  if (::stat(path_.c_str(), &st) != 0) return 0;
  return static_cast<uint64_t>(st.st_size);
}

namespace {
uint32_t readU32At(const std::string& b, size_t off) {
  uint32_t v = 0;
  for (int i = 0; i < 4; ++i)
    v |= static_cast<uint32_t>(static_cast<uint8_t>(b[off + i])) << (8 * i);
  return v;
}

Wal::Record decodeRecord(const std::string& payload, uint8_t type) {
  ByteReader r(payload);
  Wal::Record rec;
  rec.type = type;
  rec.id = r.u64();
  rec.parentId = r.u64();
  rec.createdAtMs = r.u64();
  rec.opCount = r.u32();
  rec.manifestFile = r.str();
  if (!r.ok()) throw Error(ErrCode::Corrupt, "truncated wal record payload");
  return rec;
}
}  // namespace

std::optional<Wal::Record> Wal::recover() {
  std::string data;
  if (fs::exists(path_)) data = fs::readFile(path_);

  size_t off = 0;
  std::optional<Record> head;
  while (off < data.size()) {
    if (data.size() - off < 8) break;  // torn frame header
    uint32_t plen = readU32At(data, off);
    uint32_t wantCrc = readU32At(data, off + 4);
    if (plen > kMaxFramePayload) break;
    size_t frameLen = 8 + 1 + plen;
    if (data.size() - off < frameLen) break;  // torn frame body
    uint8_t type = static_cast<uint8_t>(data[off + 8]);
    uint32_t gotCrc = crc32Ieee(static_cast<const void*>(data.data() + off + 8), 1 + plen);
    if (gotCrc != wantCrc) break;  // corrupt/torn tail
    try {
      Record rec = decodeRecord(data.substr(off + 9, plen), type);
      if (type == kCommit || type == kCheckpoint) head = rec;
    } catch (const Error&) {
      break;
    }
    off += frameLen;
  }

  if (off < data.size()) {
    // Truncate the invalid tail so the next append starts at a frame boundary.
    int fd = ::open(path_.c_str(), O_RDWR);
    if (fd >= 0) {
      if (::ftruncate(fd, static_cast<off_t>(off)) == 0) ::fsync(fd);
      ::close(fd);
    }
  }

  head_ = head;
  return head;
}

}  // namespace av

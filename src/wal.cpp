#include "wal.h"

#include <algorithm>
#include <cstring>

namespace lathebatch::detail {

namespace {
bool read_exact(int fd, uint8_t* buf, size_t n) {
  size_t off = 0;
  while (off < n) {
    ssize_t r = ::read(fd, buf + off, n - off);
    if (r == 0) return false;  // EOF
    if (r < 0) {
      if (errno == EINTR) continue;
      throw StoreError(ErrorCode::Io, std::string("读 WAL 失败: ") + std::strerror(errno));
    }
    off += size_t(r);
  }
  return true;
}

void write_exact(int fd, const uint8_t* buf, size_t n) {
  size_t off = 0;
  while (off < n) {
    ssize_t r = ::write(fd, buf + off, n - off);
    if (r < 0) {
      if (errno == EINTR) continue;
      throw StoreError(ErrorCode::Io, std::string("写 WAL 失败: ") + std::strerror(errno));
    }
    off += size_t(r);
  }
}
}  // namespace

std::vector<uint8_t> encode_wal_payload(uint64_t seq, int64_t timestamp_ms,
                                        const std::vector<Record>& ops) {
  ByteWriter w(1024);
  w.u64(seq);
  w.u64(uint64_t(timestamp_ms));
  w.u32(uint32_t(ops.size()));
  for (const Record& rec : ops) {
    std::vector<uint8_t> rb = encode_record(rec);
    w.u32(uint32_t(rb.size()));
    w.bytes(rb.data(), rb.size());
  }
  return w.take();
}

bool decode_wal_payload(const uint8_t* data, size_t len, uint64_t& seq,
                       int64_t& timestamp_ms, std::vector<Record>& ops) {
  ByteReader r(data, len);
  seq = r.u64();
  timestamp_ms = int64_t(r.u64());
  uint32_t n = r.u32();
  if (!r.ok() || n > 1000000) return false;
  ops.clear();
  ops.reserve(n);
  for (uint32_t i = 0; i < n; ++i) {
    uint32_t rlen = r.u32();
    const uint8_t* p = r.take_bytes(rlen);
    if (!r.ok() || !p) return false;
    Record rec;
    if (!decode_record(p, rlen, rec)) return false;
    ops.push_back(std::move(rec));
  }
  return r.ok();
}

std::vector<uint8_t> encode_wal_frame(uint64_t seq, int64_t timestamp_ms,
                                     const std::vector<Record>& ops) {
  std::vector<uint8_t> payload = encode_wal_payload(seq, timestamp_ms, ops);
  std::vector<uint8_t> frame;
  frame.reserve(kWalHeaderSize + payload.size());
  ByteWriter h;
  h.u32(kWalMagic);
  h.u16(kWalVersion);
  h.u8(0);  // flags
  h.u8(1);  // kind = txn
  h.u32(uint32_t(payload.size()));
  h.u32(crc32_ieee(payload));
  frame.insert(frame.end(), h.buffer().begin(), h.buffer().end());
  frame.insert(frame.end(), payload.begin(), payload.end());
  return frame;
}

WalWriter::WalWriter(const std::string& path, bool fsync_each)
    : path_(path), fsync_each_(fsync_each) {
  fd_ = ::open(path_.c_str(), O_WRONLY | O_CREAT | O_APPEND, 0644);
  if (fd_ < 0) throw StoreError(ErrorCode::Io, "无法打开 WAL " + path_ + ": " + std::strerror(errno));
  struct stat st {};
  if (::fstat(fd_, &st) == 0) size_ = uint64_t(st.st_size);
}

WalWriter::~WalWriter() {
  if (fd_ >= 0) ::close(fd_);
}

uint64_t WalWriter::append_txn(uint64_t seq, int64_t timestamp_ms,
                                const std::vector<Record>& ops) {
  std::vector<uint8_t> frame = encode_wal_frame(seq, timestamp_ms, ops);
  uint64_t offset = size_;
  write_exact(fd_, frame.data(), frame.size());
  size_ += frame.size();
  if (fsync_each_) fsync_fd(fd_);
  return offset;
}

void WalWriter::sync() { fsync_fd(fd_); }

void WalWriter::truncate_all() {
  if (::ftruncate(fd_, 0) != 0)
    throw StoreError(ErrorCode::Io, std::string("WAL 截断失败: ") + std::strerror(errno));
  fsync_fd(fd_);
  size_ = 0;
}

uint64_t WalWriter::size_bytes() const { return size_; }

WalScanResult scan_wal(const std::string& path) {
  WalScanResult result;
  int fd = ::open(path.c_str(), O_RDONLY);
  if (fd < 0) {
    if (errno == ENOENT) return result;
    throw StoreError(ErrorCode::Io, "无法打开 WAL 扫描: " + path + ": " + std::strerror(errno));
  }
  ScopeExit close_fd([fd] { ::close(fd); });

  struct stat st {};
  if (::fstat(fd, &st) != 0) throw StoreError(ErrorCode::Io, "fstat WAL 失败");
  uint64_t file_size = uint64_t(st.st_size);
  uint64_t pos = 0;

  while (pos < file_size) {
    uint8_t header[kWalHeaderSize];
    // 头部可能半写：read_exact 遇 EOF 返回 false。
    ssize_t got = ::read(fd, header, kWalHeaderSize);
    if (got == 0) break;
    if (got < 0) {
      if (errno == EINTR) continue;
      throw StoreError(ErrorCode::Io, "读 WAL 头失败");
    }
    if (size_t(got) < kWalHeaderSize) {
      result.torn_tail = true;  // 半写头部
      break;
    }
    ByteReader hr(header, kWalHeaderSize);
    uint32_t magic = hr.u32();
    uint16_t version = hr.u16();
    /*flags*/ hr.u8();
    uint8_t kind = hr.u8();
    uint32_t plen = hr.u32();
    uint32_t want_crc = hr.u32();
    if (!hr.ok() || magic != kWalMagic || version != kWalVersion || kind != 1 ||
        plen > 512u * 1024u * 1024u || pos + kWalHeaderSize + plen > file_size) {
      result.torn_tail = true;  // 坏头/超长/半写载荷
      break;
    }
    std::vector<uint8_t> payload(plen);
    if (!read_exact(fd, payload.data(), plen)) {
      result.torn_tail = true;
      break;
    }
    if (crc32_ieee(payload) != want_crc) {
      result.torn_tail = true;  // CRC 不符：残尾或损坏，截断在此之前
      break;
    }
    WalFrame frame;
    frame.offset = pos;
    if (!decode_wal_payload(payload.data(), payload.size(), frame.seq,
                            frame.timestamp_ms, frame.ops)) {
      result.torn_tail = true;
      break;
    }
    pos += kWalHeaderSize + plen;
    result.frames.push_back(std::move(frame));
    result.good_end = pos;
  }
  return result;
}

void truncate_wal_file(const std::string& path, uint64_t good_end) {
  int fd = ::open(path.c_str(), O_RDWR);
  if (fd < 0) {
    if (errno == ENOENT) return;
    throw StoreError(ErrorCode::Io, "无法打开 WAL 截断: " + path);
  }
  ScopeExit close_fd([fd] { ::close(fd); });
  if (::ftruncate(fd, off_t(good_end)) != 0)
    throw StoreError(ErrorCode::Io, std::string("WAL 截断失败: ") + std::strerror(errno));
  fsync_fd(fd);
}

}  // namespace lathebatch::detail

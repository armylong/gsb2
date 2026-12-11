// 内部通用工具：字节缓冲、varint、校验和、文件/目录操作、时间与确定性随机。
#pragma once

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <cerrno>
#include <string>
#include <vector>
#include <stdexcept>
#include <functional>

#if defined(__APPLE__) || defined(__linux__)
#include <fcntl.h>
#include <unistd.h>
#include <sys/stat.h>
#include <sys/file.h>
#include <dirent.h>
#endif

#include "lathebatch/lathebatch.h"

namespace lathebatch::detail {

// ---------- 小端字节读写 ----------
class ByteWriter {
 public:
  ByteWriter() = default;
  explicit ByteWriter(size_t reserve_bytes) { buf_.reserve(reserve_bytes); }

  void u8(uint8_t v) { buf_.push_back(v); }
  void u16(uint16_t v) {
    buf_.push_back(uint8_t(v & 0xff));
    buf_.push_back(uint8_t((v >> 8) & 0xff));
  }
  void u32(uint32_t v) {
    for (int i = 0; i < 4; ++i) buf_.push_back(uint8_t((v >> (8 * i)) & 0xff));
  }
  void u64(uint64_t v) {
    for (int i = 0; i < 8; ++i) buf_.push_back(uint8_t((v >> (8 * i)) & 0xff));
  }
  void f64(double v) {
    uint64_t bits;
    std::memcpy(&bits, &v, 8);
    u64(bits);
  }
  void bytes(const void* p, size_t n) {
    const auto* b = static_cast<const uint8_t*>(p);
    buf_.insert(buf_.end(), b, b + n);
  }
  void str(const std::string& s) {
    u32(uint32_t(s.size()));
    bytes(s.data(), s.size());
  }
  void raw_str(const std::string& s) { bytes(s.data(), s.size()); }
  void varint(uint64_t v) {
    while (v >= 0x80) {
      buf_.push_back(uint8_t((v & 0x7f) | 0x80));
      v >>= 7;
    }
    buf_.push_back(uint8_t(v));
  }

  const std::vector<uint8_t>& buffer() const { return buf_; }
  std::vector<uint8_t> take() { return std::move(buf_); }
  size_t size() const { return buf_.size(); }
  bool empty() const { return buf_.empty(); }

 private:
  std::vector<uint8_t> buf_;
};

class ByteReader {
 public:
  ByteReader(const uint8_t* data, size_t size) : p_(data), end_(data + size) {}
  explicit ByteReader(const std::vector<uint8_t>& b) : p_(b.data()), end_(b.data() + b.size()) {}

  bool ok() const { return !err_; }
  bool failed() const { return err_; }
  bool eof() const { return p_ >= end_; }
  size_t remaining() const { return size_t(end_ - p_); }

  uint8_t u8() {
    if (p_ + 1 > end_) return fail();
    return *p_++;
  }
  uint16_t u16() {
    if (p_ + 2 > end_) return uint16_t(fail());
    uint16_t v = uint16_t(p_[0]) | (uint16_t(p_[1]) << 8);
    p_ += 2;
    return v;
  }
  uint32_t u32() {
    if (p_ + 4 > end_) return uint32_t(fail());
    uint32_t v = uint32_t(p_[0]) | (uint32_t(p_[1]) << 8) |
                 (uint32_t(p_[2]) << 16) | (uint32_t(p_[3]) << 24);
    p_ += 4;
    return v;
  }
  uint64_t u64() {
    if (p_ + 8 > end_) return uint64_t(fail());
    uint64_t v = 0;
    for (int i = 0; i < 8; ++i) v |= uint64_t(p_[i]) << (8 * i);
    p_ += 8;
    return v;
  }
  double f64() {
    uint64_t bits = u64();
    double v;
    std::memcpy(&v, &bits, 8);
    return v;
  }
  uint64_t varint() {
    uint64_t v = 0;
    int shift = 0;
    for (int i = 0; i < 10; ++i) {
      if (p_ >= end_) return fail();
      uint8_t b = *p_++;
      v |= uint64_t(b & 0x7f) << shift;
      if ((b & 0x80) == 0) return v;
      shift += 7;
    }
    return fail();
  }
  std::string str() {
    uint32_t n = u32();
    if (err_ || size_t(end_ - p_) < n) {
      err_ = true;
      return {};
    }
    std::string s(reinterpret_cast<const char*>(p_), n);
    p_ += n;
    return s;
  }
  const uint8_t* take_bytes(size_t n) {
    if (size_t(end_ - p_) < n) {
      err_ = true;
      return nullptr;
    }
    const uint8_t* r = p_;
    p_ += n;
    return r;
  }
  std::vector<uint8_t> take_vector(size_t n) {
    const uint8_t* p = take_bytes(n);
    if (!p) return {};
    return std::vector<uint8_t>(p, p + n);
  }

 private:
  uint8_t fail() { err_ = true; return 0; }
  const uint8_t* p_;
  const uint8_t* end_;
  bool err_ = false;
};

// ---------- 校验和 ----------
uint32_t crc32_ieee(const uint8_t* data, size_t len, uint32_t init = 0);
uint32_t crc32_ieee(const std::vector<uint8_t>& b, uint32_t init = 0);

// FNV-1a 64，用于版本内容指纹（非加密，但确定性、跨进程一致）。
uint64_t fnv1a64(const uint8_t* data, size_t len, uint64_t init = 0xcbf29ce484222325ULL);
uint64_t fnv1a64(const std::vector<uint8_t>& b);
std::string hex16(uint64_t v);

// ---------- 时间 / 随机 ----------
int64_t now_ms();
uint64_t splitmix64(uint64_t& state);  // 确定性 PRNG

// ---------- 文件系统小工具（POSIX） ----------
bool file_exists(const std::string& path);
bool is_dir(const std::string& path);
void mkdir_p(const std::string& path);
std::string join_path(const std::string& a, const std::string& b);
void fsync_dir(const std::string& dir_path);
void fsync_fd(int fd);
// 把 data 原子地写到 path：path.tmp -> fsync file -> rename -> fsync 目录。
void atomic_write_file(const std::string& path, const uint8_t* data, size_t len);
void atomic_write_file(const std::string& path, const std::vector<uint8_t>& data);
std::vector<uint8_t> read_file_all(const std::string& path);
void remove_file_if_exists(const std::string& path);
// 列出目录下匹配前缀/后缀的文件名（不含路径）。
std::vector<std::string> list_dir(const std::string& dir);

// 进程级咨询锁；构造即加锁，析构释放。失败抛 StoreError(Locked)。
class FileLock {
 public:
  FileLock(const std::string& lock_path);
  ~FileLock();
  FileLock(const FileLock&) = delete;
  FileLock& operator=(const FileLock&) = delete;

 private:
  int fd_ = -1;
  std::string path_;
};

// 简单的作用域退出。
class ScopeExit {
 public:
  explicit ScopeExit(std::function<void()> fn) : fn_(std::move(fn)) {}
  ~ScopeExit() { fn_(); }

 private:
  std::function<void()> fn_;
};

}  // namespace lathebatch::detail

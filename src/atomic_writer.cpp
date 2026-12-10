#include "atomic_writer.h"

#include "error.h"
#include "fileio.h"

#include <cerrno>
#include <cstring>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

namespace calibdb::io {
namespace {

void fsync_parent_dir(const std::string& path) {
  auto slash = path.find_last_of('/');
  std::string dir = slash == std::string::npos ? "." : path.substr(0, slash);
  int fd = ::open(dir.c_str(), O_RDONLY | O_DIRECTORY);
  if (fd < 0) return;  // best effort on the rename durability
  ::fsync(fd);
  ::close(fd);
}

}  // namespace

AtomicWriter::AtomicWriter(const std::string& path, const std::string& tmp_path)
    : path_(path), tmp_path_(tmp_path) {
  f_ = std::fopen(tmp_path.c_str(), "wb");
  if (!f_) throw Error("open temp for write: " + tmp_path);
}

AtomicWriter::~AtomicWriter() {
  if (f_) {
    std::fclose(f_);
    f_ = nullptr;
  }
}

void AtomicWriter::write(const void* data, std::size_t n) {
  if (n == 0) return;
  if (std::fwrite(data, 1, n, f_) != n) {
    throw Error("write temp checkpoint: " + tmp_path_);
  }
  crc_ = codec::crc32_update(crc_, data, n);
  count_ += n;
}

std::uint32_t AtomicWriter::content_crc() const {
  return codec::crc32_final(crc_);
}

void AtomicWriter::put_u32(std::uint32_t v) {
  std::uint8_t buf[4];
  for (int i = 0; i < 4; ++i) buf[i] = static_cast<std::uint8_t>(v >> (8 * i));
  write(buf, 4);
}

void AtomicWriter::put_u64(std::uint64_t v) {
  std::uint8_t buf[8];
  for (int i = 0; i < 8; ++i) buf[i] = static_cast<std::uint8_t>(v >> (8 * i));
  write(buf, 8);
}

void AtomicWriter::put_i64(std::int64_t v) {
  put_u64(static_cast<std::uint64_t>(v));
}

void AtomicWriter::commit() {
  if (!f_) throw Error("checkpoint already committed: " + path_);
  if (std::fflush(f_) != 0) {
    throw Error("flush temp checkpoint: " + tmp_path_);
  }
  if (::fsync(::fileno(f_)) != 0) {
    throw Error(std::string("fsync temp checkpoint: ") + std::strerror(errno));
  }
  if (std::fclose(f_) != 0) {
    f_ = nullptr;
    throw Error("close temp checkpoint: " + tmp_path_);
  }
  f_ = nullptr;
  if (::rename(tmp_path_.c_str(), path_.c_str()) != 0) {
    int e = errno;
    ::unlink(tmp_path_.c_str());
    throw Error(std::string("rename checkpoint: ") + std::strerror(e));
  }
  fsync_parent_dir(path_);
}

// ---- CheckpointReader -----------------------------------------------------

CheckpointReader::CheckpointReader(const std::string& path) {
  f_ = std::fopen(path.c_str(), "rb");
  if (!f_) throw Error("open checkpoint: " + path);
  struct stat st{};
  if (::fstat(::fileno(f_), &st) != 0) {
    std::fclose(f_);
    f_ = nullptr;
    throw Error("stat checkpoint: " + path);
  }
  size_ = static_cast<std::uint64_t>(st.st_size);
}

void CheckpointReader::rewind() {
  std::rewind(f_);
  offset_ = 0;
}

bool CheckpointReader::read_at(std::uint64_t off, void* dst, std::size_t n) const {
  if (off + n > size_) return false;
  if (std::fseek(f_, static_cast<long>(off), SEEK_SET) != 0) return false;
  std::size_t got = std::fread(dst, 1, n, f_);
  return got == n;
}

CheckpointReader::~CheckpointReader() {
  if (f_) std::fclose(f_);
}

bool CheckpointReader::read(void* dst, std::size_t n) {
  if (offset_ + n > size_) return false;
  if (std::fread(dst, 1, n, f_) != n) return false;
  offset_ += n;
  return true;
}

bool CheckpointReader::u8(std::uint8_t& out) { return read(&out, 1); }

bool CheckpointReader::u32(std::uint32_t& out) {
  std::uint8_t buf[4];
  if (!read(buf, 4)) return false;
  out = 0;
  for (int i = 0; i < 4; ++i) out |= static_cast<std::uint32_t>(buf[i]) << (8 * i);
  return true;
}

bool CheckpointReader::u64(std::uint64_t& out) {
  std::uint8_t buf[8];
  if (!read(buf, 8)) return false;
  out = 0;
  for (int i = 0; i < 8; ++i) out |= static_cast<std::uint64_t>(buf[i]) << (8 * i);
  return true;
}

bool CheckpointReader::i64(std::int64_t& out) {
  std::uint64_t v = 0;
  if (!u64(v)) return false;
  out = static_cast<std::int64_t>(v);
  return true;
}

std::uint32_t crc_range(const std::string& path, std::uint64_t offset,
                        std::uint64_t n) {
  std::FILE* f = std::fopen(path.c_str(), "rb");
  if (!f) throw Error("open for crc: " + path);
  std::uint32_t acc = codec::kCrcInit;
  std::vector<std::uint8_t> buf(1 << 16);
  std::uint64_t pos = 0;
  bool ok = true;
  if (offset > 0 && std::fseek(f, static_cast<long>(offset), SEEK_SET) != 0) {
    std::fclose(f);
    throw Error("seek for crc: " + path);
  }
  while (pos < n) {
    std::size_t chunk = static_cast<std::size_t>(
        std::min<std::uint64_t>(buf.size(), n - pos));
    std::size_t got = std::fread(buf.data(), 1, chunk, f);
    if (got != chunk) {
      ok = false;
      break;
    }
    acc = codec::crc32_update(acc, buf.data(), got);
    pos += got;
  }
  std::fclose(f);
  if (!ok) throw Error("short read during crc: " + path);
  return codec::crc32_final(acc);
}

}  // namespace calibdb::io

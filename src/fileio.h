// Small crash-safe file primitives: append-only files with fsync, atomic
// replacement, directory fsync and an advisory process lock.
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>

namespace calibdb::io {

void ensure_dir(const std::string& path);
bool file_exists(const std::string& path);

// Advisory exclusive lock held for the lifetime of the Store.  Released on
// close or process exit (including crash).
class FileLock {
 public:
  FileLock() = default;
  ~FileLock();
  FileLock(FileLock&& other) noexcept;
  FileLock& operator=(FileLock&& other) noexcept;
  FileLock(const FileLock&) = delete;
  FileLock& operator=(const FileLock&) = delete;

  // Throws Error when the lock is held by another live process.
  void acquire(const std::string& path);
  void release();

 private:
  int fd_ = -1;
};

// Append-only file.  Every append is buffered by the OS and made durable with
 // fsync before append() returns, so a committed entry survives a crash of the
// process (not necessarily a power loss, for which the OS fsync is enough on
// the target acquisition host).
class AppendFile {
 public:
  AppendFile() = default;
  ~AppendFile();
  AppendFile(AppendFile&& other) noexcept;
  AppendFile& operator=(AppendFile&& other) noexcept;
  AppendFile(const AppendFile&) = delete;
  AppendFile& operator=(const AppendFile&) = delete;

  void open(const std::string& path);
  void append(const void* data, std::size_t n);
  std::uint64_t size() const;
  // Drop everything after `size`.
  void truncate(std::uint64_t size);
  void sync();
  void close();

  int fd() const { return fd_; }

 private:
  int fd_ = -1;
  std::uint64_t size_ = 0;
};

// Sequential reader that tolerates a torn tail: read_exact() returns false at
// a short read instead of throwing.
class FileReader {
 public:
  explicit FileReader(const std::string& path);
  ~FileReader();
  FileReader(const FileReader&) = delete;
  FileReader& operator=(const FileReader&) = delete;

  bool read_exact(void* dst, std::size_t n);
  std::uint64_t offset() const { return offset_; }
  std::uint64_t size() const { return size_; }

 private:
  int fd_ = -1;
  std::uint64_t offset_ = 0;
  std::uint64_t size_ = 0;
};

// Write `n` bytes to `path` (creating a sibling `tmp_path` first), fsync it,
// then rename over the destination and fsync the directory.
void atomic_write(const std::string& path, const std::string& tmp_path,
                  const void* data, std::size_t n);

}  // namespace calibdb::io

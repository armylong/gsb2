#include "fileio.h"

#include "error.h"

#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cerrno>
#include <cstring>

namespace calibdb::io {
namespace {

std::string errno_text(const char* what, const std::string& path) {
  return std::string(what) + " " + path + ": " + std::strerror(errno);
}

void write_all(int fd, const char* p, std::size_t n) {
  while (n > 0) {
    ssize_t w = ::write(fd, p, n);
    if (w < 0) {
      if (errno == EINTR) continue;
      throw Error(std::string("write: ") + std::strerror(errno));
    }
    p += w;
    n -= static_cast<std::size_t>(w);
  }
}

void fsync_dir(const std::string& dir) {
  int fd = ::open(dir.c_str(), O_RDONLY | O_DIRECTORY);
  if (fd < 0) throw Error(errno_text("open directory", dir));
  if (::fsync(fd) != 0) {
    int e = errno;
    ::close(fd);
    throw Error(std::string("fsync directory: ") + std::strerror(e));
  }
  ::close(fd);
}

}  // namespace

void ensure_dir(const std::string& path) {
  struct stat st{};
  if (::stat(path.c_str(), &st) == 0) {
    if (S_ISDIR(st.st_mode)) return;
    throw Error("path exists and is not a directory: " + path);
  }
  if (::mkdir(path.c_str(), 0755) != 0 && errno != EEXIST) {
    throw Error(errno_text("mkdir", path));
  }
}

bool file_exists(const std::string& path) {
  struct stat st{};
  return ::stat(path.c_str(), &st) == 0 && S_ISREG(st.st_mode);
}

FileLock::~FileLock() { release(); }

FileLock::FileLock(FileLock&& other) noexcept : fd_(other.fd_) {
  other.fd_ = -1;
}

FileLock& FileLock::operator=(FileLock&& other) noexcept {
  if (this != &other) {
    release();
    fd_ = other.fd_;
    other.fd_ = -1;
  }
  return *this;
}

void FileLock::acquire(const std::string& path) {
  int fd = ::open(path.c_str(), O_RDWR | O_CREAT | O_CLOEXEC, 0644);
  if (fd < 0) throw Error(errno_text("open lock", path));
  if (::flock(fd, LOCK_EX | LOCK_NB) != 0) {
    ::close(fd);
    throw Error("store is locked by another process: " + path);
  }
  fd_ = fd;
}

void FileLock::release() {
  if (fd_ >= 0) {
    ::flock(fd_, LOCK_UN);
    ::close(fd_);
    fd_ = -1;
  }
}

AppendFile::~AppendFile() {
  if (fd_ >= 0) ::close(fd_);
}

AppendFile::AppendFile(AppendFile&& other) noexcept
    : fd_(other.fd_), size_(other.size_) {
  other.fd_ = -1;
  other.size_ = 0;
}

AppendFile& AppendFile::operator=(AppendFile&& other) noexcept {
  if (this != &other) {
    if (fd_ >= 0) ::close(fd_);
    fd_ = other.fd_;
    size_ = other.size_;
    other.fd_ = -1;
    other.size_ = 0;
  }
  return *this;
}

void AppendFile::open(const std::string& path) {
  int fd = ::open(path.c_str(), O_RDWR | O_CREAT | O_APPEND | O_CLOEXEC, 0644);
  if (fd < 0) throw Error(errno_text("open append", path));
  fd_ = fd;
  struct stat st{};
  if (::fstat(fd, &st) != 0) {
    ::close(fd);
    fd_ = -1;
    throw Error(errno_text("stat append", path));
  }
  size_ = static_cast<std::uint64_t>(st.st_size);
}

void AppendFile::append(const void* data, std::size_t n) {
  write_all(fd_, static_cast<const char*>(data), n);
  size_ += n;
}

std::uint64_t AppendFile::size() const { return size_; }

void AppendFile::truncate(std::uint64_t size) {
  if (::ftruncate(fd_, static_cast<off_t>(size)) != 0) {
    throw Error(std::string("ftruncate: ") + std::strerror(errno));
  }
  size_ = size;
}

void AppendFile::sync() {
  if (fd_ >= 0 && ::fsync(fd_) != 0) {
    throw Error(std::string("fsync: ") + std::strerror(errno));
  }
}

void AppendFile::close() {
  if (fd_ >= 0) {
    ::close(fd_);
    fd_ = -1;
  }
}

FileReader::FileReader(const std::string& path) {
  fd_ = ::open(path.c_str(), O_RDONLY | O_CLOEXEC);
  if (fd_ < 0) throw Error(errno_text("open reader", path));
  struct stat st{};
  if (::fstat(fd_, &st) != 0) {
    ::close(fd_);
    fd_ = -1;
    throw Error(errno_text("stat reader", path));
  }
  size_ = static_cast<std::uint64_t>(st.st_size);
}

FileReader::~FileReader() {
  if (fd_ >= 0) ::close(fd_);
}

bool FileReader::read_exact(void* dst, std::size_t n) {
  char* p = static_cast<char*>(dst);
  std::size_t left = n;
  while (left > 0) {
    ssize_t r = ::read(fd_, p, left);
    if (r < 0) {
      if (errno == EINTR) continue;
      throw Error(std::string("read: ") + std::strerror(errno));
    }
    if (r == 0) return false;
    p += r;
    left -= static_cast<std::size_t>(r);
  }
  offset_ += n;
  return true;
}

void atomic_write(const std::string& path, const std::string& tmp_path,
                  const void* data, std::size_t n) {
  int fd = ::open(tmp_path.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC,
                  0644);
  if (fd < 0) throw Error(errno_text("open temp", tmp_path));
  try {
    write_all(fd, static_cast<const char*>(data), n);
    if (::fsync(fd) != 0) {
      throw Error(errno_text("fsync temp", tmp_path));
    }
  } catch (...) {
    ::close(fd);
    ::unlink(tmp_path.c_str());
    throw;
  }
  ::close(fd);
  if (::rename(tmp_path.c_str(), path.c_str()) != 0) {
    int e = errno;
    ::unlink(tmp_path.c_str());
    throw Error(std::string("rename: ") + std::strerror(e));
  }
  auto slash = path.find_last_of('/');
  fsync_dir(slash == std::string::npos ? "." : path.substr(0, slash));
}

}  // namespace calibdb::io

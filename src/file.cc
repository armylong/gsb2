#include "file.h"

#include <errno.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

namespace kv {
namespace internal {

File::~File() { Close(); }

void File::Close() {
  if (fd_ >= 0) {
    ::close(fd_);
    fd_ = -1;
  }
}

Status File::Open(const std::string& path, bool create_if_missing) {
  Close();
  path_ = path;
  int flags = O_RDWR;
  if (create_if_missing) flags |= O_CREAT;
  fd_ = ::open(path.c_str(), flags, 0644);
  if (fd_ < 0) {
    return Status::IOError("open " + path + ": " + std::strerror(errno));
  }
  return Status::OK();
}

Status File::Read(uint64_t offset, size_t len, void* out) {
  if (fd_ < 0) return Status::IOError("file not open");
  uint8_t* p = static_cast<uint8_t*>(out);
  size_t done = 0;
  while (done < len) {
    ssize_t n = ::pread(fd_, p + done, len - done, static_cast<off_t>(offset + done));
    if (n < 0) {
      if (errno == EINTR) continue;
      return Status::IOError("pread: " + std::string(std::strerror(errno)));
    }
    if (n == 0) {
      return Status::IOError("unexpected EOF at offset " + std::to_string(offset + done));
    }
    done += static_cast<size_t>(n);
  }
  return Status::OK();
}

Status File::Write(uint64_t offset, size_t len, const void* data) {
  if (fd_ < 0) return Status::IOError("file not open");
  const uint8_t* p = static_cast<const uint8_t*>(data);
  size_t done = 0;
  while (done < len) {
    ssize_t n = ::pwrite(fd_, p + done, len - done, static_cast<off_t>(offset + done));
    if (n < 0) {
      if (errno == EINTR) continue;
      return Status::IOError("pwrite: " + std::string(std::strerror(errno)));
    }
    done += static_cast<size_t>(n);
  }
  return Status::OK();
}

Status File::Sync(bool full) {
  if (fd_ < 0) return Status::IOError("file not open");
#if defined(__APPLE__)
  if (full) {
    int r = ::fcntl(fd_, F_FULLFSYNC);
    if (r == 0) return Status::OK();
    if (errno != EINVAL) {
      return Status::IOError("fcntl F_FULLFSYNC: " +
                             std::string(std::strerror(errno)));
    }
    // EINVAL: filesystem does not support it; fall back to fsync.
  }
#else
  (void)full;
#endif
  for (;;) {
    if (::fsync(fd_) == 0) return Status::OK();
    if (errno == EINTR) continue;
    return Status::IOError("fsync: " + std::string(std::strerror(errno)));
  }
}

Status File::Truncate(uint64_t size) {
  if (fd_ < 0) return Status::IOError("file not open");
  if (::ftruncate(fd_, static_cast<off_t>(size)) != 0) {
    return Status::IOError("ftruncate: " + std::string(std::strerror(errno)));
  }
  return Status::OK();
}

int64_t File::Size() const {
  if (fd_ < 0) return -1;
  struct stat st;
  if (::fstat(fd_, &st) != 0) return -1;
  return static_cast<int64_t>(st.st_size);
}

Status FsyncDir(const std::string& path) {
  std::string dir = path;
  size_t slash = dir.find_last_of('/');
  if (slash == std::string::npos) dir = ".";
  else dir = dir.substr(0, slash);
  int fd = ::open(dir.c_str(), O_RDONLY);
  if (fd < 0) return Status::IOError("open dir " + dir + ": " + std::strerror(errno));
  Status s;
  if (::fsync(fd) != 0) {
    s = Status::IOError("fsync dir: " + std::string(std::strerror(errno)));
  }
  ::close(fd);
  return s;
}

}  // namespace internal
}  // namespace kv

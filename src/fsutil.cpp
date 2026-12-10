#include "av/fsutil.hpp"

#include <sys/stat.h>
#include <unistd.h>
#include <fcntl.h>
#include <signal.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstring>
#include <cstdlib>
#include <filesystem>

namespace av {

uint64_t nowMillis() {
  using namespace std::chrono;
  return static_cast<uint64_t>(
      duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count());
}

namespace crash {

bool active(const char* stage) {
  const char* env = std::getenv("AV_CRASH_STAGE");
  return env != nullptr && stage != nullptr && std::strcmp(env, stage) == 0;
}

[[noreturn]] void die() {
  ::kill(::getpid(), SIGKILL);
  ::_exit(137);
}

void maybe(const char* stage) {
  if (active(stage)) die();
}

}  // namespace crash

namespace fs {

namespace fsstd = std::filesystem;

std::string join(const std::string& a, const std::string& b) {
  if (a.empty()) return b;
  if (b.empty()) return a;
  if (a.back() == '/') return a + b;
  return a + "/" + b;
}

bool exists(const std::string& path) {
  std::error_code ec;
  return fsstd::exists(path, ec);
}

bool isDir(const std::string& path) {
  std::error_code ec;
  return fsstd::is_directory(path, ec);
}

void mkdirs(const std::string& path) {
  std::error_code ec;
  fsstd::create_directories(path, ec);
  if (ec) throw Error(ErrCode::Io, "cannot create directory " + path + ": " + ec.message());
}

void removeFile(const std::string& path) {
  ::unlink(path.c_str());  // ENOENT is fine
}

void removeAll(const std::string& path) {
  std::error_code ec;
  fsstd::remove_all(path, ec);
  if (ec) throw Error(ErrCode::Io, "cannot remove " + path + ": " + ec.message());
}

static void writeAllFd(int fd, const char* data, size_t len) {
  size_t off = 0;
  while (off < len) {
    ssize_t n = ::write(fd, data + off, len - off);
    if (n < 0) {
      if (errno == EINTR) continue;
      throw Error(ErrCode::Io, std::string("write failed: ") + std::strerror(errno));
    }
    off += static_cast<size_t>(n);
  }
}

void writeFile(const std::string& path, const std::string& data) {
  int fd = ::open(path.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0644);
  if (fd < 0) throw Error(ErrCode::Io, "cannot open for write " + path + ": " + std::strerror(errno));
  try {
    writeAllFd(fd, data.data(), data.size());
    if (::close(fd) != 0) throw Error(ErrCode::Io, "close failed: " + std::string(std::strerror(errno)));
  } catch (...) {
    ::close(fd);
    throw;
  }
}

static std::atomic<uint64_t> tempCounter{0};

void writeFileAtomic(const std::string& path, const std::string& data) {
  std::string parent = fsstd::path(path).parent_path().string();
  if (!parent.empty()) mkdirs(parent);
  std::string tmp = path + ".tmp-" + std::to_string(::getpid()) + "-" +
                    std::to_string(tempCounter.fetch_add(1, std::memory_order_relaxed));
  int fd = ::open(tmp.c_str(), O_WRONLY | O_CREAT | O_EXCL, 0644);
  if (fd < 0) throw Error(ErrCode::Io, "cannot create temp " + tmp + ": " + std::strerror(errno));
  try {
    writeAllFd(fd, data.data(), data.size());
    if (::fsync(fd) != 0) throw Error(ErrCode::Io, "fsync failed: " + std::string(std::strerror(errno)));
    if (::close(fd) != 0) throw Error(ErrCode::Io, "close failed: " + std::string(std::strerror(errno)));
  } catch (...) {
    ::close(fd);
    ::unlink(tmp.c_str());
    throw;
  }
  if (::rename(tmp.c_str(), path.c_str()) != 0) {
    int e = errno;
    ::unlink(tmp.c_str());
    throw Error(ErrCode::Io, "rename " + tmp + " -> " + path + " failed: " + std::strerror(e));
  }
  fsyncDir(parent.empty() ? "." : parent);
}

std::string readFile(const std::string& path) {
  int fd = ::open(path.c_str(), O_RDONLY);
  if (fd < 0) throw Error(ErrCode::NotFound, "cannot open " + path + ": " + std::strerror(errno));
  std::string out;
  char buf[65536];
  ssize_t n;
  try {
    while ((n = ::read(fd, buf, sizeof(buf))) > 0) out.append(buf, static_cast<size_t>(n));
  } catch (...) {
    ::close(fd);
    throw;
  }
  int e = errno;
  ::close(fd);
  if (n < 0) throw Error(ErrCode::Io, "read failed " + path + ": " + std::strerror(e));
  return out;
}

void fsyncDir(const std::string& dir) {
  int fd = ::open(dir.c_str(), O_RDONLY | O_DIRECTORY);
  if (fd < 0) return;  // best effort
  ::fsync(fd);
  ::close(fd);
}

std::vector<std::string> listNames(const std::string& dir) {
  std::vector<std::string> names;
  std::error_code ec;
  if (!fsstd::exists(dir, ec)) return names;
  for (const auto& e : fsstd::directory_iterator(dir, ec)) {
    names.push_back(e.path().filename().string());
  }
  if (ec) throw Error(ErrCode::Io, "listdir " + dir + ": " + ec.message());
  std::sort(names.begin(), names.end());
  return names;
}

std::vector<std::string> listNamesMatching(const std::string& dir,
                                          const std::string& suffix) {
  std::vector<std::string> out;
  for (const auto& n : listNames(dir)) {
    if (suffix.empty() || (n.size() >= suffix.size() &&
                           n.compare(n.size() - suffix.size(), suffix.size(), suffix) == 0)) {
      out.push_back(n);
    }
  }
  return out;
}

uint64_t fileLogicalSize(const std::string& path) {
  struct stat st;
  if (::stat(path.c_str(), &st) != 0) return 0;
  return static_cast<uint64_t>(st.st_size);
}

uint64_t fileAllocatedSize(const std::string& path) {
  struct stat st;
  if (::stat(path.c_str(), &st) != 0) return 0;
  return static_cast<uint64_t>(st.st_blocks) * 512ULL;
}

DiskUsage walkUsage(const std::string& root) {
  DiskUsage u;
  std::error_code ec;
  if (!fsstd::exists(root, ec)) return u;
  for (auto it = fsstd::recursive_directory_iterator(root, ec);
       it != fsstd::recursive_directory_iterator(); it.increment(ec)) {
    if (ec) break;
    if (!it->is_regular_file(ec)) continue;
    std::string p = it->path().string();
    struct stat st;
    if (::stat(p.c_str(), &st) != 0) continue;
    u.logicalBytes += static_cast<uint64_t>(st.st_size);
    u.allocatedBytes += static_cast<uint64_t>(st.st_blocks) * 512ULL;
    ++u.fileCount;
  }
  return u;
}

uint64_t sweepTempFiles(const std::string& root) {
  uint64_t removed = 0;
  std::error_code ec;
  if (!fsstd::exists(root, ec)) return 0;
  for (auto it = fsstd::recursive_directory_iterator(root, ec);
       it != fsstd::recursive_directory_iterator(); it.increment(ec)) {
    if (ec) break;
    if (!it->is_regular_file(ec)) continue;
    std::string name = it->path().filename().string();
    if (name.find(".tmp") != std::string::npos ||
        name.rfind(".staging-", 0) == 0) {
      if (::unlink(it->path().string().c_str()) == 0) ++removed;
    }
  }
  return removed;
}

FileLock::FileLock(const std::string& lockPath, bool exclusive) {
  std::string parent = fsstd::path(lockPath).parent_path().string();
  if (!parent.empty()) mkdirs(parent);
  fd_ = ::open(lockPath.c_str(), O_RDWR | O_CREAT, 0644);
  if (fd_ < 0) throw Error(ErrCode::Io, "cannot open lock " + lockPath + ": " + std::strerror(errno));
  int op = exclusive ? LOCK_EX : LOCK_SH;
  if (::flock(fd_, op) != 0) {
    int e = errno;
    ::close(fd_);
    fd_ = -1;
    throw Error(ErrCode::Locked, "flock failed " + lockPath + ": " + std::strerror(e));
  }
  locked_ = true;
}

FileLock::~FileLock() { release(); }

void FileLock::release() {
  if (fd_ >= 0) {
    if (locked_) ::flock(fd_, LOCK_UN);
    ::close(fd_);
    fd_ = -1;
    locked_ = false;
  }
}

}  // namespace fs
}  // namespace av

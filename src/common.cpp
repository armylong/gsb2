#include "common.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cstdlib>
#include <filesystem>

namespace fs = std::filesystem;

namespace lathebatch::detail {

namespace {
// CRC32-IEEE 表（与 zlib/PNG 一致），逐字节计算，零依赖。
struct CrcTable {
  uint32_t table[256]{};
  CrcTable() {
    for (uint32_t i = 0; i < 256; ++i) {
      uint32_t c = i;
      for (int k = 0; k < 8; ++k) c = (c & 1) ? (0xedb88320u ^ (c >> 1)) : (c >> 1);
      table[i] = c;
    }
  }
};
const CrcTable& crc_table() {
  static CrcTable t;
  return t;
}
}  // namespace

uint32_t crc32_ieee(const uint8_t* data, size_t len, uint32_t init) {
  uint32_t crc = init ^ 0xffffffffu;
  const auto& t = crc_table().table;
  for (size_t i = 0; i < len; ++i) crc = t[(crc ^ data[i]) & 0xff] ^ (crc >> 8);
  return crc ^ 0xffffffffu;
}

uint32_t crc32_ieee(const std::vector<uint8_t>& b, uint32_t init) {
  return crc32_ieee(b.data(), b.size(), init);
}

uint64_t fnv1a64(const uint8_t* data, size_t len, uint64_t init) {
  uint64_t h = init;
  for (size_t i = 0; i < len; ++i) {
    h ^= data[i];
    h *= 0x100000001b3ULL;
  }
  return h;
}

uint64_t fnv1a64(const std::vector<uint8_t>& b) { return fnv1a64(b.data(), b.size()); }

std::string hex16(uint64_t v) {
  static const char* digits = "0123456789abcdef";
  std::string s(16, '0');
  for (int i = 15; i >= 0; --i) {
    s[i] = digits[v & 0xf];
    v >>= 4;
  }
  return s;
}

int64_t now_ms() {
  using namespace std::chrono;
  return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}

uint64_t splitmix64(uint64_t& state) {
  uint64_t z = (state += 0x9e3779b97f4a7c15ULL);
  z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
  z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
  return z ^ (z >> 31);
}

bool file_exists(const std::string& path) {
  std::error_code ec;
  return fs::exists(path, ec);
}

bool is_dir(const std::string& path) {
  std::error_code ec;
  return fs::is_directory(path, ec);
}

void mkdir_p(const std::string& path) {
  std::error_code ec;
  fs::create_directories(path, ec);
  if (ec) throw StoreError(ErrorCode::Io, "无法创建目录 " + path + ": " + ec.message());
}

std::string join_path(const std::string& a, const std::string& b) {
  if (a.empty()) return b;
  if (a.back() == '/') return a + b;
  return a + "/" + b;
}

void fsync_fd(int fd) {
#if defined(__APPLE__)
  // macOS 上 fsync() 只刷内核缓存；fcntl F_FULLFSYNC 才能保证落盘（APFS/SSD）。
  if (fcntl(fd, F_FULLFSYNC) != 0) {
    if (fsync(fd) != 0) {
      throw StoreError(ErrorCode::Io, std::string("fsync 失败: ") + std::strerror(errno));
    }
  }
#else
  if (fsync(fd) != 0) {
    throw StoreError(ErrorCode::Io, std::string("fsync 失败: ") + std::strerror(errno));
  }
#endif
}

void fsync_dir(const std::string& dir_path) {
  int fd = ::open(dir_path.c_str(), O_RDONLY | O_DIRECTORY);
  if (fd < 0) {
    // 某些平台不支持 O_DIRECTORY，退化为普通打开。
    fd = ::open(dir_path.c_str(), O_RDONLY);
  }
  if (fd < 0) {
    throw StoreError(ErrorCode::Io, "无法打开目录进行 fsync: " + dir_path + ": " + std::strerror(errno));
  }
  ScopeExit close_fd([fd] { ::close(fd); });
  fsync_fd(fd);
}

void atomic_write_file(const std::string& path, const uint8_t* data, size_t len) {
  const std::string tmp = path + ".tmp";
  int fd = ::open(tmp.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0644);
  if (fd < 0) throw StoreError(ErrorCode::Io, "无法写入临时文件 " + tmp + ": " + std::strerror(errno));
  ScopeExit close_fd([fd] { ::close(fd); });
  size_t off = 0;
  while (off < len) {
    ssize_t n = ::write(fd, data + off, len - off);
    if (n < 0) {
      if (errno == EINTR) continue;
      throw StoreError(ErrorCode::Io, "写文件失败 " + tmp + ": " + std::strerror(errno));
    }
    off += size_t(n);
  }
  fsync_fd(fd);
  if (::rename(tmp.c_str(), path.c_str()) != 0) {
    throw StoreError(ErrorCode::Io, "原子替换失败 " + path + ": " + std::strerror(errno));
  }
  // 目录项变更需要 fsync 目录才在崩溃后可见。
  fsync_dir(fs::path(path).parent_path().string());
}

void atomic_write_file(const std::string& path, const std::vector<uint8_t>& data) {
  atomic_write_file(path, data.data(), data.size());
}

std::vector<uint8_t> read_file_all(const std::string& path) {
  int fd = ::open(path.c_str(), O_RDONLY);
  if (fd < 0) throw StoreError(ErrorCode::NotFound, "文件不存在: " + path);
  ScopeExit close_fd([fd] { ::close(fd); });
  struct stat st {};
  if (::fstat(fd, &st) != 0) throw StoreError(ErrorCode::Io, "fstat 失败: " + path);
  std::vector<uint8_t> out(size_t(st.st_size));
  size_t off = 0;
  while (off < out.size()) {
    ssize_t n = ::read(fd, out.data() + off, out.size() - off);
    if (n < 0) {
      if (errno == EINTR) continue;
      throw StoreError(ErrorCode::Io, "读文件失败 " + path + ": " + std::strerror(errno));
    }
    if (n == 0) break;
    off += size_t(n);
  }
  out.resize(off);
  return out;
}

void remove_file_if_exists(const std::string& path) {
  if (::unlink(path.c_str()) != 0 && errno != ENOENT) {
    throw StoreError(ErrorCode::Io, "删除文件失败 " + path + ": " + std::strerror(errno));
  }
}

std::vector<std::string> list_dir(const std::string& dir) {
  std::vector<std::string> names;
  DIR* d = ::opendir(dir.c_str());
  if (!d) return names;
  ScopeExit closedir_guard([d] { ::closedir(d); });
  while (auto* ent = ::readdir(d)) {
    std::string name = ent->d_name;
    if (name == "." || name == "..") continue;
    names.push_back(name);
  }
  std::sort(names.begin(), names.end());
  return names;
}

FileLock::FileLock(const std::string& lock_path) : path_(lock_path) {
  fd_ = ::open(path_.c_str(), O_RDWR | O_CREAT, 0644);
  if (fd_ < 0) throw StoreError(ErrorCode::Io, "无法打开锁文件 " + path_ + ": " + std::strerror(errno));
  // 多进程并发提交时排队等待（最多 30s）；持锁进程崩溃后内核会自动释放 flock。
  constexpr int kTimeoutMs = 30000;
  int waited = 0;
  while (::flock(fd_, LOCK_EX | LOCK_NB) != 0) {
    int e = errno;
    if (e != EWOULDBLOCK && e != EAGAIN) {
      ::close(fd_);
      fd_ = -1;
      throw StoreError(ErrorCode::Io,
                        "获取文件锁失败: " + std::string(std::strerror(e)));
    }
    if (waited >= kTimeoutMs) {
      ::close(fd_);
      fd_ = -1;
      throw StoreError(ErrorCode::Locked, "库被另一个进程长时间占用: " + path_);
    }
    usleep(20 * 1000);
    waited += 20;
  }
}

FileLock::~FileLock() {
  if (fd_ >= 0) {
    ::flock(fd_, LOCK_UN);
    ::close(fd_);
  }
}

}  // namespace lathebatch::detail

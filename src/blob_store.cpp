#include "av/blob_store.hpp"

#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <atomic>
#include <cstring>
#include <filesystem>

#include "av/fsutil.hpp"
#include "av/sha256.hpp"

namespace av {

namespace fsstd = std::filesystem;

// ---------- BlobReader ----------

BlobReader::BlobReader(int fd, uint64_t size) : fd_(fd), size_(size) {}

BlobReader::~BlobReader() {
  if (fd_ >= 0) ::close(fd_);
}

size_t BlobReader::read(void* buf, size_t n) {
  if (fd_ < 0) return 0;
  ssize_t r;
  do {
    r = ::read(fd_, buf, n);
  } while (r < 0 && errno == EINTR);
  if (r < 0) throw Error(ErrCode::Io, std::string("blob read failed: ") + std::strerror(errno));
  pos_ += static_cast<uint64_t>(r);
  return static_cast<size_t>(r);
}

std::string BlobReader::readAll() {
  std::string out;
  out.resize(static_cast<size_t>(size_));
  size_t off = 0;
  while (off < out.size()) {
    size_t got = read(out.data() + off, out.size() - off);
    if (got == 0) break;
    off += got;
  }
  out.resize(off);
  return out;
}

// ---------- BlobStore ----------

BlobStore::BlobStore(std::string blobRoot) : root_(std::move(blobRoot)) {
  fs::mkdirs(root_);
}

std::string BlobStore::shardOf(const BlobId& id) {
  if (id.size() < 2) return "00";
  return id.substr(0, 2);
}

std::string BlobStore::pathFor(const BlobId& id) const {
  return fs::join(fs::join(root_, shardOf(id)), id + ".blob");
}

bool BlobStore::exists(const BlobId& id) const {
  return fs::exists(pathFor(id));
}

static std::atomic<uint64_t> blobTempCounter{0};

BlobId BlobStore::put(const std::string& content) {
  BlobId id = Sha256::hex(content);
  std::string finalPath = pathFor(id);
  if (fs::exists(finalPath)) return id;  // identical content already stored

  std::string shardDir = fs::join(root_, shardOf(id));
  fs::mkdirs(shardDir);
  std::string tmp = fs::join(shardDir, ".staging-" + id + "-" +
                                        std::to_string(::getpid()) + "-" +
                                        std::to_string(blobTempCounter.fetch_add(1)));
  int fd = ::open(tmp.c_str(), O_WRONLY | O_CREAT | O_EXCL, 0644);
  if (fd < 0) throw Error(ErrCode::Io, "create blob temp failed: " + std::string(std::strerror(errno)));
  try {
    size_t off = 0;
    while (off < content.size()) {
      ssize_t n = ::write(fd, content.data() + off, content.size() - off);
      if (n < 0) {
        if (errno == EINTR) continue;
        throw Error(ErrCode::Io, "blob write failed: " + std::string(std::strerror(errno)));
      }
      off += static_cast<size_t>(n);
    }
    if (::fsync(fd) != 0) throw Error(ErrCode::Io, "blob fsync failed");
    if (::close(fd) != 0) throw Error(ErrCode::Io, "blob close failed");
  } catch (...) {
    ::close(fd);
    ::unlink(tmp.c_str());
    throw;
  }
  if (::rename(tmp.c_str(), finalPath.c_str()) != 0) {
    int e = errno;
    ::unlink(tmp.c_str());
    throw Error(ErrCode::Io,
                std::string("blob rename failed: ") + std::strerror(e));
  }
  // Directory entry durability is barriers-batched by the Store via fsyncDir.
  return id;
}

std::string BlobStore::readAll(const BlobId& id) const {
  return fs::readFile(pathFor(id));
}

std::unique_ptr<BlobReader> BlobStore::open(const BlobId& id) const {
  std::string p = pathFor(id);
  int fd = ::open(p.c_str(), O_RDONLY);
  if (fd < 0)
    throw Error(ErrCode::NotFound,
                "blob missing: " + id + " (" + std::string(std::strerror(errno)) + ")");
  struct stat st;
  uint64_t sz = 0;
  if (::fstat(fd, &st) == 0) sz = static_cast<uint64_t>(st.st_size);
  return std::make_unique<BlobReader>(fd, sz);
}

uint64_t BlobStore::sizeOf(const BlobId& id) const {
  return fs::fileLogicalSize(pathFor(id));
}

void BlobStore::sweep(const std::set<BlobId>& reachable, GcReport& rep) {
  std::error_code ec;
  if (!fsstd::exists(root_, ec)) return;
  for (const auto& shardEntry : fsstd::directory_iterator(root_, ec)) {
    if (ec) break;
    if (!shardEntry.is_directory(ec)) continue;
    std::string shard = shardEntry.path().string();
    std::error_code ec2;
    for (const auto& f : fsstd::directory_iterator(shard, ec2)) {
      if (ec2) break;
      if (!f.is_regular_file(ec2)) continue;
      std::string name = f.path().filename().string();
      std::string p = f.path().string();
      if (name.find(".tmp") != std::string::npos || name.rfind(".staging-", 0) == 0) {
        rep.tempFilesRemoved++;
        rep.bytesFreedLogical += fs::fileLogicalSize(p);
        rep.bytesFreedAllocated += fs::fileAllocatedSize(p);
        ::unlink(p.c_str());
        continue;
      }
      const std::string suffix = ".blob";
      if (name.size() <= suffix.size() ||
          name.compare(name.size() - suffix.size(), suffix.size(), suffix) != 0)
        continue;
      BlobId id = name.substr(0, name.size() - suffix.size());
      if (reachable.count(id)) continue;
      rep.blobFilesRemoved++;
      rep.bytesFreedLogical += fs::fileLogicalSize(p);
      rep.bytesFreedAllocated += fs::fileAllocatedSize(p);
      ::unlink(p.c_str());
    }
  }
  fs::fsyncDir(root_);
}

}  // namespace av

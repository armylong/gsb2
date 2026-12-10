#include "av/pin.hpp"

#include <sys/stat.h>
#include <sys/time.h>
#include <unistd.h>

#include <chrono>
#include <cstdlib>
#include <fstream>
#include <random>
#include <sstream>

#include "av/fsutil.hpp"
#include "av/types.hpp"

namespace av {

namespace {
uint64_t statMtimeMs(const std::string& p) {
  struct stat st;
  if (::stat(p.c_str(), &st) != 0) return 0;
  return static_cast<uint64_t>(st.st_mtimespec.tv_sec) * 1000ULL +
         static_cast<uint64_t>(st.st_mtimespec.tv_nsec) / 1000000ULL;
}
}  // namespace

Pin::Pin(std::string pinsDir, uint64_t releaseId)
    : pinsDir_(std::move(pinsDir)), releaseId_(releaseId) {
  fs::mkdirs(pinsDir_);
  static std::atomic<uint64_t> pinSeq{0};
  uint64_t rnd = static_cast<uint64_t>(std::random_device{}()) << 32 |
                 static_cast<uint64_t>(std::random_device{}());
  path_ = fs::join(pinsDir_,
                   std::to_string(::getpid()) + "-" +
                       std::to_string(nowMillis()) + "-" +
                       std::to_string(pinSeq.fetch_add(1)) + "-" +
                       std::to_string(rnd) + ".pin");
  std::ostringstream oss;
  oss << releaseId_ << "\n" << ::getpid() << "\n" << nowMillis() << "\n";
  fs::writeFile(path_, oss.str());

  heartbeat_ = std::thread([this]() {
    std::unique_lock<std::mutex> lk(waitMu_);
    while (!stop_.load(std::memory_order_relaxed)) {
      touch();
      waitCv_.wait_for(lk, std::chrono::seconds(1),
                       [this] { return stop_.load(std::memory_order_relaxed); });
    }
  });
}

Pin::~Pin() {
  {
    std::lock_guard<std::mutex> lk(waitMu_);
    stop_.store(true, std::memory_order_relaxed);
  }
  waitCv_.notify_all();
  if (heartbeat_.joinable()) heartbeat_.join();
  fs::removeFile(path_);
}

void Pin::touch() {
  ::utimes(path_.c_str(), nullptr);  // refresh mtime to now
}

std::vector<uint64_t> Pin::livePinnedReleases(const std::string& pinsDir,
                                              uint64_t ttlMs, uint64_t* staleRemoved) {
  std::vector<uint64_t> live;
  uint64_t stale = 0;
  if (!fs::isDir(pinsDir)) {
    if (staleRemoved) *staleRemoved = 0;
    return live;
  }
  uint64_t now = nowMillis();
  for (const std::string& name : fs::listNames(pinsDir)) {
    const std::string suffix = ".pin";
    if (name.size() <= suffix.size() ||
        name.compare(name.size() - suffix.size(), suffix.size(), suffix) != 0)
      continue;
    std::string p = fs::join(pinsDir, name);
    uint64_t mt = statMtimeMs(p);
    bool fresh = (now >= mt) && (now - mt) <= ttlMs;
    uint64_t id = 0;
    if (fresh) {
      try {
        std::string content = fs::readFile(p);
        id = static_cast<uint64_t>(std::strtoull(content.c_str(), nullptr, 10));
      } catch (...) {
        id = 0;
      }
    }
    if (fresh && id > 0) {
      live.push_back(id);
    } else {
      ++stale;
      fs::removeFile(p);
    }
  }
  if (staleRemoved) *staleRemoved = stale;
  return live;
}

}  // namespace av

#pragma once

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace av {

// A durable reader lease on one release. The pin file under <pinsDir> is the
// cross-process root that GC must respect; a background thread refreshes its
// mtime (heartbeat) while the reader is alive. Destroying the Pin removes the
// file. A killed process leaves a stale pin that GC reaps after pinTtlMs.
class Pin {
public:
  Pin(std::string pinsDir, uint64_t releaseId);
  ~Pin();
  Pin(const Pin&) = delete;
  Pin& operator=(const Pin&) = delete;

  uint64_t releaseId() const { return releaseId_; }
  const std::string& path() const { return path_; }
  void touch();  // refresh mtime now

  // Return release ids with a fresh pin file. Stale/unparseable pin files are
  // unlinked and counted in staleRemoved (may be null).
  static std::vector<uint64_t> livePinnedReleases(const std::string& pinsDir,
                                                  uint64_t ttlMs,
                                                  uint64_t* staleRemoved = nullptr);

private:
  std::string pinsDir_;
  std::string path_;
  uint64_t releaseId_;
  std::atomic<bool> stop_{false};
  std::mutex waitMu_;
  std::condition_variable waitCv_;
  std::thread heartbeat_;
};

}  // namespace av

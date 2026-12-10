#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "av/types.hpp"

namespace av::fs {

std::string join(const std::string& a, const std::string& b);

bool exists(const std::string& path);
bool isDir(const std::string& path);
void mkdirs(const std::string& path);  // recursive, no-op if present

void removeFile(const std::string& path);                 // ignore ENOENT
void removeAll(const std::string& path);                  // recursive (test roots)

std::string readFile(const std::string& path);            // throws av::Error
void writeFile(const std::string& path, const std::string& data);  // plain write+close
// Write <path>.tmp-<tag>, fsync it, atomically rename over <path>, fsync parent dir.
void writeFileAtomic(const std::string& path, const std::string& data);

void fsyncDir(const std::string& dir);  // best-effort durability barrier

std::vector<std::string> listNames(const std::string& dir);  // sorted; throws if missing
std::vector<std::string> listNamesMatching(const std::string& dir,
                                          const std::string& suffixOrEmpty);

uint64_t fileLogicalSize(const std::string& path);
uint64_t fileAllocatedSize(const std::string& path);  // st_blocks * 512
DiskUsage walkUsage(const std::string& root);

// Recursively delete files whose name contains ".tmp" (crash leftovers).
uint64_t sweepTempFiles(const std::string& root);

// RAII flock wrapper. Locks <lockPath> (created if needed). Blocking.
class FileLock {
public:
  FileLock(const std::string& lockPath, bool exclusive);
  ~FileLock();
  FileLock(const FileLock&) = delete;
  FileLock& operator=(const FileLock&) = delete;
  void release();

private:
  int fd_ = -1;
  bool locked_ = false;
};

}  // namespace av::fs

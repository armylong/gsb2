#ifndef KV_SRC_FILE_H_
#define KV_SRC_FILE_H_

#include <cstring>
#include <string>

#include "kv/kv.h"

namespace kv {
namespace internal {

class File {
 public:
  File() = default;
  ~File();
  File(const File&) = delete;
  File& operator=(const File&) = delete;

  Status Open(const std::string& path, bool create_if_missing);
  void Close();

  Status Read(uint64_t offset, size_t len, void* out);
  Status Write(uint64_t offset, size_t len, const void* data);
  Status Sync(bool full);
  Status Truncate(uint64_t size);

  int64_t Size() const;
  bool is_open() const { return fd_ >= 0; }
  const std::string& path() const { return path_; }

 private:
  std::string path_;
  int fd_ = -1;
};

Status FsyncDir(const std::string& path);

}  // namespace internal
}  // namespace kv

#endif  // KV_SRC_FILE_H_

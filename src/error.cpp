#include "calibdb/calibdb.h"

#include <string>

namespace calibdb {

Error::Error(std::string what) : what_(std::move(what)) {}

const char* Error::what() const noexcept { return what_.c_str(); }

std::string_view op_name(Op op) {
  switch (op) {
    case Op::Assert:
      return "assert";
    case Op::Supersede:
      return "supersede";
    case Op::Revoke:
      return "revoke";
  }
  return "?";
}

}  // namespace calibdb

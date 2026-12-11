#include "test_framework.h"

namespace lbtest {
// 测试用例注册表的唯一实体定义（各 LB_TEST 的静态 Registrar 向这里注册）。
std::vector<TestCase>& registry() {
  static std::vector<TestCase> r;
  return r;
}
}  // namespace lbtest

int main(int argc, char** argv) {
  return lbtest::run_all(argc, argv);
}

// Test runner entry point. All TBT_TEST cases self-register via static
// initializers across the test_*.cpp translation units.
#include "test_framework.hpp"

int main(int argc, char** argv) {
  return tbtest::run_all(argc, argv);
}

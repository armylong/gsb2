cmake_minimum_required(VERSION 3.20)
project(calibdb LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

option(CALIBDB_BUILD_TESTS "Build tests and tools" ON)

add_library(calibdb STATIC
  src/apply.cpp
  src/atomic_writer.cpp
  src/codec.cpp
  src/common.cpp
  src/error.cpp
  src/fileio.cpp
  src/model.cpp
  src/store_api.cpp
  src/store_lifecycle.cpp
  src/store_query.cpp
  src/store_write.cpp
  src/validate.cpp
  src/wal.cpp
)
target_include_directories(calibdb PUBLIC include PRIVATE src)
target_compile_options(calibdb PRIVATE -Wall -Wextra)

if(CALIBDB_BUILD_TESTS)
  enable_testing()
  add_executable(calibdb_tests tests/tests.cpp)
  target_link_libraries(calibdb_tests PRIVATE calibdb)
  target_compile_definitions(calibdb_tests PRIVATE CALIBDB_TEST_HOOKS)
  add_test(NAME calibdb_tests COMMAND calibdb_tests)

  add_executable(calibdb_cli tools/calibdb_cli.cpp)
  target_link_libraries(calibdb_cli PRIVATE calibdb)

  if(EXISTS ${CMAKE_CURRENT_SOURCE_DIR}/bench/bench.cpp)
    add_executable(calibdb_bench bench/bench.cpp)
    target_link_libraries(calibdb_bench PRIVATE calibdb)
  endif()
endif()

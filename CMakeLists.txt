cmake_minimum_required(VERSION 3.20)
project(lathebatch LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

# 本机/评测机均为 clang 或 g++；开启常用警告，不把警告当错误。
add_compile_options(-Wall -Wextra -Wpedantic -Wno-unused-parameter)

find_package(Threads REQUIRED)

add_library(lathebatch STATIC
  src/common.cpp
  src/codec.cpp
  src/compress.cpp
  src/wal.cpp
  src/segment.cpp
  src/manifest.cpp
  src/engine.cpp
  src/engine_recover.cpp
  src/engine_write.cpp
  src/engine_read.cpp
  src/compaction.cpp
  src/report.cpp
)
target_include_directories(lathebatch PUBLIC
  $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
  $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/src>
)
target_link_libraries(lathebatch PUBLIC Threads::Threads)

# 可选：-DLATHEBATCH_ASAN=ON 时给库与工具加 ASan/UBSan（供 build-san 使用）。
option(LATHEBATCH_ASAN "Build with AddressSanitizer and UndefinedBehaviorSanitizer" OFF)
if(LATHEBATCH_ASAN)
  target_compile_options(lathebatch PUBLIC -fsanitize=address,undefined -fno-omit-frame-pointer -g)
  target_link_options(lathebatch PUBLIC -fsanitize=address,undefined)
endif()

add_executable(lathe_cli tools/lathe_cli.cpp)
target_link_libraries(lathe_cli PRIVATE lathebatch)
if(LATHEBATCH_ASAN)
  target_compile_options(lathe_cli PRIVATE -fsanitize=address,undefined -fno-omit-frame-pointer -g)
  target_link_options(lathe_cli PRIVATE -fsanitize=address,undefined)
endif()

add_executable(lathe_bench bench/bench_5m.cpp)
target_link_libraries(lathe_bench PRIVATE lathebatch)
if(LATHEBATCH_ASAN)
  target_compile_options(lathe_bench PRIVATE -fsanitize=address,undefined -fno-omit-frame-pointer -g)
  target_link_options(lathe_bench PRIVATE -fsanitize=address,undefined)
endif()

enable_testing()
add_executable(lathe_tests
  tests/test_framework.h
  tests/main.cpp
  tests/test_basic.cpp
  tests/test_concurrency.cpp
  tests/test_compaction.cpp
  tests/test_crash.cpp
  tests/test_cli_mp.cpp
)
target_link_libraries(lathe_tests PRIVATE lathebatch)
add_dependencies(lathe_tests lathe_cli)
target_compile_definitions(lathe_tests PRIVATE
  LATHE_CLI_BIN="$<TARGET_FILE:lathe_cli>"
  LATHE_BENCH_BIN="$<TARGET_FILE:lathe_bench>"
)
if(LATHEBATCH_ASAN)
  target_compile_options(lathe_tests PRIVATE -fsanitize=address,undefined -fno-omit-frame-pointer -g)
  target_link_options(lathe_tests PRIVATE -fsanitize=address,undefined)
endif()
add_test(NAME lathe_tests COMMAND lathe_tests)
set_tests_properties(lathe_tests PROPERTIES TIMEOUT 300)

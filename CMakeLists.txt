cmake_minimum_required(VERSION 3.10)
project(sse_json_parser LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

add_library(ssejson STATIC
  src/json_stream.cpp
  src/sse_parser.cpp
)
target_include_directories(ssejson PUBLIC
  ${CMAKE_CURRENT_SOURCE_DIR}/include
)
target_compile_options(ssejson PRIVATE
  $<$<CXX_COMPILER_ID:Clang,GNU>:-Wall -Wextra -Wpedantic>
)

option(SSEJSON_BUILD_TESTS "Build the test suite" ON)
option(SSEJSON_BUILD_BENCH "Build the benchmark" ON)
option(SSEJSON_BUILD_EXAMPLE "Build the consumer example" ON)

if(SSEJSON_BUILD_TESTS)
  enable_testing()
  add_executable(test_sse tests/test_parser.cpp)
  target_link_libraries(test_sse PRIVATE ssejson)
  target_compile_options(test_sse PRIVATE
    $<$<CXX_COMPILER_ID:Clang,GNU>:-Wall -Wextra -Wpedantic>)
  add_test(NAME sse_parser_tests COMMAND test_sse)
endif()

if(SSEJSON_BUILD_BENCH)
  add_executable(bench_sse bench/bench.cpp)
  target_link_libraries(bench_sse PRIVATE ssejson)
endif()

if(SSEJSON_BUILD_EXAMPLE)
  add_executable(sse_consumer examples/consumer.cpp)
  target_link_libraries(sse_consumer PRIVATE ssejson)
endif()

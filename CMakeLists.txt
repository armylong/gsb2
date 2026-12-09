cmake_minimum_required(VERSION 3.16)
project(tbc_telemetry_codec VERSION 1.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

# The library is header-only: consumers just add include/ to their path.
add_library(tbc INTERFACE)
target_include_directories(tbc INTERFACE
  $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
  $<INSTALL_INTERFACE:include>)

option(TBC_BUILD_TESTS "Build TBC unit tests" ON)
option(TBC_BUILD_BENCH "Build throughput benchmark" ON)
option(TBC_BUILD_DEMO "Build end-to-end demo" ON)
option(TBC_BUILD_FUZZ "Build standalone mutation fuzzer" ON)

set(TBC_WARN_FLAGS -Wall -Wextra -Wpedantic -Wshadow)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
  add_compile_options(${TBC_WARN_FLAGS})
endif()

if(TBC_BUILD_TESTS)
  enable_testing()
  file(GLOB TBC_TEST_SRCS CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/tests/test_*.cpp")
  add_executable(tbc_tests ${TBC_TEST_SRCS})
  target_link_libraries(tbc_tests PRIVATE tbc)
  target_include_directories(tbc_tests PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/include
    ${CMAKE_CURRENT_SOURCE_DIR}/examples
    ${CMAKE_CURRENT_SOURCE_DIR}/tests)
  add_test(NAME tbc_unit_tests COMMAND tbc_tests)
endif()

if(TBC_BUILD_BENCH)
  add_executable(tbc_bench bench/bench_throughput.cpp)
  target_link_libraries(tbc_bench PRIVATE tbc)
  target_include_directories(tbc_bench PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/include
    ${CMAKE_CURRENT_SOURCE_DIR}/examples)
endif()

if(TBC_BUILD_DEMO)
  add_executable(tbc_demo examples/telemetry_demo.cpp)
  target_link_libraries(tbc_demo PRIVATE tbc)
  target_include_directories(tbc_demo PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/include
    ${CMAKE_CURRENT_SOURCE_DIR}/examples)
endif()

if(TBC_BUILD_FUZZ)
  add_executable(tbc_fuzz fuzz/fuzz_mutate.cpp)
  target_link_libraries(tbc_fuzz PRIVATE tbc)
  target_include_directories(tbc_fuzz PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/include
    ${CMAKE_CURRENT_SOURCE_DIR}/examples)
endif()

install(DIRECTORY include/tbc DESTINATION include)

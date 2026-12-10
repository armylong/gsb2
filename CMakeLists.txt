cmake_minimum_required(VERSION 3.16)
project(assetvault LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

option(AV_SANITIZE "Build with AddressSanitizer + UndefinedBehaviorSanitizer" OFF)

add_compile_options(-Wall -Wextra -Wpedantic)
if(CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
  add_compile_options(-Wno-unused-parameter -Wno-sign-compare)
endif()

if(AV_SANITIZE)
  add_compile_options(-fsanitize=address,undefined -fno-omit-frame-pointer)
  add_link_options(-fsanitize=address,undefined)
endif()

find_package(Threads REQUIRED)

set(AV_CORE_SOURCES
  src/sha256.cpp
  src/crc32.cpp
  src/codec.cpp
  src/fsutil.cpp
  src/wal.cpp
  src/blob_store.cpp
  src/pin.cpp
  src/store.cpp
)

add_library(av_core STATIC ${AV_CORE_SOURCES})
target_include_directories(av_core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_link_libraries(av_core PUBLIC Threads::Threads)

add_executable(av_cli src/cli_main.cpp)
set_target_properties(av_cli PROPERTIES OUTPUT_NAME av)
target_link_libraries(av_cli PRIVATE av_core)

add_executable(av_tests tests/test_main.cpp)
target_link_libraries(av_tests PRIVATE av_core)

add_executable(av_verify tools/verify_stress.cpp)
target_link_libraries(av_verify PRIVATE av_core)

enable_testing()
add_test(NAME unit_tests COMMAND av_tests)

# Convenience: a single check target builds everything and runs unit tests.
add_custom_target(check
  COMMAND ${CMAKE_CTEST_COMMAND} --output-on-failure
  DEPENDS av_tests
  WORKING_DIRECTORY ${CMAKE_BINARY_DIR}
  VERBATIM)

cmake_minimum_required(VERSION 3.16)
project(rd_solver CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

add_compile_options(-Wall -Wextra -Wpedantic -Wshadow)
# Optimization/debug flags come from CMake's per-config defaults
# (Release: -O3 -DNDEBUG; RelWithDebInfo: -O2 -g -DNDEBUG).

option(RD_SANITIZE "Build with AddressSanitizer + UndefinedBehaviorSanitizer" OFF)
if(RD_SANITIZE)
  add_compile_options(-fsanitize=address,undefined -fno-omit-frame-pointer -O1 -g)
  add_link_options(-fsanitize=address,undefined)
  message(STATUS "rd_solver: sanitizer build enabled (ASan+UBSan)")
endif()

add_executable(rd_solver
  src/main.cpp
  src/models.cpp
  src/io.cpp
  src/solvers.cpp
  src/experiments.cpp
  src/tests.cpp
)
target_include_directories(rd_solver PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/src)

# Keep the binary and all runtime artefacts out of the source tree.
set_target_properties(rd_solver PROPERTIES
  RUNTIME_OUTPUT_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/build/bin")

enable_testing()
add_test(NAME selftest COMMAND rd_solver selftest --quick
         WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}")

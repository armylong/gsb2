cmake_minimum_required(VERSION 3.16)
project(swe1d2d LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

add_compile_options(-Wall -Wextra -Wpedantic -Wno-unused-parameter)

# Main solver CLI
add_executable(swe src/main.cpp)
target_include_directories(swe PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/include)

# Unit / regression tests
enable_testing()
add_executable(swe_tests tests/test_swe.cpp)
target_include_directories(swe_tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/include)
add_test(NAME unit_tests COMMAND swe_tests)

# Convenience target: build + run the full verification script
find_package(Python3 COMPONENTS Interpreter QUIET)
if(Python3_Interpreter_FOUND)
  add_custom_target(verify
    COMMAND ${Python3_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/scripts/verify.py
            --build-dir ${CMAKE_BINARY_DIR}
    WORKING_DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR}
    COMMENT "Running full SWE verification suite")
endif()

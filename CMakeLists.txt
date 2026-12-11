cmake_minimum_required(VERSION 3.16)
project(thermal_table CXX)

# Dependency-free C++17 rotary ceramic table heat-balance / peak-angle tool.

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

option(THERMAL_BUILD_TESTS "Build the unit/invariant test suite" ON)

add_library(thermal_core STATIC
    src/config.cpp
    src/solver.cpp
    src/reference.cpp
    src/report.cpp
    src/verify.cpp
)
target_include_directories(thermal_core PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}/include
)
target_compile_definitions(thermal_core PUBLIC
    THERMAL_CONFIG_DIR="${CMAKE_CURRENT_SOURCE_DIR}/configs"
)

if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
    target_compile_options(thermal_core PRIVATE
        -Wall -Wextra -Wpedantic -Wshadow
    )
endif()

add_executable(thermal_tool src/main.cpp)
target_link_libraries(thermal_tool PRIVATE thermal_core)
set_target_properties(thermal_tool PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}")

if(THERMAL_BUILD_TESTS)
    enable_testing()
    add_executable(thermal_tests tests/test_core.cpp)
    target_link_libraries(thermal_tests PRIVATE thermal_core)
    if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
        target_compile_options(thermal_tests PRIVATE -Wall -Wextra -Wpedantic)
    endif()
    set_target_properties(thermal_tests PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}")
    add_test(NAME thermal_invariants COMMAND thermal_tests)
    set_tests_properties(thermal_invariants PROPERTIES TIMEOUT 300)
endif()

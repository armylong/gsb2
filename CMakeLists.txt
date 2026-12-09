# =============================================================================
# CMakeLists.txt — 纯标准 C++17 构建 (可选; Makefile 亦可直接构建)
#
#   cmake -B build-cmake
#   cmake --build build-cmake -j
#   ./build-cmake/pde_solver demo
#   ./build-cmake/pde_selftest
# =============================================================================
cmake_minimum_required(VERSION 3.14)
project(pde_transport LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif()

add_library(pde_core STATIC
    src/solver.cpp
    src/cases.cpp
    src/output.cpp
    src/config.cpp
)
target_include_directories(pde_core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
    target_compile_options(pde_core PRIVATE -Wall -Wextra -Wpedantic)
endif()

add_executable(pde_solver
    src/main.cpp
    src/cli.cpp
)
target_link_libraries(pde_solver PRIVATE pde_core)

add_executable(pde_selftest tests/selftest.cpp)
target_link_libraries(pde_selftest PRIVATE pde_core)

add_executable(example_custom examples/custom_problem.cpp)
target_link_libraries(example_custom PRIVATE pde_core)

enable_testing()
add_test(NAME selftest COMMAND pde_selftest)

# 消毒器构建选项: cmake -B build-asan -DCMAKE_BUILD_TYPE=Debug \
#   -DCMAKE_CXX_FLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer"

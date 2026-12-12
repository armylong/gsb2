cmake_minimum_required(VERSION 3.16)
project(membrane_solver LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

# Vendored Eigen 3.4.0 (header-only), offline build.
set(EIGEN_INCLUDE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/eigen")

add_library(membrane_core STATIC
  src/config.cpp
  src/mesh.cpp
  src/fem.cpp
  src/batch.cpp
)
target_include_directories(membrane_core PUBLIC
  "${CMAKE_CURRENT_SOURCE_DIR}/src"
  "${EIGEN_INCLUDE_DIR}"
)
if(CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
  target_compile_options(membrane_core PRIVATE -Wall -Wextra -Wpedantic)
endif()

add_executable(membrane-solver
  src/main.cpp
  src/selftest.cpp
  src/eigen.cpp
)
target_link_libraries(membrane-solver PRIVATE membrane_core)
if(CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
  target_compile_options(membrane-solver PRIVATE -Wall -Wextra -Wpedantic)
endif()

# Independent fine-grid finite-difference reference (separate discretization
# and executable; shares only the small JSON reader header).
add_executable(membrane-ref
  ref/fine_ref.cpp
  src/config.cpp
)
target_include_directories(membrane-ref PRIVATE
  "${CMAKE_CURRENT_SOURCE_DIR}/src"
  "${EIGEN_INCLUDE_DIR}"
)
if(CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
  target_compile_options(membrane-ref PRIVATE -Wall -Wextra -Wpedantic)
endif()

enable_testing()
add_test(NAME selftest COMMAND membrane-solver selftest)

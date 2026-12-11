cmake_minimum_required(VERSION 3.16)
project(composite_plate_bending LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

add_library(plate_core STATIC
  src/plate_core.cpp
  src/mesh.cpp
  src/numerics.cpp
  src/selftest.cpp
)
target_include_directories(plate_core PUBLIC
  ${CMAKE_CURRENT_SOURCE_DIR}/src
  ${CMAKE_CURRENT_SOURCE_DIR}/third_party
  ${CMAKE_CURRENT_SOURCE_DIR}/third_party/eigen
)
target_compile_options(plate_core PRIVATE
  -Wall -Wextra -Wpedantic
  -O3
  -DNDEBUG
)

add_executable(plate-solver src/main.cpp)
target_link_libraries(plate-solver PRIVATE plate_core)
target_compile_options(plate-solver PRIVATE -Wall -Wextra -Wpedantic -O3 -DNDEBUG)

enable_testing()
add_test(NAME selftest COMMAND plate-solver selftest)

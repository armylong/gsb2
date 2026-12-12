cmake_minimum_required(VERSION 3.16)
project(torsion_section LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)
endif()

option(TORSION_ASAN "Build with address/undefined sanitizers" OFF)

add_library(torsion_core
  src/geometry.cpp
  src/mesh.cpp
  src/solver.cpp
  src/cases.cpp
  src/verify.cc
)
target_include_directories(torsion_core PUBLIC
  ${CMAKE_CURRENT_SOURCE_DIR}/include
  ${CMAKE_CURRENT_SOURCE_DIR}/third_party/cdt
  ${CMAKE_CURRENT_SOURCE_DIR}/third_party/eigen
  ${CMAKE_CURRENT_SOURCE_DIR}/third_party/nlohmann
)
target_compile_options(torsion_core PRIVATE -Wall -Wextra -Wno-unused-parameter)
if(TORSION_ASAN)
  target_compile_options(torsion_core PUBLIC -fsanitize=address,undefined -fno-omit-frame-pointer)
  target_link_options(torsion_core PUBLIC -fsanitize=address,undefined)
endif()

add_executable(torsion-cli src/main.cpp)
target_link_libraries(torsion-cli PRIVATE torsion_core)

add_executable(torsion-unittest tests/unittest.cpp)
target_link_libraries(torsion-unittest PRIVATE torsion_core)

enable_testing()
add_test(NAME unittest COMMAND torsion-unittest)
add_test(NAME verify COMMAND torsion-cli verify)

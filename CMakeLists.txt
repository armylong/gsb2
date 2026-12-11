cmake_minimum_required(VERSION 3.16)
project(beam_contact CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()
add_compile_options(-Wall -Wextra -Wpedantic)

add_library(beam_core STATIC
  src/flex.cpp
  src/solver.cpp
  src/band.hpp
  src/json.cpp
  src/io.cpp
)
target_include_directories(beam_core PUBLIC include src)

add_executable(beam_solver src/main.cpp)
target_link_libraries(beam_solver PRIVATE beam_core)

enable_testing()
add_executable(beam_tests tests/tests.cpp)
target_link_libraries(beam_tests PRIVATE beam_core)
add_test(NAME beam_tests COMMAND beam_tests)

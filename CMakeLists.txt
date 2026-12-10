cmake_minimum_required(VERSION 3.16)
project(meltfront CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()
add_compile_options(-Wall -Wextra)

include_directories(src)

add_executable(meltcalc src/main.cpp)

enable_testing()
add_executable(test_stefan tests/test_stefan.cpp)
add_executable(test_energy tests/test_energy.cpp)
add_executable(test_2d tests/test_2d.cpp)
add_test(NAME stefan COMMAND test_stefan)
add_test(NAME energy COMMAND test_energy)
add_test(NAME grid2d COMMAND test_2d)

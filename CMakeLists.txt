cmake_minimum_required(VERSION 3.16)
project(vaporflow CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

add_executable(vaporflow src/main.cpp)

if(NOT MSVC)
  target_compile_options(vaporflow PRIVATE -O2 -Wall -Wextra -Wpedantic)
endif()

# Convenience: cmake -S . -B build-cmake && cmake --build build-cmake

cmake_minimum_required(VERSION 3.14)
project(layered_insulation LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

# 纯标准库实现，无第三方依赖
add_executable(heat1d
  src/main.cpp
  src/mesh.cpp
  src/solver.cpp
  src/input.cpp
  src/analytics.cpp
  src/verify.cpp
  src/output.cpp
)
target_include_directories(heat1d PRIVATE src)

if(MSVC)
  target_compile_options(heat1d PRIVATE /O2 /W3)
else()
  target_compile_options(heat1d PRIVATE -O2 -Wall -Wextra -Wpedantic)
endif()

cmake_minimum_required(VERSION 3.14)
project(membrane_vibration CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif()

# -O3 用于仿真性能；-Wall -Wextra -Wpedantic 保证无警告编译
add_compile_options(-Wall -Wextra -Wpedantic)

add_executable(membrane_calc src/main.cpp)
target_include_directories(membrane_calc PRIVATE src)

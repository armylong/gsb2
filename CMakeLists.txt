cmake_minimum_required(VERSION 3.16)
project(probe_calib CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif()

add_executable(probe_calib
    src/main.cpp
    src/engine.cpp
    src/report.cpp
    src/selftest.cpp
)
target_include_directories(probe_calib PRIVATE src)
if(CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
    target_compile_options(probe_calib PRIVATE -Wall -Wextra -Wpedantic)
endif()

enable_testing()
add_test(NAME selftest COMMAND probe_calib selftest --runs 300)

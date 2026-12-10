cmake_minimum_required(VERSION 3.16)
project(rpack CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

add_library(rpack_core STATIC
  src/rpack.cpp
)
target_include_directories(rpack_core PUBLIC
  ${CMAKE_CURRENT_SOURCE_DIR}/include
  ${CMAKE_CURRENT_SOURCE_DIR}/src
)
target_compile_options(rpack_core PRIVATE -Wall -Wextra -Wpedantic)

add_executable(rpack src/cli_main.cpp)
target_link_libraries(rpack PRIVATE rpack_core)
target_compile_options(rpack PRIVATE -Wall -Wextra -Wpedantic)

enable_testing()
add_executable(rpack_tests tests/test_main.cpp)
target_link_libraries(rpack_tests PRIVATE rpack_core)
target_compile_options(rpack_tests PRIVATE -Wall -Wextra -Wpedantic)
add_test(NAME rpack_tests COMMAND rpack_tests)

# Optional sanitizer build: cmake -S . -B build-asan -DCMAKE_BUILD_TYPE=Debug
#   cmake --build build-asan && ./build-asan/rpack_tests

cmake_minimum_required(VERSION 3.16)
project(tilestore LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif()

add_compile_options(-Wall -Wextra -Wpedantic -Wshadow -Wconversion -Wsign-conversion)

add_library(tilestore_lib STATIC
    src/crc.cpp
    src/reader.cpp
    src/writer.cpp
    src/resave.cpp)
target_include_directories(tilestore_lib PUBLIC include)

add_executable(tilestore tools/tilestore_cli.cpp)
target_link_libraries(tilestore PRIVATE tilestore_lib)

enable_testing()

add_executable(tilestore_tests
    tests/test_main.cpp
    tests/test_roundtrip.cpp
    tests/test_compat.cpp
    tests/test_corruption.cpp
    tests/test_boundaries.cpp)
target_link_libraries(tilestore_tests PRIVATE tilestore_lib)
add_test(NAME tilestore_tests COMMAND tilestore_tests)

# 50 万瓦片验收：独立可执行，避免常规测试承担大文件耗时。
add_executable(tilestore_bench tests/bench_500k.cpp)
target_link_libraries(tilestore_bench PRIVATE tilestore_lib)
add_test(NAME tilestore_bench COMMAND tilestore_bench)
set_tests_properties(tilestore_bench PROPERTIES LABELS bench)

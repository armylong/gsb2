cmake_minimum_required(VERSION 3.16)
project(dye_sheet LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

add_library(dye_sheet src/dye_sheet.cpp)
target_include_directories(dye_sheet PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_compile_options(dye_sheet PRIVATE -Wall -Wextra -Wpedantic)

add_executable(dye_demo apps/dye_demo.cpp)
target_link_libraries(dye_demo PRIVATE dye_sheet)

enable_testing()
add_executable(dye_tests tests/test_dye_sheet.cpp)
target_link_libraries(dye_tests PRIVATE dye_sheet)
target_compile_options(dye_tests PRIVATE -Wall -Wextra)
add_test(NAME dye_tests COMMAND dye_tests)

cmake_minimum_required(VERSION 3.16)
project(swe2d LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)
endif()

add_library(swe2d STATIC
  src/simulation.cpp
  src/io.cpp
)
target_include_directories(swe2d PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)

add_executable(swe2d-run tools/swe2d_run.cpp)
target_link_libraries(swe2d-run PRIVATE swe2d)

include(CTest)
if(BUILD_TESTING)
  add_executable(swe2d-tests tests/tests.cpp)
  target_link_libraries(swe2d-tests PRIVATE swe2d)
  add_test(NAME swe2d-tests COMMAND swe2d-tests)
endif()

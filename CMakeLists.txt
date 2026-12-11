cmake_minimum_required(VERSION 3.16)
project(kvstore LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE RelWithDebInfo CACHE STRING "" FORCE)
endif()

add_compile_options(-Wall -Wextra -Wpedantic)

file(GLOB CORE_SRC ${CMAKE_CURRENT_SOURCE_DIR}/src/*.cc)

add_library(kvstore STATIC ${CORE_SRC})
target_include_directories(kvstore PUBLIC
  ${CMAKE_CURRENT_SOURCE_DIR}/include
  PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/src)

find_package(Threads REQUIRED)
target_link_libraries(kvstore PUBLIC Threads::Threads)

option(KV_BUILD_TOOLS "Build CLI tools and tests" ON)
if(KV_BUILD_TOOLS)
  add_executable(kv_tests ${CMAKE_CURRENT_SOURCE_DIR}/tests/tests.cc)
  target_link_libraries(kv_tests PRIVATE kvstore)
  enable_testing()
  add_test(NAME kv_tests COMMAND kv_tests)
endif()

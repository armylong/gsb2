cmake_minimum_required(VERSION 3.16)
project(filtersand LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(CMAKE_BUILD_TYPE STREQUAL "")
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

option(FILTERSAND_WITH_TESTS "Build the verification suite" ON)

add_library(filtersand
  src/json.cpp
  src/config.cpp
  src/solver.cpp
)
target_include_directories(filtersand PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_compile_options(filtersand PRIVATE -Wall -Wextra -Wpedantic)

add_executable(filtersand_cli src/main.cpp)
target_link_libraries(filtersand_cli PRIVATE filtersand)
target_compile_options(filtersand_cli PRIVATE -Wall -Wextra -Wpedantic)

if(FILTERSAND_WITH_TESTS)
  enable_testing()
  add_executable(filtersand_tests tests/test_solver.cpp)
  target_link_libraries(filtersand_tests PRIVATE filtersand)
  add_test(NAME solver_tests COMMAND filtersand_tests)
  set_tests_properties(solver_tests PROPERTIES TIMEOUT 1800)

  add_executable(filtersand_config tests/test_config.cpp)
  target_link_libraries(filtersand_config PRIVATE filtersand)
  add_test(NAME config_tests COMMAND filtersand_config)
  set_tests_properties(config_tests PROPERTIES TIMEOUT 300)

  add_executable(filtersand_reference tests/test_reference.cpp)
  target_link_libraries(filtersand_reference PRIVATE filtersand)
  add_test(NAME reference_tests COMMAND filtersand_reference)
  set_tests_properties(reference_tests PROPERTIES TIMEOUT 900)

  add_executable(filtersand_memory tests/test_memory.cpp)
  target_link_libraries(filtersand_memory PRIVATE filtersand)
  add_test(NAME memory_budget COMMAND filtersand_memory)
  set_tests_properties(memory_budget PROPERTIES TIMEOUT 1800)
endif()

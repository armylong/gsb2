cmake_minimum_required(VERSION 3.16)
project(energy_review LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

add_library(et_core STATIC
  src/energy.cpp
  src/regress.cpp
  src/engine.cpp
  src/io.cpp
)
target_include_directories(et_core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_compile_options(et_core PRIVATE -Wall -Wextra)

add_executable(energy_review tools/energy_review.cpp)
target_link_libraries(energy_review PRIVATE et_core)

enable_testing()
add_executable(unit_tests tests/unit_tests.cpp)
target_link_libraries(unit_tests PRIVATE et_core)
add_test(NAME unit_tests COMMAND unit_tests)

add_test(NAME oracle
  COMMAND ${CMAKE_COMMAND} -E env BUILD_DIR=${CMAKE_CURRENT_BINARY_DIR}
          bash ${CMAKE_CURRENT_SOURCE_DIR}/tests/oracle_test.sh)

add_test(NAME cli
  COMMAND ${CMAKE_COMMAND} -E env ENERGY_REVIEW=$<TARGET_FILE:energy_review>
          bash ${CMAKE_CURRENT_SOURCE_DIR}/tests/cli_test.sh)

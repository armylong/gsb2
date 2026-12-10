cmake_minimum_required(VERSION 3.16)
project(ElasticWave LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

add_library(ew_core
  src/gll.cpp
  src/model.cpp
  src/mesh.cpp
  src/operator.cpp
  src/wavelet.cpp
  src/solver.cpp
)
target_include_directories(ew_core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_compile_options(ew_core PRIVATE -Wall -Wextra -Wpedantic)

add_executable(ew_sim apps/simulate.cpp)
target_link_libraries(ew_sim PRIVATE ew_core)

enable_testing()
foreach(t energy convergence absorption stability_api)
  add_executable(test_${t} tests/test_${t}.cpp)
  target_link_libraries(test_${t} PRIVATE ew_core)
  add_test(NAME ${t} COMMAND test_${t})
endforeach()

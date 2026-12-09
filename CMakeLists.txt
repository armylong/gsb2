cmake_minimum_required(VERSION 3.16)
project(ope_offline_eval LANGUAGES CXX VERSION 1.0.0)

# Header-only C++17 library plus its self-checking test binaries.
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)
endif()

add_library(ope INTERFACE)
target_include_directories(ope INTERFACE ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_compile_features(ope INTERFACE cxx_std_17)

option(OPE_SANITIZE "Build tests with ASan/UBSan" OFF)

add_library(ope_testlib INTERFACE)
target_include_directories(ope_testlib INTERFACE ${CMAKE_CURRENT_SOURCE_DIR}/tests)

function(ope_add_test name)
  add_executable(${name} tests/${name}.cpp)
  target_link_libraries(${name} PRIVATE ope ope_testlib)
  if(MSVC)
    target_compile_options(${name} PRIVATE /W4)
  else()
    target_compile_options(${name} PRIVATE -Wall -Wextra -Wpedantic)
    if(OPE_SANITIZE)
      target_compile_options(${name} PRIVATE -fsanitize=address,undefined
                                              -fno-omit-frame-pointer)
      target_link_options(${name} PRIVATE -fsanitize=address,undefined)
    endif()
  endif()
  add_test(NAME ${name} COMMAND ${name})
endfunction()

enable_testing()
ope_add_test(test_numeric)
ope_add_test(test_trajectory)
ope_add_test(test_estimators)
ope_add_test(test_robustness)

add_executable(ope_bench bench/bench.cpp)
target_link_libraries(ope_bench PRIVATE ope)
target_compile_options(ope_bench PRIVATE -O2)

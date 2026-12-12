cmake_minimum_required(VERSION 3.16)
project(papertape C)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_C_EXTENSIONS ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

add_library(tape STATIC
  src/common.c
  src/read.c
  src/load.c
  src/write.c
  src/index.c
  src/stream.c
  src/archive_info.c
  src/seal.c
  src/textual.c
)
target_include_directories(tape PUBLIC include)
target_include_directories(tape PRIVATE src)
target_compile_definitions(tape PRIVATE _FILE_OFFSET_BITS=64)
if(CMAKE_C_COMPILER_ID MATCHES "Clang|GNU")
  target_compile_options(tape PRIVATE -Wall -Wextra -Wpedantic)
endif()

add_executable(tapecli tools/tapecli.c tools/spec.c)
target_link_libraries(tapecli PRIVATE tape pthread)

add_executable(tapebench tools/tapebench.c)
target_link_libraries(tapebench PRIVATE tape)

enable_testing()
add_executable(test_tape tests/test_tape.c tools/spec.c)
target_link_libraries(test_tape PRIVATE tape pthread)
add_test(NAME unit COMMAND test_tape)
add_executable(test_random_access tests/test_random_access.c tools/spec.c)
target_link_libraries(test_random_access PRIVATE tape pthread)
add_test(NAME random_access COMMAND test_random_access)

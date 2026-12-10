cmake_minimum_required(VERSION 3.16)
project(streampull LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

option(STREAMPULL_SANITIZE "Build with ASan+UBSan" OFF)
if(STREAMPULL_SANITIZE)
    add_compile_options(-fsanitize=address,undefined -fno-omit-frame-pointer -g)
    add_link_options(-fsanitize=address,undefined)
endif()

add_compile_options(-Wall -Wextra -Wpedantic -Wshadow -Wconversion -Wsign-conversion)

add_library(streampull
    src/parser.cpp
    src/extractor.cpp
    src/entities.cpp
)
target_include_directories(streampull PUBLIC include)

enable_testing()
add_subdirectory(tests)

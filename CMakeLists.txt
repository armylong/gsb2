cmake_minimum_required(VERSION 3.16)
project(ns2d LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif()

add_executable(ns2d src/main.cpp)
target_include_directories(ns2d PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_compile_options(ns2d PRIVATE -Wall -Wextra -Wpedantic)

# 内存安全检测构建：cmake -DCMAKE_BUILD_TYPE=Sanitize
# ASan 在 macOS/Clang 下同时含 LeakSanitizer，可捕获内存泄漏。
add_custom_target(sanitize
    COMMAND ${CMAKE_COMMAND} -E env
        CXXFLAGS="-fsanitize=address,undefined -fno-omit-frame-pointer -g -O1"
        ${CMAKE_COMMAND} -S ${CMAKE_SOURCE_DIR} -B ${CMAKE_BINARY_DIR}/san
        -DCMAKE_BUILD_TYPE=Debug
    COMMAND ${CMAKE_COMMAND} --build ${CMAKE_BINARY_DIR}/san
    COMMENT "配置并构建 ASan/UBSan 内存安全版本到 build/san")

enable_testing()
add_test(NAME selftest COMMAND ns2d selftest)

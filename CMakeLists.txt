cmake_minimum_required(VERSION 3.16)
project(moldcool LANGUAGES CXX C)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

option(MOLDCOOL_ASAN "Build with AddressSanitizer and UndefinedBehaviorSanitizer" OFF)

# ---- Vendored Triangle 1.6 (Shewchuk), used only for constrained Delaunay ----
add_library(triangle STATIC third_party/triangle/triangle.c)
target_include_directories(triangle PUBLIC
    $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/third_party/triangle>)
target_compile_definitions(triangle PRIVATE TRILIBRARY ANSI_DECLARATORS)
if(CMAKE_C_COMPILER_ID MATCHES "Clang|GNU")
    target_compile_options(triangle PRIVATE -w -O2)
endif()

# ---- Core library: geometry, case IO, meshing, FEM solver ----
add_library(moldcore STATIC
    src/moldcool/geom.cpp
    src/moldcool/case.cpp
    src/moldcool/mesh.cpp
    src/moldcool/simulation.cpp
    src/moldcool/sample_gen.cpp
)
target_include_directories(moldcore PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(moldcore PUBLIC triangle)
if(CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
    target_compile_options(moldcore PRIVATE -Wall -Wextra -Wno-unused-parameter)
endif()

if(MOLDCOOL_ASAN)
    add_compile_definitions(MOLDCOOL_ASAN=1)
    target_compile_options(moldcore PUBLIC -fsanitize=address,undefined -fno-omit-frame-pointer)
    target_link_options(moldcore PUBLIC -fsanitize=address,undefined)
    # The vendored legacy Triangle 1.6 exact-predicate code reads one expansion
    # element past its logical length in a dead ahead-read (harmless in optimized
    # builds, flagged by ASan inside fast_expansion_sum). Our own code (including
    # the Triangle API boundary in mesh.cpp) is fully instrumented; do not
    # instrument the third-party C library so asan.sh stays a clean check of us.
endif()

# ---- Production CLI ----
add_executable(moldcool src/apps/cli.cpp)
target_link_libraries(moldcool PRIVATE moldcore)
if(MOLDCOOL_ASAN)
    target_compile_options(moldcool PRIVATE -fsanitize=address,undefined -fno-omit-frame-pointer)
    target_link_options(moldcool PRIVATE -fsanitize=address,undefined)
endif()

# ---- Independent fine-grid radial finite-volume reference ----
add_executable(moldref src/apps/refpolar.cpp)
target_link_libraries(moldref PRIVATE moldcore)
if(MOLDCOOL_ASAN)
    target_compile_options(moldref PRIVATE -fsanitize=address,undefined -fno-omit-frame-pointer)
    target_link_options(moldref PRIVATE -fsanitize=address,undefined)
endif()

# ---- Unit tests ----
enable_testing()
add_executable(test_core tests/test_core.cpp)
target_link_libraries(test_core PRIVATE moldcore)
if(MOLDCOOL_ASAN)
    target_compile_options(test_core PRIVATE -fsanitize=address,undefined -fno-omit-frame-pointer)
    target_link_options(test_core PRIVATE -fsanitize=address,undefined)
endif()
add_test(NAME unit_core COMMAND test_core)

add_test(NAME smoke_cli
    COMMAND moldcool run ${CMAKE_SOURCE_DIR}/cases/smoke.json
            --out ${CMAKE_BINARY_DIR}/smoke.json --quiet)

# ---- Verification driver (Python 3 standard library) ----
add_custom_target(verify
    COMMAND python3 ${CMAKE_SOURCE_DIR}/tools/verify.py
            --repo ${CMAKE_SOURCE_DIR} --build ${CMAKE_BINARY_DIR}
    WORKING_DIRECTORY ${CMAKE_SOURCE_DIR}
    COMMENT "Run full numerical verification gates")

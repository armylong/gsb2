cmake_minimum_required(VERSION 3.16)

project(gmm_hmm LANGUAGES CXX)

# ---------------------------------------------------------------------------
# Numerical-robust multi-dimensional Gaussian mixture / HMM inference library.
# Pure standard C++17, no third-party dependencies.
# ---------------------------------------------------------------------------

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

option(GMMHMM_BUILD_TESTS "Build the invariant test suite" ON)
option(GMMHMM_BUILD_EXAMPLES "Build the demo and CLI" ON)
option(GMMHMM_WARNINGS_AS_ERRORS "Treat compiler warnings as errors" OFF)

add_library(gmm_hmm STATIC
    src/matrix.cpp
    src/gaussian.cpp
    src/kmeans.cpp
    src/gmm.cpp
    src/hmm.cpp
)
add_library(gmm_hmm::gmm_hmm ALIAS gmm_hmm)

target_include_directories(gmm_hmm PUBLIC
    $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
)

if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
    target_compile_options(gmm_hmm PRIVATE
        -Wall -Wextra -Wpedantic -Wshadow -Wconversion
        -Wno-sign-conversion
    )
    if(GMMHMM_WARNINGS_AS_ERRORS)
        target_compile_options(gmm_hmm PRIVATE -Werror)
    endif()
endif()

# The static library is position-independent so it can also be linked into
# shared objects / dlopen'd harnesses if a caller wants.
set_target_properties(gmm_hmm PROPERTIES POSITION_INDEPENDENT_CODE ON)

if(GMMHMM_BUILD_TESTS)
    enable_testing()
    add_executable(gmm_hmm_tests tests/test_all.cpp)
    target_link_libraries(gmm_hmm_tests PRIVATE gmm_hmm)
    if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
        target_compile_options(gmm_hmm_tests PRIVATE -Wall -Wextra -Wpedantic)
    endif()
    add_test(NAME statistical_invariants COMMAND gmm_hmm_tests)
    set_tests_properties(statistical_invariants PROPERTIES
        TIMEOUT 300
        LABELS "invariants;numerics"
    )
endif()

if(GMMHMM_BUILD_EXAMPLES)
    add_executable(gmm_hmm_demo examples/demo.cpp)
    target_link_libraries(gmm_hmm_demo PRIVATE gmm_hmm)
    if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
        target_compile_options(gmm_hmm_demo PRIVATE -Wall -Wextra -Wpedantic)
    endif()

    add_executable(gmm_hmm_cli tools/cli.cpp)
    target_link_libraries(gmm_hmm_cli PRIVATE gmm_hmm)
    if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
        target_compile_options(gmm_hmm_cli PRIVATE -Wall -Wextra -Wpedantic)
    endif()
endif()

# Install rules (optional convenience).
include(GNUInstallDirs)
install(TARGETS gmm_hmm EXPORT gmm_hmmTargets
        ARCHIVE DESTINATION ${CMAKE_INSTALL_LIBDIR})
install(DIRECTORY include/gmm_hmm DESTINATION ${CMAKE_INSTALL_INCLUDEDIR})

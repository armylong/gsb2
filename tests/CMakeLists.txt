add_executable(streampull_tests test_parser.cpp)
target_link_libraries(streampull_tests PRIVATE streampull)
add_test(NAME streampull_tests COMMAND streampull_tests)

add_executable(stress_test stress.cpp)
target_link_libraries(stress_test PRIVATE streampull)

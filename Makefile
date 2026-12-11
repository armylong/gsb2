CXX ?= c++
CXXFLAGS ?= -O2 -std=c++17 -Wall -Wextra -Wpedantic
INCLUDES = -Iinclude -Isrc
SRC = src/flex.cpp src/solver.cpp src/json.cpp src/io.cpp src/main.cpp
TEST_SRC = src/flex.cpp src/solver.cpp src/json.cpp src/io.cpp tests/tests.cpp

all: beam_solver

beam_solver: $(SRC)
	$(CXX) $(CXXFLAGS) $(INCLUDES) $(SRC) -o $@

beam_tests: $(TEST_SRC)
	$(CXX) $(CXXFLAGS) $(INCLUDES) $(TEST_SRC) -o $@

test: beam_tests
	./beam_tests

acceptance: beam_solver
	python3 -I tools/acceptance.py

clean:
	rm -f beam_solver beam_tests
	rm -rf reference/__pycache__

.PHONY: all test acceptance clean

CXX ?= clang++
CXXFLAGS ?= -std=c++17 -O2 -Wall -Wextra -Wpedantic

BIN := build/scoretool
GEN := build/loadgen

.PHONY: all clean test bench

all: $(BIN) $(GEN)

$(BIN): src/scoretool.cpp
	@mkdir -p build
	$(CXX) $(CXXFLAGS) $< -o $@

$(GEN): src/loadgen.cpp
	@mkdir -p build
	$(CXX) $(CXXFLAGS) $< -o $@

test: all
	tests/run_tests.sh

bench: all
	tests/bench.sh

clean:
	rm -rf build

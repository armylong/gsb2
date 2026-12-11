CXX ?= clang++
CXXSTD ?= c++17
WARN ?= -Wall -Wextra -Wpedantic -Wno-unused-parameter
OPT ?= -O2
CXXFLAGS ?= -std=$(CXXSTD) $(OPT) $(WARN) -I src
LDFLAGS ?=

BUILD := build
BIN := $(BUILD)/probe_calib

SRCS := src/main.cpp src/engine.cpp src/report.cpp src/selftest.cpp
OBJS := $(SRCS:src/%.cpp=$(BUILD)/%.o)

.PHONY: all clean test selftest

all: $(BIN)

$(BUILD):
	mkdir -p $(BUILD)

$(BUILD)/%.o: src/%.cpp src/*.hpp | $(BUILD)
	$(CXX) $(CXXFLAGS) -c $< -o $@

$(BIN): $(OBJS)
	$(CXX) $(OPT) -std=$(CXXSTD) $(OBJS) -o $@ $(LDFLAGS)

# Header dependencies are coarse but sufficient for this small project.
$(BUILD)/main.o: src/main.cpp src/engine.hpp src/report.hpp src/selftest.hpp src/json.hpp src/math3d.hpp
$(BUILD)/engine.o: src/engine.cpp src/engine.hpp src/json.hpp src/math3d.hpp
$(BUILD)/report.o: src/report.cpp src/report.hpp src/engine.hpp src/json.hpp src/math3d.hpp
$(BUILD)/selftest.o: src/selftest.cpp src/selftest.hpp src/engine.hpp src/report.hpp src/json.hpp src/math3d.hpp

selftest: $(BIN)
	$(BIN) selftest --runs 300

test: selftest
	python3 tests/validate.py

clean:
	rm -rf $(BUILD)

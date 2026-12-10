# Standalone Makefile for rd_solver — pure standard C++17, no external libraries.
#
#   make            build build/bin/rd_solver (release, -O3)
#   make test       build and run the built-in self test (quick)
#   make full       run the full experiment suite (convergence/bench/patterns/phase)
#   make asan       build with ASan+UBSan and run the self test under sanitizers
#   make clean      remove build artifacts

CXX      ?= clang++
CXXFLAGS ?= -std=c++17 -O3 -Wall -Wextra -Wpedantic -Wshadow -Isrc
SANFLAGS := -std=c++17 -O1 -g -Wall -Wextra -Wpedantic -Wshadow -Isrc \
            -fsanitize=address,undefined -fno-omit-frame-pointer

SRCS := src/main.cpp src/models.cpp src/io.cpp src/solvers.cpp src/experiments.cpp src/tests.cpp
HDRS := src/rd_common.hpp src/linalg.hpp src/grid.hpp src/models.hpp \
        src/io.hpp src/solvers.hpp src/experiments.hpp

BIN     := build/bin/rd_solver
SANBIN  := build/bin/rd_solver_asan
OBJDIR  := build/obj

OBJS := $(patsubst src/%.cpp,$(OBJDIR)/%.o,$(SRCS))

UNAME_S := $(shell uname -s)
ASAN_OPTS := detect_leaks=1:abort_on_error=0
ifeq ($(UNAME_S),Darwin)
  # LeakSanitizer is not supported on macOS; ASan+UBSan still cover memory
  # errors and undefined behavior.
  ASAN_OPTS := detect_leaks=0:abort_on_error=0
endif

.PHONY: all test full asan clean run-all

all: $(BIN)

$(OBJDIR)/%.o: src/%.cpp $(HDRS) | $(OBJDIR)
	$(CXX) $(CXXFLAGS) -c $< -o $@

$(BIN): $(OBJS)
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) $(OBJS) -o $@

$(SANBIN): $(SRCS) $(HDRS)
	@mkdir -p $(dir $@)
	$(CXX) $(SANFLAGS) $(SRCS) -o $@

$(OBJDIR):
	mkdir -p $(OBJDIR)

test: $(BIN)
	$(BIN) selftest --quick

full: $(BIN)
	$(BIN) selftest
	$(BIN) convergence
	$(BIN) bench
	$(BIN) patterns
	$(BIN) phasefield
	$(BIN) stress

asan: $(SANBIN)
	ASAN_OPTIONS=$(ASAN_OPTS) UBSAN_OPTIONS=print_stacktrace=1 \
	  $(SANBIN) selftest --quick

run-all: full

clean:
	rm -rf build

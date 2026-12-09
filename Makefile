# Convenience Makefile for gmm_hmm (alternative to CMake).
# Pure standard C++17; builds a static library, the invariant test suite, the
# demo and the CSV CLI into ./out.
#
#   make            build everything
#   make test       build and run the invariant suite
#   make demo       build and run the end-to-end demo
#   make cli        build the CLI
#   make clean      remove ./out
#
# Override the compiler with `make CXX=g++` etc.

CXX      ?= clang++
CXXFLAGS ?= -std=c++17 -O2 -Wall -Wextra -Wpedantic -Wshadow -Wno-sign-conversion -Iinclude
AR       ?= ar
ARFLAGS  ?= rcs

OUT      := out
LIB      := $(OUT)/libgmm_hmm.a
TEST_BIN := $(OUT)/gmm_hmm_tests
DEMO_BIN := $(OUT)/gmm_hmm_demo
CLI_BIN  := $(OUT)/gmm_hmm_cli

SRCS     := src/matrix.cpp src/gaussian.cpp src/kmeans.cpp src/gmm.cpp src/hmm.cpp
OBJS     := $(patsubst src/%.cpp,$(OUT)/%.o,$(SRCS))

.PHONY: all test demo cli clean

all: $(LIB) $(TEST_BIN) $(DEMO_BIN) $(CLI_BIN)

$(OUT):
	mkdir -p $(OUT)

$(OUT)/%.o: src/%.cpp | $(OUT)
	$(CXX) $(CXXFLAGS) -c $< -o $@

$(LIB): $(OBJS)
	$(AR) $(ARFLAGS) $@ $^

$(TEST_BIN): tests/test_all.cpp $(LIB)
	$(CXX) $(CXXFLAGS) $< $(LIB) -o $@

$(DEMO_BIN): examples/demo.cpp $(LIB)
	$(CXX) $(CXXFLAGS) $< $(LIB) -o $@

$(CLI_BIN): tools/cli.cpp $(LIB)
	$(CXX) $(CXXFLAGS) $< $(LIB) -o $@

test: $(TEST_BIN)
	$(TEST_BIN)

demo: $(DEMO_BIN)
	$(DEMO_BIN)

cli: $(CLI_BIN)

clean:
	rm -rf $(OUT)

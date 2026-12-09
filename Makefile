# Makefile for the streaming SSE + incremental JSON parser module.
#
# Targets:
#   make            build static library + tests + benchmark + example
#   make test       build and run the 428-check / chunk-equivalence suite
#   make asan       build and run the suite with AddressSanitizer+UBSan
#   make bench      build the benchmark and run a 200k-event pass
#   make example    build the stdin/file consumer demo
#   make release    optimized -O3 -flto build of everything
#   make clean      remove all build artifacts
#
# Override the compiler or flags, e.g.:
#   make CXX=g++ CXXFLAGS="-std=c++17 -O3 -DNDEBUG -Wall -Wextra"
#
CXX      ?= clang++
CXXFLAGS ?= -std=c++17 -O2 -g -Wall -Wextra -Wpedantic -Wno-unused-parameter
AR       ?= ar
ARFLAGS  ?= rcs

INCLUDES := -Iinclude

BUILD     := build
OBJDIR    := $(BUILD)/obj
LIBDIR    := $(BUILD)/lib
LIB       := $(LIBDIR)/libssejson.a
TEST_BIN  := $(BUILD)/test_sse
BENCH_BIN := $(BUILD)/bench_sse
EXAMPLE_BIN := $(BUILD)/sse_consumer

LIB_SRCS := src/json_stream.cpp src/sse_parser.cpp
LIB_OBJS := $(patsubst src/%.cpp,$(OBJDIR)/%.o,$(LIB_SRCS))

.PHONY: all test asan bench example release clean

all: $(LIB) $(TEST_BIN) $(BENCH_BIN) $(EXAMPLE_BIN)

$(BUILD) $(OBJDIR) $(LIBDIR):
	mkdir -p $@

$(OBJDIR)/%.o: src/%.cpp | $(OBJDIR)
	$(CXX) $(CXXFLAGS) $(INCLUDES) -c $< -o $@

$(LIB): $(LIB_OBJS) | $(LIBDIR)
	$(AR) $(ARFLAGS) $@ $(LIB_OBJS)

$(TEST_BIN): tests/test_parser.cpp $(LIB) | $(BUILD)
	$(CXX) $(CXXFLAGS) $(INCLUDES) $< $(LIB) -o $@

$(BENCH_BIN): bench/bench.cpp $(LIB) | $(BUILD)
	$(CXX) $(CXXFLAGS) $(INCLUDES) $< $(LIB) -o $@

$(EXAMPLE_BIN): examples/consumer.cpp $(LIB) | $(BUILD)
	$(CXX) $(CXXFLAGS) $(INCLUDES) $< $(LIB) -o $@

test: $(TEST_BIN)
	$(TEST_BIN)

asan: | $(BUILD)
	$(CXX) -std=c++17 -O1 -g -fsanitize=address,undefined -fno-omit-frame-pointer \
	    -Wall -Wextra -Wno-unused-parameter $(INCLUDES) \
	    tests/test_parser.cpp $(LIB_SRCS) -o $(BUILD)/test_sse_asan
	$(BUILD)/test_sse_asan

bench: $(BENCH_BIN)
	$(BENCH_BIN) 200000 4096

example: $(EXAMPLE_BIN)

release:
	$(MAKE) clean
	$(MAKE) all CXXFLAGS="-std=c++17 -O3 -flto -DNDEBUG -Wall -Wextra -Wpedantic -Wno-unused-parameter"
	$(MAKE) test CXXFLAGS="-std=c++17 -O3 -flto -DNDEBUG -Wall -Wextra -Wpedantic -Wno-unused-parameter"

clean:
	rm -rf $(BUILD)
	rm -f src/*.o libssejson.a

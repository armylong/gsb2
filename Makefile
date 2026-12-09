# TBC - industrial telemetry binary codec
# Builds the unit test suite, throughput benchmark, demo and mutation fuzzer
# with only a C++17 compiler (clang++ or g++). No third-party dependencies.
#
#   make            build all binaries into build/
#   make test       build and run unit tests
#   make bench      run throughput benchmark (fails below 100k msg/s)
#   make demo       run the end-to-end demo
#   make fuzz       run 200k deterministic mutations
#   make test-asan  build+run tests and fuzzer under ASan+UBSan
#   make fuzz-lib   build the libFuzzer harness (if compiler supports it)
#   make clean      remove build/

CXX ?= clang++
CXX_STD ?= c++17
OPT ?= -O2
WARN_FLAGS := -Wall -Wextra -Wpedantic -Wshadow -Wno-gnu-zero-variadic-macro-arguments
BASE_FLAGS := -std=$(CXX_STD) $(OPT) -g $(WARN_FLAGS) -Iinclude -Iexamples
SAN_FLAGS  := -fsanitize=address,undefined -fno-omit-frame-pointer -fno-sanitize-recover=all

BUILD := build
TEST_BIN      := $(BUILD)/tbc_tests
TEST_ASAN_BIN := $(BUILD)/tbc_tests_asan
BENCH_BIN     := $(BUILD)/tbc_bench
DEMO_BIN      := $(BUILD)/tbc_demo
FUZZ_BIN      := $(BUILD)/tbc_fuzz
FUZZ_ASAN_BIN := $(BUILD)/tbc_fuzz_asan
LIBFUZZ_BIN   := $(BUILD)/tbc_libfuzz

HEADERS   := $(wildcard include/tbc/*.hpp)
MODEL_H   := examples/telemetry_model.hpp
TEST_HDRS := tests/test_framework.hpp tests/test_helpers.hpp
TEST_SRCS := $(wildcard tests/test_*.cpp)

FUZZ_ITERS ?= 200000
ASAN_FUZZ_ITERS ?= 100000

# macOS ASan does not ship LeakSanitizer ("detect_leaks is not supported on
# this platform"); Linux supports it. RAII + the macOS `leaks` target cover
# leak checking on Darwin.
UNAME_S := $(shell uname -s)
ifeq ($(UNAME_S),Darwin)
  ASAN_RUN_OPTS := ASAN_OPTIONS=abort_on_error=1:halt_on_error=1
else
  ASAN_RUN_OPTS := ASAN_OPTIONS=detect_leaks=1:abort_on_error=1:halt_on_error=1
endif

.PHONY: all test test-asan leaks bench demo fuzz fuzz-asan fuzz-lib clean help

all: $(TEST_BIN) $(BENCH_BIN) $(DEMO_BIN) $(FUZZ_BIN)

help:
	@echo "targets: all test test-asan leaks bench demo fuzz fuzz-asan fuzz-lib clean"

$(BUILD):
	mkdir -p $(BUILD)

$(TEST_BIN): $(TEST_SRCS) $(HEADERS) $(MODEL_H) $(TEST_HDRS) | $(BUILD)
	$(CXX) $(BASE_FLAGS) $(TEST_SRCS) -o $@

$(TEST_ASAN_BIN): $(TEST_SRCS) $(HEADERS) $(MODEL_H) $(TEST_HDRS) | $(BUILD)
	$(CXX) $(BASE_FLAGS) $(SAN_FLAGS) $(TEST_SRCS) -o $@

$(BENCH_BIN): bench/bench_throughput.cpp $(HEADERS) $(MODEL_H) | $(BUILD)
	$(CXX) $(BASE_FLAGS) bench/bench_throughput.cpp -o $@

$(DEMO_BIN): examples/telemetry_demo.cpp $(HEADERS) $(MODEL_H) | $(BUILD)
	$(CXX) $(BASE_FLAGS) examples/telemetry_demo.cpp -o $@

$(FUZZ_BIN): fuzz/fuzz_mutate.cpp $(HEADERS) $(MODEL_H) | $(BUILD)
	$(CXX) $(BASE_FLAGS) fuzz/fuzz_mutate.cpp -o $@

$(FUZZ_ASAN_BIN): fuzz/fuzz_mutate.cpp $(HEADERS) $(MODEL_H) | $(BUILD)
	$(CXX) $(BASE_FLAGS) $(SAN_FLAGS) fuzz/fuzz_mutate.cpp -o $@

$(LIBFUZZ_BIN): fuzz/fuzz_libfuzzer.cpp $(HEADERS) $(MODEL_H) | $(BUILD)
	$(CXX) -std=$(CXX_STD) -O1 -g -fsanitize=fuzzer,address,undefined \
		-Iinclude -Iexamples fuzz/fuzz_libfuzzer.cpp -o $@

test: $(TEST_BIN)
	./$(TEST_BIN)

test-asan: $(TEST_ASAN_BIN) $(FUZZ_ASAN_BIN)
	$(ASAN_RUN_OPTS) ./$(TEST_ASAN_BIN)
	$(ASAN_RUN_OPTS) ./$(FUZZ_ASAN_BIN) $(ASAN_FUZZ_ITERS)

# macOS leak scan via the system leaks tool (runs the normal test binary).
leaks: $(TEST_BIN)
	leaks -atExit -- ./$(TEST_BIN)

bench: $(BENCH_BIN)
	./$(BENCH_BIN)

demo: $(DEMO_BIN)
	./$(DEMO_BIN)

fuzz: $(FUZZ_BIN)
	./$(FUZZ_BIN) $(FUZZ_ITERS)

fuzz-asan: $(FUZZ_ASAN_BIN)
	$(ASAN_RUN_OPTS) ./$(FUZZ_ASAN_BIN) $(ASAN_FUZZ_ITERS)

fuzz-lib: $(LIBFUZZ_BIN)
	./$(LIBFUZZ_BIN) -max_total_time=60 -print_final_stats=1

clean:
	rm -rf $(BUILD)

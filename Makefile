# scalefast — native C++17 engine + Python/cTypes package
PYTHON ?= python3
CXX ?= clang++
BUILD_DIR := build
LIB := scalefast/native/libscalefast.dylib
CPP_TEST := $(BUILD_DIR)/scale_core_tests
CPP_TEST_ASAN := $(BUILD_DIR)/scale_core_tests_asan

.PHONY: all build native test test-py test-cpp test-cpp-asan bench check clean

all: build

build: native

native:
	$(PYTHON) tools/build_native.py

$(LIB): cpp/scale_core.cpp cpp/scale_core.h tools/build_native.py
	$(PYTHON) tools/build_native.py

$(CPP_TEST): cpp/scale_core.cpp cpp/scale_core.h cpp/test_core.cpp
	mkdir -p $(BUILD_DIR)
	$(CXX) -std=c++17 -O2 -Wall -Wextra -Wno-unused-parameter -Icpp \
		cpp/test_core.cpp cpp/scale_core.cpp -o $@

$(CPP_TEST_ASAN): cpp/scale_core.cpp cpp/scale_core.h cpp/test_core.cpp
	mkdir -p $(BUILD_DIR)
	$(CXX) -std=c++17 -O1 -g -Wall -Wextra -Wno-unused-parameter -Icpp \
		-fsanitize=address,undefined -fno-omit-frame-pointer \
		cpp/test_core.cpp cpp/scale_core.cpp -o $@

test-py: native
	$(PYTHON) tools/run_tests.py

test-cpp: $(CPP_TEST)
	$(CPP_TEST)

test-cpp-asan: $(CPP_TEST_ASAN)
	# LeakSanitizer is unavailable on Darwin; ASan+UBSan still catch OOB/UB.
	ASAN_OPTIONS=abort_on_error=1:detect_leaks=0 UBSAN_OPTIONS=halt_on_error=1 \
		$(CPP_TEST_ASAN)

test: test-py test-cpp

check:
	bash scripts/verify.sh

bench: native
	$(PYTHON) bench/benchmark.py

bench-quick: native
	$(PYTHON) bench/benchmark.py --quick

independently-check: native
	$(PYTHON) tools/independently_check.py

memory-probe: native
	$(PYTHON) bench/memory_probe.py

clean:
	rm -rf $(BUILD_DIR)
	rm -f scalefast/native/libscalefast.dylib scalefast/native/libscalefast_asan.dylib
	find . -path ./.git -prune -o -name '__pycache__' -type d -print -exec rm -rf {} + 2>/dev/null || true

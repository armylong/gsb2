# TxnLog - high concurrency low latency persistent transaction log + state store
# Pure standard C++17 + POSIX (macOS / Linux). No external dependencies.

CXX      ?= clang++
CXXFLAGS ?= -std=c++17 -O2 -g -Wall -Wextra -Wpedantic -Wno-unused-parameter
CPPFLAGS += -I. -Iinclude -Isrc
LDFLAGS  += -pthread

BUILD := build
OBJ   := $(BUILD)/txnlog.o $(BUILD)/state_store.o

.PHONY: all clean test bench stress crash-test asan

all: $(BUILD)/test_txnlog $(BUILD)/bench_txnlog $(BUILD)/crash_driver

$(BUILD):
	mkdir -p $(BUILD)

$(BUILD)/%.o: src/%.cpp | $(BUILD)
	$(CXX) $(CXXFLAGS) $(CPPFLAGS) -c $< -o $@

$(BUILD)/test_txnlog: tests/test_txnlog.cpp tests/test_engine.cpp $(OBJ)
	$(CXX) $(CXXFLAGS) $(CPPFLAGS) tests/test_txnlog.cpp tests/test_engine.cpp $(OBJ) -o $@ $(LDFLAGS)

$(BUILD)/bench_txnlog: tests/bench_txnlog.cpp $(OBJ)
	$(CXX) $(CXXFLAGS) $(CPPFLAGS) $< $(OBJ) -o $@ $(LDFLAGS)

$(BUILD)/crash_driver: tests/crash_driver.cpp $(OBJ)
	$(CXX) $(CXXFLAGS) $(CPPFLAGS) $< $(OBJ) -o $@ $(LDFLAGS)

test: $(BUILD)/test_txnlog
	./$(BUILD)/test_txnlog

bench: $(BUILD)/bench_txnlog
	@echo "==================== 1) serial per-record fsync vs 8-thread group commit ===================="
	./$(BUILD)/bench_txnlog --records 40000 --threads 8 --payload 256 --linger 32
	@echo ""
	@echo "==================== 2) pipelined async group commit (large batches) ===================="
	./$(BUILD)/bench_txnlog --no-serial --records 200000 --threads 8 --payload 256 \
		--linger 32 --pipeline 32

stress: $(BUILD)/bench_txnlog
	./$(BUILD)/bench_txnlog --stress 20 --threads 8

crash-test: all
	python3 tests/crash_test.py

# AddressSanitizer + UndefinedBehaviorSanitizer build of the unit tests
asan:
	$(MAKE) clean
	mkdir -p $(BUILD)
	$(CXX) -std=c++17 -O1 -g -fsanitize=address,undefined -fno-omit-frame-pointer \
		-I. -Iinclude -Isrc -c src/txnlog.cpp -o $(BUILD)/txnlog_asan.o
	$(CXX) -std=c++17 -O1 -g -fsanitize=address,undefined -fno-omit-frame-pointer \
		-I. -Iinclude -Isrc -c src/state_store.cpp -o $(BUILD)/state_store_asan.o
	$(CXX) -std=c++17 -O1 -g -fsanitize=address,undefined -fno-omit-frame-pointer \
		-I. -Iinclude -Isrc tests/test_txnlog.cpp tests/test_engine.cpp \
		$(BUILD)/txnlog_asan.o $(BUILD)/state_store_asan.o \
		-o $(BUILD)/test_txnlog_asan -pthread
	ASAN_OPTIONS=detect_leaks=0:abort_on_error=0 UBSAN_OPTIONS=print_stacktrace=1 \
		./$(BUILD)/test_txnlog_asan

clean:
	rm -rf $(BUILD) .crashwork

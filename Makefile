# rpack - 离线实验报告附件包
# 零第三方依赖，仅需 clang++/g++ (C++17) 与 make。
CXX ?= clang++
CXXSTD ?= -std=c++17
CXXFLAGS ?= -O2 -g -Wall -Wextra -Wpedantic -Wno-unused-parameter
CPPFLAGS += -Iinclude -Isrc

BUILD := build
CORE_SRC := src/rpack.cpp
CORE_OBJ := $(BUILD)/rpack.o

.PHONY: all test asan clean acceptance-quick acceptance-full

all: $(BUILD)/rpack $(BUILD)/rpack_tests

$(BUILD):
	mkdir -p $(BUILD)

$(CORE_OBJ): $(CORE_SRC) include/rpack/rpack.hpp src/checksum.hpp src/codec.hpp | $(BUILD)
	$(CXX) $(CXXSTD) $(CXXFLAGS) $(CPPFLAGS) -c $(CORE_SRC) -o $@

$(BUILD)/rpack: src/cli_main.cpp $(CORE_OBJ) include/rpack/rpack.hpp | $(BUILD)
	$(CXX) $(CXXSTD) $(CXXFLAGS) $(CPPFLAGS) src/cli_main.cpp $(CORE_OBJ) -o $@

$(BUILD)/rpack_tests: tests/test_main.cpp $(CORE_OBJ) include/rpack/rpack.hpp | $(BUILD)
	$(CXX) $(CXXSTD) $(CXXFLAGS) $(CPPFLAGS) tests/test_main.cpp $(CORE_OBJ) -o $@

test: $(BUILD)/rpack_tests
	$(BUILD)/rpack_tests

# 地址/未定义行为 sanitizer 构建（畸形输入对抗用例在这里跑）
asan:
	$(CXX) $(CXXSTD) -O1 -g -Wall -Wextra -Wpedantic \
		-fsanitize=address,undefined -fno-omit-frame-pointer \
		-Iinclude -Isrc tests/test_main.cpp src/rpack.cpp -o $(BUILD)/rpack_tests_asan
	ASAN_OPTIONS=detect_leaks=0 UBSAN_OPTIONS=print_stacktrace=1 \
		$(BUILD)/rpack_tests_asan

acceptance-quick: $(BUILD)/rpack
	python3 scripts/acceptance.py --quick

acceptance-full: $(BUILD)/rpack
	python3 scripts/acceptance.py --full

clean:
	rm -rf $(BUILD)

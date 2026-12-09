# SPDX-License-Identifier: MIT
# SIF 编解码构建脚本：纯 C++17 标准库，无外部依赖。

CXX      ?= clang++
CXXSTD   := -std=c++17
WARN     := -Wall -Wextra -Wpedantic -Wshadow -Wconversion -Wsign-conversion \
            -Wnon-virtual-dtor -Wold-style-cast -Wcast-align -Wunused \
            -Woverloaded-virtual -Wnull-dereference -Wdouble-promotion \
            -Wformat=2 -Wimplicit-fallthrough
OPT      := -O2
INCLUDES := -Iinclude -Itests

# 地址检测 + 未定义行为检测（macOS/Linux 通用；MSVC 不支持）。
SANITIZERS := -fsanitize=address,undefined -fno-omit-frame-pointer \
              -fno-sanitize-recover=all -fsanitize=float-divide-by-zero
SAN_LDFLAGS := -fsanitize=address,undefined

BUILD := build
SRC   := src/sif.cpp src/crc32.cpp

.PHONY: all test test-san fuzz fuzz-san bench clean

all: $(BUILD)/test_correctness $(BUILD)/test_fuzz

$(BUILD):
	mkdir -p $(BUILD)

# ---- 常规优化构建 ----
$(BUILD)/test_correctness: tests/test_correctness.cpp $(SRC) | $(BUILD)
	$(CXX) $(CXXSTD) $(WARN) $(OPT) $(INCLUDES) $^ -o $@

$(BUILD)/test_fuzz: tests/test_fuzz.cpp $(SRC) | $(BUILD)
	$(CXX) $(CXXSTD) $(WARN) $(OPT) $(INCLUDES) $^ -o $@

# ---- ASan + UBSan 检测构建 ----
$(BUILD)/test_correctness_san: tests/test_correctness.cpp $(SRC) | $(BUILD)
	$(CXX) $(CXXSTD) $(WARN) $(OPT) -g $(SANITIZERS) $(INCLUDES) $^ -o $@ $(SAN_LDFLAGS)

$(BUILD)/test_fuzz_san: tests/test_fuzz.cpp $(SRC) | $(BUILD)
	$(CXX) $(CXXSTD) $(WARN) $(OPT) -g $(SANITIZERS) $(INCLUDES) $^ -o $@ $(SAN_LDFLAGS)

# 正常图像测试
test: $(BUILD)/test_correctness
	./$(BUILD)/test_correctness

# 模糊对抗测试（默认 4000 轮，可加轮次：make fuzz ROUNDS=12000）
ROUNDS ?= 4000
fuzz: $(BUILD)/test_fuzz
	./$(BUILD)/test_fuzz $(ROUNDS)

# 检测器下的完整测试（题目硬性要求）。
# 注：Apple 平台 ASan 不支持 detect_leaks（泄漏检测由系统工具负责），故不设置。
test-san: $(BUILD)/test_correctness_san
	ASAN_OPTIONS=abort_on_error=1:halt_on_error=1 \
	UBSAN_OPTIONS=halt_on_error=1:print_stacktrace=1 \
	./$(BUILD)/test_correctness_san

fuzz-san: $(BUILD)/test_fuzz_san
	ASAN_OPTIONS=abort_on_error=1:halt_on_error=1 \
	UBSAN_OPTIONS=halt_on_error=1:print_stacktrace=1 \
	./$(BUILD)/test_fuzz_san $(ROUNDS)

# 一键跑完所有检测
san: test-san fuzz-san

clean:
	rm -rf $(BUILD)

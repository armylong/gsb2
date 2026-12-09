# =============================================================================
# Makefile — 纯标准 C++17 构建 (无需任何外部数学库)
#
#   make            构建 solver / selftest / example
#   make test       构建并运行自测套件
#   make run        构建并运行全套演示(结果写入 results/demo)
#   make convergence 只跑收敛研究
#   make asan       用 AddressSanitizer+UBSan 构建并运行自测
#   make clean      清理
# =============================================================================
CXX ?= c++
CXXSTD ?= -std=c++17
WARN ?= -Wall -Wextra -Wpedantic
OPT ?= -O2
CXXFLAGS ?= $(CXXSTD) $(OPT) $(WARN) -Isrc
LDFLAGS ?=

BUILD := build
OBJDIR := $(BUILD)/obj

CORE_SRCS := src/solver.cpp src/cases.cpp src/output.cpp src/config.cpp
CORE_OBJS := $(patsubst src/%.cpp,$(OBJDIR)/%.o,$(CORE_SRCS))
SRC_OBJS  := $(patsubst src/%.cpp,$(OBJDIR)/%.o,$(wildcard src/*.cpp))

BIN_SOLVER  := $(BUILD)/pde_solver
BIN_TEST    := $(BUILD)/pde_selftest
BIN_EXAMPLE := $(BUILD)/example_custom
BIN_ASAN    := $(BUILD)/pde_selftest_asan

.PHONY: all test run demo convergence asan clean help

all: $(BIN_SOLVER) $(BIN_TEST) $(BIN_EXAMPLE)

$(BUILD) $(OBJDIR):
	mkdir -p $@

# 通用 src 目标文件(带头文件依赖)
$(OBJDIR)/%.o: src/%.cpp | $(OBJDIR)
	$(CXX) $(CXXFLAGS) -MMD -MP -c $< -o $@

# 测试与示例的目标文件
$(OBJDIR)/selftest.o: tests/selftest.cpp | $(OBJDIR)
	$(CXX) $(CXXFLAGS) -MMD -MP -c $< -o $@

$(OBJDIR)/custom_problem.o: examples/custom_problem.cpp | $(OBJDIR)
	$(CXX) $(CXXFLAGS) -MMD -MP -c $< -o $@

$(BIN_SOLVER): $(OBJDIR)/main.o $(OBJDIR)/cli.o $(CORE_OBJS)
	$(CXX) $(CXXFLAGS) $^ -o $@ $(LDFLAGS)

$(BIN_TEST): $(OBJDIR)/selftest.o $(CORE_OBJS)
	$(CXX) $(CXXFLAGS) $^ -o $@ $(LDFLAGS)

$(BIN_EXAMPLE): $(OBJDIR)/custom_problem.o $(CORE_OBJS)
	$(CXX) $(CXXFLAGS) $^ -o $@ $(LDFLAGS)

# 头文件依赖
-include $(wildcard $(OBJDIR)/*.d)

test: $(BIN_TEST)
	./$(BIN_TEST)

run demo: $(BIN_SOLVER)
	./$(BIN_SOLVER) demo --out results/demo

convergence: $(BIN_SOLVER)
	./$(BIN_SOLVER) convergence --case all --check

sharp: $(BIN_SOLVER)
	./$(BIN_SOLVER) sharp --case sharp_rotation --nx 160 --T 4 \
		--out results/sharp_rotation

# 消毒器构建(内存安全 / 未定义行为核查)
$(BIN_ASAN): tests/selftest.cpp $(CORE_SRCS) | $(BUILD)
	$(CXX) $(CXXSTD) -O1 -g $(WARN) -Isrc \
		-fsanitize=address,undefined -fno-omit-frame-pointer \
		$^ -o $@

asan: $(BIN_ASAN)
	ASAN_OPTIONS=detect_leaks=0:abort_on_error=1 UBSAN_OPTIONS=print_stacktrace=1 \
		./$(BIN_ASAN)

clean:
	rm -rf $(BUILD)

help:
	@echo " targets: all (default), test, run, convergence, sharp, asan, clean"

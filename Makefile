# 二维流动染料平流数值样例 —— 无外部依赖，C++17
CXX      ?= clang++
CXXFLAGS ?= -std=c++17 -O2 -Wall -Wextra -Wpedantic
SRC      := src/main.cpp
BUILD    := build
BIN      := $(BUILD)/adv2d

.PHONY: all clean

all: $(BIN)

$(BIN): $(SRC) include/advection2d/*.hpp
	@mkdir -p $(BUILD)
	$(CXX) $(CXXFLAGS) -Iinclude $(SRC) -o $(BIN)

clean:
	rm -rf $(BUILD) runs

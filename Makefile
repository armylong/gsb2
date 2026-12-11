# regcheck —— C++17 色标套准核对核心 + Python ctypes 绑定
# 用法:
#   make          编译 build/libregcheck.<dylib|so>
#   make test     编译并运行 C++ 内置单元测试
#   make samples  生成小样数据
#   make scale    生成 4 卷规模样片（约 230MB，数十秒）
#   make verify   运行全部独立核对（小样 NumPy 参考 + 规模一致性 + 批次顺序）
#   make bench    运行 4 卷 7200 色标性能/内存门限
#   make clean    删除 build/

CXX ?= clang++
CXXFLAGS ?= -std=c++17 -O3 -Wall -Wextra -Wno-unused-parameter -pthread -fPIC
CPPFLAGS += -Icpp

UNAME_S := $(shell uname -s)
ifeq ($(UNAME_S),Darwin)
  LIB_EXT := dylib
  LIB_LDFLAGS := -dynamiclib
else
  LIB_EXT := so
  LIB_LDFLAGS := -shared
endif

BUILD := build
LIB := $(BUILD)/libregcheck.$(LIB_EXT)
TEST_BIN := $(BUILD)/test_core

PY ?= python3

.PHONY: all lib test samples scale verify bench clean

all: lib

$(BUILD):
	mkdir -p $(BUILD)

lib: $(LIB)

$(LIB): cpp/regcheck.cpp cpp/regcheck.h | $(BUILD)
	$(CXX) $(CXXFLAGS) $(CPPFLAGS) $(LIB_LDFLAGS) -o $@ cpp/regcheck.cpp

$(TEST_BIN): cpp/test_core.cpp cpp/regcheck.cpp cpp/regcheck.h | $(BUILD)
	$(CXX) $(CXXFLAGS) $(CPPFLAGS) -o $@ cpp/test_core.cpp cpp/regcheck.cpp

test: $(TEST_BIN)
	$(TEST_BIN)

samples: lib
	$(PY) tools/make_samples.py

scale: lib
	$(PY) tools/make_scale.py

verify: lib samples
	$(PY) tools/verify_all.py

bench: lib
	$(PY) tools/run_benchmark.py

clean:
	rm -rf $(BUILD)

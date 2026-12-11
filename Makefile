# DMR 测距批次存取组件 — 无外部依赖 C11
CC ?= cc
AR ?= ar
CFLAGS ?= -std=c11 -O2 -Wall -Wextra -Wpedantic
CPPFLAGS += -Iinclude
LDFLAGS ?=

BUILD := build
LIB    := $(BUILD)/libdmr.a
DMRCTL := $(BUILD)/dmrctl
TEST   := $(BUILD)/test_dmr

LIB_SRCS := src/dmr_util.c src/dmr_codec.c src/dmr_reader.c \
            src/dmr_writer.c src/dmr_convert.c
LIB_OBJS := $(LIB_SRCS:src/%.c=$(BUILD)/%.o)
CLI_OBJ  := $(BUILD)/dmr_cli.o

.PHONY: all test e2e bigtest asan clean demo

all: $(DMRCTL) $(LIB)

$(BUILD):
	mkdir -p $(BUILD)

$(BUILD)/%.o: src/%.c | $(BUILD)
	$(CC) $(CFLAGS) $(CPPFLAGS) -c $< -o $@

$(LIB): $(LIB_OBJS)
	$(AR) rcs $@ $^

$(DMRCTL): $(CLI_OBJ) $(LIB)
	$(CC) $(CFLAGS) -o $@ $(CLI_OBJ) $(LIB) $(LDFLAGS)

$(TEST): tests/test_dmr.c $(LIB)
	$(CC) $(CFLAGS) $(CPPFLAGS) -o $@ tests/test_dmr.c $(LIB) $(LDFLAGS)

# C 单元/对抗测试 + Python 独立参考实现的端到端测试
test: $(TEST) $(DMRCTL)
	$(TEST)
	python3 -I tests/test_e2e.py

e2e: $(DMRCTL)
	python3 -I tests/test_e2e.py

# 2GB 固定档: 首结果延迟 + 全量扫描 + 48MB 内存预算
bigtest: $(DMRCTL)
	python3 -I tests/test_big.py

asan:
	mkdir -p $(BUILD)
	$(CC) -std=c11 -g -O1 -fsanitize=address,undefined \
	    -fno-omit-frame-pointer -Iinclude \
	    tests/test_dmr.c $(LIB_SRCS) -o $(BUILD)/test_dmr_asan
	$(BUILD)/test_dmr_asan
	$(CC) -std=c11 -g -O1 -fsanitize=address,undefined \
	    -fno-omit-frame-pointer -Iinclude \
	    src/dmr_cli.c $(LIB_SRCS) -o $(BUILD)/dmrctl_asan

demo: $(DMRCTL)
	$(DMRCTL) demo ./dmr-demo

clean:
	rm -rf $(BUILD) dmr-demo

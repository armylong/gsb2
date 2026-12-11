# RUGA 退样档离线读写与核对工具
# 仅依赖 POSIX libc（macOS / Linux 均可），无需第三方库。

CC      ?= cc
CFLAGS  ?= -std=c11 -D_POSIX_C_SOURCE=200809L -D_DARWIN_C_SOURCE \
           -O2 -g -Wall -Wextra -Wpedantic -Wshadow -Wconversion \
           -Wno-sign-conversion
LDFLAGS ?=

BUILD   := build
INC     := -Iinclude -Isrc
SRC     := $(wildcard src/*.c)
OBJ     := $(patsubst src/%.c,$(BUILD)/%.o,$(SRC))
LIB     := $(BUILD)/libruga.a

CLI     := $(BUILD)/ruga
MK      := $(BUILD)/ruga-mk
TEST    := $(BUILD)/rugatest
MEMRUN  := $(BUILD)/memrun
IMGCHK  := $(BUILD)/imgcheck

.PHONY: all check test unit e2e asan clean distclean demo

all: $(CLI) $(MK) $(TEST) $(MEMRUN) $(IMGCHK)

$(BUILD):
	mkdir -p $(BUILD)

$(BUILD)/%.o: src/%.c | $(BUILD)
	$(CC) $(CFLAGS) $(INC) -c $< -o $@

# 工具公共库：包含除 cli.c 外的全部 src 目标
LIB_OBJ := $(filter-out $(BUILD)/cli.o,$(OBJ))
$(LIB): $(LIB_OBJ)
	ar rcs $@ $^

$(CLI): src/cli.c $(LIB) | $(BUILD)
	$(CC) $(CFLAGS) $(INC) src/cli.c $(LIB) $(LDFLAGS) -o $@

$(MK): tools/ruga_mk.c $(LIB) | $(BUILD)
	$(CC) $(CFLAGS) $(INC) tools/ruga_mk.c $(LIB) $(LDFLAGS) -o $@

$(TEST): tests/test_ruga.c $(LIB) | $(BUILD)
	$(CC) $(CFLAGS) $(INC) tests/test_ruga.c $(LIB) $(LDFLAGS) -o $@

$(MEMRUN): tests/memrun.c | $(BUILD)
	$(CC) $(CFLAGS) tests/memrun.c -o $@

$(IMGCHK): tests/imgcheck.c src/crc32.c | $(BUILD)
	$(CC) $(CFLAGS) $(INC) tests/imgcheck.c src/crc32.c -o $@

# 快速 C 单元/对抗测试
unit: $(TEST)
	$(TEST)

# 完整端到端：CLI 场景 + 畸形档 + 往返 + >1GB/40MB 内存闸门
check: all
	./tests/e2e.sh

test: check

# AddressSanitizer + UBSan 全量构建，跑 C 测试与一轮 e2e 小场景（跳过 1GB 段）
SAN_FLAGS := -fsanitize=address,undefined -fno-omit-frame-pointer
asan:
	$(MAKE) clean
	$(MAKE) all CFLAGS="$(CFLAGS) $(SAN_FLAGS)" LDFLAGS="$(LDFLAGS) $(SAN_FLAGS)"
	ASAN_OPTIONS=detect_leaks=0 ./build/rugatest
	ASAN_OPTIONS=detect_leaks=0 ./tests/e2e.sh --asan

demo: all
	./scripts/demo.sh

clean:
	rm -rf $(BUILD)

distclean: clean
	rm -rf /tmp/ruga-* 2>/dev/null || true

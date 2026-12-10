CC ?= clang
CFLAGS ?= -std=c11 -O2 -g -Wall -Wextra -Wpedantic -Werror -D_FILE_OFFSET_BITS=64
CPPFLAGS += -Iinclude
LDFLAGS ?=

SRC := src/wvpk.c
BIN := build
LIB := $(BIN)/libwvpk.a

.PHONY: all clean test check

all: $(BIN)/wvpk $(BIN)/wvpk_tests

$(LIB): $(SRC) include/wvpk.h | $(BIN)
	$(CC) $(CFLAGS) $(CPPFLAGS) -c $(SRC) -o $(BIN)/wvpk.o
	ar rcs $@ $(BIN)/wvpk.o

$(BIN)/wvpk: src/cli.c $(LIB) | $(BIN)
	$(CC) $(CFLAGS) $(CPPFLAGS) src/cli.c $(LIB) -o $@ $(LDFLAGS) -lm

$(BIN)/wvpk_tests: tests/wvpk_tests.c $(LIB) | $(BIN)
	$(CC) $(CFLAGS) $(CPPFLAGS) tests/wvpk_tests.c $(LIB) -o $@ $(LDFLAGS) -lm

$(BIN):
	mkdir -p $(BIN)

test: $(BIN)/wvpk_tests
	$(BIN)/wvpk_tests

clean:
	rm -rf $(BIN)

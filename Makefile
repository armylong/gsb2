CC      ?= cc
CFLAGS  ?= -std=c11 -O2 -g -Wall -Wextra -Wpedantic -Wshadow -Wconversion \
           -Wno-sign-conversion -D_POSIX_C_SOURCE=200809L
CPPFLAGS += -Iinclude
LDFLAGS ?=

SRC = src/tide_archive.c src/tide_crc.c
OBJ = $(SRC:.c=.o)

all: build/tidecli build/tide_tests build/tide_memtest

build:
	mkdir -p build

build/tidecli: $(OBJ) src/tidecli.o | build
	$(CC) $(CFLAGS) -o $@ $(OBJ) src/tidecli.o $(LDFLAGS)

build/tide_tests: $(OBJ) tests/tide_tests.o | build
	$(CC) $(CFLAGS) -o $@ $(OBJ) tests/tide_tests.o $(LDFLAGS)

# memtest 直接 #include 实现文件, 只链接 CRC 翻译单元
build/tide_memtest: tests/tide_memtest.c src/tide_archive.c src/tide_crc.o | build
	$(CC) $(CFLAGS) $(CPPFLAGS) -o $@ tests/tide_memtest.c src/tide_crc.o $(LDFLAGS)

%.o: %.c
	$(CC) $(CFLAGS) $(CPPFLAGS) -c -o $@ $<

test: build/tide_tests build/tide_memtest
	./build/tide_tests
	./build/tide_memtest

clean:
	rm -f src/*.o tests/*.o
	rm -rf build

.PHONY: all test clean

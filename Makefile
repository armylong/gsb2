# ZARC - self-contained safe archive library and CLI
CC ?= cc
CFLAGS ?= -std=c11 -O2 -g -Wall -Wextra -Wpedantic -Wshadow -Wconversion \
          -Wno-sign-conversion -D_POSIX_C_SOURCE=200809L
CPPFLAGS += -Iinclude -Isrc

SRC := \
	src/util.c \
	src/fs.c \
	src/bitio.c \
	src/huffman.c \
	src/lz.c \
	src/codec.c \
	src/archive.c \
	src/archive_decode.c \
	src/selftest.c

OBJ := $(SRC:.c=.o)

.PHONY: all clean test sanitize

all: zarc

zarc: $(OBJ) cli/zarc.o
	$(CC) $(CFLAGS) -o $@ $^

%.o: %.c
	$(CC) $(CFLAGS) $(CPPFLAGS) -c -o $@ $<

# Hardened build for fuzzing / adversarial testing.
sanitize:
	$(MAKE) clean
	$(MAKE) CFLAGS="-std=c11 -O1 -g -fsanitize=address,undefined \
-fno-omit-frame-pointer -Wall -Wextra -Wpedantic -D_POSIX_C_SOURCE=200809L" zarc

# Standalone fuzz driver (structure-aware, fed via tests/fuzz.py).
fuzz: sanitize
	$(CC) -std=c11 -O1 -g -fsanitize=address,undefined \
-fno-omit-frame-pointer -D_POSIX_C_SOURCE=200809L $(CPPFLAGS) \
tests/fuzz_driver.c $(OBJ) -o zarc-fuzz

test: all
	./tests/run_tests.sh

clean:
	rm -f $(OBJ) cli/zarc.o zarc zarc-fuzz

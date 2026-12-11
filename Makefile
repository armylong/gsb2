CC ?= cc
CFLAGS ?= -O2 -g -Wall -Wextra -Wpedantic -std=c11
CPPFLAGS ?= -D_POSIX_C_SOURCE=200809L -D_DARWIN_C_SOURCE
LDFLAGS ?=

SRC = src/util.c src/legacy.c src/format.c src/sortrec.c src/import.c \
      src/archive.c src/os.c src/main.c
OBJ = $(SRC:.c=.o)

TOOLS = tools/lbmk
TESTBIN = tests/lb_test tests/lb_contract tests/lb_memory

all: linebook

linebook: $(OBJ)
	$(CC) $(CFLAGS) -o $@ $(OBJ) $(LDFLAGS)

%.o: %.c src/lb.h src/lb_internal.h src/sortrec.h
	$(CC) $(CFLAGS) $(CPPFLAGS) -c -o $@ $<

lib: $(filter-out src/main.o,$(OBJ))
	ar rcs liblinebook.a $^

tools/lbmk: tools/lbmk.c lib
	$(CC) $(CFLAGS) $(CPPFLAGS) -Isrc -o $@ $< liblinebook.a $(LDFLAGS)

tests/lb_test: tests/lb_test.c lib
	$(CC) $(CFLAGS) $(CPPFLAGS) -Isrc -o $@ $< liblinebook.a $(LDFLAGS)

tests/lb_contract: tests/lb_contract.c lib
	$(CC) $(CFLAGS) $(CPPFLAGS) -Isrc -o $@ $< liblinebook.a $(LDFLAGS)

tests/lb_memory: tests/lb_memory.c lib
	$(CC) $(CFLAGS) $(CPPFLAGS) -Isrc -o $@ $< liblinebook.a $(LDFLAGS)

test: linebook $(TOOLS) $(TESTBIN)
	./tests/lb_test
	./tests/lb_contract
	./tests/run_tests.sh
	./tests/lb_memory /tmp/linebook-selftest.lbx 10 2>/dev/null || \
	  (./tools/lbmk /tmp/linebook-selftest.bin --pages 512 --mix && \
	   ./linebook import /tmp/linebook-selftest.bin /tmp/linebook-selftest.lbx && \
	   ./tests/lb_memory /tmp/linebook-selftest.lbx 10)
	rm -f /tmp/linebook-selftest.bin /tmp/linebook-selftest.lbx

fuzz: linebook tools/lbmk
	./tests/fuzz.sh

clean:
	rm -f $(OBJ) linebook liblinebook.a $(TOOLS) $(TESTBIN)

.PHONY: all lib test fuzz clean

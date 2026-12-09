# Canonical nested-TLV codec: build, test, sanitiser and fuzz targets.
CC      ?= cc
CFLAGS  ?= -std=c11 -O2 -Wall -Wextra -Wpedantic -Wshadow -Wconversion
CPPFLAGS = -Iinclude
SANFLAGS = -g -O1 -fsanitize=address,undefined -fno-omit-frame-pointer

BUILD = build
SRC   = src/tlv.c
OBJ   = $(BUILD)/tlv.o

.PHONY: all test sanitize fuzz example clean

all: $(BUILD)/libtlv.a

example: $(BUILD)/example
	./$(BUILD)/example

$(BUILD)/example: examples/example.c $(SRC) include/tlv.h | $(BUILD)
	$(CC) $(CFLAGS) $(CPPFLAGS) $< $(SRC) -o $@

$(OBJ): $(SRC) include/tlv.h | $(BUILD)
	$(CC) $(CFLAGS) $(CPPFLAGS) -c $< -o $@

$(BUILD)/libtlv.a: $(OBJ)
	ar rcs $@ $^

$(BUILD):
	mkdir -p $(BUILD)

test: $(BUILD)/test_tlv
	./$(BUILD)/test_tlv

$(BUILD)/test_tlv: tests/test_tlv.c $(SRC) include/tlv.h | $(BUILD)
	$(CC) $(CFLAGS) $(CPPFLAGS) $< $(SRC) -o $@

# Full diagnostics: ASan + UBSan + LSan (leak checking is part of ASan).
sanitize:
	$(CC) -std=c11 -g -O1 -Wall -Wextra -Wpedantic $(SANFLAGS) \
		$(CPPFLAGS) tests/test_tlv.c $(SRC) -o $(BUILD)/test_tlv_san
	./$(BUILD)/test_tlv_san

# Dependency-free differential fuzz: random + mutation, infinite loop
# bounded by FUZZ_ITERS (default 200k). Exits non-zero on invariant loss.
fuzz: $(BUILD)/fuzz_tlv
	./$(BUILD)/fuzz_tlv $(FUZZ_ITERS)

$(BUILD)/fuzz_tlv: tests/fuzz_tlv.c $(SRC) include/tlv.h | $(BUILD)
	$(CC) $(CFLAGS) $(SANFLAGS) $(CPPFLAGS) $< $(SRC) -o $@

clean:
	rm -rf $(BUILD)

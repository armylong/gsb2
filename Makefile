CXX ?= clang++
CXXFLAGS ?= -std=c++17 -O2 -Wall -Wextra -Wpedantic -Wshadow

SRCDIR := src
OBJDIR := build
BIN := windstat

OBJS := \
	$(OBJDIR)/windstat.o \
	$(OBJDIR)/io.o \
	$(OBJDIR)/selftest.o \
	$(OBJDIR)/benchmark.o \
	$(OBJDIR)/main.o

.PHONY: all clean test bench

all: $(BIN)

$(BIN): $(OBJS)
	$(CXX) $(CXXFLAGS) -o $@ $^

$(OBJDIR)/%.o: $(SRCDIR)/%.cpp | $(OBJDIR)
	$(CXX) $(CXXFLAGS) -c -o $@ $<

$(OBJDIR):
	mkdir -p $(OBJDIR)

test: $(BIN)
	./$(BIN) selftest

bench: $(BIN)
	./$(BIN) benchmark

clean:
	rm -rf $(OBJDIR) $(BIN)

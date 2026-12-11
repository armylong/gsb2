CXX ?= c++
CXXFLAGS ?= -O2 -std=c++17 -Wall -Wextra -Wpedantic
LDFLAGS ?=
BIN := photoexpose

SRC := src/main.cpp src/config.cpp src/grid.cpp src/solver.cpp src/io.cpp src/checks.cpp
OBJ := $(SRC:.cpp=.o)

.PHONY: all clean check test

all: $(BIN)

$(BIN): $(OBJ)
	$(CXX) $(CXXFLAGS) -o $@ $(OBJ) $(LDFLAGS)

%.o: %.cpp
	$(CXX) $(CXXFLAGS) -c -o $@ $<

# Sanitiser build used by the test script.
asan: CXXFLAGS := -O1 -g -std=c++17 -fsanitize=address,undefined -fno-omit-frame-pointer
asan: clean $(BIN)

check: $(BIN)
	./$(BIN) check all

clean:
	rm -f $(OBJ) $(BIN)

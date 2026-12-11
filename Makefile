CXX ?= c++
CXXFLAGS ?= -O2 -std=c++17 -Wall -Wextra -Wno-unused-parameter
BUILD = build

.PHONY: all test clean
all: $(BUILD)/muffler

$(BUILD):
	mkdir -p $(BUILD)

$(BUILD)/muffler: src/main.cpp src/muffler.cpp src/muffler.hpp src/linalg.hpp src/json.hpp | $(BUILD)
	$(CXX) $(CXXFLAGS) src/main.cpp src/muffler.cpp -o $@

$(BUILD)/test_units: src/test_units.cpp src/muffler.cpp src/muffler.hpp src/linalg.hpp | $(BUILD)
	$(CXX) $(CXXFLAGS) src/test_units.cpp src/muffler.cpp -o $@

test: $(BUILD)/test_units
	$(BUILD)/test_units

clean:
	rm -rf $(BUILD)

# Convenience wrapper around the CMake build.  The supported entry point is
# CMake (see README.md); this Makefile only forwards common targets.
CXX ?= clang++
BUILD_DIR ?= build
CMAKE ?= cmake
NCPU := $(shell sysctl -n hw.ncpu 2>/dev/null || echo 4)

.PHONY: all configure build test verify run-acceptance clean

all: build

configure:
	$(CMAKE) -S . -B $(BUILD_DIR) -DCMAKE_BUILD_TYPE=Release -DTHERMAL_BUILD_TESTS=ON

build: configure
	$(CMAKE) --build $(BUILD_DIR) -j$(NCPU)

test: build
	cd $(BUILD_DIR) && ctest --output-on-failure

verify: build
	$(BUILD_DIR)/thermal_tool verify

run-acceptance: build
	$(BUILD_DIR)/thermal_tool run --config configs/acceptance.cfg --out output/cli --tag acceptance

clean:
	rm -rf $(BUILD_DIR) output

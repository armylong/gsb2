CXX ?= c++
CXXFLAGS ?= -O2 -std=c++17 -Wall -Wextra
SRC := src

.PHONY: all test clean sample sample-large verify

all: build/specimen_fit

build/specimen_fit: $(SRC)/specimen_fit.cpp $(SRC)/estimator.hpp $(SRC)/fem.hpp \
                    $(SRC)/linalg.hpp $(SRC)/json.hpp $(SRC)/readings_stream.hpp
	@mkdir -p build
	$(CXX) $(CXXFLAGS) -I$(SRC) -o $@ $(SRC)/specimen_fit.cpp

build/selftest: tests/test_selftest.cpp $(SRC)/estimator.hpp $(SRC)/fem.hpp \
                $(SRC)/linalg.hpp
	@mkdir -p build
	$(CXX) $(CXXFLAGS) -I$(SRC) -o $@ tests/test_selftest.cpp

test: build/selftest
	./build/selftest

# Regenerate the shipped sample records (needs python3 + numpy).
sample:
	python3 -I ../tools/make_sample.py --target 1.25 --estimator-target 2.0 \
	    --model-sigma 5e-3 --out ../data/sample.json

sample-large:
	python3 -I ../tools/make_sample.py --target 1.5 --estimator-target 2.0 \
	    --model-sigma 5e-3 --accept-grid 317 --out ../data/sample_large.json

verify: build/specimen_fit
	python3 -I ../tools/accept.py ../data/sample.json --exe ./build/specimen_fit

verify-cross: build/specimen_fit
	python3 -I ../tools/accept.py ../data/sample.json --cross-check \
	    --exe ./build/specimen_fit

verify-large: build/specimen_fit
	/usr/bin/time -l ./build/specimen_fit check ../data/sample_large.json build/check_large.json

clean:
	rm -rf build

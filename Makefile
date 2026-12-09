# sensor_window 交付物常用入口 (macOS / Linux + clang++/g++)
PYTHON ?= python3

.PHONY: all build test verify bench mem stream-mem asan-fuzz asan-suite soak clean

all: build verify bench

build:
	bash scripts/build.sh

test:
	$(PYTHON) tests/test_suite.py

verify: build
	$(PYTHON) scripts/verify.py

bench: build
	$(PYTHON) scripts/benchmark.py compare

mem: build
	$(PYTHON) scripts/benchmark.py memory

stream-mem: build
	$(PYTHON) scripts/benchmark.py stream-mem

soak: build
	$(PYTHON) scripts/soak.py --cycles 30 --events-per-cycle 100000

# 原生 C++ ASan/UBSan 模糊压测(4 场景 x 100 万事件)
asan-fuzz:
	bash scripts/build_cpp_fuzz.sh 1000000 4

# Python 测试套件在 ASan 内核下运行(macOS 上需预加载 ASan 运行时)
asan-suite:
	bash scripts/run_asan.sh suite

clean:
	rm -f sensor_window/_core*.so
	rm -rf sensor_window/_core*.dSYM
	rm -rf build dist *.egg-info sensor_window/*.egg-info
	find . -type d -name __pycache__ -not -path './.git/*' -exec rm -rf {} + 2>/dev/null || true

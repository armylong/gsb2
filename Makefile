# 镶嵌画图案包工具常用入口。无外部依赖，仅需 Go 1.25+（只用标准库）。
.PHONY: build test vet fmt fixtures acceptance clean

BIN := bin/mosaic

build:
	go build -o $(BIN) ./cmd/mosaic

vet:
	go vet ./...

fmt:
	gofmt -w cmd internal

test:
	go test ./... -count=1 -timeout 300s

# 8100 万格内存预算测试（会生成约 80MiB 临时包并实测子进程 RSS）。
bigtest: build
	MOSAIC_RUN_BIG=1 MOSAIC_BIN=$$PWD/$(BIN) go test ./internal/mosaic/ \
		-run TestBigPackageMemoryBudget -v -count=1 -timeout 600s

fixtures: build
	./$(BIN) fixture --out examples

# 一键完整验收：格式、单测、端到端需求、损坏矩阵、81M 内存、time -l 旁证。
acceptance:
	bash scripts/acceptance.sh

clean:
	rm -rf bin tmp

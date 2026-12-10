# 称量批次记录工具 —— 常用入口(仅依赖 Go 标准库)
BINARY := bin/wb
PKGS   := ./cmd/wb/... ./internal/...

.PHONY: all build fmt vet test race demo bench acceptance clean serve

all: build

build: ## 编译 CLI 到 bin/wb
	go build -o $(BINARY) ./cmd/wb

fmt: ## 格式化全部 Go 代码
	gofmt -w cmd internal

vet: ## 静态检查
	go vet $(PKGS)

test: ## 运行全部单元/集成测试
	go test ./... -count=1

race: ## 竞态检测下运行全部测试
	go test -race ./... -count=1

demo: build ## 跑端到端业务+并发+断言演示
	rm -rf tmp/demo
	./$(BINARY) demo --data tmp/demo | tee records/demo-transcript.txt

bench: build ## 生成一百万读数的预览用时/正确性记录
	./$(BINARY) bench-preview \
		--total 1000000 --target-rows 500 --limit 200 \
		--unrelated 10,100,1000,10000 --iters 51 \
		--data tmp/bench-preview \
		--out records/preview-performance.json \
		--md records/preview-performance.md

acceptance: ## 完整验收: 格式/vet/测试/竞态/演示/百万基准
	bash scripts/acceptance.sh

serve: build ## 启动本地 HTTP 看板 http://127.0.0.1:8080
	./$(BINARY) serve --addr 127.0.0.1:8080 --data ./weighdata

clean: ## 清理构建与本地数据
	rm -rf bin tmp weighdata

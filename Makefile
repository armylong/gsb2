.PHONY: build fmt vet test verify scale clean

build:
	go build -o tmp/pumprisk ./cmd/pumprisk
	go build -o tmp/genparams ./cmd/genparams
	go build -o tmp/genscale ./cmd/genscale

fmt:
	gofmt -w cmd internal

vet:
	go vet ./...

test:
	go test ./... -count=1

# 小样端到端核对：测试 + 双参数 + Python 独立 oracle + 分段链 + chaos。
verify: build
	bash tools/verify.sh

# 6 万记录 / 300 万采样规模验收 + 128MiB 内存预算 + 并发/分段字节一致。
scale: build
	bash tools/scale_check.sh

clean:
	rm -rf tmp

.PHONY: build test race vet chaos-quick chaos-full clean

build:
	go build -o bin/chaos ./cmd/chaos

test:
	go test ./... -count=1

race:
	go test -race ./... -count=1

vet:
	go vet ./...

# 快速故障注入战役（4 轮 SIGKILL + 4s 浸泡，约 15s）
chaos-quick: build
	./bin/chaos all --quick --dir ./chaos-data-quick

# 完整故障注入战役（12 轮 SIGKILL + 12s 浸泡，约 50s）
chaos-full: build
	./bin/chaos all --dir ./chaos-data

clean:
	rm -rf bin chaos-data chaos-data-quick

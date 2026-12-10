.PHONY: fmt vet test fixtures longshot verify clean

fmt:
	gofmt -w cmd internal

vet:
	go vet ./...

test:
	go test ./... -count=1 -timeout 300s

fuzz:
	go test ./internal/psq -run='^$$' -fuzz=FuzzScan -fuzztime=30s

fixtures:
	go run ./cmd/genfixtures --out testdata/cases

longshot:
	bash scripts/longshot.sh

verify:
	bash scripts/verify.sh

clean:
	rm -rf tmp

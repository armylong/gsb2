.PHONY: all test race vet fmt demo scale scale-seed scale-reopen scale-verify clean

GO ?= go

all: vet test

## Fast full suite (includes fault injection, subprocess multi-process tests).
test:
	$(GO) test -count=1 ./...

## Full suite under the race detector.
race:
	$(GO) test -race -count=1 ./...

vet:
	$(GO) vet ./...

fmt:
	gofmt -w .

## End-to-end narrative demo in a temp directory.
demo:
	$(GO) run ./cmd/demo

## Requirement-5 gate: 3,000,000 associations, fresh seed + reopen/RSS + audit
## in separate subprocesses. Takes about 1-2 minutes.
scale:
	FILTERREG_SCALE=1 $(GO) test -count=1 -run TestScaleThreeMillion -v -timeout 600s .

scale-seed:
	$(GO) run ./cmd/scalecheck -phase seed -dir ./scale-data

scale-reopen:
	$(GO) run ./cmd/scalecheck -phase reopen -dir ./scale-data

scale-verify:
	$(GO) run ./cmd/scalecheck -phase verify -dir ./scale-data

## Manual six-process calibration swap against a running directory.
multiprocess-demo:
	for p in 0 1 2 3 4 5; do \
		$(GO) run ./cmd/swap -dir ./scale-data -batch mp-batch-71138 -camera cam-mp -worker $$p -swaps 5 & \
	done; wait

clean:
	rm -rf scale-data

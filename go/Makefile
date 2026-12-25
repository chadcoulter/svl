GO ?= go

.PHONY: build test clean

build:
	bash scripts/patch_wasmtime_go.sh
	$(GO) build -o svlc ./cmd/svlc

test:
	$(GO) test ./...

clean:
	rm -f svlc
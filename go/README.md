# Go compiler toolchain

This directory builds the `svlc` Go compiler and runner.

## Build

Requirements: Go 1.27.4, Bash, `ar`, `objcopy`, and `make`. The first build
fetches `github.com/bytecodealliance/wasmtime-go@v0.36.0` through the Go module
cache/network and regenerates `third_party/wasmtime-go/build/<platform>/libwasmtime.a`
with the LLVM LTO sections stripped. That archive is gitignored and is not
committed (it is roughly 61 MB per platform).

```sh
cd go
make build     # patch wasmtime-go, then go build -o svlc ./cmd/svlc
make test      # go test ./...
make clean     # remove the local svlc binary
```

`make build` works from the repository root too (`make -C go build`).

## Why the patch step exists

The prebuilt wasmtime archive contains LLVM LTO metadata sections
(`.llvmbc`, `.llvmcmd`, `.gnu.lto*`) that Go 1.2x's linker rejects with
`disallowed LTO section`. The patch copies the module, removes only those
sections, and rewrites the `go.mod` replace to the local `third_party/wasmtime-go`.
The archive's real `.text` is retained.

## Clean checkout check

The git archive does not include gitignored build outputs, so this is the real
clean-build test:

```sh
rm -rf /tmp/svl-clean
mkdir -p /tmp/svl-clean
git archive HEAD | tar -x -C /tmp/svl-clean
cd /tmp/svl-clean/go
make build
make test
./svlc run /path/to/example.svl
```

A successful clean build does not by itself assert a release; the build label
must still carry the commit, dirty state, and any parent waiver.
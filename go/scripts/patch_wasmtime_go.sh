#!/usr/bin/env bash
# Patch a local copy of wasmtime-go so Go 1.2x can link its prebuilt LTO archive.
#
# The prebuilt build/<platform>/libwasmtime.a carries LLVM LTO sections
# (.llvmbc, .llvmcmd, .gnu.lto*) that Go 1.2x's linker rejects with:
#   disallowed LTO section ".llvmbc" in #cgo LDFLAGS: .../libwasmtime.a
# The archive has real .text; only the LTO metadata is unwanted. The module
# cache is read-only, so we patch a local copy and point a go.mod replace at it.
#
# Run from the root of the Go module that imports wasmtime-go (the dir with go.mod):
#   bash scripts/patch_wasmtime_go.sh [version] [platform-dir]
# Defaults: version v0.36.0, platform linux-x86_64.
set -euo pipefail

VERSION="${1:-v0.36.0}"
PLATFORM="${2:-linux-x86_64}"
MODULE_PATH="github.com/bytecodealliance/wasmtime-go"

# Resolve the Go module root whether this is invoked from the repo root or
# from go/. The script must run with go.mod in the current directory so go mod
# download/edit see the replace directive.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ ! -f go.mod ]; then
  if [ -f "${SCRIPT_DIR}/go.mod" ]; then
    cd "${SCRIPT_DIR}"
  else
    echo "error: go.mod not found in $(pwd) or ${SCRIPT_DIR}" >&2
    exit 1
  fi
fi
ROOT="$(pwd)"
PATCHED="${ROOT}/third_party/wasmtime-go"

DIR="$(go mod download -json "${MODULE_PATH}@${VERSION}" | sed -n 's/.*"Dir": "\(.*\)".*/\1/p')"
if [ -z "${DIR}" ]; then
  echo "error: could not resolve ${MODULE_PATH}@${VERSION}" >&2
  exit 1
fi

mkdir -p "$(dirname "${PATCHED}")"
rm -rf "${PATCHED}"
cp -r "${DIR}" "${PATCHED}"
chmod -R u+w "${PATCHED}"

LIB="${PATCHED}/build/${PLATFORM}/libwasmtime.a"
if [ ! -f "${LIB}" ]; then
  echo "error: no archive at ${LIB}" >&2
  exit 1
fi

TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT
mkdir -p "${TMP}/ext" "${TMP}/obj"
(
  cd "${TMP}/ext"
  ar x "${LIB}"
  for f in *.o; do
    objcopy --remove-section=.llvmbc \
            --remove-section=.llvmcmd \
            --remove-section=.gnu.lto \
            --remove-section=.gnu.lto_.opts \
            "${f}" "${TMP}/obj/$(basename "${f}")" 2>/dev/null \
      || cp "${f}" "${TMP}/obj/$(basename "${f}")"
  done
)
ar rcs "${TMP}/libwasmtime.a" "${TMP}"/obj/*.o
cp "${TMP}/libwasmtime.a" "${LIB}"

go mod edit -replace "${MODULE_PATH}=./third_party/wasmtime-go"
echo "patched ${MODULE_PATH}@${VERSION} -> ./${PATCHED} (LTO sections stripped)"
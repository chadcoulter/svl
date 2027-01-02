#!/usr/bin/env python3
"""Build the SVL hash kernel (examples/hashes/hashes.svl) for the OS shell."""

from __future__ import annotations

import argparse
import hashlib
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

import wasmtime  # noqa: E402
from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

SOURCE = REPO / "examples/hashes/hashes.svl"
OUT = HERE / "site/hash_svl.wasm"
REQUIRED = {"hashes_sha1_main", "hashes_sha256_main", "hashes_md5_main"}


def build() -> bytes:
    wat = compile_file_to_wasm(SOURCE.read_text(), base_dir=str(SOURCE.parent), export_all=True)
    wasm = bytes(wasmtime.wat2wasm(wat))
    mod = wasmtime.Module(wasmtime.Engine(), wasm)
    missing = REQUIRED - {e.name for e in mod.exports}
    if missing:
        raise SystemExit(f"EXPORT MISSING: {sorted(missing)}")
    return wasm


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    wasm = build()
    digest = hashlib.sha256(wasm).hexdigest()
    if args.check:
        shipped = OUT.read_bytes() if OUT.exists() else b""
        same = shipped == wasm
        print(f"{'OK  ' if same else 'DRIFT'} {OUT.name}  sha256={digest[:16]}  {len(wasm)}B  "
              f"shipped={'yes' if shipped else 'no'}")
        return 0 if same else 1
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_bytes(wasm)
    print(f"BUILD OK {SOURCE.relative_to(REPO)} -> {OUT} ({len(wasm)}B) sha256={digest[:16]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Build site/qminsky_seed.wasm from the SVL sources.

The seed core is qminsky_seed.svl; it imports examples/sha256.svl.  This
toolchain refuses a nested import that is only referenced through another
module (the imported function is reported as an empty identifier), so the
build concatenates the two modules into one verification unit: the SHA-256
function is renamed sha256_hash in the temporary source and the seed module
calls that name.  The sources stay readable; this script is the reproducible
build path (the seed module alone is not directly compilable under the
nested-import limitation).

Usage:
    python3 build_seed.py [--check]
"""
from __future__ import annotations

import argparse
import hashlib
import re
import sys
from pathlib import Path

import wasmtime

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]  # .../svl
SYS = REPO / "examples" / "sha256.svl"
SRC = HERE / "qminsky_seed.svl"
OUT = HERE / "site" / "qminsky_seed.wasm"

sys.path.insert(0, str(REPO))
from svl.compiler_wasm import compile_file_to_wasm  # pyright: ignore[reportMissingImports]


def sha256_source() -> str:
    text = (REPO / "examples" / "sha256.svl").read_text()
    return text.replace("func sha256(", "func sha256_hash(")


def seed_source() -> str:
    text = SRC.read_text()
    lines = [ln for ln in text.splitlines() if not ln.strip().startswith("import ")]
    text = "\n".join(lines)
    # Drop the self-check main path: the app wasm only needs seed/alloc/set/get,
    # and the selfcheck's print calls are what create the env.* imports.
    text = re.sub(r"\n  func selfcheck\(\) type int \{.*\n  \}\n\}\n?\Z", "\n}\n", text, flags=re.S)
    return text.replace("sha256(input, len, digest)", "sha256_hash(input, len, digest)")


def build() -> bytes:
    combined = sha256_source() + "\n" + seed_source()
    wat = compile_file_to_wasm(combined, base_dir=str(HERE), export_all=True)
    wasm = bytes(wasmtime.wat2wasm(wat))
    mod = wasmtime.Module(wasmtime.Engine(), wasm)
    imports = [(i.module, i.name) for i in mod.imports]
    if imports:
        raise SystemExit(f"unexpected wasm imports: {imports}")
    names = {e.name for e in mod.exports}
    required = {"qminsky_seed_seed", "qminsky_seed_alloc", "qminsky_seed_set", "qminsky_seed_get"}
    missing = required - names
    if missing:
        raise SystemExit(f"missing wasm exports: {sorted(missing)}")
    return wasm


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    wasm = build()
    if args.check:
        shipped = OUT.read_bytes() if OUT.exists() else b""
        same = shipped == wasm
        print(f"{'OK ' if same else 'DRIFT'} qminsky_seed.wasm sha256={sha256(wasm)[:16]} "
              f"{len(wasm)}B shipped={'yes' if shipped else 'no'}")
        return 0 if same else 1
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_bytes(wasm)
    print(f"BUILD OK {OUT.relative_to(REPO.parent)} ({len(wasm)}B) sha256={sha256(wasm)[:16]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
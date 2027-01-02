#!/usr/bin/env python3
"""Compile tools/nmap_core.svl to a reusable wasm artifact (tools/nmap_core.wasm).

The /scan bridge and nmap_wasm_run.py load this artifact directly, so the
SVL core is compiled once instead of on every invocation.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # repo root (holds svl/)

import wasmtime  # noqa: E402
from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
SVL = os.path.join(HERE, "nmap_core.svl")
OUT = os.path.join(HERE, "nmap_core.wasm")


def main():
    src = open(SVL).read()
    wat = compile_file_to_wasm(src, base_dir=HERE)
    wasm = wasmtime.wat2wasm(wat)
    with open(OUT, "wb") as f:
        f.write(wasm)
    print(f"built {OUT} ({len(wasm)} bytes) from {os.path.basename(SVL)}")


if __name__ == "__main__":
    main()
#!/usr/bin/env python3
"""Build the MZI studio wasm from the SVL source.

The SVL compiler runs its verification gate before emitting.  This script
adds the one browser-specific step: turn the emitted WAT into a standalone
``.wasm`` with every module function exported, so the page can call the
table and qsim kernels directly.

Usage:
    python3 product/qmesh_studio/build.py [--source qmesh.svl] [--out site/qmesh_studio.wasm]
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]  # svl/
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

import wasmtime  # noqa: E402

from svl.compiler_wasm import compile_file_to_wasm  # pyright: ignore[reportMissingImports]


def build_wasm(source: Path, out: Path) -> bytes:
    """Compile *source* to WAT, emit wasm with every function exported, write *out*."""
    wat = compile_file_to_wasm(
        source.read_text(),
        base_dir=str(source.parent),
        export_all=True,
    )
    wasm = bytes(wasmtime.wat2wasm(wat))
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(wasm)
    return wasm


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", default=str(HERE / "qmesh.svl"))
    ap.add_argument("--out", default=str(HERE / "site" / "qmesh_studio.wasm"))
    args = ap.parse_args()

    source = Path(args.source)
    out = Path(args.out)
    wasm = build_wasm(source, out)
    print(f"BUILD OK {source.name} -> {out} ({len(wasm)} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
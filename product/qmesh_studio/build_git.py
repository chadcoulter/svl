#!/usr/bin/env python3
"""Build the SVL git core (examples/git_svl/gitsvl.svl) for the QMinSky OS.

The OS terminal runs `git` as a thin command layer (site/git_core.js) over this
kernel: the kernel owns SHA-1, object/tree/commit serialization, the v2 index,
and status comparison; the host owns the VFS, refs, and rendering.

Usage:
    python3 product/qmesh_studio/build_git.py           # build
    python3 product/qmesh_studio/build_git.py --check   # drift check
"""

from __future__ import annotations

import argparse
import hashlib
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]  # svl/
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

import wasmtime  # noqa: E402

from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

SOURCE = REPO / "examples/git_svl/gitsvl.svl"
OUT = HERE / "site/git_svl.wasm"

REQUIRED = {
    "gitsvl_sha1_main", "gitsvl_blob_main", "gitsvl_tree_main",
    "gitsvl_commit_main", "gitsvl_parse_commit_main", "gitsvl_index_main",
    "gitsvl_parse_index_main", "gitsvl_status_main", "gitsvl_catfile_main",
    "gitsvl_tree_list_main", "gitsvl_tag_main", "gitsvl_diff_main",
    "gitsvl_ignore_main",
}


def exports(wasm: bytes) -> set[str]:
    mod = wasmtime.Module(wasmtime.Engine(), wasm)
    return {e.name for e in mod.exports}


def build() -> bytes:
    wat = compile_file_to_wasm(SOURCE.read_text(), base_dir=str(SOURCE.parent),
                               export_all=True)
    wasm = bytes(wasmtime.wat2wasm(wat))
    missing = REQUIRED - exports(wasm)
    if missing:
        raise SystemExit(f"EXPORT MISSING: {sorted(missing)}")
    return wasm


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="rebuild and compare, do not write")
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

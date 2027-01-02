#!/usr/bin/env python3
"""Build gfx.svl -> build/gfx.wasm and site/gfx.wasm, and regenerate the
browser self-check expectation from the independent oracle.

    python3 build.py          # build + expected.json + manifest
    python3 build.py --check  # rebuild in memory; fail on any drift

The expected image is produced by oracle.py (not by the engine), so a browser
PASS means the compiled SVL engine matches the independent reference for the
scene.  The manifest binds the shipped wasm to the source that produced it.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import sys

import wasmtime

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))          # .../svl
sys.path.insert(0, ROOT)
sys.path.insert(0, HERE)

from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

import oracle  # noqa: E402
from png import fnv1a32, sha256_file  # noqa: E402

SVL_PATH = os.path.join(HERE, "gfx.svl")
SCENE_PATH = os.path.join(HERE, "scene.json")
BUILD_DIR = os.path.join(HERE, "build")
SITE_DIR = os.path.join(HERE, "site")
WASM_PATH = os.path.join(BUILD_DIR, "gfx.wasm")
SITE_WASM = os.path.join(SITE_DIR, "gfx.wasm")
MANIFEST_PATH = os.path.join(BUILD_DIR, "manifest.json")
SITE_MANIFEST_PATH = os.path.join(SITE_DIR, "manifest.json")
EXPECTED_PATH = os.path.join(SITE_DIR, "expected.json")
SITE_SCENE_PATH = os.path.join(SITE_DIR, "scene.json")


def compile_wasm() -> tuple[str, bytes]:
    src = open(SVL_PATH, encoding="utf-8").read()
    wat = compile_file_to_wasm(src, base_dir=HERE, export_all=True)
    return src, wasmtime.wat2wasm(wat)


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def scene_rgba(scene: dict, pixels) -> bytes:
    out = bytearray()
    for r, g, b in pixels:
        out += bytes((r, g, b, 255))
    return bytes(out)


def expected_dict(scene: dict) -> dict:
    pixels = oracle.render(scene)
    rgba = scene_rgba(scene, pixels)
    return {
        "width": int(scene["w"]),
        "height": int(scene["h"]),
        "fnv1a32": fnv1a32(rgba),
        "pixel_sha256": sha256(rgba),
        "note": "independent oracle render; the browser compares the engine's output to this",
    }


def build() -> int:
    os.makedirs(BUILD_DIR, exist_ok=True)
    os.makedirs(SITE_DIR, exist_ok=True)
    src, wasm = compile_wasm()
    with open(WASM_PATH, "wb") as f:
        f.write(wasm)
    shutil.copyfile(WASM_PATH, SITE_WASM)
    mod = wasmtime.Module(wasmtime.Engine(), wasm)
    manifest = {
        "artifact": "gfx.wasm",
        "source": "gfx.svl",
        "source_sha256": sha256(src.encode()),
        "wasm_sha256": sha256(wasm),
        "wasm_bytes": len(wasm),
        "exports": sorted(e.name for e in mod.exports),
        "public_api": [
            "gfx_alloc", "gfx_alloc_z", "gfx_clear",
            "gfx_fill_rect", "gfx_fill_circle", "gfx_fill_triangle",
            "gfx_fill_textured_triangle", "gfx_line",
        ],
        "internal_exports": sorted(
            set(e.name for e in mod.exports)
            - {"gfx_alloc", "gfx_alloc_z", "gfx_clear",
               "gfx_fill_rect", "gfx_fill_circle", "gfx_fill_triangle",
               "gfx_fill_textured_triangle", "gfx_line", "memory"}
        ),
        "page_sha256": sha256_file(os.path.join(SITE_DIR, "index.html"))
        if os.path.exists(os.path.join(SITE_DIR, "index.html")) else None,
        "notes": "rebuild with `python3 build.py`; verify with `python3 build.py --check`. "
                 "The repo build exports all top-level functions; internal_exports are "
                 "not part of the ABI and the host/page never call them.",
    }
    with open(MANIFEST_PATH, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2, sort_keys=True)
        f.write("\n")
    shutil.copyfile(MANIFEST_PATH, SITE_MANIFEST_PATH)
    shutil.copyfile(SCENE_PATH, SITE_SCENE_PATH)
    scene = json.load(open(SCENE_PATH, encoding="utf-8"))
    expected = expected_dict(scene)
    with open(EXPECTED_PATH, "w", encoding="utf-8") as f:
        json.dump(expected, f, indent=2, sort_keys=True)
        f.write("\n")
    print(f"build: {WASM_PATH} ({len(wasm)} bytes, sha256 {manifest['wasm_sha256'][:16]}...)")
    print(f"build: {SITE_WASM}")
    print(f"build: {MANIFEST_PATH}")
    print(f"build: {EXPECTED_PATH} ({scene['w']}x{scene['h']}, fnv1a32={expected['fnv1a32']:#010x})")
    return 0


def check() -> int:
    src, wasm = compile_wasm()
    problems = []
    for path in (WASM_PATH, SITE_WASM):
        if not os.path.exists(path):
            problems.append(f"missing {path}")
        elif sha256_file(path) != sha256(wasm):
            problems.append(f"stale artifact: {path}")
    if not os.path.exists(MANIFEST_PATH) or not os.path.exists(SITE_MANIFEST_PATH):
        problems.append("missing manifest.json (build/ or site/)")
    else:
        man = json.load(open(MANIFEST_PATH, encoding="utf-8"))
        if sha256_file(SITE_MANIFEST_PATH) != sha256_file(MANIFEST_PATH):
            problems.append("site/manifest.json is stale relative to build/manifest.json")
    if not os.path.exists(os.path.join(SITE_DIR, "index.html")):
        problems.append("missing site/index.html")
    elif man.get("page_sha256") and sha256_file(os.path.join(SITE_DIR, "index.html")) != man["page_sha256"]:
        problems.append("site/index.html is stale relative to build/manifest.json")
    if not os.path.exists(SITE_SCENE_PATH):
        problems.append("missing site/scene.json")
    elif sha256_file(SITE_SCENE_PATH) != sha256_file(SCENE_PATH):
        problems.append("site/scene.json is stale relative to scene.json")
        if man.get("wasm_sha256") != sha256(wasm):
            problems.append("manifest wasm_sha256 does not match rebuild")
        if man.get("source_sha256") != sha256(src.encode()):
            problems.append("manifest source_sha256 does not match gfx.svl")
    if not os.path.exists(EXPECTED_PATH):
        problems.append("missing site/expected.json")
    else:
        scene = json.load(open(SCENE_PATH, encoding="utf-8"))
        if expected_dict(scene) != json.load(open(EXPECTED_PATH, encoding="utf-8")):
            problems.append("site/expected.json is stale (scene/oracle changed)")
    if problems:
        print("CHECK FAILED")
        for p in problems:
            print("  -", p)
        return 1
    print(f"CHECK OK: wasm rebuilt from gfx.svl matches build/ and site/ ({len(wasm)} bytes)")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--check", action="store_true", help="verify artifacts match a rebuild")
    args = ap.parse_args()
    return check() if args.check else build()


if __name__ == "__main__":
    sys.exit(main())
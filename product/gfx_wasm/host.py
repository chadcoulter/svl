#!/usr/bin/env python3
"""Render a scene with the built SVL engine and diff it against the oracle.

    python3 host.py --scene scene.json --out build/frame.png
    python3 host.py --wasm build/gfx.wasm --no-png

Exit 0 only if every pixel matches the independent oracle and the PNG was
written.  This is the CLI equivalent of the browser self-check.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from engine import Engine  # noqa: E402
import oracle  # noqa: E402
from png import fnv1a32, write_png  # noqa: E402


def to_rgba(pixels) -> bytes:
    out = bytearray()
    for r, g, b in pixels:
        out += bytes((r, g, b, 255))
    return bytes(out)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--scene", default=os.path.join(HERE, "scene.json"))
    ap.add_argument("--wasm", default=os.path.join(HERE, "build", "gfx.wasm"))
    ap.add_argument("--out", default=os.path.join(HERE, "build", "frame.png"))
    ap.add_argument("--no-png", action="store_true")
    ap.add_argument("--quiet", action="store_true")
    args = ap.parse_args()

    scene = json.load(open(args.scene, encoding="utf-8"))
    if os.path.exists(args.wasm):
        eng = Engine(wasm_bytes=open(args.wasm, "rb").read())
        wasm_label = args.wasm
    else:
        eng = Engine()
        wasm_label = "compiled source"
    t0 = time.perf_counter()
    got = eng.render(scene)
    ms = (time.perf_counter() - t0) * 1000
    exp = oracle.render(scene)

    if got != exp:
        bad = [(i % scene["w"], i // scene["w"], got[i], exp[i])
               for i in range(len(got)) if got[i] != exp[i]]
        print(f"MISMATCH: {len(bad)} pixels differ; first {bad[:5]}")
        print(f"engine: {wasm_label}")
        return 1

    rgba = to_rgba(got)
    if not args.no_png:
        os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
        write_png(args.out, scene["w"], scene["h"], rgba)
    if not args.quiet:
        print(f"OK  {scene['w']}x{scene['h']}  {ms:.2f} ms  "
              f"fnv1a32={fnv1a32(rgba):#010x}  sha256={__import__('hashlib').sha256(rgba).hexdigest()[:16]}...")
        print(f"engine: {wasm_label}")
        if not args.no_png:
            print(f"wrote: {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
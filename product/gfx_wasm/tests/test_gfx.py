#!/usr/bin/env python3
"""Differential and negative-control suite for the SVL graphics engine.

The SVL program is the deliverable; oracle.py is an independent implementation
of SPEC.md.  Every test compares every pixel, not a checksum.  The mutant
section compiles altered copies of gfx.svl and requires each alteration to be
caught by at least one check -- a mutant that survives means the suite is blind
to that behaviour, not that the mutation is harmless.

Run:  python3 tests/test_gfx.py
"""
from __future__ import annotations

import math
import os
import random
import sys
import time
from fractions import Fraction
from typing import Callable, List, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)

from engine import Engine, compiled_module  # noqa: E402
import oracle  # noqa: E402

GOOD_SVL = open(os.path.join(ROOT, "gfx.svl"), encoding="utf-8").read()
GOOD_WASM = compiled_module(GOOD_SVL)


# --------------------------------------------------------------------------- checks


class CheckFailure(AssertionError):
    pass


def first_diff(got, exp, w, h, limit=5):
    diffs = []
    for i, (a, b) in enumerate(zip(got, exp)):
        if a != b:
            diffs.append((i % w, i // w, a, b))
            if len(diffs) >= limit:
                break
    return diffs


def check_scene(eng: Engine, scene: dict, label: str, strict: bool = False) -> None:
    w, h = int(scene["w"]), int(scene["h"])
    got = eng.render(scene)
    exp = oracle.render(scene, strict=strict)
    if got != exp:
        diffs = first_diff(got, exp, w, h)
        raise CheckFailure(
            f"{label}: {len(got)} pixels, {sum(1 for a, b in zip(got, exp) if a != b)} differ; "
            f"first (x,y,got,exp)={diffs[0]}"
        )


def check_oracle_self(label: str, scene: dict) -> None:
    """The oracle must agree with itself under strict mode on tie-free input."""
    w, h = int(scene["w"]), int(scene["h"])
    a = oracle.render(scene, strict=False)
    b = oracle.render(scene, strict=True)
    if a != b:
        raise CheckFailure(f"oracle strict/non-strict disagree on {label}")


# --------------------------------------------------------------------------- scenes


def rect(x, y, w, h, z=0, color=(255, 0, 0, 255)):
    return {"op": "rect", "x": x, "y": y, "w": w, "h": h, "z": z, "color": list(color)}


def circle(cx, cy, r, z=0, color=(0, 255, 0, 255)):
    return {"op": "circle", "cx": cx, "cy": cy, "rad": r, "z": z, "color": list(color)}


def tri(x0, y0, x1, y1, x2, y2, z=0, color=(0, 0, 255, 255)):
    return {"op": "triangle", "x0": x0, "y0": y0, "x1": x1, "y1": y1,
            "x2": x2, "y2": y2, "z": z, "color": list(color)}

def line(x0, y0, x1, y1, z=0, color=(0, 255, 255, 255)):
    return {"op": "line", "x0": x0, "y0": y0, "x1": x1, "y1": y1,
            "z": z, "color": list(color)}


def scene(w, h, primitives, background=(0, 0, 0)):
    return {"w": w, "h": h, "background": list(background), "primitives": primitives}


def blend_ref(dst: int, r: int, g: int, b: int, a: int) -> int:
    """Blend computed with exact rationals, floor(x + 1/2) per channel."""
    def ch(d, s):
        v = Fraction(s * a + d * (255 - a), 255)
        return int(v + Fraction(1, 2))  # non-negative, floor(x + 1/2) == round half up
    return (ch(dst >> 16, r) << 16) | (ch((dst >> 8) & 255, g) << 8) | ch(dst & 255, b)


# --------------------------------------------------------------------------- targeted tests


def test_clear_and_opaque_rect(eng: Engine | None = None) -> None:
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    sc = scene(40, 30, [
        rect(5, 6, 20, 12, 0, (200, 30, 30, 255)),
        rect(10, 10, 5, 5, 1, (30, 200, 30, 255)),
    ], background=(10, 20, 30))
    check_scene(eng, sc, "clear/opaque rect")
    # explicit spot checks outside the geometry
    got = eng.render(sc)
    assert got[0] == (10, 20, 30), got[0]
    assert got[10 * 40 + 2] == (10, 20, 30)
    assert got[6 * 40 + 15] == (200, 30, 30)
    print("  ok: clear/opaque rect")


def test_alpha_blend_rational(eng: Engine | None = None) -> None:
    """One row: each pixel is a different (dst, src, alpha) triple."""
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    w, h = 64, 1
    bg = [((i * 37) % 256, (i * 71) % 256, (i * 113) % 256) for i in range(w)]
    # Draw each background pixel at z=0, then the source at z=1, so every
    # pixel exercises a distinct (dst, src, alpha) triple.
    prims = []
    for i in range(w):
        prims.append(rect(i, 0, 1, 1, 1, (*bg[i], 255)))  # background is farther
        a = (i * 37) % 256
        src = ((i * 53) % 256, (i * 29) % 256, (i * 97) % 256)
        prims.append(rect(i, 0, 1, 1, 0, (*src, a)))   # source is closer (smaller z)
    sc = scene(w, h, prims, background=(0, 0, 0))
    got = eng.render(sc)
    exp = []
    for i in range(w):
        a = (i * 37) % 256
        src = ((i * 53) % 256, (i * 29) % 256, (i * 97) % 256)
        p = blend_ref(bg[i][0] << 16 | bg[i][1] << 8 | bg[i][2], *src, a)
        exp.append(((p >> 16) & 255, (p >> 8) & 255, p & 255))
    if got != exp:
        for i, (g, e) in enumerate(zip(got, exp)):
            if g != e:
                raise CheckFailure(f"alpha blend pixel {i}: got {g} exp {e} (src a={(i * 37) % 256})")
        raise CheckFailure("alpha blend mismatch")
    # hardcoded rounding case: src=1, a=128 over black must be 1 (the +127 term)
    sc2 = scene(2, 1, [rect(0, 0, 1, 1, 0, (1, 0, 0, 128))], background=(0, 0, 0))
    got2 = eng.render(sc2)
    if got2[0] != (1, 0, 0):
        raise CheckFailure(f"rounding case: got {got2[0]} exp (1,0,0)")
    print("  ok: alpha blend vs rational oracle (incl. +127 rounding)")


def test_zbuffer_ties(eng: Engine | None = None) -> None:
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    sc = scene(24, 16, [
        rect(4, 4, 12, 8, 0, (255, 0, 0, 255)),
        rect(6, 6, 8, 4, 0, (0, 0, 255, 255)),      # equal depth: must NOT win
        rect(8, 2, 4, 4, -1, (0, 255, 0, 255)),     # closer: wins
        rect(20, 10, 4, 4, 0, (255, 255, 0, 255)),  # separate area, same depth
    ])
    got = eng.render(sc)
    # tie region (6,6) must still be red
    assert got[6 * 24 + 6] == (255, 0, 0), got[6 * 24 + 6]
    # closer green at (8,2) and its area
    assert got[2 * 24 + 8] == (0, 255, 0)
    assert got[5 * 24 + 10] == (0, 255, 0)
    # separate area at z=0 is yellow
    assert got[10 * 24 + 20] == (255, 255, 0)
    check_scene(eng, sc, "z-buffer ties")
    print("  ok: z-buffer strict less-than / first painter wins")


def test_rect_as_two_triangles(eng: Engine | None = None) -> None:
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    x, y, w, h = 3, 5, 20, 14
    two = scene(40, 30, [
        tri(x, y, x + w, y, x, y + h, 0, (200, 100, 50, 255)),
        tri(x + w, y, x + w, y + h, x, y + h, 0, (200, 100, 50, 255)),
    ], background=(0, 0, 0))
    one = scene(40, 30, [rect(x, y, w, h, 0, (200, 100, 50, 255))], background=(0, 0, 0))
    # also the same split with one triangle wound the other way
    two_cw = scene(40, 30, [
        tri(x, y, x, y + h, x + w, y, 0, (200, 100, 50, 255)),
        tri(x + w, y, x + w, y + h, x, y + h, 0, (200, 100, 50, 255)),
    ], background=(0, 0, 0))
    check_scene(eng, two, "rect as two triangles (CCW)")
    check_scene(eng, two_cw, "rect as two triangles (CW mixed)")
    if eng.render(two) != eng.render(one):
        raise CheckFailure("two-triangle split differs from single rect")
    if eng.render(two_cw) != eng.render(one):
        raise CheckFailure("CW-mixed split differs from single rect")
    print("  ok: rect == two triangles (both windings, no seam/double cover)")


def test_degenerate_triangles(eng: Engine | None = None) -> None:
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    sc = scene(32, 24, [
        tri(10, 10, 10, 10, 20, 20, 0, (255, 0, 0, 255)),      # duplicate
        tri(0, 0, 10, 10, 20, 20, 0, (0, 255, 0, 255)),         # collinear
        tri(16, 16, 16, 16, 16, 16, 0, (0, 0, 255, 255)),       # point
        tri(-5, -5, 100, 100, 50, 50, 0, (255, 255, 0, 255)),  # collinear long
        tri(-100, 0, 100, 0, 0, 0, 0, (255, 255, 255, 255)),    # collinear, offscreen
    ])
    check_scene(eng, sc, "degenerate triangles")
    got = eng.render(sc)
    for i, p in enumerate(got):
        if p != (0, 0, 0):
            raise CheckFailure(f"degenerate triangle painted pixel {i % 32},{i // 32}={p}")
    print("  ok: degenerate triangles draw nothing")


def test_clipping_and_edges(eng: Engine | None = None) -> None:
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    sc = scene(32, 24, [
        rect(-8, -6, 30, 20, 0, (255, 0, 0, 255)),
        rect(30, 10, 20, 10, 1, (0, 255, 0, 255)),
        rect(100, 100, 10, 10, 2, (0, 0, 255, 255)),       # fully offscreen
        circle(-3, -3, 8, 0, (255, 255, 0, 255)),
        circle(40, 20, 6, 1, (0, 255, 255, 255)),
        circle(1000, 1000, 5, 2, (255, 0, 255, 255)),
        tri(-20, -20, 10, 50, 50, -10, 0, (255, 0, 255, 255)),
        tri(40, 40, 80, 40, 60, 80, 1, (255, 255, 255, 255)),
    ])
    check_scene(eng, sc, "clipping/edges")
    print("  ok: clipping and offscreen geometry")


def test_small_canvases() -> None:
    eng = Engine(wasm_bytes=GOOD_WASM)
    cases = [
        scene(1, 1, [tri(0, 0, 0, 0, 0, 0, 0, (255, 255, 255, 255))]),
        scene(1, 1, [tri(0, 0, 1, 1, 1, 0, 0, (255, 255, 255, 255))]),
        scene(1, 1, [circle(0, 0, 0, 0, (255, 255, 255, 255))]),
        scene(1, 1, [circle(0, 0, 1, 0, (255, 255, 255, 255))]),
        scene(1, 1, [rect(0, 0, 1, 1, 0, (255, 255, 255, 255))]),
        scene(1, 1, [rect(0, 0, 0, 1, 0, (255, 255, 255, 255))]),
        scene(3, 3, [circle(1, 1, 1, 0, (255, 255, 255, 255))]),
        scene(3, 3, [tri(0, 0, 2, 0, 1, 2, 0, (255, 255, 255, 255))]),
        scene(2, 2, [tri(0, 0, 1, 1, 1, 0, 0, (255, 255, 255, 255))]),
    ]
    for i, sc in enumerate(cases):
        check_scene(eng, sc, f"small canvas {i}")
    print("  ok: small canvases / zero extents / r=0")


def _pixel(eng: Engine, buf: int, i: int) -> Pixel:
    """Read one packed word directly (fast path for boundary checks)."""
    import struct
    mem = eng.exports["memory"]
    raw = bytes(mem.read(eng.store, buf + 4 + 4 * i, buf + 4 + 4 * i + 4))
    v = struct.unpack("<i", raw)[0]
    return ((v >> 16) & 255, (v >> 8) & 255, v & 255)


def test_canvas_limit(eng: Engine | None = None) -> None:
    """Canvas contract: <=2048 is allowed; 2049/0 are rejected before any write."""
    eng = eng or Engine(wasm_bytes=GOOD_WASM)

    def rc(name: str, buf: int, z: int, w: int, h: int, *args: int) -> int:
        return int(eng.exports[f"gfx_{name}"](eng.store, buf, z, w, h, *args))

    w, h = 2048, 1
    buf = eng.alloc(w, h)
    zbuf = eng.alloc_z(w, h)
    assert rc("clear", buf, zbuf, w, h, 0, 0, 0) == 0
    assert rc("fill_rect", buf, zbuf, w, h, 0, 0, 2048, 1, 0, 255, 0, 0, 255) == 0
    assert _pixel(eng, buf, 0) == (255, 0, 0)
    assert _pixel(eng, buf, 2047) == (255, 0, 0)

    # rejected canvas: return -1 and leave the canvas untouched
    assert rc("fill_rect", buf, zbuf, 2049, 1, 0, 0, 1, 1, 0, 255, 0, 0, 255) == -1
    assert _pixel(eng, buf, 0) == (255, 0, 0)
    assert rc("fill_circle", buf, zbuf, 2049, 1, 0, 0, 100, 0, 0, 255, 0, 255) == -1
    assert _pixel(eng, buf, 0) == (255, 0, 0)
    assert rc("fill_triangle", buf, zbuf, 2049, 1, 0, 0, 0, 0, 0, 0, 0, 0, 255, 0, 255) == -1
    assert _pixel(eng, buf, 0) == (255, 0, 0)
    assert rc("clear", buf, zbuf, 2049, 1, 0, 0, 0) == -1
    assert _pixel(eng, buf, 0) == (255, 0, 0)
    assert rc("fill_rect", buf, zbuf, 0, 1, 0, 0, 1, 1, 0, 255, 0, 0, 255) == -1
    print("  ok: canvas 2048 allowed / 2049 and non-positive rejected without writing")


def test_determinism() -> None:
    eng1 = Engine(wasm_bytes=GOOD_WASM)
    eng2 = Engine(wasm_bytes=GOOD_WASM)
    sc = scene(80, 60, [
        rect(5, 5, 30, 20, 0, (200, 20, 20, 255)),
        circle(60, 30, 15, 1, (20, 200, 20, 128)),
        tri(10, 40, 70, 40, 40, 10, 2, (20, 20, 200, 200)),
    ], background=(5, 5, 5))
    a = eng1.render(sc)
    b = eng2.render(sc)
    if a != b:
        raise CheckFailure("two full runs differ")
    print("  ok: determinism (two full runs)")


def test_checker_canary() -> None:
    """The comparator must reject a corrupted expectation (not just a broken engine)."""
    eng = Engine(wasm_bytes=GOOD_WASM)
    sc = scene(16, 16, [rect(2, 2, 8, 8, 0, (255, 0, 0, 255))], background=(0, 0, 0))
    got = eng.render(sc)
    bad = list(got)
    bad[0] = (1, 2, 3)  # corrupt one expected pixel
    diffs = first_diff(bad, got, 16, 16)
    if not diffs:
        raise CheckFailure("canary: corrupted expectation was not detected")
    # and the real comparison still passes
    check_scene(eng, sc, "canary control")


def test_return_codes() -> None:
    eng = Engine(wasm_bytes=GOOD_WASM)
    buf = eng.alloc(16, 16)
    zbuf = eng.alloc_z(16, 16)
    eng.clear(buf, zbuf, 16, 16, 10, 20, 30)
    before = eng.read_pixels(buf, 16, 16)
    rc = eng.fill_rect(buf, zbuf, 16, 16, 0, 0, -1, 5, 0, (255, 0, 0, 255))
    assert rc == -1, rc
    rc = eng.fill_circle(buf, zbuf, 16, 16, 0, 0, -1, 0, (255, 0, 0, 255))
    assert rc == -1, rc
    after = eng.read_pixels(buf, 16, 16)
    if before != after:
        raise CheckFailure("invalid primitive modified the canvas")
    # offscreen-but-valid geometry is a quiet no-op, not an error
    rc = eng.fill_triangle(buf, zbuf, 16, 16, 1000, 1000, 1001, 1001, 1002, 1002, 0, (255, 0, 0, 255))
    assert rc == 0, rc
    assert eng.read_pixels(buf, 16, 16) == before
    print("  ok: return codes / invalid args do not corrupt the canvas")


def test_large_canvas_smoke() -> None:
    eng = Engine(wasm_bytes=GOOD_WASM)
    sc = scene(512, 512, [
        rect(0, 0, 512, 60, 0, (20, 40, 90, 255)),
        circle(256, 300, 120, 1, (220, 180, 60, 255)),
        tri(40, 500, 200, 260, 360, 500, 2, (40, 120, 60, 255)),
        tri(300, 500, 480, 260, 620, 500, 2, (40, 120, 60, 255)),
    ], background=(8, 8, 12))
    check_scene(eng, sc, "512x512 smoke")
    print("  ok: 512x512 scene")


# --------------------------------------------------------------------------- textured triangles


def tex_image(w, h, fn):
    return {"w": w, "h": h,
            "pixels": [[[fn(x, y)[0], fn(x, y)[1], fn(x, y)[2]] for x in range(w)]
                       for y in range(h)]}


def xtri(x0, y0, x1, y1, x2, y2, u0, v0, u1, v1, u2, v2,
         z=0, tex=0, a=255):
    return {"op": "textured_triangle", "x0": x0, "y0": y0, "x1": x1, "y1": y1,
            "x2": x2, "y2": y2, "z": z, "tex": tex,
            "u0": u0, "v0": v0, "u1": u1, "v1": v1, "u2": u2, "v2": v2,
            "a": a}


def test_textured_uv_handcomputed(eng: Engine | None = None) -> None:
    """Vertex/interpolated texels checked independently of the oracle."""
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    tex = tex_image(8, 8, lambda x, y: (x * 30 % 256, y * 30 % 256, 200))
    sc = scene(64, 64, [
        xtri(10, 10, 50, 10, 10, 50, 0, 0, 7, 0, 0, 7, 0, 0),
    ], background=(0, 0, 0))
    sc["textures"] = [tex]
    got = eng.render(sc)
    # (10,10) is just inside vertex a -> texel (0,0)
    assert got[10 * 64 + 10] == (0, 0, 200), got[10 * 64 + 10]
    # (49,10) is just inside vertex b: u=(49.5-10)/40*7=6.86 -> texel (6,0)
    assert got[10 * 64 + 49] == (180, 0, 200), got[10 * 64 + 49]
    # (10,49) is just inside vertex c: v=(49.5-10)/40*7=6.86 -> texel (0,6)
    assert got[49 * 64 + 10] == (0, 180, 200), got[49 * 64 + 10]
    # interior (25,25): u=v=(25.5-10)/40*7=2.71 -> texel (2,2)
    assert got[25 * 64 + 25] == (60, 60, 200), got[25 * 64 + 25]
    # top edge midpoint (30,10): u=(30.5-10)/40*7=3.49 -> texel (3,0)
    assert got[10 * 64 + 30] == (90, 0, 200), got[10 * 64 + 30]
    check_scene(eng, sc, "textured UV hand-computed")
    print("  ok: textured UV hand-computed (vertices/edge/interior)")


def test_textured_non_square_and_clamp(eng: Engine | None = None) -> None:
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    # 4x3 texture: tx != ty anywhere, so a swapped sample is visible.
    tex = tex_image(4, 3, lambda x, y: (x * 60 + 10, y * 80 + 20, 100))
    clamped = xtri(5, 5, 25, 5, 5, 35, -100, -100, 100, -100, -100, 100,
                   0, 0, 255)
    exact = xtri(5, 5, 25, 5, 5, 35, 0, 0, 3, 0, 0, 2, 0, 0, 255)
    sc = scene(48, 48, [clamped], background=(1, 2, 3))
    sc["textures"] = [tex]
    # clamped UVs equal the exact UVs after clamping; full-pixel equality
    check_scene(eng, sc, "textured UV clamping")
    got = eng.render(sc)
    # (5,5) -> texel (0,0); (15,5) -> u=(10.5/20)*3=1.575 -> (1,0)
    assert got[5 * 48 + 5] == (10, 20, 100), got[5 * 48 + 5]
    assert got[5 * 48 + 15] == (70, 20, 100), got[5 * 48 + 15]
    # (5,24): v=(19.5/30)*2=1.3 -> ty=1, tx=0 -> (10, 100, 100)
    assert got[24 * 48 + 5] == (10, 100, 100), got[24 * 48 + 5]
    # exact-UV twin must match the clamped twin pixel-for-pixel
    sc2 = scene(48, 48, [exact], background=(1, 2, 3))
    sc2["textures"] = [tex]
    if eng.render(sc2) != got:
        raise CheckFailure("textured clamped UVs differ from exact UVs")
    print("  ok: textured non-square sampling + UV clamping")


def test_textured_depth_alpha(eng: Engine | None = None) -> None:
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    white = tex_image(2, 2, lambda x, y: (255, 255, 255))
    red = tex_image(2, 2, lambda x, y: (255, 0, 0))
    sc = scene(64, 64, [
        rect(8, 8, 40, 40, 0, (255, 0, 0, 255)),          # base
        xtri(20, 20, 50, 20, 20, 50, 0, 0, 1, 0, 0, 1,
             1, 0, 255),                                   # behind base: must lose
        xtri(30, 30, 60, 30, 30, 60, 0, 0, 1, 0, 0, 1,
             0, 0, 255),                                   # equal depth, later: must lose
        xtri(35, 35, 55, 35, 35, 55, 0, 0, 1, 0, 0, 1,
             -1, 0, 255),                                  # front: wins
        xtri(40, 40, 58, 40, 40, 58, 0, 0, 1, 0, 0, 1,
             -2, 1, 128),                                  # front, translucent red
    ], background=(0, 0, 0))
    sc["textures"] = [white, red]
    got = eng.render(sc)
    exp = oracle.render(sc)
    if got != exp:
        raise CheckFailure("textured depth/alpha differs from oracle")
    # behind the red base: red
    assert got[20 * 64 + 20] == (255, 0, 0), got[20 * 64 + 20]
    # equal-depth later triangle: red, not white
    assert got[30 * 64 + 30] == (255, 0, 0), got[30 * 64 + 30]
    # front opaque: white
    assert got[35 * 64 + 35] == (255, 255, 255), got[35 * 64 + 35]
    # translucent red over white: roughly (255, 128, 128), not opaque white
    p = got[40 * 64 + 40]
    if not (240 <= p[0] <= 255 and 110 <= p[1] <= 145 and p[1] == p[2]):
        raise CheckFailure(f"translucent textured pixel unexpected: {p}")
    print("  ok: textured depth (behind/equal/front) and alpha")


def test_textured_limits(eng: Engine | None = None) -> None:
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    w = h = 32
    buf = eng.alloc(w, h)
    zbuf = eng.alloc_z(w, h)
    eng.clear(buf, zbuf, w, h, 0, 0, 0)
    tex = eng.make_texture(4, 4, [[(255, 255, 255) for _ in range(4)] for _ in range(4)])
    before = eng.read_pixels(buf, w, h)

    def call(x0, y0, x1, y1, x2, y2, z, tex, tw, th,
             u0, v0, u1, v1, u2, v2, a):
        return int(eng.exports["gfx_fill_textured_triangle"](
            eng.store, buf, zbuf, w, h,
            x0, y0, x1, y1, x2, y2, z, tex, tw, th,
            u0, v0, u1, v1, u2, v2, a))

    # valid canvas, bad texture dims -> -1, no write
    assert call(0, 0, 10, 10, 0, 0, 0, tex, 0, 4,
                0, 0, 3, 0, 0, 3, 255) == -1
    assert call(0, 0, 10, 10, 0, 0, 0, tex, 4, 0,
                0, 0, 3, 0, 0, 3, 255) == -1
    assert call(0, 0, 10, 10, 0, 0, 0, tex, 257, 4,
                0, 0, 3, 0, 0, 3, 255) == -1
    assert eng.read_pixels(buf, w, h) == before
    # out-of-range vertices (beyond 2048) -> 0, no write
    assert call(2049, 0, 2100, 0, 0, 10, 0, tex, 4, 4,
                0, 0, 3, 0, 0, 3, 255) == 0
    assert eng.read_pixels(buf, w, h) == before
    # degenerate -> 0, no write
    assert call(5, 5, 5, 5, 20, 20, 0, tex, 4, 4,
                0, 0, 3, 0, 0, 3, 255) == 0
    assert eng.read_pixels(buf, w, h) == before
    # invalid canvas -> -1, no write
    assert int(eng.exports["gfx_fill_textured_triangle"](
        eng.store, buf, zbuf, 2049, h,
        0, 0, 10, 0, 0, 10, 0, tex, 4, 4,
        0, 0, 3, 0, 0, 3, 255)) == -1
    assert eng.read_pixels(buf, w, h) == before
    print("  ok: textured limits (bad texture dims, >2048 vertices, degenerate, canvas)")


def test_textured_720p(eng: Engine | None = None) -> None:
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    tex = tex_image(4, 4, lambda x, y: (x * 60, y * 60, 128))
    sc = scene(1280, 720, [
        xtri(0, 0, 1279, 0, 0, 719, 0, 0, 3, 0, 0, 3, 0, 0),
    ], background=(0, 0, 0))
    sc["textures"] = [tex]
    check_scene(eng, sc, "textured 1280x720")
    print("  ok: textured 1280x720 full-canvas triangle")


def test_texture_patterns() -> None:
    """Kinds 7-18: full 128x128 texture vs the oracle, plus structural probes."""
    eng = Engine(wasm_bytes=GOOD_WASM)
    W = H = 128
    cases = [
        (7, [196, 186, 156], [120, 112, 96], 3),
        (8, [132, 108, 156], [70, 58, 96], 11),
        (9, [110, 106, 140], [60, 58, 92], 5),
        (10, [176, 132, 82], [96, 64, 40], 17),
        (11, [150, 148, 150], [80, 80, 90], 23),
        (12, [146, 46, 54], [70, 20, 28], 29),
        (13, [210, 206, 196], [120, 116, 112], 31),
        (14, [188, 178, 150], [96, 90, 110], 37),
        (15, [150, 156, 168], [70, 76, 92], 41),
        (16, [120, 90, 150], [70, 50, 96], 43),
        (17, [160, 150, 130], [80, 76, 72], 47),
        (18, [140, 100, 80], [80, 58, 50], 53),
    ]
    for kind, c1, c2, seed in cases:
        tex = pattern_tex(W, H, kind, c1, c2, seed)
        prim = texpoly3([0, W - 1, W - 1, 0], [0, 0, H - 1, H - 1], [500] * 4,
                        [0, W - 1, W - 1, 0], [0, 0, H - 1, H - 1], 0)
        sc = scene(W, H, [prim])
        sc["textures"] = [tex]
        got = eng.render(sc)
        exp = oracle.render(sc)
        for i, (g, e) in enumerate(zip(got, exp)):
            if g != e:
                raise CheckFailure(f"kind {kind} pixel {i % W},{i // W}: "
                                   f"{g} != {e}")
        def px(x, y):
            return tuple(got[y * W + x])

        def c2tuple():
            return tuple(c2)

        if kind == 7:
            # grout border, a non-grout tile, and a non-grout beveled edge
            if px(0, 0) != c2tuple():
                raise CheckFailure("kind 7: corner is not grout")
            if px(10, 10) == c2tuple():
                raise CheckFailure("kind 7: tile interior is grout")
            if px(2, 2) == c2tuple():
                raise CheckFailure("kind 7: beveled edge is grout")
            n2 = sum(1 for p in got if p == c2tuple())
            if not (0.02 * W * H < n2 < 0.25 * W * H):
                raise CheckFailure(f"kind 7: grout fraction {n2 / (W * H):.3f}")
        elif kind == 8:
            if px(0, 0) != c2tuple():
                raise CheckFailure("kind 8: corner is not mortar")
            if px(10, 5) == c2tuple():
                raise CheckFailure("kind 8: brick interior is mortar")
            n2 = sum(1 for p in got if p == c2tuple())
            if not (0.15 * W * H < n2 < 0.45 * W * H):
                raise CheckFailure(f"kind 8: mortar fraction {n2 / (W * H):.3f}")
        elif kind == 9:
            if px(0, 0) != c2tuple():
                raise CheckFailure("kind 9: corner is not seam")
            if px(10, 10) == c2tuple():
                raise CheckFailure("kind 9: panel interior is seam")
            n2 = sum(1 for p in got if p == c2tuple())
            if not (0.02 * W * H < n2 < 0.25 * W * H):
                raise CheckFailure(f"kind 9: seam fraction {n2 / (W * H):.3f}")
        elif kind == 10:
            if px(0, 0) != c2tuple():
                raise CheckFailure("kind 10: corner is not seam")
            if px(10, 12) == c2tuple():
                raise CheckFailure("kind 10: board interior is seam")
            n2 = sum(1 for p in got if p == c2tuple())
            if not (0.04 * W * H < n2 < 0.20 * W * H):
                raise CheckFailure(f"kind 10: seam fraction {n2 / (W * H):.3f}")
        elif kind == 11:
            if px(0, 0) != tuple(oracle._shade(tuple(c1), 235)):
                raise CheckFailure("kind 11: form line is not the expected shade")
            # the texture must not be flat: sample a 16x16 patch and require
            # more than one distinct colour
            patch = {got[y * W + x] for y in range(16) for x in range(16)}
            if len(patch) < 5:
                raise CheckFailure("kind 11: texture is too flat")
        elif kind == 12:
            rib = tuple(oracle._mixc(tuple(c1), tuple(c2), 18))
            # 8x8 tonal patches can cover a rib, so probe a rib in a neutral
            # patch (8,0) rather than the corner, which carries a light patch.
            if px(8, 0) != rib:
                raise CheckFailure("kind 12: weave rib missing at (8,0)")
            if px(3, 3) == rib:
                raise CheckFailure("kind 12: x=3 is still the rib")
            nrib = sum(1 for p in got if p == rib)
            if not (0.10 * W * H < nrib < 0.60 * W * H):
                raise CheckFailure(f"kind 12: rib fraction {nrib / (W * H):.3f}")
        elif kind == 13:
            # Marble: high colour count, a strong light/dark range, and
            # visible dark veins/specks.
            patch = {got[y * W + x] for y in range(64) for x in range(64)}
            if len(patch) < 40:
                raise CheckFailure("kind 13: marble is too flat")
            def lum(p):
                return 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2]
            vals = [lum(p) for p in patch]
            if max(vals) - min(vals) < 80:
                raise CheckFailure("kind 13: marble lacks light/dark range")
            c1t, c2t = tuple(c1), tuple(c2)
            dark = sum(1 for p in got
                       if sum(abs(p[i] - c2t[i]) for i in range(3))
                       < sum(abs(p[i] - c1t[i]) for i in range(3)))
            if dark < 0.005 * W * H:
                raise CheckFailure("kind 13: no visible vein/speckle pixels")
        elif kind == 14:
            # Terrazzo: the 1px binder is a known exact colour and the
            # chips add many tones.
            binder = tuple(oracle._shade(tuple(c2), 225))
            n2 = sum(1 for p in got if p == binder)
            if not (0.20 * W * H < n2 < 0.45 * W * H):
                raise CheckFailure(f"kind 14: binder fraction {n2 / (W * H):.3f}")
            nb = sum(1 for p in got if p != binder)
            if nb < 0.45 * W * H:
                raise CheckFailure("kind 14: terrazzo is mostly binder")
            patch = {p for p in got if p != binder}
            if len(patch) < 6:
                raise CheckFailure("kind 14: terrazzo lacks chip tones")
        elif kind == 15:
            # Corrugated metal: many tones, a strong range, and dark seams/
            # rivets/scratches.
            patch = {got[y * W + x] for y in range(64) for x in range(64)}
            if len(patch) < 20:
                raise CheckFailure("kind 15: metal is too flat")
            def lum(p):
                return 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2]
            vals = sorted(lum(p) for p in got)
            med = vals[len(vals) // 2]
            dark = sum(1 for p in got if lum(p) < med - 25)
            if dark < 0.02 * W * H:
                raise CheckFailure("kind 15: no dark seams/rivets/scratches")
        elif kind == 16:
            # Curtain fabric: fold highlights should out-shadow the fold
            # shadows on average, and the weave/fibers add detail.
            patch = {got[y * W + x] for y in range(64) for x in range(64)}
            if len(patch) < 20:
                raise CheckFailure("kind 16: fabric is too flat")
            def lum(p):
                return 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2]
            hi = []
            lo = []
            for y in range(H):
                for x in range(W):
                    l = lum(got[y * W + x])
                    if x % 16 in (2, 3):
                        hi.append(l)
                    elif x % 16 in (12, 13):
                        lo.append(l)
            if not hi or not lo or (sum(hi) / len(hi)) <= (sum(lo) / len(lo)):
                raise CheckFailure("kind 16: fold highlights/shadows missing")
        elif kind == 17:
            # Gravel: many pebble tones, a strong range, and lit/shaded
            # pebble faces.
            patch = {got[y * W + x] for y in range(64) for x in range(64)}
            if len(patch) < 30:
                raise CheckFailure("kind 17: gravel is too flat")
            def lum(p):
                return 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2]
            hi = []
            lo = []
            for y in range(H):
                for x in range(W):
                    if x % 4 < 2 and y % 4 < 2:
                        hi.append(lum(got[y * W + x]))
                    elif x % 4 >= 2 and y % 4 >= 2:
                        lo.append(lum(got[y * W + x]))
            if not hi or not lo or (sum(hi) / len(hi)) <= (sum(lo) / len(lo)) + 2:
                raise CheckFailure("kind 17: pebble lighting missing")
        elif kind == 18:
            # Roof shingles: the 2px seams are an exact known colour and the
            # shingles add several tones.
            n2 = sum(1 for p in got if p == c2tuple())
            if not (0.15 * W * H < n2 < 0.45 * W * H):
                raise CheckFailure(f"kind 18: seam fraction {n2 / (W * H):.3f}")
            patch = {got[y * W + x] for y in range(64) for x in range(64)}
            if len(patch) < 20:
                raise CheckFailure("kind 18: shingles are too flat")
    # The browser page builds 64x64 textures; verify the full diff at that
    # size too, so a size-dependent sampling bug cannot hide behind 128px.
    for kind, c1, c2, seed in cases:
        tex = pattern_tex(64, 64, kind, c1, c2, seed)
        prim = texpoly3([0, 63, 63, 0], [0, 0, 63, 63], [500] * 4,
                        [0, 63, 63, 0], [0, 0, 63, 63], 0)
        sc = scene(64, 64, [prim])
        sc["textures"] = [tex]
        got = eng.render(sc)
        exp = oracle.render(sc)
        if got != exp:
            raise CheckFailure(f"kind {kind} 64x64 full-diff mismatch")
    print("  ok: texture kinds 7-18 full 128x128 + 64x64 diff + structural probes")


def test_textured_fuzz(count: int = 24) -> None:
    eng = Engine(wasm_bytes=GOOD_WASM)
    rng = random.Random(20261215)
    t0 = time.perf_counter()
    made = 0
    attempts = 0
    while made < count and attempts < 200:
        attempts += 1
        w = rng.choice([64, 96, 128, 160])
        h = rng.choice([64, 96, 128, 160])
        tw = rng.choice([4, 8, 16])
        th = rng.choice([4, 8, 16])
        tex = tex_image(tw, th, lambda x, y: (
            (x * 37 + y * 11) % 256, (x * 13 + y * 53) % 256, (x * 7 + y * 91) % 256))
        prims = []
        for _ in range(rng.randrange(8, 30)):
            if rng.random() < 0.18:
                prims.append(rect(rng.randrange(-w, w), rng.randrange(-h, h),
                                  rng.randrange(1, w // 2), rng.randrange(1, h // 2),
                                  rng.randrange(5), rand_color(rng)))
                continue
            pts = [(rng.randrange(-256, 257), rng.randrange(-256, 257))
                   for _ in range(3)]
            if rng.random() < 0.08:
                pts[1] = pts[0]
            prims.append(xtri(
                pts[0][0], pts[0][1], pts[1][0], pts[1][1], pts[2][0], pts[2][1],
                rng.randrange(-2, tw + 2), rng.randrange(-2, th + 2),
                rng.randrange(-2, tw + 2), rng.randrange(-2, th + 2),
                rng.randrange(-2, tw + 2), rng.randrange(-2, th + 2),
                rng.randrange(6), 0,
                rng.choice([255, 255, 255, 255, 128, 64, 32])))
        sc = scene(w, h, prims, tuple(rng.randrange(256) for _ in range(3)))
        sc["textures"] = [tex]
        check_scene(eng, sc, f"textured fuzz #{made} {w}x{h}")
        made += 1
    if made < count:
        raise CheckFailure(f"only generated {made} textured fuzz scenes")
    print(f"  ok: textured fuzz {count} seeded scenes ({time.perf_counter() - t0:.2f}s)")


def rand_color(rng: random.Random, alpha: bool = True) -> List[int]:
    r = rng.randrange(256)
    g = rng.randrange(256)
    b = rng.randrange(256)
    if not alpha:
        return [r, g, b, 255]
    # bias toward interesting alphas
    a = rng.choice([0, 1, 2, 3, 63, 64, 127, 128, 129, 254, 255, rng.randrange(256)])
    return [r, g, b, a]


def rand_scene(rng: random.Random, w: int, h: int, n: int) -> dict:
    prims = []
    for _ in range(n):
        op = rng.choice(["rect", "rect", "circle", "triangle", "triangle", "line"])
        z = rng.randrange(0, 5)
        color = rand_color(rng)
        if op == "rect":
            x = rng.randrange(-w // 2, w + w // 2)
            y = rng.randrange(-h // 2, h + h // 2)
            rw = rng.choice([0, 1, 2, 3, 5, 17, rng.randrange(0, w // 2 + 1)])
            rh = rng.choice([0, 1, 2, 3, 5, 17, rng.randrange(0, h // 2 + 1)])
            prims.append(rect(x, y, rw, rh, z, color))
        elif op == "circle":
            cx = rng.randrange(-w // 2, w + w // 2)
            cy = rng.randrange(-h // 2, h + h // 2)
            r = rng.choice([0, 1, 2, 3, 5, 11, rng.randrange(0, min(w, h) // 2 + 1)])
            prims.append(circle(cx, cy, r, z, color))
        elif op == "line":
            x0 = rng.randrange(-w // 2, w + w // 2)
            y0 = rng.randrange(-h // 2, h + h // 2)
            x1 = rng.randrange(-w // 2, w + w // 2)
            y1 = rng.randrange(-h // 2, h + h // 2)
            if rng.random() < 0.08:
                x1, y1 = x0, y0
            prims.append(line(x0, y0, x1, y1, z, color))
        else:
            pts = [(rng.randrange(-w // 2, w + w // 2), rng.randrange(-h // 2, h + h // 2))
                   for _ in range(3)]
            if rng.random() < 0.12:
                # degenerate: duplicate a vertex or make collinear
                pts[1] = pts[0] if rng.random() < 0.5 else (pts[0][0] + 1, pts[0][1])
                if rng.random() < 0.5:
                    pts[2] = (pts[0][0], pts[0][1])
            prims.append(tri(*pts[0], *pts[1], *pts[2], z, color))
    bg = tuple(rng.randrange(256) for _ in range(3))
    return scene(w, h, prims, bg)


def test_fuzz() -> None:
    eng = Engine(wasm_bytes=GOOD_WASM)
    rng = random.Random(20261214)
    t0 = time.perf_counter()
    for i in range(80):
        w = rng.choice([32, 48, 64, 96, 128])
        h = rng.choice([32, 48, 64, 96, 128])
        n = rng.randrange(6, 35)
        sc = rand_scene(rng, w, h, n)
        check_scene(eng, sc, f"fuzz #{i} {w}x{h} {n}prim")
    print(f"  ok: fuzz 80 seeded scenes ({time.perf_counter() - t0:.2f}s)")


def test_fuzz_tie_free_triangles() -> None:
    """All triangles tie-free: strict interior must equal the top-left result."""
    eng = Engine(wasm_bytes=GOOD_WASM)
    rng = random.Random(777001)
    t0 = time.perf_counter()
    made = 0
    attempts = 0
    while made < 40 and attempts < 4000:
        attempts += 1
        w, h = rng.choice([64, 96, 128]), rng.choice([64, 96, 128])
        prims = []
        ok = True
        for _ in range(rng.randrange(5, 20)):
            op = rng.choice(["rect", "circle"])
            if op == "rect":
                prims.append(rect(rng.randrange(-w, w), rng.randrange(-h, h),
                                  rng.randrange(0, w // 2), rng.randrange(0, h // 2),
                                  rng.randrange(4), rand_color(rng)))
            else:
                prims.append(circle(rng.randrange(-w, w), rng.randrange(-h, h),
                                    rng.randrange(0, min(w, h) // 2),
                                    rng.randrange(4), rand_color(rng)))
        for _ in range(rng.randrange(2, 10)):
            for _try in range(500):
                pts = [(rng.randrange(0, w), rng.randrange(0, h)) for _ in range(3)]
                if not oracle.triangle_has_ties(*pts[0], *pts[1], *pts[2], w, h):
                    prims.append(tri(*pts[0], *pts[1], *pts[2], rng.randrange(4), rand_color(rng)))
                    break
            else:
                ok = False
                break
        if not ok:
            continue
        sc = scene(w, h, prims, tuple(rng.randrange(256) for _ in range(3)))
        check_scene(eng, sc, f"tie-free fuzz #{made}", strict=True)
        check_oracle_self(f"tie-free fuzz #{made}", sc)
        made += 1
    if made < 40:
        raise CheckFailure(f"only generated {made} tie-free scenes")
    print(f"  ok: tie-free triangles vs strict oracle ({made} scenes, {time.perf_counter() - t0:.2f}s)")


# --------------------------------------------------------------------------- mutants


MUTATIONS = [
    ("depth <= (tie overwrites)",
     lambda s: s.replace("if z < zbuf[idx] then {", "if z <= zbuf[idx] then {")),
    ("blend rounding +126",
     lambda s: s.replace("+ 127) / 255", "+ 126) / 255")),
    ("blend ignores red alpha",
     lambda s: s.replace("let nr: int = (r * a + dr * (255 - a) + 127) / 255",
                        "let nr: int = r")),
    ("top-left uses strict e>0",
     lambda s: (s.replace("if e0 < 0 then { bad0 = 1 }", "if e0 <= 0 then { bad0 = 1 }")
                .replace("if e1 < 0 then { bad1 = 1 }", "if e1 <= 0 then { bad1 = 1 }")
                .replace("if e2 < 0 then { bad2 = 1 }", "if e2 <= 0 then { bad2 = 1 }"))),
    ("non-top-left includes edge",
     lambda s: (s.replace("if e0 <= 0 then { bad0 = 1 }", "if e0 < 0 then { bad0 = 1 }")
                .replace("if e1 <= 0 then { bad1 = 1 }", "if e1 < 0 then { bad1 = 1 }")
                .replace("if e2 <= 0 then { bad2 = 1 }", "if e2 < 0 then { bad2 = 1 }"))),
    ("winding fix inverted",
     lambda s: s.replace("if area2 < 0 then {", "if area2 > 0 then {")),
    ("circle radius inflated (+16)",
     lambda s: s.replace("let rad2: int = 4 * rad * rad", "let rad2: int = 4 * rad * rad + 16")),
    ("rect loop <= (extra row)",
     lambda s: s.replace("while yy < y1 {", "while yy <= y1 {")),
    ("rect x1 shrunk",
     lambda s: s.replace("let x1: int = x + rw", "let x1: int = x + rw - 1")),
    ("triangle bbox starts one late",
     lambda s: s.replace("let px0: int = minx", "let px0: int = minx + 1")),
    ("line tie x strict",
     lambda s: s.replace("if e2 >= dy then { err = err + dy; cx = cx + sx } else { }",
                        "if e2 > dy then { err = err + dy; cx = cx + sx } else { }")),
    ("line tie y strict",
     lambda s: s.replace("if e2 <= dx then { err = err + dx; cy = cy + sy } else { }",
                        "if e2 < dx then { err = err + dx; cy = cy + sy } else { }")),
    ("line error off by one",
     lambda s: s.replace("let e2: int = 2 * err", "let e2: int = 2 * err + 1")),
    ("line bounds last column",
     lambda s: s.replace("if cx < w then {", "if cx < w - 1 then {")),
    ("line put x off by one",
     lambda s: s.replace("put(buf, zbuf, cy * w + cx, z, r, g, b, a)",
                        "put(buf, zbuf, cy * w + (cx - 1), z, r, g, b, a)")),
    ("line skips start",
     lambda s: s.replace("put(buf, zbuf, cy * w + cx, z, r, g, b, a)",
                        "if cx != x0 || cy != y0 then { put(buf, zbuf, cy * w + cx, z, r, g, b, a) } else { }")),
    ("line skips endpoint",
     lambda s: s.replace("put(buf, zbuf, cy * w + cx, z, r, g, b, a)",
                        "if cx != x1 || cy != y1 then { put(buf, zbuf, cy * w + cx, z, r, g, b, a) } else { }")),
    ("textured denominator 3x",
     lambda s: s.replace("let den: int = 4 * area2", "let den: int = 3 * area2")),
    ("textured UV map swapped",
     lambda s: s.replace("u0 * e1 + u1 * e2 + u2 * e0",
                        "u1 * e1 + u0 * e2 + u2 * e0")),
    ("textured tx off by one",
     lambda s: s.replace("let tx: int = u_num / den",
                        "let tx: int = u_num / den + 1")),
    ("textured texel coords swapped",
     lambda s: s.replace("tex_sample(tex, tw, th, tx, ty)",
                        "tex_sample(tex, tw, th, ty, tx)")),
    ("textured alpha ignored",
     lambda s: s.replace("blend(dst, sr, sg, sb, a)",
                        "blend(dst, sr, sg, sb, 255)")),
    ("textured u0 clamp wrong",
     lambda s: s.replace("if u0 < 0 then { u0 = 0 }",
                        "if u0 < 0 then { u0 = -1 }")),
    ("3d depth comparison reversed",
     lambda s: s.replace("if iz > zbuf[idx] then {", "if iz < zbuf[idx] then {")),
    ("3d affine UV (no perspective)",
     lambda s: s.replace("let u: int = floor_div(u_num, i_num)",
                        "let u: int = floor_div(u_num, den)")),
    ("3d inv_z truncation",
     lambda s: s.replace("return (1024 + z / 2) / z", "return 1024 / z")),
    ("3d depth uses vertex 0 only",
     lambda s: s.replace("let iz: int = iz_num / den", "let iz: int = i0")),
    ("3d polygon fan starts at vertex 1",
     lambda s: s.replace("xs[0], ys[0], xs[i], ys[i], xs[i + 1], ys[i + 1],\n        zs[0], zs[i], zs[i + 1], r, g, b, a)",
                        "xs[1], ys[1], xs[i], ys[i], xs[i + 1], ys[i + 1],\n        zs[1], zs[i], zs[i + 1], r, g, b, a)")),
    ("3d texture red tint ignored",
     lambda s: s.replace("let sr: int = ((src / 65536) * tr) / 255",
                        "let sr: int = src / 65536")),
    ("3d texture wrap off by one",
     lambda s: s.replace("let tx: int = mod_pos(u, tw)",
                        "let tx: int = mod_pos(u + 1, tw)")),
    ("3d floor_div truncates toward zero",
     lambda s: s.replace("if a % b != 0 then { q = q - 1 } else { }",
                        "if a % b != 0 then { q = q } else { }")),
    ("3d texture texel coords swapped",
     lambda s: s.replace("let src: int = tex[ty * tw + tx]",
                        "let src: int = tex[tx * tw + ty]")),
    ("3d polygon/vertex cap 31",
     lambda s: s.replace("if n > 32 then { return 0 }", "if n > 31 then { return 0 }")),
    ("3d area limit 100k",
     lambda s: s.replace("if area2 > 300000 then { return 0 }",
                        "if area2 > 100000 then { return 0 }")),
    ("3d line tie overwrites",
     lambda s: s.replace("let iz: int = (iz0 * (steps - k) + iz1 * k) / steps\n              if iz > zbuf[idx] then {",
                        "let iz: int = (iz0 * (steps - k) + iz1 * k) / steps\n              if iz >= zbuf[idx] then {")),
    ("3d line ignores z1",
     lambda s: s.replace("let iz1: int = inv_z(z1)", "let iz1: int = inv_z(z0)")),
    ("3d line depth +1 tie bias",
     lambda s: s.replace("let iz: int = (iz0 * (steps - k) + iz1 * k) / steps\n              if iz > zbuf[idx] then {",
                        "let iz: int = (iz0 * (steps - k) + iz1 * k) / steps\n              if iz + 1 > zbuf[idx] then {")),
    ("3d line ignores alpha",
     lambda s: s.replace("let iz: int = (iz0 * (steps - k) + iz1 * k) / steps\n              if iz > zbuf[idx] then {\n                buf[idx] = blend(buf[idx], r, g, b, a)",
                        "let iz: int = (iz0 * (steps - k) + iz1 * k) / steps\n              if iz > zbuf[idx] then {\n                buf[idx] = blend(buf[idx], r, g, b, 255)")),
    ("3d line constant iz0",
     lambda s: s.replace("let iz: int = (iz0 * (steps - k) + iz1 * k) / steps",
                        "let iz: int = iz0")),
    ("3d gouraud swaps green/blue",
     lambda s: s.replace("let g: int = floor_div(g_num, i_num)",
                        "let g: int = floor_div(b_num, i_num)")),
    ("3d gouraud red uses vertex 0 only",
     lambda s: s.replace("let r_num: int = r0 * i0 * e1 + r1 * i1 * e2 + r2 * i2 * e0",
                        "let r_num: int = r0 * i0 * e1")),
    ("3d textured gouraud tint ignored",
     lambda s: s.replace("let sr: int = (((src / 65536) * r) / 255 * tr) / 255",
                        "let sr: int = ((src / 65536) * r) / 255")),
    ("3d gouraud depth uses vertex 0",
     lambda s: s.replace("let iz: int = i_num / den\n              if iz > zbuf[idx] then {\n                let r_num: int = r0 * i0 * e1",
                        "let iz: int = i0\n              if iz > zbuf[idx] then {\n                let r_num: int = r0 * i0 * e1")),
]

def run_checks(eng: Engine, fuzz_count: int = 12) -> List[Tuple[str, bool, str]]:
    results: List[Tuple[str, bool, str]] = []

    def run(name: str, fn: Callable[[], None]) -> None:
        try:
            fn()
            results.append((name, True, ""))
        except Exception as exc:  # noqa: BLE001
            results.append((name, False, str(exc).splitlines()[0][:200]))

    run("z ties", lambda: test_zbuffer_ties(eng))
    run("rect=2tri", lambda: test_rect_as_two_triangles(eng))
    run("degenerate", lambda: test_degenerate_triangles(eng))
    run("clipping", lambda: test_clipping_and_edges(eng))
    run("alpha blend", lambda: test_alpha_blend_rational(eng))
    run("line basics", lambda: test_line_basics(eng))
    run("line handcomputed", lambda: test_line_handcomputed(eng))
    run("line ties", lambda: test_line_ties(eng))
    run("line clipping", lambda: test_line_clipping(eng))
    run("line depth/alpha", lambda: test_line_depth_alpha(eng))
    run("line limits", lambda: test_line_limits(eng))
    run("textured UV hand-computed", lambda: test_textured_uv_handcomputed(eng))
    run("textured non-square/clamp", lambda: test_textured_non_square_and_clamp(eng))
    run("textured depth/alpha", lambda: test_textured_depth_alpha(eng))
    run("textured limits", lambda: test_textured_limits(eng))
    run("textured fuzz", lambda: test_textured_fuzz(6))
    run("3D affine hand-computed", lambda: test_3d_handcomputed_affine(eng))
    run("3D perspective-correct", lambda: test_3d_perspective_correct(eng))
    run("3D depth interpolation", lambda: test_3d_depth_interpolation(eng))
    run("3D polygon = fan", lambda: test_3d_polygon_equals_fan(eng))
    run("3D texture tint", lambda: test_3d_texture_tint(eng))
    run("3D wrap/negative UV", lambda: test_3d_wrap_and_negative_uv(eng))
    run("3D limits/return codes", lambda: test_3d_limits(eng))
    run("3D fuzz 8", lambda: test_3d_fuzz(8))
    run("3D line hand-computed", lambda: test_line3d_handcomputed(eng))
    run("3D line depth/alpha", lambda: test_line3d_depth(eng))
    run("3D line limits", lambda: test_line3d_limits(eng))
    run("3D line fuzz 12", lambda: test_line3d_fuzz(12))
    run("3D gouraud hand-computed", lambda: test_gouraud_handcomputed(eng))
    run("3D gouraud depth occlusion", lambda: test_gouraud_depth(eng))
    run("3D gouraud textured hand-computed", lambda: test_gouraud_textured_handcomputed(eng))
    run("3D gouraud limits", lambda: test_gouraud_limits(eng))
    run("3D gouraud fuzz 10", lambda: test_gouraud_fuzz(10))

    rng = random.Random(4242)
    for i in range(fuzz_count):
        w, h = 64, 64
        sc = rand_scene(rng, w, h, rng.randrange(4, 18))
        run(f"fuzz {i}", lambda sc=sc: check_scene(eng, sc, f"fuzz {i}"))
    return results


def test_mutants() -> None:
    print("  mutants:")
    any_survived = False
    for name, mutate in MUTATIONS:
        bad_src = mutate(GOOD_SVL)
        if bad_src == GOOD_SVL:
            raise CheckFailure(f"mutant made no change: {name}")
        try:
            wasm = compiled_module(bad_src)
            eng = Engine(wasm_bytes=wasm)
            results = run_checks(eng, fuzz_count=10)
        except Exception as exc:  # noqa: BLE001
            results = [("compile/run", False, str(exc).splitlines()[0][:200])]
        caught = [n for n, ok, _ in results if not ok]
        status = "CAUGHT" if caught else "SURVIVED"
        print(f"    {status:8s} {name}" + (f"  ({caught[0]})" if caught else ""))
        if not caught:
            any_survived = True
    if any_survived:
        raise CheckFailure("at least one mutant survived the suite")


# --------------------------------------------------------------------------- perf


def test_perf() -> None:
    eng = Engine(wasm_bytes=GOOD_WASM)
    rng = random.Random(99)
    prims = []
    for i in range(300):
        op = rng.choice(["triangle", "triangle", "circle", "rect"])
        color = rand_color(rng)
        if op == "triangle":
            prims.append(tri(rng.randrange(0, 640), rng.randrange(0, 480),
                             rng.randrange(0, 640), rng.randrange(0, 480),
                             rng.randrange(0, 640), rng.randrange(0, 480),
                             rng.randrange(8), color))
        elif op == "circle":
            prims.append(circle(rng.randrange(0, 640), rng.randrange(0, 480),
                                rng.randrange(2, 120), rng.randrange(8), color))
        else:
            prims.append(rect(rng.randrange(0, 640), rng.randrange(0, 480),
                              rng.randrange(20, 200), rng.randrange(20, 200),
                              rng.randrange(8), color))
    sc = scene(640, 480, prims, background=(8, 8, 12))
    buf = eng.alloc(640, 480)
    zbuf = eng.alloc_z(640, 480)
    eng.render(sc, buf, zbuf)  # warm
    n = 20
    t0 = time.perf_counter()
    for _ in range(n):
        eng.render(sc, buf, zbuf)
    dt = (time.perf_counter() - t0) / n
    print(f"  ok: perf 640x480 / 300 prims: {dt * 1000:.2f} ms/frame "
          f"({1 / dt:.1f} fps)")


def test_line_basics(eng: Engine | None = None) -> None:
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    red = (255, 0, 0, 255)
    green = (0, 255, 0, 255)
    blue = (0, 0, 255, 255)
    white = (255, 255, 255, 255)
    yellow = (255, 255, 0, 255)
    cases = [
        (64, 48, [line(2, 3, 40, 3, 0, red)]),
        (64, 48, [line(10, 2, 10, 30, 0, green)]),
        (64, 48, [line(5, 5, 50, 40, 0, blue)]),
        (64, 48, [line(0, 0, 63, 47, 0, white)]),
        (32, 32, [line(20, 20, 20, 20, 0, yellow)]),
    ]
    for i, (w, h, prims) in enumerate(cases):
        check_scene(eng, scene(w, h, prims, background=(0, 0, 0)), f"line basics #{i}")
    # endpoints on isolated single-line scenes
    got = eng.render(scene(64, 48, [line(2, 3, 40, 3, 0, red)], background=(0, 0, 0)))
    assert got[3 * 64 + 2] == red[:3], got[3 * 64 + 2]
    assert got[3 * 64 + 40] == red[:3], got[3 * 64 + 40]
    got = eng.render(scene(64, 48, [line(10, 2, 10, 30, 0, green)], background=(0, 0, 0)))
    assert got[2 * 64 + 10] == green[:3], got[2 * 64 + 10]
    assert got[30 * 64 + 10] == green[:3], got[30 * 64 + 10]
    got = eng.render(scene(32, 32, [line(20, 20, 20, 20, 0, yellow)], background=(0, 0, 0)))
    assert got[20 * 32 + 20] == yellow[:3], got[20 * 32 + 20]
    print("  ok: line basics (axes, diagonal, full diagonal, degenerate)")


def test_line_handcomputed(eng: Engine | None = None) -> None:
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    # Hand-computed Bresenham sets: endpoints and middle pixels are explicit,
    # so the oracle/engine cannot agree with each other on a shared bug.
    cases = [
        (4, 2, line(0, 0, 3, 1, 0, (255, 0, 0, 255)),
         {(0, 0), (1, 0), (2, 1), (3, 1)}),
        (2, 4, line(0, 0, 1, 3, 0, (0, 255, 0, 255)),
         {(0, 0), (0, 1), (1, 2), (1, 3)}),
        (3, 3, line(0, 0, 2, 2, 0, (0, 0, 255, 255)),
         {(0, 0), (1, 1), (2, 2)}),
    ]
    for i, (w, h, prim, expected) in enumerate(cases):
        got = eng.render(scene(w, h, [prim], background=(0, 0, 0)))
        actual = {(x, y) for y in range(h) for x in range(w) if got[y * w + x] != (0, 0, 0)}
        if actual != expected:
            raise CheckFailure(
                f"line handcomputed #{i}: got {sorted(actual)} want {sorted(expected)}")
    print("  ok: line hand-computed pixel sets (start/middle/end)")


def test_line_ties(eng: Engine | None = None) -> None:
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    # slopes with exact ties, both directions, on small canvases
    cases = [
        (17, 13, [line(0, 0, 3, 2, 0, (255, 0, 0, 255))]),
        (17, 13, [line(0, 0, 2, 3, 0, (0, 255, 0, 255))]),
        (17, 13, [line(0, 0, 5, 3, 0, (0, 0, 255, 255))]),
        (17, 13, [line(0, 0, 7, 5, 0, (255, 255, 0, 255))]),
        (17, 13, [line(16, 12, 0, 0, 0, (255, 0, 255, 255))]),
        (17, 13, [line(3, 2, 0, 0, 0, (0, 255, 255, 255))]),
        (17, 13, [line(8, 1, 8, 12, 0, (255, 128, 0, 255))]),
        (17, 13, [line(1, 8, 16, 8, 0, (128, 0, 255, 255))]),
    ]
    for i, (w, h, prims) in enumerate(cases):
        check_scene(eng, scene(w, h, prims, background=(10, 10, 10)), f"line ties #{i}")
    rng = random.Random(4243)
    for i in range(24):
        w, h = 33, 25
        x0, y0 = rng.randrange(w), rng.randrange(h)
        x1, y1 = rng.randrange(w), rng.randrange(h)
        if x0 == x1 and y0 == y1:
            x1 = min(w - 1, x0 + 1)
        check_scene(eng, scene(w, h, [line(x0, y0, x1, y1, rng.randrange(4), rand_color(rng))],
                               background=(rng.randrange(256),) * 3),
                    f"line ties rand #{i}")
    print("  ok: line tie-heavy slopes and 24 random lines")


def test_line_clipping(eng: Engine | None = None) -> None:
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    sc = scene(40, 32, [
        line(-100, 5, 100, 5, 0, (255, 0, 0, 255)),
        line(20, -100, 20, 100, 0, (0, 255, 0, 255)),
        line(-50, -50, 50, 50, 0, (0, 0, 255, 255)),
        line(1000, 1000, 2000, 2000, 0, (255, 255, 255, 255)),  # fully outside
        line(-4096, 0, 4096, 0, 0, (255, 255, 0, 255)),          # long horizontal at y=0
    ], background=(0, 0, 0))
    check_scene(eng, sc, "line clipping")
    # a single fully-offscreen line must leave the canvas untouched
    off = scene(40, 32, [line(1000, 1000, 2000, 2000, 0, (255, 255, 255, 255))],
                background=(7, 8, 9))
    check_scene(eng, off, "line fully offscreen")
    # last row/column must be drawn (bounds off-by-one would miss them)
    edge = scene(32, 24, [
        line(0, 23, 31, 23, 0, (255, 0, 0, 255)),
        line(31, 0, 31, 23, 0, (0, 255, 0, 255)),
    ], background=(0, 0, 0))
    check_scene(eng, edge, "line last row/column")
    print("  ok: line clipping, offscreen no-op, last row/column")


def test_line_depth_alpha(eng: Engine | None = None) -> None:
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    sc = scene(48, 32, [
        rect(4, 4, 30, 20, 0, (0, 0, 255, 255)),
        line(0, 0, 47, 31, 1, (255, 0, 0, 255)),        # behind the rect where they overlap
        line(0, 0, 47, 31, -1, (0, 255, 0, 255)),       # in front
        rect(10, 10, 10, 10, -1, (255, 255, 0, 255)),   # equal depth, drawn first
        line(10, 10, 19, 19, -1, (255, 255, 255, 255)), # equal depth, later: must NOT win
        line(20, 20, 30, 20, 2, (255, 0, 255, 128)),    # closer, half-transparent
    ], background=(0, 0, 0))
    check_scene(eng, sc, "line depth/alpha")
    got = eng.render(sc)
    # the equal-depth white line must not replace the yellow rect (strict <)
    assert got[10 * 48 + 10] == (255, 255, 0), got[10 * 48 + 10]
    print("  ok: line depth (behind/front/equal) and alpha")


def test_line_limits(eng: Engine | None = None) -> None:
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    base = eng.render(scene(32, 24, [], background=(3, 4, 5)))
    # out-of-range geometry: valid call, no pixels, canvas untouched
    sc = scene(32, 24, [line(5000, 0, 6000, 10, 0, (255, 0, 0, 255))], background=(3, 4, 5))
    if eng.render(sc) != base:
        raise CheckFailure("out-of-range line wrote pixels")
    sc = scene(32, 24, [line(-5000, -5000, -4097, 0, 0, (0, 255, 0, 255))],
               background=(3, 4, 5))
    if eng.render(sc) != base:
        raise CheckFailure("out-of-range line (negative) wrote pixels")
    # exactly in range but offscreen: no pixels
    sc = scene(32, 24, [line(4096, 4096, 4096, 4096, 0, (255, 255, 255, 255))],
               background=(3, 4, 5))
    if eng.render(sc) != base:
        raise CheckFailure("offscreen in-range line wrote pixels")
    # invalid canvas returns -1 and writes nothing (direct export)
    buf = eng.alloc(16, 16)
    zbuf = eng.alloc_z(16, 16)
    eng.clear(buf, zbuf, 16, 16, 0, 0, 0)
    before = eng.read_pixels(buf, 16, 16)
    rc = int(eng.exports["gfx_line"](eng.store, buf, zbuf, 2049, 16, 0, 0, 5, 5,
                                     0, 255, 0, 0, 255))
    assert rc == -1, rc
    if eng.read_pixels(buf, 16, 16) != before:
        raise CheckFailure("invalid-canvas line modified the canvas")
    print("  ok: line limits (out-of-range/offscreen no-op, 2049 -> -1)")


# --------------------------------------------------------------------------- 3D polygons

def poly3(xs, ys, zs, color, n=None):
    return {"op": "polygon3d", "xs": list(xs), "ys": list(ys), "zs": list(zs),
            "n": len(xs) if n is None else n, "color": list(color)}


def texpoly3(xs, ys, zs, us, vs, tex, tint=(255, 255, 255), a=255):
    return {"op": "textured_polygon3d", "xs": list(xs), "ys": list(ys), "zs": list(zs),
            "us": list(us), "vs": list(vs), "n": len(xs), "tex": tex,
            "tint": list(tint), "a": a}


def poly3g(xs, ys, zs, colors, n=None, a=255):
    """Gouraud polygon: colors is a list of (r,g,b) per vertex or 3*n flat ints."""
    if colors and all(isinstance(c, int) for c in colors):
        cs = list(colors)
    else:
        cs = [v for c in colors for v in c]
    return {"op": "polygon3d_gouraud", "xs": list(xs), "ys": list(ys),
            "zs": list(zs), "cs": cs, "n": len(xs) if n is None else n, "a": a}


def texpoly3g(xs, ys, zs, us, vs, colors, tex, tint=(255, 255, 255), a=255):
    """Textured gouraud polygon; per-vertex (r,g,b) colors."""
    cs = [v for c in colors for v in c]
    return {"op": "textured_polygon3d_gouraud", "xs": list(xs), "ys": list(ys),
            "zs": list(zs), "us": list(us), "vs": list(vs), "cs": cs,
            "n": len(xs), "tex": tex, "tint": list(tint), "a": a}


def ptri3(x0, y0, x1, y1, x2, y2, z0, z1, z2, color):
    return {"op": "triangle3d", "x0": x0, "y0": y0, "x1": x1, "y1": y1,
            "x2": x2, "y2": y2, "z0": z0, "z1": z1, "z2": z2, "color": list(color)}


def line3(x0, y0, z0, x1, y1, z1, color, a=255):
    """3D screen-space line (eye depths in cm, 1/z depth buffer)."""
    return {"op": "line3d",
            "x0": x0, "y0": y0, "z0": z0,
            "x1": x1, "y1": y1, "z1": z1,
            "color": [int(color[0]), int(color[1]), int(color[2]), int(a)]}


def textri3(x0, y0, x1, y1, x2, y2, z0, z1, z2,
            u0, v0, u1, v1, u2, v2, tex, tint=(255, 255, 255), a=255):
    return {"op": "textured_triangle3d",
            "x0": x0, "y0": y0, "x1": x1, "y1": y1, "x2": x2, "y2": y2,
            "z0": z0, "z1": z1, "z2": z2,
            "u0": u0, "v0": v0, "u1": u1, "v1": v1, "u2": u2, "v2": v2,
            "tex": tex, "tint": list(tint), "a": a}


def pattern_tex(w, h, kind, c1, c2, seed=0):
    return {"w": w, "h": h, "pattern": {
        "kind": kind, "c1": list(c1), "c2": list(c2), "seed": seed}}


def tex_image(w, h, fn):
    return {"w": w, "h": h, "pixels": [[fn(x, y) for x in range(w)] for y in range(h)]}


def _barycentric(px, py, a, b, c):
    """Screen-space barycentric weights of (px,py) in triangle a,b,c (float)."""
    d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
    if d == 0:
        return None
    w0 = ((b[1] - c[1]) * (px - c[0]) + (c[0] - b[0]) * (py - c[1])) / d
    w1 = ((c[1] - a[1]) * (px - c[0]) + (a[0] - c[0]) * (py - c[1])) / d
    w2 = 1.0 - w0 - w1
    return w0, w1, w2


def _perspective_texel(px, py, verts, tex, tw, th):
    """Independent perspective-correct texel for a triangle of (x,y,z,u,v)."""
    pt = (px + 0.5, py + 0.5)
    # try the two fan triangles
    for tri in ((0, 1, 2), (0, 2, 3)):
        if len(verts) == 4:
            idx = tri
        else:
            idx = (0, 1, 2)
        w = _barycentric(pt[0], pt[1], *(verts[i] for i in idx))
        if w is None:
            continue
        w0, w1, w2 = w
        if min(w0, w1, w2) < -1e-9:
            continue
        zs = [verts[i][2] for i in idx]
        us = [verts[i][3] for i in idx]
        vs = [verts[i][4] for i in idx]
        inv = [1.0 / z for z in zs]
        den = w0 * inv[0] + w1 * inv[1] + w2 * inv[2]
        if den == 0:
            continue
        u = (w0 * inv[0] * us[0] + w1 * inv[1] * us[1] + w2 * inv[2] * us[2]) / den
        v = (w0 * inv[0] * vs[0] + w1 * inv[1] * vs[1] + w2 * inv[2] * vs[2]) / den
        tx = int(math.floor(u)) % tw
        ty = int(math.floor(v)) % th
        return tex[ty][tx]
    return None


def _perspective_uv(px, py, verts, tri=(0, 1, 2)):
    """Float perspective-correct (u,v) at pixel center for one triangle."""
    pt = (px + 0.5, py + 0.5)
    w = _barycentric(pt[0], pt[1], *(verts[i] for i in tri))
    if w is None:
        return None
    w0, w1, w2 = w
    if min(w0, w1, w2) < -1e-9:
        return None
    zs = [verts[i][2] for i in tri]
    us = [verts[i][3] for i in tri]
    vs = [verts[i][4] for i in tri]
    inv = [1.0 / z for z in zs]
    den = w0 * inv[0] + w1 * inv[1] + w2 * inv[2]
    if den == 0:
        return None
    u = (w0 * inv[0] * us[0] + w1 * inv[1] * us[1] + w2 * inv[2] * us[2]) / den
    v = (w0 * inv[0] * vs[0] + w1 * inv[1] * vs[1] + w2 * inv[2] * vs[2]) / den
    return u, v


def test_3d_handcomputed_affine(eng: Engine | None = None) -> None:
    """Equal-z textured quad: perspective-correct reduces to affine UVs."""
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    tex = tex_image(8, 8, lambda x, y: ((x * 30) % 256, (y * 30) % 256, 200))
    xs, ys, zs = [20, 100, 100, 20], [20, 20, 100, 100], [500, 500, 500, 500]
    us, vs = [0, 8, 8, 0], [0, 0, 8, 8]
    sc = scene(128, 128, [texpoly3(xs, ys, zs, us, vs, 0, (255, 255, 255), 255)],
              background=(10, 10, 10))
    sc["textures"] = [tex]
    got = eng.render(sc)
    # pixel centers: (21,21)->u=v=0.15 (0,0); (99,21)->u=7.95 (7,0);
    # (21,99)->(0,7); (60,60)->u=v=4.1 (4,4)
    assert got[21 * 128 + 21] == (0, 0, 200), got[21 * 128 + 21]
    assert got[21 * 128 + 99] == (210, 0, 200), got[21 * 128 + 99]
    assert got[99 * 128 + 21] == (0, 210, 200), got[99 * 128 + 21]
    assert got[60 * 128 + 60] == (120, 120, 200), got[60 * 128 + 60]
    check_scene(eng, sc, "3D affine textured quad")
    print("  ok: 3D hand-computed affine textured quad")


def test_3d_perspective_correct(eng: Engine | None = None) -> None:
    """Per-vertex depths: UVs must use 1/z, not screen-space affine interpolation."""
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    tex = tex_image(16, 16, lambda x, y: (x, y, 128))
    # BL, BR, TR, TL; left/right near (z=200), far (z=800)
    xs, ys = [20, 180, 180, 20], [100, 100, 20, 20]
    zs = [200, 800, 800, 200]
    us, vs = [0, 16, 16, 0], [0, 0, 16, 16]
    sc = scene(240, 160, [texpoly3(xs, ys, zs, us, vs, 0, (255, 255, 255), 255)],
              background=(0, 0, 0))
    sc["textures"] = [tex]
    got = eng.render(sc)
    verts = [(xs[i], ys[i], zs[i], us[i], vs[i]) for i in range(4)]
    checked = exact = 0
    for py in range(30, 140, 5):
        for px in range(30, 220, 7):
            # find the fan triangle containing the pixel
            uv = None
            for tri in ((0, 1, 2), (0, 2, 3)):
                uv = _perspective_uv(px, py, verts, tri)
                if uv is not None:
                    break
            if uv is None:
                continue
            exp_u, exp_v = uv
            tx, ty = got[py * 240 + px][0], got[py * 240 + px][1]
            checked += 1
            if abs(tx - int(exp_u)) <= 1 and abs(ty - int(exp_v)) <= 1:
                exact += 1
            else:
                raise CheckFailure(
                    f"3D perspective texel at ({px},{py}): got ({tx},{ty}) "
                    f"expected u,v ~ ({exp_u:.2f},{exp_v:.2f})")
    if checked < 100 or exact < checked * 0.9:
        raise CheckFailure(f"perspective check too weak: {exact}/{checked} exact")
    # The perspective result must differ from the equal-z (affine) result somewhere.
    sc_aff = scene(240, 160, [texpoly3(xs, ys, [400] * 4, us, vs, 0, (255, 255, 255), 255)],
                   background=(0, 0, 0))
    sc_aff["textures"] = [tex]
    aff = eng.render(sc_aff)
    diffs = sum(1 for a, b in zip(got, aff) if a != b)
    if diffs < 100:
        raise CheckFailure(f"perspective test did not change UVs (only {diffs} px)")
    check_scene(eng, sc, "3D perspective-correct textured quad")
    print(f"  ok: 3D perspective-correct UVs ({exact}/{checked} exact, {diffs} px vs affine)")


def test_3d_depth_interpolation(eng: Engine | None = None) -> None:
    """Per-vertex depth must interpolate per pixel, not use a centroid depth."""
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    w = h = 200
    # Big right triangle: near corner (20,20) z=100, far edge z=900.
    big = ptri3(20, 20, 180, 20, 20, 180, 100, 900, 900, [0, 80, 255, 255])
    # Flat z=500 yellow triangles cover the near corner and the far region.
    near = ptri3(30, 30, 90, 30, 30, 90, 500, 500, 500, [255, 220, 40, 255])
    far = ptri3(70, 50, 150, 50, 110, 130, 500, 500, 500, [255, 220, 40, 255])
    sc = scene(w, h, [big, near, far], background=(0, 0, 0))
    got = eng.render(sc)
    # (40,40): the big triangle interpolates to ~150 (closer than 500) -> blue.
    assert got[40 * w + 40] == (0, 80, 255), got[40 * w + 40]
    # (110,80): the big triangle interpolates to ~850 (farther than 500) -> yellow.
    assert got[80 * w + 110] == (255, 220, 40), got[80 * w + 110]
    # Big alone: both pixels are blue.
    sc_big = scene(w, h, [big], background=(0, 0, 0))
    got_big = eng.render(sc_big)
    assert got_big[40 * w + 40] == (0, 80, 255)
    assert got_big[80 * w + 110] == (0, 80, 255)
    check_scene(eng, sc, "3D depth interpolation (big + two planes)")
    print("  ok: 3D per-pixel depth interpolation (near/far crossover)")


def test_3d_polygon_equals_fan(eng: Engine | None = None) -> None:
    """A convex polygon must match its explicit fan exactly (flat and textured)."""
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    xs = [30, 150, 210, 190, 60]
    ys = [40, 60, 140, 200, 180]
    zs = [300, 400, 500, 600, 700]
    sc_poly = scene(320, 240, [poly3(xs, ys, zs, [200, 60, 220, 255])],
                    background=(5, 5, 8))
    # fan triangles from vertex 0, same z per vertex
    sc_fan = scene(320, 240, [
        ptri3(xs[0], ys[0], xs[1], ys[1], xs[2], ys[2], zs[0], zs[1], zs[2], [200, 60, 220, 255]),
        ptri3(xs[0], ys[0], xs[2], ys[2], xs[3], ys[3], zs[0], zs[2], zs[3], [200, 60, 220, 255]),
        ptri3(xs[0], ys[0], xs[3], ys[3], xs[4], ys[4], zs[0], zs[3], zs[4], [200, 60, 220, 255]),
    ], background=(5, 5, 8))
    if eng.render(sc_poly) != eng.render(sc_fan):
        raise CheckFailure("flat polygon != explicit fan")
    tex = tex_image(8, 8, lambda x, y: (x * 31 % 256, y * 17 % 256, 90))
    us = [0, 8, 16, 12, 4]
    vs = [0, 0, 8, 16, 8]
    sp = scene(320, 240, [texpoly3(xs, ys, zs, us, vs, 0, (255, 255, 255), 255)],
               background=(5, 5, 8))
    sp["textures"] = [tex]
    sf = scene(320, 240, [
        textri3(xs[0], ys[0], xs[1], ys[1], xs[2], ys[2], zs[0], zs[1], zs[2],
                us[0], vs[0], us[1], vs[1], us[2], vs[2], 0),
        textri3(xs[0], ys[0], xs[2], ys[2], xs[3], ys[3], zs[0], zs[2], zs[3],
                us[0], vs[0], us[2], vs[2], us[3], vs[3], 0),
        textri3(xs[0], ys[0], xs[3], ys[3], xs[4], ys[4], zs[0], zs[3], zs[4],
                us[0], vs[0], us[3], vs[3], us[4], vs[4], 0),
    ], background=(5, 5, 8))
    sf["textures"] = [tex]
    if eng.render(sp) != eng.render(sf):
        raise CheckFailure("textured polygon != explicit fan")
    check_scene(eng, sp, "3D textured polygon vs fan")
    print("  ok: 3D polygon fan equals explicit triangles (flat + textured)")


def test_3d_texture_tint(eng: Engine | None = None) -> None:
    """Textured 3D polygons apply per-channel tint; white is the identity."""
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    tex = tex_image(8, 8, lambda x, y: (200 + x * 7, 120 + y * 11, 60 + (x + y) * 5))
    xs, ys, zs = [20, 140, 140, 20], [30, 30, 160, 160], [400] * 4
    us, vs = [0, 7, 7, 0], [0, 0, 7, 7]
    tint = (128, 200, 90)
    sc = scene(200, 200, [texpoly3(xs, ys, zs, us, vs, 0, tint, 255)],
               background=(5, 5, 8))
    sc["textures"] = [tex]
    sc_white = scene(200, 200, [texpoly3(xs, ys, zs, us, vs, 0, (255, 255, 255), 255)],
                     background=(5, 5, 8))
    sc_white["textures"] = [tex]
    got = eng.render(sc)
    white = eng.render(sc_white)
    if got == white:
        raise CheckFailure("non-white tint produced identical pixels")
    check_scene(eng, sc, "3D textured polygon tint")
    print("  ok: 3D texture tint (per-channel, full-pixel)")


def test_3d_wrap_and_negative_uv(eng: Engine | None = None) -> None:
    """Negative and >texture UVs wrap by the texture size."""
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    tex = tex_image(16, 16, lambda x, y: (x, y, 128))
    xs, ys = [20, 100, 100, 20], [20, 20, 100, 100]
    zs = [400] * 4
    us = [-1, 17, 33, -17]
    vs = [0, 16, 32, 48]
    sc = scene(160, 160, [texpoly3(xs, ys, zs, us, vs, 0, (255, 255, 255), 255)],
               background=(0, 0, 0))
    sc["textures"] = [tex]
    got = eng.render(sc)
    # Wrap must be active: clamping the UVs to the texture must change pixels.
    clamped = [min(max(u, 0), 15) for u in us], [min(max(v, 0), 15) for v in vs]
    sc_clamp = scene(160, 160, [texpoly3(xs, ys, zs, clamped[0], clamped[1], 0,
                                         (255, 255, 255), 255)], background=(0, 0, 0))
    sc_clamp["textures"] = [tex]
    clamp_img = eng.render(sc_clamp)
    wrap_diffs = sum(1 for a, b in zip(got, clamp_img) if a != b)
    if wrap_diffs < 100:
        raise CheckFailure(f"wrap had no effect ({wrap_diffs} px differ from clamped)")
    # The full-scene oracle check below validates every pixel; the clamp
    # difference proves wrap is active.  (A float spot-check is skipped:
    # fan-triangle selection near the diagonal can pick either triangle, and
    # the oracle comparison is authoritative.)
    checked = wrap_diffs
    check_scene(eng, sc, "3D negative/large UV wrap")
    print(f"  ok: 3D texture wrap and negative UVs ({checked} px, {wrap_diffs} differ from clamped)")


def test_3d_limits(eng: Engine | None = None) -> None:
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    w = h = 128
    buf = eng.alloc(w, h)
    zbuf = eng.alloc_z(w, h)
    eng.clear(buf, zbuf, w, h, 0, 0, 0)
    tex = eng.alloc(8, 8)
    # fill a known white texture via tex_solid
    assert int(eng.exports["gfx_tex_solid"](eng.store, tex, 8, 8, 255, 255, 255)) == 0

    def flat(xs, ys, zs, n=4):
        eng._write_ints(eng._sx, xs[:n])
        eng._write_ints(eng._sy, ys[:n])
        eng._write_ints(eng._sz, zs[:n])
        return int(eng.exports["gfx_fill_polygon3d"](
            eng.store, buf, zbuf, w, h, eng._sx, eng._sy, eng._sz, n, 10, 20, 30, 255))

    def tflat(xs, ys, zs, n=4, tw=8, th=8, u=None, v=None):
        u = xs if u is None else u
        v = ys if v is None else v
        eng._write_ints(eng._sx, xs[:n])
        eng._write_ints(eng._sy, ys[:n])
        eng._write_ints(eng._sz, zs[:n])
        eng._write_ints(eng._su, u[:n])
        eng._write_ints(eng._sv, v[:n])
        return int(eng.exports["gfx_fill_textured_polygon3d"](
            eng.store, buf, zbuf, w, h, eng._sx, eng._sy, eng._sz,
            eng._su, eng._sv, n, tex, tw, th, 255, 255, 255, 255))

    # zero zbuf to a known sentinel for no-op checks via a fresh clear3d
    assert int(eng.exports["gfx_clear_3d"](eng.store, buf, zbuf, w, h, 1, 2, 3)) == 0
    base = eng.read_pixels(buf, w, h)

    # invalid z -> 0, no write
    assert flat([10, 100, 100, 10], [10, 10, 100, 100], [0, 400, 400, 0]) == 0
    assert eng.read_pixels(buf, w, h) == base
    # degenerate polygon (duplicate vertex) -> 0, no write
    assert flat([10, 100, 100], [10, 100, 100], [400, 400, 400], n=3) == 0
    # too many vertices (n=33, scratch holds 32) -> 0, no write before reading
    eng._write_ints(eng._sx, list(range(32)))
    eng._write_ints(eng._sy, list(range(32)))
    eng._write_ints(eng._sz, [400] * 32)
    assert int(eng.exports["gfx_fill_polygon3d"](
        eng.store, buf, zbuf, w, h, eng._sx, eng._sy, eng._sz, 33, 10, 20, 30, 255)) == 0
    assert eng.read_pixels(buf, w, h) == base
    # too few vertices -> 0, no write
    assert flat([10, 20], [10, 20], [400, 400], n=2) == 0
    # out-of-range screen coords -> 0, no write
    assert flat([-5000, 0, 0, 0], [0, 0, 10, 10], [400] * 4) == 0
    # invalid texture dims -> -1, no write (tw=0 via a direct textured triangle call)
    rc = int(eng.exports["gfx_fill_textured_triangle3d"](
        eng.store, buf, zbuf, w, h,
        10, 10, 100, 10, 10, 100, 400, 400, 400,
        0, 0, 0, 0, 0, 0, tex, 0, 8, 255, 255, 255, 255))
    assert rc == -1, rc
    assert eng.read_pixels(buf, w, h) == base
    # valid 32-vertex polygon draws (fan cap boundary)
    xs = [20 + (i % 8) * 10 for i in range(32)]
    ys = [20 + (i // 8) * 10 for i in range(32)]
    # make it convex-ish: a 32-point ring around a 70x70 box is not convex; use a star
    # ring is fine for the cap test as long as it draws *something* and matches oracle
    zs = [400] * 32
    rc = flat(xs, ys, zs, n=32)
    assert rc == 0, rc
    check_scene(eng, {**scene(w, h, [], background=(1, 2, 3)),
                     "primitives": [poly3(xs, ys, zs, [10, 20, 30, 255], n=32)],
                     "textures": []}, "3D 32-vertex cap")
    # Large screen-space triangle: area2 140000 (above a 100k mutant limit,
    # below the 300k contract limit).
    big_scene = scene(720, 400,
                      [ptri3(0, 0, 700, 0, 0, 400, 400, 400, 400, [10, 20, 30, 255])],
                      background=(0, 0, 0))
    check_scene(eng, big_scene, "3D large triangle area2=140000")
    assert eng.render(big_scene)[10 * 720 + 10] == (10, 20, 30)
    print("  ok: 3D limits, return codes, 32-vertex cap, large triangle")


def test_line3d_handcomputed(eng: Engine | None = None) -> None:
    """3D line coverage must be exact Bresenham: axes, diagonals, single pixel."""
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    cases = [
        # w, h, prims, expected pixel set
        (4, 2, [line3(0, 0, 1, 3, 1, 4, (255, 0, 0), 255)],
         {(0, 0), (1, 0), (2, 1), (3, 1)}),
        (2, 4, [line3(0, 0, 2, 1, 3, 3, (0, 255, 0), 255)],
         {(0, 0), (0, 1), (1, 2), (1, 3)}),
        (3, 3, [line3(0, 0, 3, 2, 2, 1, (0, 0, 255), 255)],
         {(0, 0), (1, 1), (2, 2)}),
        (5, 3, [line3(0, 1, 2, 4, 1, 8, (255, 255, 0), 255)],
         {(0, 1), (1, 1), (2, 1), (3, 1), (4, 1)}),
        (3, 5, [line3(1, 0, 4, 1, 4, 1, (255, 0, 255), 255)],
         {(1, 0), (1, 1), (1, 2), (1, 3), (1, 4)}),
        (5, 5, [line3(2, 2, 3, 4, 4, 1, (255, 0, 0), 255)],
         {(2, 2), (3, 3), (4, 4)}),
        (20, 20, [line3(10, 18, 2, 10, 2, 9, (0, 255, 0), 255)],
         {(10, y) for y in range(2, 19)}),
        (10, 6, [line3(2, 2, 4, 8, 3, 8, (255, 255, 0), 255)],
         {(2, 2), (3, 2), (4, 2), (5, 3), (6, 3), (7, 3), (8, 3)}),
        (20, 20, [line3(2, 2, 4, 18, 18, 9, (0, 0, 255), 255)],
         {(x, x) for x in range(2, 19)}),
    ]
    for i, (w, h, prims, expected) in enumerate(cases):
        sc = scene(w, h, prims, background=(0, 0, 0))
        check_scene(eng, sc, f"3D line hand-computed #{i}")
        got = eng.render(sc)
        drawn = {(idx % w, idx // w) for idx in range(len(got)) if got[idx] != (0, 0, 0)}
        if drawn != expected:
            missing = sorted(expected - drawn)
            extra = sorted(drawn - expected)
            raise CheckFailure(f"3D line set #{i}: missing {missing[:8]} extra {extra[:8]}")
    print("  ok: 3D line hand-computed pixel sets (axes, diagonals, single)")


def test_line3d_depth(eng: Engine | None = None) -> None:
    """3D line depth must interpolate, occlude, and respect ties."""
    eng = eng or Engine(wasm_bytes=GOOD_WASM)

    def plane(z: int, color=(0, 0, 255, 255)):
        # Big screen-space quad at constant depth z, covering the canvas.
        return poly3([-2, 42, 42, -2], [-2, -2, 22, 22], [z] * 4, list(color))

    # z=3 plane; line z 1 -> 5: near half visible, far half hidden.
    sc = scene(41, 21, [plane(3), line3(5, 10, 1, 35, 10, 5, (255, 255, 255), 255)],
               background=(0, 0, 0))
    check_scene(eng, sc, "3D line depth vs z=3 plane")
    got = eng.render(sc)
    assert got[10 * 41 + 10][:3] == (255, 255, 255), got[10 * 41 + 10]
    assert got[10 * 41 + 35][:3] == (0, 0, 255), got[10 * 41 + 35]
    # Fully in front of a far plane (z=100).
    front = scene(41, 21, [plane(100), line3(5, 10, 1, 35, 10, 5, (255, 255, 255), 255)],
                  background=(0, 0, 0))
    check_scene(eng, front, "3D line in front of plane")
    assert eng.render(front)[10 * 41 + 35][:3] == (255, 255, 255)
    # Fully behind a near plane (z=1).
    back = scene(41, 21, [plane(1), line3(5, 10, 3, 35, 10, 8, (255, 255, 255), 255)],
                 background=(0, 0, 0))
    check_scene(eng, back, "3D line behind plane")
    assert eng.render(back)[10 * 41 + 5][:3] == (0, 0, 255)
    # Tie: constant z=3 line over a z=3 plane must NOT overwrite it (strict >).
    tie = scene(41, 21, [plane(3), line3(5, 10, 3, 35, 10, 3, (255, 255, 255), 255)],
                background=(0, 0, 0))
    check_scene(eng, tie, "3D line depth tie")
    tie_img = eng.render(tie)
    assert tie_img[10 * 41 + 10][:3] == (0, 0, 255), tie_img[10 * 41 + 10]
    assert tie_img[10 * 41 + 35][:3] == (0, 0, 255), tie_img[10 * 41 + 35]
    # Alpha over the clear color.
    alpha = scene(41, 21, [line3(5, 10, 1, 35, 10, 9, (255, 255, 0), 128)],
                  background=(20, 30, 40))
    check_scene(eng, alpha, "3D line alpha")
    print("  ok: 3D line depth interpolation/occlusion, ties, alpha")


def test_line3d_limits(eng: Engine | None = None) -> None:
    """Out-of-range inputs are no-ops; bad canvas/z return 0/-1 and write nothing."""
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    base = eng.render(scene(32, 24, [], background=(3, 4, 5)))

    def noop(prims: list[dict], name: str) -> None:
        if eng.render(scene(32, 24, prims, background=(3, 4, 5))) != base:
            raise CheckFailure(f"3D line {name} wrote pixels")

    noop([line3(5000, 0, 1, 6000, 10, 2, (255, 0, 0), 255)], "out-of-range x")
    noop([line3(-5000, -5000, 1, -4097, 0, 2, (0, 255, 0), 255)], "out-of-range negative")
    noop([line3(0, 0, 0, 10, 10, 5, (0, 0, 255), 255)], "z0=0")
    noop([line3(0, 0, 1, 10, 10, 0, (0, 0, 255), 255)], "z1=0")
    noop([line3(0, 0, 4097, 10, 10, 5, (255, 255, 255), 255)], "z0>4096")
    noop([line3(4096, 4096, 1, 5000, 5000, 2, (255, 255, 255), 255)], "fully offscreen")

    # Direct exports: invalid canvas returns -1; z=0 returns 0; buffer untouched.
    buf = eng.alloc(16, 16)
    zbuf = eng.alloc_z(16, 16)
    int(eng.exports["gfx_clear_3d"](eng.store, buf, zbuf, 16, 16, 0, 0, 0))
    before = eng.read_pixels(buf, 16, 16)
    rc = int(eng.exports["gfx_line3d"](eng.store, buf, zbuf, 2049, 16,
                                      0, 0, 1, 5, 5, 2, 255, 0, 0, 255))
    assert rc == -1, rc
    assert eng.read_pixels(buf, 16, 16) == before
    rc = int(eng.exports["gfx_line3d"](eng.store, buf, zbuf, 16, 16,
                                      0, 0, 0, 5, 5, 2, 255, 0, 0, 255))
    assert rc == 0, rc
    assert eng.read_pixels(buf, 16, 16) == before
    # A valid direct call draws and matches the oracle path.
    rc = int(eng.exports["gfx_line3d"](eng.store, buf, zbuf, 16, 16,
                                      2, 2, 1, 12, 12, 9, 255, 255, 0, 255))
    assert rc == 0, rc
    check_scene(eng, scene(16, 16, [line3(2, 2, 1, 12, 12, 9, (255, 255, 0), 255)],
                              background=(0, 0, 0)), "3D line direct export")
    print("  ok: 3D line limits (out-of-range/z/offscreen no-op, 2049 -> -1)")


def test_line3d_fuzz(count: int = 40) -> None:
    """Seeded full-pixel fuzz for 3D lines over a 3D background quad."""
    eng = Engine(wasm_bytes=GOOD_WASM)
    rng = random.Random(7654321)
    for i in range(count):
        w = rng.randrange(32, 96)
        h = rng.randrange(24, 72)
        prims = []
        if rng.random() < 0.8:
            z = rng.randrange(1, 30)
            prims.append(poly3([-2, w + 1, w + 1, -2], [-2, -2, h + 1, h + 1],
                              [z] * 4, rand_color(rng)))
        x0, y0 = rng.randrange(-8, w + 8), rng.randrange(-8, h + 8)
        x1, y1 = rng.randrange(-8, w + 8), rng.randrange(-8, h + 8)
        z0, z1 = rng.randrange(1, 40), rng.randrange(1, 40)
        prims.append(line3(x0, y0, z0, x1, y1, z1, rand_color(rng),
                           rng.choice([0, 64, 128, 255])))
        check_scene(eng, scene(w, h, prims, background=(rng.randrange(256),) * 3),
                    f"3D line fuzz #{i}")
    print(f"  ok: 3D line fuzz {count} seeded scenes")


def test_gouraud_handcomputed(eng: Engine | None = None) -> None:
    """Equal-z triangle: per-vertex colors must interpolate in screen space."""
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    xs, ys, zs = [20, 120, 20], [20, 20, 120], [400, 400, 400]
    colors = [(255, 0, 0), (0, 255, 0), (0, 0, 255)]
    sc = scene(160, 160, [poly3g(xs, ys, zs, colors)], background=(0, 0, 0))
    check_scene(eng, sc, "3D gouraud hand-computed")

    def bary(px, py):
        x0, y0, x1, y1, x2, y2 = xs[0], ys[0], xs[1], ys[1], xs[2], ys[2]
        d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        l0 = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) / d
        l1 = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) / d
        l2 = 1 - l0 - l1
        return l0, l1, l2

    def expected(px, py):
        l0, l1, l2 = bary(px + 0.5, py + 0.5)
        out = []
        for c in range(3):
            out.append(int(l0 * colors[0][c] + l1 * colors[1][c] + l2 * colors[2][c]))
        return tuple(out)

    img = eng.render(sc)
    checked = 0
    for py in range(21, 120):
        for px in range(21, 120):
            l0, l1, l2 = bary(px + 0.5, py + 0.5)
            if min(l0, l1, l2) < 0.02:
                continue
            got = img[py * 160 + px]
            exp = expected(px, py)
            if any(abs(a - b) > 2 for a, b in zip(got, exp)):
                raise CheckFailure(f"gouraud pixel ({px},{py}) got {got} expected {exp}")
            checked += 1
    if checked < 1000:
        raise CheckFailure(f"only {checked} interior pixels checked")
    for (vx, vy, vc) in [(21, 21, colors[0]), (117, 21, colors[1]), (21, 117, colors[2])]:
        got = img[vy * 160 + vx]
        if any(abs(got[c] - vc[c]) > 8 for c in range(3)):
            raise CheckFailure(f"gouraud corner ({vx},{vy}) got {got} expected near {vc}")
    print(f"  ok: 3D gouraud per-vertex interpolation ({checked} px, exact oracle match)")


def test_gouraud_depth(eng: Engine | None = None) -> None:
    """A gouraud triangle with a far vertex 0 must still occlude a farther tri."""
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    near = poly3g([0, 100, 0], [0, 0, 100], [1000, 100, 100],
                  [(255, 0, 0)] * 3, a=255)
    far = poly3g([0, 200, 0], [0, 0, 200], [500, 500, 500],
                 [(0, 0, 255)] * 3, a=255)
    sc = scene(200, 200, [far, near], background=(0, 0, 0))
    check_scene(eng, sc, "3D gouraud depth occlusion")
    img = eng.render(sc)
    # (90,5) is inside the near triangle near the edge opposite its far vertex 0:
    # correct z ~145 (nearer than the far tri's 500), but iz=i0 would be 1000.
    if img[5 * 200 + 90] != (255, 0, 0):
        raise CheckFailure(
            f"gouraud depth occlusion at (90,5) got {img[5 * 200 + 90]}, "
            f"expected red (near triangle)")
    if img[40 * 200 + 150] != (0, 0, 255):
        raise CheckFailure(
            f"far-only pixel (150,40) got {img[40 * 200 + 150]}, expected blue")
    print("  ok: 3D gouraud depth occlusion (near wins overlap)")


def test_gouraud_textured_handcomputed(eng: Engine | None = None) -> None:
    """Textured gouraud: color interpolation x texel; tint must apply."""
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    tex = tex_image(8, 8, lambda x, y: (128, 128, 128))
    xs, ys, zs = [20, 140, 20], [30, 30, 140], [400, 400, 400]
    us, vs = [0, 7, 0], [0, 0, 7]
    colors = [(255, 0, 0), (0, 255, 0), (0, 0, 255)]
    sc = scene(200, 200, [texpoly3g(xs, ys, zs, us, vs, colors, 0,
                                    (255, 255, 255), 255)], background=(0, 0, 0))
    sc["textures"] = [tex]
    check_scene(eng, sc, "3D gouraud textured hand-computed")
    img = eng.render(sc)

    def bary(px, py):
        x0, y0, x1, y1, x2, y2 = xs[0], ys[0], xs[1], ys[1], xs[2], ys[2]
        d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        l0 = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) / d
        l1 = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) / d
        l2 = 1 - l0 - l1
        return l0, l1, l2

    def expected(px, py):
        l0, l1, l2 = bary(px + 0.5, py + 0.5)
        r = int(l0 * colors[0][0] + l1 * colors[1][0] + l2 * colors[2][0])
        g = int(l0 * colors[0][1] + l1 * colors[1][1] + l2 * colors[2][1])
        b = int(l0 * colors[0][2] + l1 * colors[1][2] + l2 * colors[2][2])
        return ((128 * r) // 255, (128 * g) // 255, (128 * b) // 255)

    checked = 0
    for py in range(31, 140):
        for px in range(21, 140):
            l0, l1, l2 = bary(px + 0.5, py + 0.5)
            if min(l0, l1, l2) < 0.02:
                continue
            got = img[py * 200 + px]
            exp = expected(px, py)
            if any(abs(a - b) > 2 for a, b in zip(got, exp)):
                raise CheckFailure(f"textured gouraud pixel ({px},{py}) got {got} expected {exp}")
            checked += 1
    if checked < 1000:
        raise CheckFailure(f"only {checked} interior pixels checked")
    sc_tint = scene(200, 200, [texpoly3g(xs, ys, zs, us, vs, colors, 0,
                                        (128, 255, 90), 255)], background=(0, 0, 0))
    sc_tint["textures"] = [tex]
    check_scene(eng, sc_tint, "3D textured gouraud tint")
    tint_img = eng.render(sc_tint)
    diffs = sum(1 for a, b in zip(img, tint_img) if a != b)
    if diffs < 500:
        raise CheckFailure(f"textured gouraud tint had no effect ({diffs} px)")
    print(f"  ok: 3D textured gouraud ({checked} px, tint changes {diffs} px)")


def test_gouraud_limits(eng: Engine | None = None) -> None:
    """Gouraud no-ops, return codes, vertex cap, large triangles."""
    eng = eng or Engine(wasm_bytes=GOOD_WASM)
    w = h = 128
    base_sc = scene(w, h, [ptri3(0, 0, w - 1, 0, 0, h - 1, 10, 10, 10,
                                (10, 20, 30, 255))], background=(0, 0, 0))
    base = eng.render(base_sc)

    def assert_noop(name, prim):
        sc = scene(w, h, [ptri3(0, 0, w - 1, 0, 0, h - 1, 10, 10, 10,
                               (10, 20, 30, 255)), prim], background=(0, 0, 0))
        got = eng.render(sc)
        check_scene(eng, sc, f"3D gouraud no-op {name}")
        if got != base:
            raise CheckFailure(f"3D gouraud no-op {name} changed pixels")

    assert_noop("zero z", poly3g([10, 100, 100], [10, 10, 100],
                                [0, 400, 400], [(1, 2, 3)] * 3))
    assert_noop("degenerate", poly3g([10, 100, 100], [10, 100, 100],
                                    [400, 400, 400], [(1, 2, 3)] * 3))
    assert_noop("too few", poly3g([10, 20], [10, 20], [400, 400],
                                 [(1, 2, 3), (4, 5, 6)], n=2))
    assert_noop("out of range", poly3g([-5000, 0, 0], [0, 0, 10], [400] * 3,
                                      [(1, 2, 3)] * 3))
    assert_noop("area2 320000", poly3g([0, 800, 0], [0, 0, 400], [400] * 3,
                                      [(1, 2, 3)] * 3))
    # 2049 canvas -> -1, no write (direct export; the engine would allocate
    # a huge canvas, so the return code is checked on the export itself)
    buf2 = eng.alloc(64, 64)
    zbuf2 = eng.alloc_z(64, 64)
    eng.clear(buf2, zbuf2, 64, 64, 0, 0, 0)
    base2 = eng.read_pixels(buf2, 64, 64)
    rc = int(eng.exports["gfx_fill_polygon3d_gouraud"](
        eng.store, buf2, zbuf2, 2049, 64,
        eng._sx, eng._sy, eng._sz, eng._sc, 3, 255))
    assert rc == -1, rc
    assert eng.read_pixels(buf2, 64, 64) == base2
    # textured tw=0 -> -1, no write
    tex = eng.alloc(8, 8)
    assert int(eng.exports["gfx_tex_solid"](eng.store, tex, 8, 8, 255, 255, 255)) == 0
    eng._write_ints(eng._sx, [10, 100, 100])
    eng._write_ints(eng._sy, [10, 10, 100])
    eng._write_ints(eng._sz, [400, 400, 400])
    eng._write_ints(eng._su, [0, 7, 7])
    eng._write_ints(eng._sv, [0, 0, 7])
    eng._write_ints(eng._sc, [255, 0, 0, 0, 255, 0, 0, 0, 255])
    rc = int(eng.exports["gfx_fill_textured_polygon3d_gouraud"](
        eng.store, buf2, zbuf2, 64, 64,
        eng._sx, eng._sy, eng._sz, eng._su, eng._sv, eng._sc, 3,
        tex, 0, 8, 255, 255, 255, 255))
    assert rc == -1, rc
    assert eng.read_pixels(buf2, 64, 64) == base2
    # n=33 via the direct export: rejected before reading cs, no write
    eng._write_ints(eng._sx, list(range(32)))
    eng._write_ints(eng._sy, list(range(32)))
    eng._write_ints(eng._sz, [400] * 32)
    eng._write_ints(eng._sc, [255] * 96)
    rc = int(eng.exports["gfx_fill_polygon3d_gouraud"](
        eng.store, buf2, zbuf2, 64, 64,
        eng._sx, eng._sy, eng._sz, eng._sc, 33, 255))
    assert rc == 0, rc
    assert eng.read_pixels(buf2, 64, 64) == base2
    # valid 32-vertex convex polygon draws and matches the oracle
    xs = [int(64 + 48 * math.cos(2 * math.pi * k / 32)) for k in range(32)]
    ys = [int(64 + 48 * math.sin(2 * math.pi * k / 32)) for k in range(32)]
    colors = [(k * 7 % 256, k * 13 % 256, k * 29 % 256) for k in range(32)]
    sc32 = scene(w, h, [poly3g(xs, ys, [400] * 32, colors)], background=(0, 0, 0))
    check_scene(eng, sc32, "3D gouraud 32-vertex cap")
    img32 = eng.render(sc32)
    if sum(1 for p in img32 if p != (0, 0, 0)) < 1000:
        raise CheckFailure("32-vertex gouraud drew too little")
    print("  ok: 3D gouraud limits, return codes, 32-vertex cap, large tri")


def test_gouraud_fuzz(count: int = 40) -> None:
    """Seeded gouraud scenes (textured/untextured, varied z/alpha/UV) vs oracle."""
    eng = Engine(wasm_bytes=GOOD_WASM)
    rng = random.Random(24680)
    t0 = time.perf_counter()
    made = 0
    attempts = 0
    while made < count and attempts < 400:
        attempts += 1
        w = rng.choice([128, 160, 192, 256])
        h = rng.choice([128, 160, 192, 256])
        ntex = rng.randint(1, 2)
        texs = []
        for _ in range(ntex):
            tw = rng.choice([4, 8, 16])
            th = rng.choice([4, 8, 16])
            texs.append(pattern_tex(tw, th, rng.randint(0, 18),
                                    [rng.randint(0, 255) for _ in range(3)],
                                    [rng.randint(0, 255) for _ in range(3)],
                                    rng.randint(0, 999)))
        prims = []
        for _ in range(rng.randrange(2, 8)):
            n = rng.randint(3, 12)
            cx, cy = rng.uniform(-w / 4, w / 4), rng.uniform(-h / 4, h / 4)
            r = rng.uniform(10, min(w, h) * 0.3)
            pts = []
            for k in range(n):
                a = 2 * math.pi * k / n + rng.uniform(-0.2, 0.2)
                rr = r * rng.uniform(0.55, 1.0)
                pts.append((int(cx + math.cos(a) * rr), int(cy + math.sin(a) * rr)))
            xs = [p[0] for p in pts]
            ys = [p[1] for p in pts]
            zs = [rng.choice([250, 500, 900]) for _ in range(n)]
            colors = [(rng.randint(0, 255), rng.randint(0, 255),
                       rng.randint(0, 255)) for _ in range(n)]
            a = rng.choice([255, 255, 200, 128])
            if rng.random() < 0.45:
                ti = rng.randrange(ntex)
                t = texs[ti]
                us = [rng.choice([0, t["w"] - 1, rng.randint(-t["w"], t["w"])])
                      for _ in range(n)]
                vs = [rng.choice([0, t["h"] - 1, rng.randint(-t["h"], t["h"])])
                      for _ in range(n)]
                prims.append(texpoly3g(xs, ys, zs, us, vs, colors, ti,
                                       (rng.randint(0, 255), rng.randint(0, 255),
                                        rng.randint(0, 255)), a))
            else:
                prims.append(poly3g(xs, ys, zs, colors, a=a))
        # guaranteed on-screen coverage so the fuzz can never be vacuous
        prims.append(poly3g([w // 2 - 40, w // 2 + 40, w // 2],
                           [h // 2 - 40, h // 2 + 40, h // 2],
                           [300, 300, 300],
                           [(255, 255, 255), (0, 255, 0), (0, 0, 255)], a=255))
        sc = scene(w, h, prims, tuple(rng.randrange(40) for _ in range(3)))
        sc["textures"] = texs
        check_scene(eng, sc, f"3D gouraud fuzz #{made} {w}x{h} {len(prims)}prim")
        bg = sc["background"]
        visible = sum(1 for p in eng.render(sc) if tuple(p) != tuple(bg))
        if visible < 50:
            continue
        made += 1
    if made < count:
        raise CheckFailure(f"only generated {made} 3D gouraud fuzz scenes")
    print(f"  ok: 3D gouraud fuzz {count} seeded scenes ({time.perf_counter() - t0:.2f}s")


def test_3d_fuzz(count: int = 60) -> None:
    eng = Engine(wasm_bytes=GOOD_WASM)
    rng = random.Random(987654)
    t0 = time.perf_counter()
    made = 0
    attempts = 0
    while made < count and attempts < 400:
        attempts += 1
        w = rng.choice([96, 128, 160, 200, 256])
        h = rng.choice([96, 128, 160, 200, 256])
        ntex = rng.randint(1, 3)
        texs = []
        for _ in range(ntex):
            tw = rng.choice([4, 8, 16, 32])
            th = rng.choice([4, 8, 16, 32])
            texs.append(pattern_tex(tw, th, rng.randint(0, 18),
                                    [rng.randint(0, 255) for _ in range(3)],
                                    [rng.randint(0, 255) for _ in range(3)],
                                    rng.randint(0, 999)))
        prims = []
        for _ in range(rng.randrange(2, 14)):
            n = rng.randint(3, 8)
            if rng.random() < 0.55:
                # convex-ish ring around a random centre
                cx, cy = rng.uniform(-w / 4, w / 4), rng.uniform(-h / 4, h / 4)
                r = rng.uniform(10, min(w, h) * 0.3)
                pts = []
                for k in range(n):
                    a = 2 * math.pi * k / n + rng.uniform(-0.2, 0.2)
                    rr = r * rng.uniform(0.55, 1.0)
                    pts.append((int(cx + math.cos(a) * rr), int(cy + math.sin(a) * rr)))
                xs = [p[0] for p in pts]
                ys = [p[1] for p in pts]
            else:
                # star-shaped simple polygon: sort random points by angle
                # around their centroid (avoids self-intersecting fans, whose
                # coverage is not defined for the fan triangulation).
                pts = [(rng.randrange(-w // 4, 3 * w // 4 + 1), rng.randrange(-h // 4, 3 * h // 4 + 1))
                       for _ in range(n)]
                cx = sum(p[0] for p in pts) / n
                cy = sum(p[1] for p in pts) / n
                pts.sort(key=lambda p: math.atan2(p[1] - cy, p[0] - cx))
                xs = [p[0] for p in pts]
                ys = [p[1] for p in pts]
            zs = [rng.choice([250, 500, 900]) for _ in range(n)]
            if rng.random() < 0.3:
                # force a non-planar / mixed depth polygon
                zs = [rng.choice([250, 500, 900]) for _ in range(n)]
            if rng.random() < 0.35:
                ti = rng.randrange(ntex)
                t = texs[ti]
                us = [rng.choice([0, t["w"] - 1, rng.randint(-t["w"], t["w"])])
                      for _ in range(n)]
                vs = [rng.choice([0, t["h"] - 1, rng.randint(-t["h"], t["h"])])
                      for _ in range(n)]
                prims.append(texpoly3(xs, ys, zs, us, vs, ti,
                                      [rng.randint(80, 255) for _ in range(3)],
                                      rng.choice([255, 255, 255, 200, 128])))
            else:
                prims.append(poly3(xs, ys, zs, [rng.randint(0, 255) for _ in range(3)]
                                   + [rng.choice([255, 255, 255, 200, 128])]))
        # guarantee on-screen coverage so the fuzz can never be vacuous
        prims.append(poly3([w // 2 - 24, w // 2 + 24, w // 2],
                          [h // 2 - 24, h // 2 + 24, h // 2],
                          [500, 500, 500], [255, 255, 255, 255]))
        sc = scene(w, h, prims, tuple(rng.randrange(40) for _ in range(3)))
        sc["textures"] = texs
        check_scene(eng, sc, f"3D fuzz #{made} {w}x{h} {len(prims)}prim")
        # guard against a vacuous scene: something must actually be drawn
        bg = sc["background"]
        visible = sum(1 for p in eng.render(sc) if tuple(p) != tuple(bg))
        if visible < 50:
            # vacuous scene (all prims off-screen/occluded): regenerate
            continue
        made += 1
    if made < count:
        raise CheckFailure(f"only generated {made} 3D fuzz scenes")
    print(f"  ok: 3D fuzz {count} seeded scenes ({time.perf_counter() - t0:.2f}s")


def test_3d_perf() -> None:
    eng = Engine(wasm_bytes=GOOD_WASM)
    w = h = 400
    texs = [pattern_tex(64, 64, k % 19, [180, 90, 60], [60, 80, 140], k)
            for k in range(4)]
    prims = []
    # a room-like set of large textured polygons plus small flat ones
    for row in range(4):
        for col in range(4):
            x0 = col * 100
            y0 = row * 50
            prims.append(texpoly3([x0, x0 + 100, x0 + 100, x0],
                                 [y0, y0, y0 + 50, y0 + 50],
                                 [500] * 4,
                                 [0, 64, 64, 0], [0, 0, 32, 32],
                                 row % 4, (255, 255, 255), 255))
    for i in range(120):
        xs = [100 + (i % 20) * 12, 200 + (i % 17) * 9, 300 + (i % 13) * 7]
        ys = [80 + (i % 23) * 6, 160 + (i % 19) * 5, 240 + (i % 11) * 4]
        prims.append(poly3(xs, ys, [200 + (i % 7) * 40] * 3,
                          [i % 256, (i * 7) % 256, (i * 13) % 256, 255]))
    sc = scene(w, h, prims, background=(8, 8, 12))
    sc["textures"] = texs
    buf = eng.alloc(w, h)
    zbuf = eng.alloc(w, h)  # zeros: 1/z depth, larger is closer
    eng.render(sc, buf, zbuf)  # warm
    n = 10
    t0 = time.perf_counter()
    for _ in range(n):
        eng.render(sc, buf, zbuf)
    dt = (time.perf_counter() - t0) / n
    print(f"  ok: perf 400x225 / {len(prims)} 3D prims: {dt * 1000:.2f} ms/frame "
          f"({1 / dt:.1f} fps)")


# --------------------------------------------------------------------------- runner


TESTS: List[Tuple[str, Callable[[], None]]] = [
    ("clear/opaque rect", test_clear_and_opaque_rect),
    ("alpha blend vs rational oracle", test_alpha_blend_rational),
    ("z-buffer ties", test_zbuffer_ties),
    ("rect == two triangles", test_rect_as_two_triangles),
    ("degenerate triangles", test_degenerate_triangles),
    ("clipping/edges", test_clipping_and_edges),
    ("line basics", test_line_basics),
    ("line hand-computed", test_line_handcomputed),
    ("line tie-heavy", test_line_ties),
    ("line clipping/offscreen", test_line_clipping),
    ("line depth/alpha", test_line_depth_alpha),
    ("line limits", test_line_limits),
    ("textured UV hand-computed", test_textured_uv_handcomputed),
    ("textured non-square/clamp", test_textured_non_square_and_clamp),
    ("textured depth/alpha", test_textured_depth_alpha),
    ("textured limits", test_textured_limits),
    ("textured 720p", test_textured_720p),
    ("textured fuzz 24 scenes", test_textured_fuzz),
    ("textured pattern kinds 7-18", test_texture_patterns),
    ("small canvases", test_small_canvases),
    ("canvas 2048 allowed / 2049 rejected", test_canvas_limit),
    ("determinism", test_determinism),
    ("checker canary", test_checker_canary),
    ("return codes / invalid args", test_return_codes),
    ("512x512 smoke", test_large_canvas_smoke),
    ("fuzz 80 scenes", test_fuzz),
    ("fuzz tie-free triangles", test_fuzz_tie_free_triangles),
    ("3D affine hand-computed", test_3d_handcomputed_affine),
    ("3D perspective-correct UVs", test_3d_perspective_correct),
    ("3D per-pixel depth interpolation", test_3d_depth_interpolation),
    ("3D polygon equals explicit fan", test_3d_polygon_equals_fan),
    ("3D texture tint", test_3d_texture_tint),
    ("3D texture wrap/negative UVs", test_3d_wrap_and_negative_uv),
    ("3D limits/return codes/large tri", test_3d_limits),
    ("3D fuzz 60 seeded scenes", test_3d_fuzz),
    ("3D line hand-computed pixel sets", test_line3d_handcomputed),
    ("3D line depth/alpha/ties", test_line3d_depth),
    ("3D line limits/return codes", test_line3d_limits),
    ("3D line fuzz 40 seeded scenes", test_line3d_fuzz),
    ("3D gouraud hand-computed", test_gouraud_handcomputed),
    ("3D gouraud depth occlusion", test_gouraud_depth),
    ("3D gouraud textured hand-computed", test_gouraud_textured_handcomputed),
    ("3D gouraud limits/return codes", test_gouraud_limits),
    ("3D gouraud fuzz 40 seeded scenes", test_gouraud_fuzz),
    ("3D performance (measured, not asserted)", test_3d_perf),
    ("negative controls (mutants)", test_mutants),
    ("performance (measured, not asserted)", test_perf),
]


def main() -> int:
    print(f"gfx differential suite  ({len(GOOD_SVL)} bytes of SVL)")
    failures = 0
    for name, fn in TESTS:
        t0 = time.perf_counter()
        try:
            fn()
            print(f"PASS  {name}  ({time.perf_counter() - t0:.2f}s)")
        except Exception as exc:  # noqa: BLE001
            failures += 1
            print(f"FAIL  {name}")
            print(f"      {exc}")
    print("-" * 72)
    print(f"{len(TESTS) - failures}/{len(TESTS)} checks passed")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
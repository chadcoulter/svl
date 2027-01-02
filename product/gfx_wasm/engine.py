#!/usr/bin/env python3
"""Host wrapper: compile gfx.svl to wasm and drive the exported rasterizer.

The engine exports integer handles to [len, data...] arrays.  A handle is a
pointer to the length word; pixel data starts at handle + 4 (4 bytes per int).
This is the ABI proven by examples/np_svl/npl_test.py; see SPEC.md.
"""
from __future__ import annotations

import hashlib
import os
import struct
import sys
from typing import Iterable, List, Sequence, Tuple

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, REPO)

import wasmtime  # noqa: E402

from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_SVL = os.path.join(HERE, "gfx.svl")
MAX_DEPTH = 2147483647

Pixel = Tuple[int, int, int]


def compile_source(source: str, svl_path: str = DEFAULT_SVL) -> bytes:
    wat = compile_file_to_wasm(source, base_dir=os.path.dirname(svl_path), export_all=True)
    return wasmtime.wat2wasm(wat)


_MODULE_CACHE: dict[str, bytes] = {}


def compiled_module(source: str, svl_path: str = DEFAULT_SVL) -> bytes:
    key = hashlib.sha256(source.encode()).hexdigest()
    if key not in _MODULE_CACHE:
        _MODULE_CACHE[key] = compile_source(source, svl_path)
    return _MODULE_CACHE[key]


class Engine:
    """One wasm instance.  Allocate a canvas per render; use close() to release."""

    def __init__(self, source: str | None = None, svl_path: str = DEFAULT_SVL,
                 wasm_bytes: bytes | None = None):
        self.engine = wasmtime.Engine()
        if wasm_bytes is None:
            src = open(svl_path, encoding="utf-8").read() if source is None else source
            wasm_bytes = compiled_module(src, svl_path)
        self.module = wasmtime.Module(self.engine, wasm_bytes)
        self.store = wasmtime.Store(self.engine)
        self.linker = wasmtime.Linker(self.engine)
        self.instance = self.linker.instantiate(self.store, self.module)
        self.exports = self.instance.exports(self.store)
        # Scratch int arrays for polygon vertices/UVs (max 32 vertices).
        self._sx = self.alloc(32, 1)
        self._sy = self.alloc(32, 1)
        self._sz = self.alloc(32, 1)
        self._su = self.alloc(32, 1)
        self._sv = self.alloc(32, 1)
        # Per-vertex colours for the Gouraud primitives (3 ints per vertex).
        self._sc = self.alloc(96, 1)

    def _write_ints(self, handle: int, values) -> None:
        mem = self.exports["memory"]
        for i, v in enumerate(values):
            mem.write(self.store, struct.pack("<i", int(v)), handle + 4 + 4 * i)

    # ---- buffer plumbing ------------------------------------------------

    def alloc(self, w: int, h: int) -> int:
        return int(self.exports["gfx_alloc"](self.store, w, h))

    def alloc_z(self, w: int, h: int) -> int:
        return int(self.exports["gfx_alloc_z"](self.store, w, h))

    def clear(self, buf: int, zbuf: int, w: int, h: int, r: int, g: int, b: int) -> None:
        self.exports["gfx_clear"](self.store, buf, zbuf, w, h, r, g, b)

    def fill_rect(self, buf: int, zbuf: int, w: int, h: int, x: int, y: int, rw: int, rh: int,
                  z: int, color: Sequence[int]) -> int:
        r, g, b, a = self._rgba(color)
        return int(self.exports["gfx_fill_rect"](
            self.store, buf, zbuf, w, h, x, y, rw, rh, z, r, g, b, a))

    def fill_circle(self, buf: int, zbuf: int, w: int, h: int, cx: int, cy: int, rad: int,
                    z: int, color: Sequence[int]) -> int:
        r, g, b, a = self._rgba(color)
        return int(self.exports["gfx_fill_circle"](
            self.store, buf, zbuf, w, h, cx, cy, rad, z, r, g, b, a))

    def fill_triangle(self, buf: int, zbuf: int, w: int, h: int,
                      x0: int, y0: int, x1: int, y1: int, x2: int, y2: int,
                      z: int, color: Sequence[int]) -> int:
        r, g, b, a = self._rgba(color)
        return int(self.exports["gfx_fill_triangle"](
            self.store, buf, zbuf, w, h, x0, y0, x1, y1, x2, y2, z, r, g, b, a))

    def fill_textured_triangle(self, buf: int, zbuf: int, w: int, h: int,
                              x0: int, y0: int, x1: int, y1: int, x2: int, y2: int,
                              z: int, tex: int, tw: int, th: int,
                              u0: int, v0: int, u1: int, v1: int, u2: int, v2: int,
                              a: int) -> int:
        return int(self.exports["gfx_fill_textured_triangle"](
            self.store, buf, zbuf, w, h,
            x0, y0, x1, y1, x2, y2, z, tex, tw, th,
            u0, v0, u1, v1, u2, v2, a))

    def fill_line(self, buf: int, zbuf: int, w: int, h: int,
                  x0: int, y0: int, x1: int, y1: int,
                  z: int, color: Sequence[int]) -> int:
        r, g, b, a = self._rgba(color)
        return int(self.exports["gfx_line"](
            self.store, buf, zbuf, w, h, x0, y0, x1, y1, z, r, g, b, a))

    # ---- readout ---------------------------------------------------------

    def read_pixels(self, buf: int, w: int, h: int) -> List[Pixel]:
        mem = self.exports["memory"]
        length = struct.unpack("<i", bytes(mem.read(self.store, buf, buf + 4)))[0]
        if length != w * h:
            raise RuntimeError(f"buffer length {length} != {w * h}")
        raw = bytes(mem.read(self.store, buf + 4, buf + 4 + 4 * w * h))
        values = struct.unpack(f"<{w * h}i", raw)
        out: List[Pixel] = []
        for p in values:
            out.append(((p >> 16) & 255, (p >> 8) & 255, p & 255))
        return out

    # ---- scene helpers ---------------------------------------------------

    @staticmethod
    def _rgba(color: Sequence[int]) -> Tuple[int, int, int, int]:
        if len(color) == 3:
            return int(color[0]), int(color[1]), int(color[2]), 255
        return int(color[0]), int(color[1]), int(color[2]), int(color[3])

    def make_texture(self, w: int, h: int, pixels) -> int:
        """Allocate an int texture (0xRRGGBB, row-major) and upload it."""
        tex = self.alloc(w, h)
        mem = self.exports["memory"]
        for y, row in enumerate(pixels):
            for x, (r, g, b) in enumerate(row):
                v = int(r) * 65536 + int(g) * 256 + int(b)
                mem.write(self.store, struct.pack("<i", v), tex + 4 + 4 * (y * w + x))
        return tex

    def render(self, scene: dict, buf: int | None = None, zbuf: int | None = None) -> List[Pixel]:
        """Render a scene dict (see SPEC.md) and return w*h RGB pixels.

        The caller may pass buffers to reuse them across frames (no per-frame
        allocation); otherwise a fresh canvas and depth buffer are allocated.
        """
        w = int(scene["w"])
        h = int(scene["h"])
        ops = [prim.get("op") for prim in scene.get("primitives", [])]
        is3d = any(op in ("triangle3d", "textured_triangle3d", "polygon3d",
                          "textured_polygon3d", "polygon3d_gouraud",
                          "textured_polygon3d_gouraud", "line3d") for op in ops)
        if buf is None:
            buf = self.alloc(w, h)
        if zbuf is None:
            zbuf = self.alloc(w, h) if is3d else self.alloc_z(w, h)
        bg = scene.get("background", [0, 0, 0])
        tex_handles = []
        tex_dims = []
        for t in scene.get("textures", []):
            tw, th = int(t["w"]), int(t["h"])
            if "pattern" in t:
                tex = self.alloc(tw, th)
                pat = t["pattern"]
                rc = int(self.exports["gfx_tex_pattern"](
                    self.store, tex, tw, th, int(pat["kind"]),
                    int(pat["c1"][0]), int(pat["c1"][1]), int(pat["c1"][2]),
                    int(pat["c2"][0]), int(pat["c2"][1]), int(pat["c2"][2]),
                    int(pat.get("seed", 0))))
                if rc != 0:
                    raise RuntimeError(f"tex_pattern returned {rc}")
                tex_handles.append(tex)
            else:
                tex_handles.append(self.make_texture(tw, th, t["pixels"]))
            tex_dims.append((tw, th))
        if is3d:
            # 3D uses a 1/z depth buffer (larger = closer) and clear_3d.
            if zbuf is None:
                zbuf = self.alloc(w, h)
            if buf is None:
                buf = self.alloc(w, h)
            rc = int(self.exports["gfx_clear_3d"](
                self.store, buf, zbuf, w, h,
                int(bg[0]), int(bg[1]), int(bg[2])))
            if rc != 0:
                raise RuntimeError(f"gfx_clear_3d returned {rc}")
        else:
            self.clear(buf, zbuf, w, h, int(bg[0]), int(bg[1]), int(bg[2]))
        for prim in scene.get("primitives", []):
            op = prim["op"]
            color = tuple(prim.get("color", [0, 0, 0, 255]))
            z = int(prim.get("z", 0))
            if op == "rect":
                rc = self.fill_rect(buf, zbuf, w, h, int(prim["x"]), int(prim["y"]),
                                    int(prim["w"]), int(prim["h"]), z, color)
            elif op == "circle":
                rc = self.fill_circle(buf, zbuf, w, h, int(prim["cx"]), int(prim["cy"]),
                                      int(prim["rad"]), z, color)
            elif op == "triangle":
                rc = self.fill_triangle(buf, zbuf, w, h,
                                        int(prim["x0"]), int(prim["y0"]),
                                        int(prim["x1"]), int(prim["y1"]),
                                        int(prim["x2"]), int(prim["y2"]), z, color)
            elif op == "textured_triangle":
                ti = int(prim["tex"])
                tw, th = tex_dims[ti]
                rc = self.fill_textured_triangle(
                    buf, zbuf, w, h,
                    int(prim["x0"]), int(prim["y0"]),
                    int(prim["x1"]), int(prim["y1"]),
                    int(prim["x2"]), int(prim["y2"]),
                    z, tex_handles[ti], tw, th,
                    int(prim["u0"]), int(prim["v0"]),
                    int(prim["u1"]), int(prim["v1"]),
                    int(prim["u2"]), int(prim["v2"]),
                    int(prim.get("a", 255)))
            elif op == "line":
                rc = self.fill_line(buf, zbuf, w, h,
                                    int(prim["x0"]), int(prim["y0"]),
                                    int(prim["x1"]), int(prim["y1"]), z, color)
            elif op == "line3d":
                rc = int(self.exports["gfx_line3d"](
                    self.store, buf, zbuf, w, h,
                    int(prim["x0"]), int(prim["y0"]), int(prim["z0"]),
                    int(prim["x1"]), int(prim["y1"]), int(prim["z1"]),
                    *color))
            elif op == "triangle3d":
                rc = int(self.exports["gfx_fill_triangle3d"](
                    self.store, buf, zbuf, w, h,
                    int(prim["x0"]), int(prim["y0"]),
                    int(prim["x1"]), int(prim["y1"]),
                    int(prim["x2"]), int(prim["y2"]),
                    int(prim["z0"]), int(prim["z1"]), int(prim["z2"]),
                    *color))
            elif op == "textured_triangle3d":
                ti = int(prim["tex"])
                tw, th = tex_dims[ti]
                tint = prim.get("tint", [255, 255, 255])
                rc = int(self.exports["gfx_fill_textured_triangle3d"](
                    self.store, buf, zbuf, w, h,
                    int(prim["x0"]), int(prim["y0"]),
                    int(prim["x1"]), int(prim["y1"]),
                    int(prim["x2"]), int(prim["y2"]),
                    int(prim["z0"]), int(prim["z1"]), int(prim["z2"]),
                    int(prim["u0"]), int(prim["v0"]),
                    int(prim["u1"]), int(prim["v1"]),
                    int(prim["u2"]), int(prim["v2"]),
                    tex_handles[ti], tw, th,
                    int(tint[0]), int(tint[1]), int(tint[2]),
                    int(prim.get("a", 255))))
            elif op == "polygon3d":
                self._write_ints(self._sx, prim["xs"])
                self._write_ints(self._sy, prim["ys"])
                self._write_ints(self._sz, prim["zs"])
                rc = int(self.exports["gfx_fill_polygon3d"](
                    self.store, buf, zbuf, w, h,
                    self._sx, self._sy, self._sz, int(prim["n"]),
                    *color))
            elif op == "textured_polygon3d":
                ti = int(prim["tex"])
                tw, th = tex_dims[ti]
                tint = prim.get("tint", [255, 255, 255])
                self._write_ints(self._sx, prim["xs"])
                self._write_ints(self._sy, prim["ys"])
                self._write_ints(self._sz, prim["zs"])
                self._write_ints(self._su, prim["us"])
                self._write_ints(self._sv, prim["vs"])
                rc = int(self.exports["gfx_fill_textured_polygon3d"](
                    self.store, buf, zbuf, w, h,
                    self._sx, self._sy, self._sz,
                    self._su, self._sv, int(prim["n"]),
                    tex_handles[ti], tw, th,
                    int(tint[0]), int(tint[1]), int(tint[2]),
                    int(prim.get("a", 255))))
            elif op == "polygon3d_gouraud":
                self._write_ints(self._sx, prim["xs"])
                self._write_ints(self._sy, prim["ys"])
                self._write_ints(self._sz, prim["zs"])
                self._write_ints(self._sc, prim["cs"])
                rc = int(self.exports["gfx_fill_polygon3d_gouraud"](
                    self.store, buf, zbuf, w, h,
                    self._sx, self._sy, self._sz, self._sc,
                    int(prim["n"]), int(prim.get("a", 255))))
            elif op == "textured_polygon3d_gouraud":
                ti = int(prim["tex"])
                tw, th = tex_dims[ti]
                tint = prim.get("tint", [255, 255, 255])
                self._write_ints(self._sx, prim["xs"])
                self._write_ints(self._sy, prim["ys"])
                self._write_ints(self._sz, prim["zs"])
                self._write_ints(self._su, prim["us"])
                self._write_ints(self._sv, prim["vs"])
                self._write_ints(self._sc, prim["cs"])
                rc = int(self.exports["gfx_fill_textured_polygon3d_gouraud"](
                    self.store, buf, zbuf, w, h,
                    self._sx, self._sy, self._sz,
                    self._su, self._sv, self._sc, int(prim["n"]),
                    tex_handles[ti], tw, th,
                    int(tint[0]), int(tint[1]), int(tint[2]),
                    int(prim.get("a", 255))))
            else:
                raise ValueError(f"unknown primitive {op!r}")
            if rc != 0:
                raise RuntimeError(f"{op} returned {rc}")
        return self.read_pixels(buf, w, h)


def load_scene(path: str) -> dict:
    import json
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def render_scene(wasm_source: str | None, scene: dict, svl_path: str = DEFAULT_SVL) -> List[Pixel]:
    eng = Engine(wasm_source, svl_path)
    try:
        return eng.render(scene)
    finally:
        del eng
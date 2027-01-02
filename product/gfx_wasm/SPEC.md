# SVL graphics engine — specification

Status: implemented and verified. This is the contract that `gfx.svl` and
`oracle.py` both follow. See `README.md` for how to build/test/served checks.

## 1. Scope

A deterministic software 2D/3D rasterizer written in SVL and compiled to wasm.
It paints rectangles, circles, textured triangles, lines (opaque or
alpha-blended), and 3D screen-space lines (single segments with positive eye
depths and per-pixel 1/z interpolation, opaque or alpha-blended) into an RGB
pixel buffer with an integer depth buffer. It is a rasterization kernel /
vertical slice, not a full engine: no meshes, polylines/chains, text,
perspective-correct interpolation for the 2D textured triangle, mipmaps, or
anti-aliasing. Textured triangles use affine UVs and nearest texel sampling.

The module has no imports. The host supplies buffers through exported functions
and reads pixels back from wasm linear memory.

## 2. Public API

All exported functions use `int` (wasm i32) and arrays of `int` handles.

| Export | Signature | Returns |
|---|---|---|
| `gfx_alloc` | `(w, h) -> handle` | handle to `zeros(w*h)` (data at handle+4) |
| `gfx_alloc_z` | `(w, h) -> handle` | handle to `w*h` ints filled with `2147483647` |
| `gfx_clear` | `(buf, zbuf, w, h, r, g, b) -> int` | `0` ok, `-1` invalid canvas |
| `gfx_fill_rect` | `(buf, zbuf, w, h, x, y, rw, rh, z, r, g, b, a) -> int` | `0` ok/empty, `-1` invalid canvas or negative extent |
| `gfx_fill_circle` | `(buf, zbuf, w, h, cx, cy, rad, z, r, g, b, a) -> int` | `0` ok/empty, `-1` invalid canvas or negative radius |
| `gfx_fill_triangle` | `(buf, zbuf, w, h, x0, y0, x1, y1, x2, y2, z, r, g, b, a) -> int` | `0` ok/empty/degenerate, `-1` invalid canvas |
| `gfx_fill_textured_triangle` | `(buf, zbuf, w, h, x0, y0, x1, y1, x2, y2, z, tex, tw, th, u0, v0, u1, v1, u2, v2, a) -> int` | `0` ok/empty/no-op, `-1` invalid canvas or texture dims |
| `gfx_line` | `(buf, zbuf, w, h, x0, y0, x1, y1, z, r, g, b, a) -> int` | `0` ok/empty/offscreen, `-1` invalid canvas |

Return-code semantics:

- `-1`: the canvas is invalid (w or h <= 0, or > 2048), a rect/circle has a
  negative extent/radius, or a textured-triangle call has `tw`/`th` outside
  `1..256`. Nothing is written.
- `0`: the call is valid. It may draw, may draw nothing because the geometry is
  degenerate/fully outside, or may return 0 because geometry is outside the
  supported range (any coordinate/extent/radius outside `[-4096, 4096]`, a
  textured vertex outside `[-2048, 2048]`, or a textured triangle with
  `area2 > 2000000`); in that case no pixels are written. `gfx_line` has no
  extent; its four endpoints outside `[-4096, 4096]` produce the same quiet
  no-op.
- A triangle with zero signed area is degenerate and draws nothing (`0`).

`gfx_alloc`/`gfx_alloc_z` do not enforce the canvas cap; the host must pass
`w,h` in `1..2048`. Every `clear`/fill enforces it and returns `-1` otherwise.

### 2.1 3D polygon helpers (internal exports, used by the live page)

The build exports every top-level function, so the page also uses four 3D
helpers that are not part of the public 2D ABI above. They are internal: the
manifest lists them under `internal_exports`, and the page is their only
consumer. They are covered by the differential suite (`test_3d_*`, including
the 3D and 3D-line mutants).

| Export | Signature | Returns |
|---|---|---|
| `gfx_clear_3d` | `(buf, zbuf, w, h, r, g, b) -> int` | `0` ok, `-1` invalid canvas |
| `gfx_fill_polygon3d` | `(buf, zbuf, w, h, xs, ys, zs, n, r, g, b, a) -> int` | `0` ok/empty, `-1` invalid canvas |
| `gfx_fill_textured_polygon3d` | `(buf, zbuf, w, h, xs, ys, zs, us, vs, n, tex, tw, th, tr, tg, tb, a) -> int` | `0` ok/empty, `-1` invalid canvas or texture dims |
| `gfx_line3d` | `(buf, zbuf, w, h, x0, y0, z0, x1, y1, z1, r, g, b, a) -> int` | `0` ok/empty/no-op, `-1` invalid canvas |
| `gfx_fill_polygon3d_gouraud` | `(buf, zbuf, w, h, xs, ys, zs, cs, n, a) -> int` | `0` ok/empty/no-op, `-1` invalid canvas |
| `gfx_fill_textured_polygon3d_gouraud` | `(buf, zbuf, w, h, xs, ys, zs, us, vs, cs, n, tex, tw, th, tr, tg, tb, a) -> int` | `0` ok/empty/no-op, `-1` invalid canvas or texture dims |

- `gfx_fill_polygon3d_gouraud` interpolates per-vertex `cs` colors (3*n ints,
  (r,g,b) triples) with 1/z weights over a fan of 3..32 vertices; `a` is the
  source-over alpha. It uses the same `area2 <= 300000`, z > 0, coordinate
  `[-4096, 4096]`, and canvas `1..2048` limits as the flat polygons;
  out-of-range/zero-z/degenerate input returns 0 and writes nothing.
- `gfx_fill_textured_polygon3d_gouraud` is the textured variant: per-vertex
  `us/vs`, per-vertex `cs`, a 1..256 x 1..256 texture, and the same tint
  `tr/tg/tb`/alpha; it adds the 300M UV-product guard.
- `gfx_line3d` is a single 1px screen-space segment with positive eye depths.
  It uses the same 1/z depth buffer as the 3D polygons (larger = closer,
  zeroed = farthest) and interpolates 1/z per pixel, so it occludes and is
  occluded correctly by the polygon path. `z0`/`z1` must be in `[1, 4096]` and
  coordinates in `[-4096, 4096]`; out-of-range, `z < 1`, `z > 4096`, or fully
  offscreen input returns `0` and writes nothing, an invalid canvas returns
  `-1`, and a zero-length/fully-covered segment draws nothing. Alpha is
  source-over per channel. It is used for tracers, beams, and hit markers.
- `xs/ys/zs` are world-space vertices; `n` is 3..32 (other `n` returns 0),
  `zs > 0`, coordinates in `[-4096, 4096]`. The polygon is fan-triangulated
  from vertex 0; each triangle has `area2 <= 300000` (a larger triangle draws
  nothing, and the polygon continues with its other triangles), uses
  perspective-correct interpolation with a per-pixel depth, and the same
  top-left fill rule as the 2D triangle. If any vertex is out of range or has
  `z <= 0`, the whole call returns 0 and writes nothing.
- `us/vs` are per-vertex texture coordinates; `tw/th` are 1..256 and the
  texture is a plain `int` array in the same memory ABI. UVs wrap modulo the
  texture size; the affine UV products are guarded so
  `max|u| * max|1/z| * area2 <= 300000000` (else the triangle draws nothing).
- `tr/tg/tb` are per-channel tint multipliers in 0..255 (255 = unchanged);
  the sampled texel is tinted before source-over alpha `a`.
- These helpers use the same array handle ABI as §3: 4-byte length word,
  data at handle+4.

## 3. Memory ABI

- An array handle is a pointer to a 4-byte little-endian length word. Pixel data
  starts at `handle + 4`, four bytes per `int`, in row-major order (`y*w + x`).
  The length is `w*h`.
- The host must allocate `buf` and `zbuf` (via `gfx_alloc`/`gfx_alloc_z`) and
  pass the same handles to `clear` and every fill. The engine writes in place.
- `zbuf` must come from `gfx_alloc_z` (initialized to `2147483647`). A zeroed
  depth buffer is not equivalent: it behaves as if every stored depth were 0.
- Readback: length word, then `w*h` signed i32 values. Each value is `0xRRGGBB`
  (the low 24 bits; alpha is not stored). The host expands to RGBA with alpha
  255 for display.
- The public API is these eight functions plus `memory`. This repo's wasm build
  exports all top-level functions, so the artifact also exposes the §2.1 3D
  helpers (including `gfx_line3d` and the two Gouraud polygon functions) plus
  `gfx_blend`, `gfx_canvas_ok`,
  `gfx_edge2`, `gfx_pack`, `gfx_put`, `gfx_tex_sample`, and `heap_reset`;
  the manifest records them
  under `internal_exports` and they are not part of the public ABI. The host
  never calls them; the page calls the §2.1 3D helpers for its live
  showcases. The module has no imports and no string/extern ABI; it is a plain
  wasm module, loadable by any runtime.
- A texture is an ordinary `int` array in the same memory ABI: a 4-byte length
  word followed by `tw*th` packed `0xRRGGBB` values in row-major order. The
  host allocates it with `gfx_alloc` (zeroed) and writes every texel; the
  rasterizer reads it through the handle. There is no separate texture allocator
  or format conversion.

## 4. Pixel and geometry conventions

- Pixel `(x, y)` covers `[x, x+1) x [y, y+1)`; the sample point is the center
  `(x+0.5, y+0.5)`. All geometry is integer, so coverage is computed with
  doubled coordinates `2x+1`, `2y+1`; every comparison is exact integer math.
- Rect: `(x, y)` is the top-left pixel index, `(rw, rh)` are pixel counts. It
  covers `x .. x+rw-1` and `y .. y+rh-1`, clipped to the canvas. Parts outside
  are dropped; an empty intersection draws nothing. Negative `rw`/`rh` is an
  error (`-1`).
- Circle: center `(cx, cy)` is an integer pixel index, `rad` is an integer
  radius. Pixel `(x, y)` is inside iff
  `(2x+1-2cx)^2 + (2y+1-2cy)^2 <= (2*rad)^2`.
  `rad == 0` draws the center pixel. Negative radius is `-1`.
- Line: `(x0, y0)` to `(x1, y1)` are integer pixel indices, inclusive of both
  endpoints, 1 px wide. It uses the standard integer Bresenham algorithm with
  `dx = abs(x1-x0)`, `dy = -abs(y1-y0)`, `sx`/`sy` the unit directions,
  `err = dx + dy`, and at each step plots `(cx, cy)`, then steps x when
  `2*err >= dy` and y when `2*err <= dx` (both may step, producing a diagonal).
  The endpoint is plotted before the loop stops, and pixels outside the canvas
  are skipped by a bounds check (no clipping buffer is written). Coordinates
  outside `[-4096, 4096]` return 0 and write nothing; an invalid canvas
  returns `-1`.
- Triangle: vertices are integer pixel indices. Let
  `area2 = (x1-x0)*(y2-y0) - (y1-y0)*(x2-x0)`. If `area2 == 0`, the triangle
  is degenerate and draws nothing. If `area2 < 0`, vertices 1 and 2 are swapped
  so the signed area is positive (winding normalization).
  For each pixel center in the clipped bounding box, compute the three doubled
  edge functions `e_i` from the (normalized) vertices. An edge is *top-left* if
  it goes downward (`b.y > a.y`) or is horizontal and goes left
  (`b.y == a.y and b.x < a.x`), in doubled coordinates. A pixel is inside iff
  for every edge: top-left and `e >= 0`, or not top-left and `e > 0`. This is
  the standard top-left rule: a shared edge is included by one adjacent
  triangle and excluded by the other, so mesh edges have no seam or double
  cover.
  The bounding box uses pixel indices `minx .. maxx-1`, `miny .. maxy-1`
  (half-integer centers), clipped to the canvas.

### Textured triangles

`gfx_fill_textured_triangle` rasterizes the same integer triangle with the same
top-left coverage, but takes a texture handle and per-vertex texel coordinates.
After winding normalization, `area2 > 0` and the doubled-coordinate edge values
`e0, e1, e2` use `den = 4 * area2`. At a pixel center the affine UVs are

```
u = (u0*e1 + u1*e2 + u2*e0) / den
v = (v0*e1 + v1*e2 + v2*e0) / den
```

Each UV is clamped to `[0, tw-1]` / `[0, th-1]` before interpolation. The
texel is `tx = floor(u)`, `ty = floor(v)`, clamped again, sampled nearest from
`tex[ty*tw + tx]`. Its RGB is source-blended with the destination using the
same source-over formula and per-primitive alpha `a` as the plain primitives.

Limits: `tw`/`th` in `1..256`; vertices in `[-2048, 2048]`; `area2 <=
2000000` (this keeps the 32-bit UV products in range and covers 1280x720). No
perspective-correct interpolation, mipmaps, wrap/repeat modes, or bilinear
filtering yet.

## 5. Depth

- `z` is an integer per primitive; smaller is closer. A pixel is replaced only
  when `z < stored_z` (strict). Equal depth means the earlier primitive wins
  (first painter wins), so output depends on primitive order only through ties.
- `clear` sets every stored depth to `2147483647` (`INT32_MAX`).
- There is no interpolation: `z` is a constant per primitive. No perspective,
  no depth range, no w-buffer.

## 6. Color and alpha

- Per channel, source-over with round-half-up:
  `out = (src*a + dst*(255-a) + 127) / 255`, using truncating integer division
  (all terms are non-negative, so this is floor after the +127 rounding term).
  `a` is the source alpha `0..255`; `a == 255` yields the source exactly.
- The pixel buffer stores packed `0xRRGGBB`; alpha is not stored. The engine is
  source-over only: no blend modes, no destination alpha, no color spaces.

## 7. Limits and invalid input

- Canvas: both dimensions must be `1..2048`; otherwise `clear`/fills return
  `-1` and write nothing. This keeps the doubled-coordinate products and index
  arithmetic inside i32 for the supported geometry.
- Geometry: coordinates, rect extents, circle radii, triangle vertices, and
  line endpoints must be in `[-4096, 4096]`. A value outside that range makes
  the call return `0` and write nothing (it is treated as empty, not as an
  error). Negative rect extents or circle radius are `-1`.
- Textured triangles: `tw`/`th` must be `1..256` (otherwise `-1`); vertices
  must be in `[-2048, 2048]` and `area2 <= 2000000` (otherwise `0`, no write).
  These bounds are tighter than the plain geometry limits because the affine
  UV products are computed in 32-bit integers.
- 3D lines: canvas `1..2048`, coordinates in `[-4096, 4096]`, depths in
  `[1, 4096]`; out-of-range, `z < 1`, `z > 4096`, or fully offscreen input
  returns `0` and writes nothing; an invalid canvas returns `-1`. The line is
  1px wide with per-pixel 1/z interpolation and source-over alpha; there is no
  thickness or polyline/chain support.
- These bounds are the contract; the engine does not use 64-bit integers and
  does not attempt to detect overflow beyond them.

## 8. Determinism and performance model

- No RNG, clock, imports, uninitialized reads, or hash/map iteration: the same
  scene produces the same pixel buffer bytes on every run (verified by two full
  runs and by the browser/oracle hashes).
- Cost: `O(canvas)` per clear plus `O(area)` per primitive. Integer-only, no
  SIMD, no threads. The wasm module is small and has no imports.
- Measured on this build machine (not asserted by the suite): 640x480 with 300
  random primitives ≈ 243 ms/frame (≈4.1 fps); 320x240 with 120 primitives
  ≈ 56.65 ms/frame (≈17.7 fps). These are measurements, not a performance claim
  versus a GPU or a production renderer.

## 9. Verification

- `oracle.py` is an independent Python implementation of this spec (separate
  code, same integer rules). It is not generated from `gfx.svl`.
- `tests/test_gfx.py` compares every pixel (not a checksum) across
  targeted scenes (including six 2D line tests: basics, hand-computed pixel sets,
  tie-heavy slopes, clipping/offscreen, depth/alpha, and limits, plus four
  3D line tests: hand-computed pixel sets, depth/alpha/ties, limits, and fuzz),
  80 seeded fuzz scenes (including line primitives), 40 tie-free triangle
  scenes, 24 seeded textured scenes with hand-computed UV/edge/interior texels,
  non-square textures, UV clamping, depth/alpha, and limits, a 1280x720
  full-canvas textured triangle, 60 seeded 3D fuzz scenes with
  perspective-correct UVs, per-pixel depth interpolation, fan equality,
  wrap/negative UVs, tint, limits, and a 32-vertex cap, 12 seeded 3D line fuzz
  scenes, determinism (two runs), a false-assert canary, and 39 implementation
  mutants — each mutant must be caught by at least one check. A mutant that
  survives is a suite blind spot, not a harmless change. The 3D line mutants
  include tie overwrites, ignoring z1, a +1 depth tie bias, ignoring alpha, and
  a constant 1/z start.
- `build.py` rebuilds the wasm and regenerates `site/expected.json` from the
  oracle; `--check` fails on any drift in wasm, source, page, manifest, or
  expected output.
- `tests/check_site.py` serves `site/` over HTTP and verifies the deployed
  wasm/manifest/page/expected against the build and the oracle (catches stale
  site copies).
- The browser page (`site/index.html`) has four modes: live FPS (400x225
  internal, upscaled; 900 prims at load, including four Gouraud-shaded floor
  light pools) with humanoid enemies, tracers, a first-person pistol/muzzle
  flash, and an ammo/targets/score HUD; live
  Classic PS5-style parallax (1280x720, 357 prims); a checked Demo mode that
  runs the wasm on `scene.json` (42 prims) and compares every pixel to
  `expected.json` with SHA-256 and FNV-1a32; and a Draw mode that paints
  line/rect/circle/triangle primitives with the same wasm (live, not
  oracle-checked). Negative controls (bad expected SHA, bad expected FNV,
  stale wasm manifest) must fail; the expected-sha/fnv controls need the
  checked Demo selected (the page defaults to FPS), and the stale-manifest
  control fails on load. The draw workflow was exercised with clicks/pointer
  events and pixel assertions; the FPS headshot/tracer path was verified with
  a real shot (score 30, one `line3d` tracer, expiring after 0.3 s, no console
  errors). See `docs/browser_check.md`.

## 10. Non-goals and extension

Non-goals: anti-aliasing, meshes/indices (3D polygons are fans of up to 32
vertices, not indexed meshes), polylines/chains (a 2D line and a 3D line are
single segments; chains/polygons are not primitives), text, perspective
for the 2D textured triangle (affine/nearest only), view frustums, mipmaps, normals/specular lighting
(Gouraud shading is per-vertex linear interpolation only),
wrap/repeat sampling for the 2D textured triangle (3D wraps),
bilinear filtering, blend modes, destination alpha, color spaces, canvases
larger than 2048x2048, and geometry outside the ranges above. 3D polygons are
perspective-correct with per-pixel depth; the 2D textured triangle is affine.

To add a primitive:

1. Implement it in `gfx.svl` with the same ABI, limits, and return-code rules.
2. Add it to `oracle.py` with the same integer semantics.
3. Add full-pixel scenes and mutants to `tests/test_gfx.py`; include ties,
   clipping, degenerate cases, and a negative control that mutates the kernel.
4. Add the new `op` to the page's demo and draw switches in `site/index.html`.
5. Run `python3 build.py && python3 tests/test_gfx.py && python3 tests/check_site.py`,
   then refresh the browser page and re-run the positive/negative controls.
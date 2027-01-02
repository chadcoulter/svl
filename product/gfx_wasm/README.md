# SVL graphics engine (wasm)

A small deterministic 2D/3D rasterizer written in [SVL](https://github.com/sudo-ai-git/svl),
compiled to wasm, with an independent Python oracle, a CLI host, and a browser
demo/app. It draws opaque and alpha-blended rectangles, circles, triangles, and
lines into an RGB pixel buffer with an integer depth buffer, and it can rasterize
convex 3D polygons (flat, textured, and Gouraud-shaded with per-vertex colors)
with perspective-correct interpolation.
Every pixel is compared exactly against the oracle — not a checksum of a screenshot.

**Status: implemented and verified.** 47/47 differential checks; 80 seeded 2D fuzz
scenes (including lines), 40 tie-free triangle scenes, 24 seeded textured scenes,
60 seeded 3D fuzz scenes, 12 seeded 3D line fuzz scenes, and 40 seeded 3D Gouraud
fuzz scenes; 43/43 implementation mutants caught (including the 3D
tint/wrap/floor-div/texel-swap/vertex-cap/area-limit/depth-interpolation mutants,
the 3D line mutants for tie overwrites, ignoring z1, a +1 depth tie bias, ignoring
alpha, and a constant 1/z start, and the 4 Gouraud mutants for green/blue swap,
vertex-0-only red, ignored tint, and a vertex-0 depth);
browser FPS showcase at 20 fps with 900 primitives (humanoid enemies, tracers,
first-person pistol, muzzle flash, HUD, and four Gouraud floor light pools),
Demo (checked) PASS on all 921,600 pixels
at 1280x720, Classic showcase at 20 fps with 357 primitives, and a Draw-mode
line/rect/circle/triangle, undo, clear, and load-demo workflow (including the
2-point triangle preview) verified at the primitive and pixel
level; 3 browser negative controls fail as intended; `build.py --check` and
`tests/check_site.py` pass.

This is a rasterization kernel / vertical slice, not a full engine and not a
GPU: no meshes, polylines, text, perspective-correct interpolation for the 2D
triangles (3D polygons are perspective-correct), mipmaps, or anti-aliasing.
Textured triangles use affine UVs and nearest texel sampling; textured 3D
polygons are perspective-correct with per-pixel depth interpolation.

Procedural texture kinds 0-18 live in `gfx.svl` and are mirrored exactly in
`oracle.py`: kinds 0-6 are the original patterns, 7-12 add tiled floor, brick
wall, ceiling panel, wood plank, concrete, and carpet patterns (per-tile
tone, grout/mortar/seam, grain, specks, and bevels), and 13-18 add marble
veins/specks, terrazzo binder/chips, corrugated ribs/rivets/scratches, curtain
folds/weave/stains/fibers, gravel pebble lighting, and roof shingle seams/specks.
The browser FPS room uses kind 7 for the floor, kind 8 for the brick walls,
kind 9 for the ceiling panels, and kind 10 for the wood planks, including the
crate props via a textured-box helper; the checked Demo scene is non-textured,
so its 921,600-pixel baseline is unchanged.

## Layout

```
gfx.svl                 the SVL engine: allocation, clear, rect/circle/triangle/line,
                        textured triangle, 3D line (1/z interpolated), depth, blend,
                        3D polygon/triangle, texture patterns
oracle.py               independent Python implementation of SPEC.md (test oracle)
engine.py               Wasmtime host wrapper: buffer handles, texture upload, scene rendering, pixel readout
host.py                 CLI: render scene.json, diff every pixel vs oracle, write PNG
build.py                build wasm/manifest/expected.json; --check fails on drift
scene.json              the demo scene (1280x720, 42 primitives)
site/                   deployable page + built wasm + manifest + expected.json + scene.json
tests/test_gfx.py       47-check differential suite + 43 mutants + perf measurement
tests/check_site.py     serves site/ and verifies deployed artifacts vs build/oracle
SPEC.md                 API, pixel/geometry rules, limits, determinism, non-goals
docs/browser_check.md   live browser procedure, negative controls, draw workflow, stale-copy trap
```

## Quickstart

```sh
cd product/gfx_wasm

python3 build.py             # compile gfx.svl -> build/gfx.wasm + site/, regenerate expected.json
python3 tests/test_gfx.py    # 47/47 checks (full-pixel diffs, fuzz, mutants)
python3 host.py              # render scene.json, diff vs oracle, write build/frame.png
python3 tests/check_site.py  # serve site/ and verify deployed artifacts vs build/oracle
```

Then serve the built site directory and open it in a browser:

```sh
cd site && python3 -m http.server 8781 --bind 127.0.0.1
# open http://127.0.0.1:8781/?v=1
```

The page defaults to the live **FPS** showcase (a 400x225 internal render,
upscaled to the canvas) and shows `LIVE FPS — …` with a primitive/score count.
The toolbar has four modes:

- **FPS** — live 3D: mouse look, WASD/arrows move, click or ✦ Fire to shoot;
  humanoid enemies (cylinders/spheres with animated limbs) move and respawn,
  hits score (headshots 30, bodies 10), tracers fire from the muzzle, and a
  first-person pistol with recoil/muzzle flash plus ammo/targets/score HUD and
  a vignette are drawn.
- **Classic** — the PS5-style parallax showcase (orbital rings, particles,
  meteor) at 1280x720, live and not oracle-checked.
- **Demo (checked)** — renders `scene.json` and runs the full-pixel oracle
  comparison; must print
  `PASS — SVL wasm engine matches the independent oracle on all 921600 pixels`
  with no console errors.
- **Draw** — starts empty and paints line/rect/circle/triangle primitives with
  the same wasm (drag, or three clicks for a triangle), with color/opacity,
  Undo, Clear, and Demo to re-run the checked comparison. Draw is live and not
  oracle-checked.

`docs/browser_check.md` has the exact steps, the three negative controls, the
observed hashes, and the draw-mode transcript. Serve the built `site/`
directory itself — not a stale copy (see the trap documented there).

## Measured results (this tree)

| Check | Result |
|---|---|
| `build.py --check` | OK: rebuilt wasm matches `build/` and `site/`, 31534 bytes, sha256 `bde3cf5926a15705...`, page sha `a4a4254e601a306d...` |
| Differential suite | 47/47 checks passed |
| Fuzz | 80 seeded 2D scenes (full pixel diff, including line primitives), 40 tie-free triangle scenes vs strict oracle, 24 seeded textured scenes, 60 seeded 3D scenes, 12 seeded 3D line scenes, 40 seeded 3D Gouraud scenes |
| Mutants | 43/43 caught: the 17 original mutants plus textured denominator 3x, UV map swapped, tx off by one, texel coords swapped, alpha ignored, u0 clamp wrong, 3D tint ignored, 3D wrap off by one, 3D floor_div truncation, 3D texel coords swapped, 3D polygon/vertex cap 31, 3D area limit 100k, 3D depth comparison reversed, 3D affine UV (no perspective), 3D inv_z truncation, 3D polygon fan starts at vertex 1, 3D depth uses vertex 0 only, the 3D line mutants tie overwrites / ignores z1 / depth +1 tie bias / ignores alpha / constant iz0, and the 4 Gouraud mutants green/blue swap / vertex-0-only red / ignored tint / vertex-0 depth |
| Determinism | two full runs produce identical buffers/hashes |
| Browser (real page) | default FPS 20 fps / 4222 prims (humanoids/tracers/pistol/HUD + 13 Gouraud floor pools: five ceiling, six sconce, two window, plus a Gouraud aisle, volumetric shafts, locker bank, clock, pull station, wet-floor sign, poster, ceiling fans, break nook, whiteboard, cable ramp, a near-wall doorway, two safety cones, a printer, ceiling access panels/smoke detector/vent, and a blinking far-end strobe, a far-end exit door with hazard stripes and a fire extinguisher, a podium banner/lectern/spotlight, and two far-center ceiling lights, a far-wall clock, extinguisher cabinet, wall emergency light, podium presentation screen, and a fourth humanoid near the podium, two far-end ceiling lights, a brass/cyan floor medallion, and a fifth humanoid, a red carpet with a cyan border along the far aisle, and a far-end threshold mat, a large potted plant at the right-center (7, 14) and a hanging sign above the central aisle (z 15), three ceiling beams, a skylight with glow/shaft, 12 extra dust motes, two additional ceiling fans at (±7.5, 8/20), two more ceiling fans at (±9.5, 12/22), and 20 more dust motes (50 total)); a headshot scores 30 and produces one `line3d` tracer that expires after 0.3 s (0 tracers/0 line3d, no console errors); Demo PASS 921,600 pixels at 1280x720, wasm sha `bde3cf5926a15705…`, page sha `a4a4254e601a306d…`, pixel sha `9190edffd50940b9…`, FNV `0x1fa0ce69`, 42 primitives, no console errors; the live FPS room uses texture kinds 7 (floor), 8 (brick wall), 9 (ceiling panels), and 10 (wood planks, including the crate props via addTexBox) at 64x64; Classic 20 fps / 357 prims; Draw line (100,100)-(300,100), pixel (200,100)=[59,130,246,255], undo returns empty, Demo re-PASS 42 |
| Browser negative controls | stale wasm manifest → FAIL on load (`served gfx.wasm does not match build/manifest.json (stale artifact?)`); bad expected SHA → FAIL in Demo (`pixel mismatch (sha256 DIFF, fnv 0x1fa0ce69 vs 0x1fa0ce69)`); bad expected FNV → FAIL in Demo (`pixel mismatch (sha256 ok, fnv 0x1fa0ce69 vs 0x1fa0ce68)`) |
| `host.py` | OK 1280x720, 353.16 ms, FNV `0x1fa0ce69`, sha prefix `9190edffd50940b9...`, wrote `build/frame.png` |
| `tests/check_site.py` | PASS: served wasm/manifest/page/expected match build and the independent oracle |
| Performance (measured, not asserted) | 2D 640x480 / 300 prims ≈ 171.58 ms/frame (≈5.8 fps); 3D 400x225 / 136 prims ≈ 72.72 ms/frame (≈13.8 fps) |

Performance is measured on this machine with this build; it is not a benchmark
against a GPU or a production renderer, and the suite does not assert it. The
engine is integer-only with no SIMD/threads; 300 large random primitives cover
much of a 640x480 canvas, so the per-primitive cost is dominated by filled
area, not by primitive count alone. The demo scene is 42 primitives, including
a 12-line wireframe box.

Textured triangles are the 2D new primitive: affine UVs, nearest texel sampling,
source-over alpha, and the same depth test. The 3D polygon path adds
perspective-correct UVs and per-pixel depth interpolation, with a fan of up to
32 vertices; it is internal to the build (the page is its only consumer) and is
covered by the `test_3d_*` checks and mutants. The 3D line path adds a single
1px screen-space segment with positive eye depths and per-pixel 1/z interpolation
(used by the FPS tracers); it is internal, covered by the line3d hand-computed/
depth/limits/fuzz checks and mutants, and limited to one segment with z in
[1,4096]. Textured 3D is limited to 256x256
textures, vertices in `[-2048, 2048]` for the textured triangle path, and
`area2 <= 300000` / a 300M UV-product guard to keep the 32-bit math in range;
that covers 1280x720 but not a full 2048x2048 screen. No
perspective-correct interpolation for the 2D textured triangle (affine only),
The Gouraud path adds per-vertex colors interpolated with the same 1/z weights
as the 3D polygons (`polygon3d_gouraud` /
`textured_polygon3d_gouraud`), with a fan of up to 32 vertices and a `cs`
array of 3*n colors; it is internal (covered by the gouraud hand-computed/
depth/textured/limits/fuzz checks and four mutants) and used by the FPS floor
light pools. It has no normals, specular highlights, or mipmaps; shading is
per-vertex linear interpolation only. No
perspective-correct interpolation for the 2D textured triangle (affine only),
mipmaps, wrap/repeat (3D wraps; 2D clamps), or bilinear filtering yet.

## How the browser check works

The page fetches `scene.json`, `expected.json`, `manifest.json`, and `gfx.wasm`
(with `cache: "no-store"`), instantiates the wasm, runs the same primitives the
scene describes, reads the pixel buffer back through the same handles, expands
`0xRRGGBB` to RGBA, and compares the full buffer to `expected.json` with
SHA-256 and FNV-1a32. It fails on any mismatch and on a wasm/manifest hash
mismatch (stale artifact). The expected image is produced by `oracle.py`, not
by the engine, so a browser Demo PASS means the compiled SVL engine matches the
independent oracle on all 921,600 pixels.

The page defaults to the live FPS showcase, so the checked comparison runs only
after Demo (or Load demo from Draw) is selected. The negative controls prove
the page is not vacuously passing: corrupt the expected SHA (FNV still valid),
corrupt the expected FNV (SHA still valid), or stale the wasm manifest while
serving the real wasm — each must fail with a specific reason. The
expected-sha/fnv controls only bite in Demo (the page defaults to FPS and does
not load `expected.json`); the stale-manifest control fails on load.
`docs/browser_check.md` records the exact observed reasons.

The page also has a Draw mode: it starts empty and lets the pointer add
line/rect/circle/triangle primitives (drag, or three clicks for a triangle),
with color/opacity, Undo, Clear, and Demo. Draw mode renders with the same wasm
but is explicitly not oracle-checked; the checked path is Demo, which re-runs
the full-pixel oracle comparison on load and when returning. The draw workflow
was exercised with real clicks and synthetic PointerEvents (raw CDP mouse
events were wedged in this environment) and verified the committed primitives
and canvas pixels; returning to Demo re-PASSed all 921,600 pixels.
`docs/browser_check.md` has the transcript.

## Reproducibility, build drift, and repository state

- `build.py` regenerates `build/gfx.wasm`, `site/gfx.wasm`, both manifests,
  `site/scene.json`, and `site/expected.json` (the last from the independent
  oracle) from `gfx.svl` + `scene.json`. `build.py --check` rebuilds in memory
  and fails on any drift: wasm bytes, source hash, page hash, manifest hash, or
  expected image.
- `tests/check_site.py` serves `site/` on an ephemeral port and checks the
  deployed wasm/manifest/page/expected against the build and the oracle, so a
  stale site copy fails in CI without a browser.
- Repository state: `product/gfx_wasm/` is new and **uncommitted** in this
  working copy (`git status` shows `?? product/gfx_wasm/`). The build and site
  artifacts are present (`build/gfx.wasm` 29124 bytes, `build/frame.png`,
  `site/*`), and every one is reproducible with `python3 build.py` and guarded
  by `--check`/`check_site.py`. This is the “uncommitted but exercising”
  state, not “absent”; I did not commit because the repo has unrelated
  uncommitted work from other tasks. Commit it when you want the deliverable
  tracked.
- `build/manifest.json` distinguishes `public_api` (the eight-function 2D ABI:
  `gfx_alloc`, `gfx_alloc_z`, `gfx_clear`, `gfx_fill_rect`, `gfx_fill_circle`,
  `gfx_fill_triangle`, `gfx_fill_textured_triangle`, `gfx_line`) from
  `internal_exports` (helpers plus the 3D polygon/triangle/Gouraud and 3D line
  functions the page uses, because this build exports all top-level functions)
  call only the listed surface, and the manifest records the rest. The wasm has
  a rebuild path and a drift check; there is no unverified prebuilt binary claim.

## Limits / non-goals

- Integer geometry only: vertices are integer pixel indices, no subpixel
  coordinates, no perspective/interpolation for the 2D triangle, no anti-aliasing.
  Shared edges use the top-left rule (each edge is top-left for exactly one
  adjacent triangle). 3D polygons use perspective-correct interpolation and a
  per-pixel depth.
- No meshes/indices or polylines (a 2D line and a 3D line are single segments;
  chains/polygons are not primitives), text, blend modes, destination alpha, or
  color spaces.
  Source-over alpha only, per channel, round half up.
- Canvas is capped at 2048x2048 and geometry at `[-4096, 4096]` to keep the
  integer arithmetic in i32; out-of-range geometry returns 0 and writes
  nothing, invalid canvas/negative extent returns `-1`. 3D polygons fan from
  vertex 0 with up to 32 vertices; each triangle must keep `area2 <= 300000`,
  and textured 3D adds a 300M UV-product guard.
- Performance is a measurement, not a target; no claim of speedup versus a
  GPU or the incumbent (there is no incumbent renderer in this repo).
- 3D lines (`gfx_line3d`) are single 1px screen-space segments with positive
  eye depths: coordinates in `[-4096, 4096]`, depths in `[1, 4096]`, canvas
  `1..2048`; out-of-range, `z < 1`, `z > 4096`, or fully offscreen input is a
  quiet no-op (`0`), and an invalid canvas returns `-1`. They interpolate 1/z
  per pixel and use the same strict depth test/alpha blend as the 3D polygons;
  there is no thickness or polyline/chain support.
- Gouraud polygons (`polygon3d_gouraud` /
  `textured_polygon3d_gouraud`) take 3..32 vertices, a `cs` array of 3*n
  per-vertex colors, and the same `area2 <= 300000`, z > 0, coordinate
  `[-4096, 4096]`, canvas `1..2048`, and 256x256 texture limits as the flat
  3D polygons; invalid input returns 0 (no write) and an invalid canvas
  returns -1. The textured variant adds the 300M UV-product guard. Shading is
  per-vertex linear interpolation with 1/z weights; there are no normals,
  specular highlights, or mipmaps.
- The engine is a kernel: the host owns buffers, the scene, and presentation.
  The browser page is a small application shell (live FPS with humanoid enemies,
  tracers, a pistol viewmodel and HUD; the Classic showcase; checked Demo; and
  Draw), not a full app; the Demo path remains the oracle-bound path.

## Extending

The line primitive is the worked example: `gfx.svl` `line`, `oracle.fill_line`,
`test_line_basics/handcomputed/ties/clipping/depth_alpha/limits`, seven line
mutants (ties, error, bounds, put offset, skipped start/end), the hand-computed
oracle test, and the 12-line wireframe box in `scene.json`. The Draw mode uses
the same line primitive. The 3D line is the newest worked example: `gfx.svl`
`line3d`, `oracle.fill_line3d`, the `test_line3d_handcomputed/depth/limits/fuzz`
checks, and the five 3D line mutants (tie overwrites, ignores z1, depth +1 tie
bias, ignores alpha, constant iz0); the FPS tracers use it. The 3D polygon path
is the second worked example:
`fill_polygon3d`/`fill_textured_polygon3d` in `gfx.svl`, the matching
`oracle.fill_polygon3d`/`fill_textured_polygon3d`, the `test_3d_*` checks
(hand-computed affine/perspective, depth interpolation, fan equality, wrap,
limits, fuzz), and their mutants. The Gouraud path is the newest worked
example: `fill_triangle3d_gouraud`/`fill_polygon3d_gouraud`/
`fill_textured_triangle3d_gouraud`/`fill_textured_polygon3d_gouraud` in
`gfx.svl`, the matching oracle functions, the
`test_gouraud_handcomputed/depth/textured_handcomputed/limits/fuzz` checks, and
the four Gouraud mutants (green/blue swap, vertex-0-only red, ignored tint,
vertex-0 depth); the FPS floor light pools use it.

To add another primitive, implement it in `gfx.svl` (same ABI/limits/return
codes), add it to `oracle.py`, add full-pixel scenes and mutants to
`tests/test_gfx.py`, add it to the page's demo/draw switches in
`site/index.html`, then run `python3 build.py && python3 tests/test_gfx.py && python3 tests/check_site.py`
and refreshing the browser. See `SPEC.md` §10 for the contract and the
negative-control requirement.
# Browser check (and the stale-copy trap)

The browser page is a separate artifact from the Wasmtime backend: it supplies
the JS glue, wasm linear memory, and the DOM canvas, and it must be checked in
a real browser. This document has the exact procedure, the negative controls,
and the observed results.

## What the page checks

`site/index.html` fetches `scene.json`, `expected.json`, `manifest.json`, and
`gfx.wasm` (all with `cache: "no-store"`), instantiates the wasm, and checks
the served wasm against `manifest.wasm_sha256` on load. The checked Demo mode
then renders `scene.json`, reads the pixel buffer back through the same
handles, expands `0xRRGGBB` to RGBA, and compares the full buffer to
`expected.json` with SHA-256 and FNV-1a32. Any mismatch, stale wasm, or
console error is a failure.

The page has four modes. It defaults to the live FPS showcase (400x225
internal, upscaled; 4222 prims at load, including thirteen Gouraud floor light
pools (five ceiling, six sconce, two window), a Gouraud central aisle, and
the new dressing: a tiered podium with a cyan screen, wainscot
panels/baseboards/chair rail, ceiling beams and a hanging lamp, a far-end
colonnade with EXIT sign and alarm, wall sconces, floor expansion joints, a
rug, extra barrels/crates/debris, pillar bases/capitals, side windows with a
skyline, a workstation with a glowing monitor, a vending machine, a water
cooler, planters, a door, sconce/window light pools, ambient dust, volumetric
light shafts, a locker bank, a wall clock, an alarm pull station, a wet-floor
sign, a wall poster, ceiling fans, a break nook, a whiteboard, and a cable ramp, a near-wall doorway, two safety cones, a printer, ceiling access panels/smoke detector/vent, and a blinking far-end strobe, a far-end exit door with hazard stripes and a fire extinguisher, a podium banner/lectern/spotlight, and two far-center ceiling lights, a far-wall clock, extinguisher cabinet, wall emergency light, podium presentation screen, and a fourth humanoid near the podium, two far-end ceiling lights, a brass/cyan floor medallion, and a fifth humanoid, a red carpet with a cyan border along the far aisle, and a far-end threshold mat, a large potted plant at the right-center (7, 14) and a hanging sign above the central aisle (z 15), three ceiling beams, a skylight with glow/shaft, 12 extra dust motes, two additional ceiling fans at (±7.5, 8/20), two more ceiling fans at (±9.5, 12/22), and 20 more dust motes (50 total)), which is not oracle-checked. The live room uses texture kinds 7 (floor), 8 (brick wall), 9 (ceiling panels), and 10 (wood planks, including the crate props via addTexBox) at 64x64 with a 64-unit UV scale; the checked Demo scene remains non-textured. The FPS
showcase has humanoid enemies (cylinders/spheres with animated limbs), tracers,
a first-person pistol with recoil/muzzle flash, an ammo/targets/score HUD, a
vignette, and thirteen warm/cool Gouraud floor light pools under the ceiling
lights, sconces, and windows plus a Gouraud central aisle. **Demo (checked)** renders `scene.json` (42 prims) and runs the
full-pixel oracle comparison. **Classic** is the PS5-style parallax showcase at
1280x720 (357 prims), live and not oracle-checked.
**Draw** starts empty and paints line/rect/circle/triangle primitives with the
same wasm (drag, or three clicks for a triangle), with color/opacity, Undo,
Clear, and Demo; Draw is live and not oracle-checked, while Demo re-runs the
comparison. The draw workflow was exercised with real clicks and synthetic
PointerEvents (raw CDP mouse events were wedged in this environment) and
verified the committed primitives and canvas pixels.

## Prerequisites

- `python3` and a built `site/` (`python3 build.py`).
- A browser. This environment had no Chrome/Chromium binary or Playwright/Selenium
  on `PATH`; the check was driven through the browser automation tool. With a
  normal browser or driver, the same steps apply (open the URL, wait for the
  result line, inspect the console).

## Procedure

1. Build and regenerate the deployed artifacts:

   ```sh
   cd product/gfx_wasm
   python3 build.py
   ```

2. Serve the built `site/` directory itself. Do not serve a stale copy:

   ```sh
   cd site
   python3 -m http.server 8781 --bind 127.0.0.1
   ```

3. Open `http://127.0.0.1:8781/?v=1` (the query string is a cache-buster).
   The page opens on the live FPS showcase: wait for the result line to show
   `LIVE FPS — …`, and check the info panel for the wasm sha, 400x225
   internal canvas, primitive/score counts, and the controls. The console
   should have no errors. Then click **Demo (checked)** and wait for:

   ```
   PASS — SVL wasm engine matches the independent oracle on all 921600 pixels
   ```

   The info panel should show the wasm sha `bde3cf5926a15705…`, the page sha
   `a4a4254e601a306d…`, the engine pixel sha `9190edffd50940b9…`, FNV
   `0x1fa0ce69`, the same oracle values, the export list (including the internal
   `gfx_line3d` and the two Gouraud polygon functions), and canvas `1280x720`.
   The demo scene is 42 primitives, including a 12-line wireframe box. Use
   **Classic** for the parallax showcase (expected `LIVE SHOWCASE — … fps` with
   ~357 primitives) and **Draw** to paint; Demo re-runs the checked comparison
   when selected or when Load demo is used. On **FPS** the result line should
   read `LIVE FPS — 20 fps · 4222 prims · score 0` at load; a headshot scores 30
   and leaves one `line3d` tracer that expires after ~0.3 s.

4. Run the negative controls. Each must fail with the stated reason. Use fresh
   copies of `site/` so the positive page is not affected:

   ```sh
   rm -rf /tmp/negA /tmp/negB /tmp/negC
   cp -r site /tmp/negA
   cp -r site /tmp/negB
   cp -r site /tmp/negC
   ```

   - **Stale wasm manifest** (`/tmp/negB`): set `manifest.json`'s
     `wasm_sha256` to 64 zeros, leave `gfx.wasm` valid. Serve `/tmp/negB` on
     port 8782. Expected on load: `FAIL: served gfx.wasm does not match
     build/manifest.json (stale artifact?)`.
   - **Bad expected SHA** (`/tmp/negA`): set `expected.json`'s
     `pixel_sha256` to 64 zeros, leave `fnv1a32` valid. Serve `/tmp/negA` on
     port 8783, load it, then click **Demo (checked)** (the page defaults to
     FPS and does not read `expected.json` until Demo). Expected:
     `FAIL: pixel mismatch (sha256 DIFF, fnv 0x1fa0ce69 vs 0x1fa0ce69)` —
     the SHA check catches it even though FNV matches.
   - **Bad expected FNV** (`/tmp/negC`): xor `expected.json`'s `fnv1a32` by 1,
     leave the SHA valid. Serve on 8784, load, click Demo. Expected:
     `FAIL: pixel mismatch (sha256 ok, fnv 0x1fa0ce69 vs 0x1fa0ce68)` — the
     FNV check catches it.

   (Start each directory with `python3 -m http.server <port> --bind 127.0.0.1`
   from its parent, or use any static server.)

5. Automated deployment check (no browser needed):

   ```sh
   python3 tests/check_site.py
   ```

   It serves `site/` on an ephemeral port, fetches every artifact the page
   loads, and verifies the wasm/manifest/page/expected against the build and
   the independent oracle. Expected:
   `PASS: served site matches build, manifest, and the independent oracle`.

## Observed results (this run)

| Served | Tamper | Result |
|---|---|---|
|| real `site/` on 8781 | default FPS | `LIVE FPS — 20 fps · 4222 prims · score 0`, 400x225 internal, humanoid/tracer/pistol/HUD scene plus 13 Gouraud floor pools (five ceiling, six sconce, two window), a Gouraud aisle, and the new dressing (windows/skyline, workstation, vending machine, water cooler, planters, door, sconce/window pools, dust, volumetric shafts, locker bank, clock, pull station, wet-floor sign, poster, ceiling fans, break nook, whiteboard, cable ramp, a near-wall doorway, two safety cones, a printer, ceiling access panels/smoke detector/vent, and a blinking far-end strobe, a far-end exit door with hazard stripes and a fire extinguisher, a podium banner/lectern/spotlight, and two far-center ceiling lights, a far-wall clock, extinguisher cabinet, wall emergency light, podium presentation screen, and a fourth humanoid near the podium, two far-end ceiling lights, a brass/cyan floor medallion, and a fifth humanoid, a red carpet with a cyan border along the far aisle, and a far-end threshold mat, a large potted plant at the right-center (7, 14) and a hanging sign above the central aisle (z 15), three ceiling beams, a skylight with glow/shaft, 12 extra dust motes, two additional ceiling fans at (±7.5, 8/20), two more ceiling fans at (±9.5, 12/22), and 20 more dust motes (50 total)), no console errors |
| real `site/` on 8781 | FPS headshot/tracer | aim at target 0 head, fire: score 30, 1 `line3d` tracer in `buildFPS()`, clean `rasterize3d`; after 0.3 s: 0 tracers/0 line3d, no console errors |
|| real `site/` on 8781 | Demo (checked) | PASS — 921,600 pixels; wasm sha `bde3cf5926a15705…`; page sha `a4a4254e601a306d…`; pixel sha `9190edffd50940b9…`; FNV `0x1fa0ce69`; 42 primitives; no console errors |
| real `site/` on 8781 | Classic | `LIVE SHOWCASE — 20 fps · 357 primitives`, 1280x720, no console errors |
| real `site/` on 8781 | Draw: line (100,100)-(300,100), rect (80,80)-(180,140), circle (300,200)-(360,200), triangle (100,300),(250,300),(175,420), undo, clear, load demo | Draw committed 4 primitives; pixels [59,130,246,255] at (200,100), (100,100), (300,200), (175,360); a 2-point triangle preview rendered with no console error; Undo returned to 3, Clear to 0, Demo re-PASSed 42 (pixel sha `9190edffd50940b9…`, FNV `0x1fa0ce69`) |
| `/tmp/negB` on 8782 | manifest wasm SHA zeroed | FAIL on load — `served gfx.wasm does not match build/manifest.json (stale artifact?)` |
| `/tmp/negA` on 8783 | expected SHA zeroed | after Demo: `pixel mismatch (sha256 DIFF, fnv 0x1fa0ce69 vs 0x1fa0ce69)` |
| `/tmp/negC` on 8784 | expected FNV xor 1 | after Demo: `pixel mismatch (sha256 ok, fnv 0x1fa0ce69 vs 0x1fa0ce68)` |

`tests/check_site.py` passed with wasm sha `bde3cf5926a15705c9802578717531b1…`,
expected sha `9190edffd50940b98efc3fb0473afdf6a099a907ce7813315964c151e775307c`,
page sha `a4a4254e601a306d4a4d…`,
and build `gfx.wasm` 31534 bytes.

### Draw-mode verification (this run)

With the page in Demo (PASS), the workflow was:

1. Draw → empty; Line; drag (100,100)-(300,100) → one line, pixel (200,100)=[59,130,246,255].
2. Rect; drag (80,80)-(180,140) → rect x=80, y=80, w=100, h=60; pixel (100,100)=blue.
3. Circle; drag (300,200)-(360,200) → circle (300,200,r60); pixel (300,200)=blue.
4. Triangle; click (100,300), (250,300), (175,420) → triangle; pixel (175,360)=blue.
   A pointermove after the second point previews the two open edges without
   error (the 2-point preview branch); the third click commits.
5. Undo → 3 prims; Clear → 0; Demo → PASS, 42 prims, pixel sha `9190edffd50940b9…`, FNV `0x1fa0ce69`, no console errors.

The drag events were synthetic PointerEvents dispatched to the canvas (the
browser tool's raw CDP `Input.dispatchMouseEvent` timed out in this environment);
the page's real pointer handlers and the same wasm were exercised. Clicks used
the harness mouse. The demo self-check is the oracle-bound path; Draw mode is
live by design.

### FPS tracer/viewmodel verification (this run)

With the page on FPS at 20 fps / 4222 prims (including 13 Gouraud floor pools: five ceiling, six sconce, two window, plus a Gouraud aisle and the new dressing — windows/skyline, workstation, vending machine, water cooler, planters, door, sconce/window pools, dust, volumetric shafts, locker bank, clock, pull station, wet-floor sign, poster, ceiling fans, break nook, whiteboard, cable ramp, a near-wall doorway, two safety cones, a printer, ceiling access panels/smoke detector/vent, and a blinking far-end strobe, a far-end exit door with hazard stripes and a fire extinguisher, a podium banner/lectern/spotlight, and two far-center ceiling lights, a far-wall clock, extinguisher cabinet, wall emergency light, podium presentation screen, and a fourth humanoid near the podium, two far-end ceiling lights, a brass/cyan floor medallion, and a fifth humanoid, a red carpet with a cyan border along the far aisle, and a far-end threshold mat, a large potted plant at the right-center (7, 14) and a hanging sign above the central aisle (z 15), three ceiling beams, a skylight with glow/shaft, 12 extra dust motes, two additional ceiling fans at (±7.5, 8/20), two more ceiling fans at (±9.5, 12/22), and 20 more dust motes (50 total)),
aiming at target 0's head and firing produced score 30, one `line3d` tracer in
`buildFPS()`, and a clean `rasterize3d` frame; after `updateFps(0.3)` the tracer
expired (0 tracers, 0 line3d), with no console errors. The scene shows humanoid
enemies (cylinders/spheres, animated limbs), a lower-right pistol with
recoil/muzzle flash, an ammo/targets/score HUD, a vignette, and four Gouraud
floor pools. The FPS page uses the new internal `gfx_fill_polygon3d_gouraud`
export for the pools and `gfx_line3d` for the tracer; the Demo/Classic/Draw
paths do not depend on the Gouraud pools (the Demo is the checked 2D scene).

## The stale-copy trap (why this matters)

An earlier check served a stale copy of the site at `/tmp/gfx_pos`. That copy's
`expected.json` had a correct `fnv1a32` but a zeroed `pixel_sha256` (all
zeros), so the page correctly failed with `sha256 DIFF, fnv … same` even
though `build/` was current. The build was not at fault; the served directory
was. This is the class of deployment failure that `build.py --check` and
`tests/check_site.py` exist to catch: the page is only as fresh as the
directory it is served from, and a manifest/expected pair can be partially
stale.

Rules that follow:

- Always serve the built `site/` directory (or rebuild/copy it immediately
  before serving), not an old copy.
- After changing `gfx.svl`, `scene.json`, or `site/index.html`, run
  `python3 build.py` and then `python3 build.py --check`; the manifest binds
  the wasm, source, page, and expected image.
- Use the cache-buster query / `cache: "no-store"` when re-testing after a
  rebuild; a browser can otherwise serve an old page or expected file.
- If a page fails with `sha256 DIFF` but the same FNV, suspect a stale or
  partially updated `expected.json`, not the engine. Regenerate and re-serve.
- Remember the page defaults to FPS: `expected.json` is only loaded in Demo,
  so a stale expected file will not fail on the live showcase.

## Troubleshooting

- `stale artifact?` → rebuild, re-serve the built `site/`, and compare
  `manifest.wasm_sha256` with the served `gfx.wasm`.
- Pixel mismatch with equal FNV → stale/mixed `expected.json`; run
  `python3 build.py` and serve the fresh `site/`, and make sure Demo is the
  active mode (the FPS/Classic modes do not compare pixels).
- PASS but the image looks old → hard reload / use a new query string; the
  page now fetches with `cache: "no-store"`.
- Blank canvas/JS error → check the console, serve over `http://` (not
  `file://`), and confirm the page and wasm are from the same build. The page
  fetches bytes and calls `WebAssembly.instantiate`, so the wasm MIME type is
  not critical for this page; a static host should still serve it as
  `application/wasm` for other consumers.
- If a browser driver is available, the same assertions can be automated: wait
  for `#result` to contain `PASS` (or for a negative control to contain
  `FAIL`), and capture `#info`/console errors. The browser tool used here
  reported no console errors on the positive page.
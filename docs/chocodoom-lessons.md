# Chocodoom: lessons learned

Status: the app has been removed from `qmesh_studio` (source, generator, wasm, capture
frames, desktop entry, shell builtin, help text, CSS). This file is the record that
survives the deletion. It is a build/verification write-up, not a preserved asset: the
SVL and its generator were deleted, so the build cannot be regenerated from this repo
without rewriting the SVL. Everything below was observed on this machine, not recalled.

## 1. What it was

A hand-written SVL module (`chocodoom.svl`, 17,917 B) that raycasts a simple scene into a
320×200 framebuffer and advances on a key bitmask. It was generated once by
`build_doom.py` (19,311 B), which also carries the 3×5 font table for ASCII 32–95 that
the renderer draws with. The wasm shipped to the browser as `site/chocodoom.wasm`
(25,155 B) and was driven by `makeChocodoom()` in `site/qminsky_os.js`, registered as an
app, listed on the desktop, callable as a shell command, and described in the shell
help. Build of record:

```
python3 build.py --source chocodoom.svl --out site/chocodoom.wasm \
  --heap-base 0x41000 --memory-pages 32 --reset-heap-each-step
```

## 2. The fixed heap base is not optional

The framebuffer lives at the bottom of linear memory: 320×200 little-endian RGBA =
256,000 B = `0x3E800`, read by JS as `new Uint32Array(memory.buffer, 0, 64000)`.
A meta/status word sat at 261,664 (`0x40000`). The SVL compiler's default heap base is 0,
so the bump allocator reused the framebuffer and static map/font data as per-frame
text temporaries: the scene was being drawn over itself every step. Starting the heap
at `0x41000` put it above the static data and is what made the raycaster usable at all.
Any future build that renders into linear memory at a fixed offset needs the same
treatment; leaving the default heap base is the failure mode, not an optimization detail.

## 3. The heap-reset splice: three failures, one pattern that works

Lesson: in WAT, every `(local …)` declaration must precede every body instruction.
"Insert the call at the top of the function" therefore means after the entire contiguous
run of `    (local ` lines — not after the header, and never at file start.

- Insert right after the header, before the locals:
  `wat2wasm: unknown operator or unexpected token --> <anon>:6259:6 (local $__base202 i32)`
- Prepend to the file as the first line:
  `expected '(' --> <anon>:1:5`
- Worked: split the WAT on the exact header
  `  (func $chocodoom$step (type $t2) (param $g i32) (param $keys i32)\n`,
  advance past every line starting with `    (local `, insert `    call $heap_reset`,
  re-concatenate. Two guards were required: `RuntimeError` if the header is absent, and
  `RuntimeError` if there is no body after the locals.

The header string is compiler-derived (function name, type index `$t2`, parameter names).
It is brittle by construction: a different compiler version can rename or re-parameterize
the function and the splice stops matching. The right failure is loud — a skipped splice
silently ships the unbounded-heap build, which is worse than a broken one. If this
pattern is ever needed again, replace the string match with a real WAT transform
(wasmparser/wast rewrite) rather than an index into regenerated text.

## 4. The reset is semantically a no-op, which is why it was acceptable as a stopgap

The heap is a pure bump allocator inside a pure function: nothing legitimate carried
state across `step()` calls except the game's own globals. So zeroing the heap at the top
of each step changes no observable result. Verified by rebuilding with and without the
splice and comparing meta words and framebuffer hashes over the same key sequences:
initial `fe52e3ab6381`, after 100×forward `6adebfdcf60e`, after 100×E `48ea32c4b1d8` —
identical before and after the reset. 20,000 steps with the reset stay at 32 memory
pages; without it the same runs grew 32 → 52 pages. The growth cause was not proven
(allocator growth/leak, not something deliberate); the reset bounds the symptom and
masks the cause. If the raycaster returns, fix the allocator — a per-step reset in the
build script is a harness patch, not a fix in the language or runtime.

## 5. Cost measured on this machine (wasmtime)

| run | 20,000 steps | notes |
|---|---|---|
| no keys | 4.56 s | baseline |
| key 32 (turn) | 4.81 s | |
| key 3 (A/left) | 4.72 s | |
| key 1 (W/forward) | 28.83 s | ~6× : forward fills the screen every step |
| 255 keys, 10,000 steps | 2.28 s | all keys held |

Cost scales with pixels touched, not with step count alone. Forward at 28.8 s / 20k is
~1.4 ms per step, which is why the browser reported `fps: 1` on a 33 ms timer — the
timer plus the JS framebuffer copy dominates, not the wasm call.

## 6. What was verified, and what was not

Verified by execution: key codes (1 forward, 2 back, 4 left, 8 right, 16 turn −60°,
32 turn +100°, 64 fire, 128 restart); heading units (100×32 → heading 100,
100×16 → heading 300 = −60°); framebuffer offset; memory page count; reset
no-op by hash.

Not verified: the look of the scene. The vision tool returned `404` for local files and
`unsafe or private URL` for the localhost server, repeatedly, so no visual read was ever
obtained. Canvas statistics (mean 26.13, std 23.05, 32,642 non-black pixels of 64,000)
prove non-uniform, non-black output — they do not prove the image is correct. A
screenshot is not evidence when nobody looked at it.

Anomaly left unresolved: 100×forward and 100×Q produced the same frame hash
(`6adebfdcf60e`). I never explained it — scene symmetry, a stale framebuffer, or a
key-handling bug all remain possible. That unexplained collision was one of the reasons
to scrap the app rather than ship it.

## 7. Removal discipline (reusable for any "scrap X" request)

- Enumerate references before deleting: case-insensitive grep for the name across the
  tree, skipping binary matches, then a second grep for the product name and for the
  generic terms ("doom", "raycaster"). Expect help text, shell builtins, desktop/app
  registry, CSS, build scripts, tests and docs — several independent places, not one.
  Here it was exactly five files, and the registry entry plus the desktop entry were
  separate code paths that both needed removal.
- Check tracking before choosing a deletion method: `git ls-files <path>`. Nothing
  chocodoom-related was tracked, so deletion was plain file removal; `git rm` would have
  failed, and no tracked file needed a revert. Scoping with
  `git status --porcelain -- <path>` before and after proves the rest of the tree moved
  only by other work.
- Check build wiring (`Makefile`, `verify.py`, `.gitignore`) for hidden dependencies.
  There was none — no chocodoom target — but the generic build script must not retain
  chocodoom-only flags. A `--reset-heap-each-step` that raises
  `RuntimeError("chocodoom$step function header not found")` on every future build is a
  landmine; dead flags with product-specific error messages should go with the app.
- Delete build outputs as well as sources: `.wasm`, screenshots, capture frames,
  intermediate `.wat`. A stale artifact next to a removed source is how the next person
  rebuilds the wrong thing.
- Write the record before or with the deletion, never after. The moment the source is
  gone, "what did this do and how was it built" exists only in this file.

## 8. Exact removals (at the time of deletion)

Files removed:

- `chocodoom.svl` (the SVL source, with its `$heap_reset` and heap init)
- `build_doom.py` (19,311 B; the generator; its docstring also pointed at
  `examples/chocodoom.svl`, a path that never existed — the file lived in the project root)
- `site/chocodoom.wasm`, `site/chocodoom_shot.png`
- `site/_frames/` (the capture frames plus the two intermediate WAT dumps)

Edits:

- `site/qminsky_os.js` — removed `makeChocodoom()` (about 150 lines, including the
  `chocodoom$step` interval, key listeners, restart and cleanup), the desktop icon
  entry, the `appRegistry.set('chocodoom', …)` block, the shell builtin
  (`chocodoom:` → `launch('chocodoom')`), and the help-text line.
- `site/qminsky_os.css` — removed the `/* ---------- chocodoom ---------- */` block
  (`.doom-app`, `.doom-top`, `.doom-title`, `.doom-sub`, `.doom-wrap`, `.doom-canvas`,
  `.doom-hud`, `.doom-hud b`).
- `build.py` — dropped `--heap-base`, `--memory-pages` and `--reset-heap-each-step`,
  the `$heap_reset` substitution, and the `$chocodoom$step` marker splice, leaving a
  plain "compile qmesh.svl, export all functions, emit wasm" build so `make build`
  still works for the studio.

`README.md`, `verify.py`, `Makefile`, `.gitignore` and `site/qminsky_os.html` had no
chocodoom references and were left alone. No credentials, keys or tokens were
introduced or exposed at any point.
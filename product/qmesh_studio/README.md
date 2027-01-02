# MZI Studio

A browser studio for 4-mode, 6-MZI photonic meshes. It compares:

- **Target** — an exact real SO(4) matrix at six synthesis angles.
- **Table** — the same mesh compiled by SVL to the shipped 129-point Q10000
  0..π table, run in WebAssembly.
- **Qsim** — an ideal single-photon f32 mesh at the same six table indices.

All three 4x4 amplitude matrices are computed by the compiled SVL module in
the browser. The page also shows the six-MZI program, a selected-cell error
heatmap, unitarity/basis-sum metrics, and a numeric cell inspector.

The product is a simulation surface, not a chip model: no loss, drift,
fabrication tolerance, or hardware characterization is claimed.

## Build and run

From the repository root:

```bash
cd product/qmesh_studio
make all          # build wasm, regenerate presets, run verify.py
make serve        # proxy :8000 + workgroup server :8765; open /qminsky_os.html
```

Then open <http://127.0.0.1:8000/>. The page must be served over HTTP; the
wasm and preset JSON are fetched, so `file://` will not work.

The underlying commands are:

```bash
python3 build.py                 # qmesh.svl -> site/qmesh_studio.wasm
python3 generate_presets.py      # exact/real synthesis + table search -> site/presets.json
python3 verify.py                # wasm vs integer model, exact target, identity, negative control
```

`build.py` defaults to `site/qmesh_studio.wasm`; `generate_presets.py`
defaults to `site/presets.json`; `verify.py` defaults to both. Pass
`--out`/`--wasm`/`--presets` to override.

The SVL source is `qmesh.svl`. The build runs the SVL compiler's
verification gate, emits the WAT, converts it with Wasmtime, and exports the
two kernels:

- `qmesh_studio_table4(buf, t0..t5)` — integer Q10000 table mesh.
- `qmesh_studio_qsim4(buf, t0..t5)` — ideal real f32 mesh.

The page feeds the six table indices, calls each kernel once per one-photon
input basis (4 bases), and assembles the 4x4 matrix from the four
one-photon columns. The table input buffer is a 4-int length header plus the
Q10000 basis amplitudes; the qsim buffer is the same layout for the 16
amplitudes. Both live in the last 64 KiB of the module's 16-page memory,
above the module allocator.

## The model

Six MZIs act on the mode pairs

```
(0,1) (2,3) (1,2) (0,1) (2,3) (1,2)
```

with real rotations `[[c,-s],[s,c]]`. A table index `t` means
`θ = t/128·π`; the shipped table has 129 points over 0..π. The SVL table
kernel applies truncating integer Q10000 division, so the table output is
the fixed-point mesh, not the ideal real mesh.

For each preset, `presets.json` stores both the exact synthesis angles and
the six table indices chosen by `generate_presets.py`:

- `target` — the exact real SO(4) at the synthesis angles.
- `angles` — the exact synthesis angles in radians.
- `indices` — the best 129-point table approximation.
- `table_err` — the generator's table error diagnostic.

The studio reports three different errors because they answer different
questions:

| Metric | Meaning |
|---|---|
| `tableTarget` | `max |table − target|`: index quantization plus Q10000 rounding. |
| `qsimTarget` | `max |qsim − target|`: index quantization only; qsim uses the same six indices and ideal f32 trig. |
| `tableQsim` | `max |table − qsim|`: Q10000 fixed-point rounding only, no index quantization. |

For a 50/50 splitter, the synthesis angle is exactly π/4, which is index 32,
so the index-quantization terms vanish: `tableTarget ≈ tableQsim ≈ 6.8e-6`
and `qsimTarget ≈ 1.2e-8`. For the 0.90 rad phase plate, the nearest index
is 37 (θ ≈ 0.908 rad), so the index-quantization term is the dominant
`~6.4e-3`; the fixed-point term is only `~4.6e-5`. This is the distinction
the studio is meant to make visible.

`tableUnit`/`qsimUnit` are the max deviation of `MᵀM` from identity;
`probDev` is the max basis-probability-sum deviation. `targetRepro` is the
exact-real reconstruction of the embedded target from the six synthesis
angles (a data check, not a hardware quantity).

## Presets and measured results

The studio ships three named presets (50/50 splitter, phase plate, two-mode
mixer) and four random real SO(4) targets generated with a fixed seed. The
current verified run:

```
preset     idx                       table-tgt   qsim-tgt     fixed   model d
splitter   [32, 0, 0, 0, 0, 0]        6.78e-06   1.21e-08  6.77e-06  0.00e+00
phase      [0, 37, 0, 0, 0, 0]        6.41e-03   6.38e-03  4.64e-05  0.00e+00
mixer      [0, 0, 32, 0, 0, 0]        6.78e-06   1.21e-08  6.77e-06  0.00e+00
random1    [113, 85, 82, 71, 107, 87]   6.53e-03   6.65e-03  1.48e-04  0.00e+00
random2    [95, 38, 47, 89, 93, 89]    6.77e-03   6.61e-03  2.11e-04  0.00e+00
random3    [70, 51, 21, 25, 121, 1]    8.25e-03   8.35e-03  1.45e-04  0.00e+00
random4    [70, 23, 89, 105, 89, 96]   8.57e-03   8.45e-03  1.40e-04  0.00e+00
identity: table maxdiff 0.00e+00, qsim maxdiff 0.00e+00
negative control: perturbed index changes output: True
RESULT OK (7 presets, identity, negative control)
```

The random presets are the four cleanest of the generated candidates, not
the worst fit. The table error is dominated by the 129-point quantization
for the random angles; the splitter/mixer show the pure fixed-point floor.

## Browser contract

After the first preset renders, the page sets:

```js
window.__qmeshReady === true
window.__qmesh = {
  ready, presetId, presetLabel, indices,
  target, table, qsim, diff, targetRepro,
  metrics: { tableTarget, qsimTarget, tableQsim, tableUnit, qsimUnit, probDev }
}
```

The UI also supports:

- clicking any preset chip;
- `table − target`, `qsim − target`, `table − qsim` in the Error panel;
- clicking any cell in any matrix or the heatmap to inspect the same cell
  in all views;
- `Copy indices` (copies the six comma-separated indices);
- `Shuffle` (cycles the random SO(4) presets).

The browser smoke exercised all seven presets, all three diff modes, cell
selection, copy, and shuffle at desktop (1440×900) and mobile (390×844)
viewports. The matrices contain 80 cells total (four 4x4 views), the six
program cards render, and there is no horizontal overflow at 390 px.

## QMinSky OS (separate page)

`site/qminsky_os.html` is a second, standalone product in this directory: a
browser operating system whose scheduler is evaluated by the batched SVL qsim
and whose control plane is the qminsky 4×register machine. It is not the MZI
studio and shares no code with it.

- `site/qminsky_os.html` / `.js` / `.css` — the OS: terminal with a virtual
  filesystem (localStorage), file manager, editor, calculator, task manager,
  snake, a live QMinSky panel (qsim branch table + register trace), a
  2-qubit QNN lab, a Seed app (deterministic four-branch derivation), and a
  `qnn` shell command that trains the QNN asynchronously.
- `site/retro_app.js` — the Retro Cluster console: node telemetry for the
  host-side qdozer fork pool, a single solve with an independent second-node
  verification, a 6-molecule batch, and a measured serial-vs-parallel bench.
  It talks to `/qdz/*` on the proxy (falling back to `127.0.0.1:8791`), says
  "cluster offline" when the service is not running, and appends a receipt per
  run. The workhorse itself is `cluster/qdozer_cluster.py` (see
  `cluster/README.md`).
- `site/desktop3d.js` — the spatial desktop: `3d on|off|toggle|status` (or the
  topbar `3D` button) puts the window layer on a CSS-3D plane. A yaw/pitch
  camera orbits the plane with pointer parallax; drag the empty desktop to
  orbit, Esc or double-click to reset, click a window to bring it forward
  (deeper windows dim and recede). Presentation only: geometry and hit-testing
  are unchanged, and the flag persists in localStorage.
- `site/nebula_app.js` — the Nebula app: 32k WebGL2 points on a sphere shell
  plus a tilted orbit ring, displaced by the live basis amplitudes the qsim
  scheduler publishes (`field_core` `pushAmps` → `subscribe`). Receipts fire a
  collapse wave; drag orbits, wheel zooms, ⛶ goes fullscreen. It adapts render
  scale and drops the bloom pass when the measured fps is low (software GL).
- `site/field_core.js` — the live desktop field: a WebGL2 wallpaper whose
  filament field is energized by the scheduler's own qsim basis amplitudes
  (`qminskyTick` pushes every 2^bp batch, so the desktop bends with what the
  register machine measures). Every audit receipt fires a ripple. `field
  on|off|status` toggles it and the choice persists in localStorage. It renders
  at an adaptive resolution (0.34–0.72 × CSS pixels) to stay smooth on software
  GL, and degrades to the plain desktop when WebGL2 is unavailable.
- `site/qminsky_seed.wasm` — SHA-256 core plus the four-branch seed arithmetic,
  built from `qminsky_seed.svl` (with `examples/sha256.svl`) by `build_seed.py`.
  The app feeds UTF-8 bytes in through array handles and reads back 16 ints
  (4 branches × intensity×1000, bit, θA, θB); no host string/array ABI leaks.
- `site/qminsky_qsim_batch.wasm` — batched single-call qsim (up to 8 qubits,
  one call for all gates and marginals), built from
  `examples/qminsky_qsim_batch.svl`.
- `site/qminsky_grover256.wasm` — 256-amplitude Grover kernel, built from
  `qminsky_grover256.svl`.
- `site/qnn_core.js` — the QNN core: ansatz (bidirectional CNOT ring for q=2),
  exact parameter-shift gradients, validation-selected multi-restart training,
  probability-averaged ensembles (top-k by val, k<=5), `trainPoolRange`
  (pool for a fixed restart count) and `trainWithStagedEnsemble` (sync
  6→10→16 staged pool + ensemble selection used by tests; the shell runs the
  same policy chunked per restart).
  `test_qnn_core.js` — node assertions for split sizes, selection, determinism,
  the 10/16-restart rescues, the staged pool/ensemble path, and the ensemble helpers.
- `site/svl_fetch.js` + `site/svl_fetch.wasm` — browser adapter and the SVL
  HTTP/1.1 client (`examples/http_client/http_client.svl`). The wasm owns the
  protocol (request build, status parse, Content-Length/chunked framing, body
  copy/compare); the adapter supplies the byte stream from `/proxy`.
- `site/git_core.js` + `site/git_svl.wasm` — the `git` shell command and the
  SVL git core (`examples/git_svl/gitsvl.svl`). The wasm owns SHA-1, blob/tree/
  commit serialization and ordering, the v2 index, commit parsing and the
  status comparison; the adapter owns the VFS object store (base64 of the
  canonical uncompressed object), refs and rendering. Built by
  `build_git.py`; `make verify-git` runs the kernel-vs-git harness.
- `site/hash_core.js` + `site/hash_svl.wasm` — SHA-1/SHA-256/MD5 for the shell's
  `sha1sum`/`sha256sum`/`md5sum` (`examples/hashes/hashes.svl`). Built by
  `build_hashes.py`; `make verify-hash` runs the hashlib differential suite.
- `proxy_server.py` — host-side server for the OS: static files plus
  `/proxy?url=<http(s) url>`, which does DNS/TCP/TLS and the upstream GET and
  returns the raw upstream response bytes. `make serve` runs it; the browser
  page calls it same-origin, so no CORS. It also serves `/manifest` (SHA-256 of
  everything it will serve) and `/attest` (Ed25519 witness signature over a
  ledger+asset statement, appended to `~/.qms/attest.jsonl`), which together
  back the `attest` session proof.

### Browser tabs (`site/qminsky_os.html`)

The Browser app keeps a tab strip per window (maximum 8 tabs). Each tab has
its own URL, history, back/forward stack, scroll position and label; switching
tabs leaves the other tabs untouched. Tabs run inside the window's single
browser engine context, so they share cookies/storage like real tabs while
keeping separate navigation stacks.

- Toolbar `+` or Ctrl+T opens a tab; Ctrl+W closes it; Ctrl+Shift+O opens a
  second window.
- Closing the active tab returns to the tab that was active before it (falling
  back to the left neighbour when there is no such tab).
- A failed navigation (for example a refused connection) shows a status error
  and leaves the browser usable; switching away and back, or closing the tab,
  leaves the other tabs intact.
- The bookmark (★) toggles for the active tab.

Workspace persistence saves the browser window and its active tab; a reload
restores that window with the active tab. Other tabs and their histories are
not restored yet (follow-up).

### Session proofs (`attest`)

`attest` — or the Audit app's "Create proof + download" button — produces one
`.qmp` file that binds the entire audit ledger and the SHA-256 of every asset
the host served, and has the **host** sign that binding with an Ed25519 witness
key kept outside the page (`~/.qms/witness_ed25519.pem`):

```bash
attest      # downloads qminsky-session-<receipts>-<head8>.qmp (~30-40 KB)
```

Verify it anywhere with the standalone verifier, which imports no QMinSky code:

```bash
python3 tools/verify_session.py session.qmp \
    --site http://127.0.0.1:8000 --anchor-log ~/.qms/attest.jsonl
```

The verifier re-links every receipt, re-derives both digests, checks the
signature over the re-derived statement (so an edited receipt, dropped tail,
replayed entry, swapped asset or changed site fails the signature itself),
optionally compares the attested asset set with the live `/manifest`, and
optionally checks the host witness log, which is signed and hash-chained with
`prev`. Exit code is 0 only on `result: PROVEN`. Regression suite:
`python3 tests/host/test_session_proof.py` (9 checks incl. every tamper class).

The proof covers receipts 1..N at signing time; the `attest.created` receipt is
N+1. It states what this browser ledger and the served code were at signing
time — it is not a trusted timestamp authority and not a hardware attestation.

### App Sandbox (`sandbox`)

Third-party apps run in a sandboxed iframe (opaque origin: no DOM, no storage,
no filesystem) and can only act through one broker in the host page. Each app
ships a manifest that is the capability ceiling (`fs.read`, `fs.write`,
`fs.list`, `net.fetch`); the broker also enforces a per-app path jail at
`/home/apps/<id>/`, asks the operator on first use in a session, and writes
**every** decision — allow and deny — to the audit ledger:

```
cap.deny  app=key-thief capability=fs.read  reason=path outside the app sandbox
cap.deny  app=key-thief capability=fs.write reason=capability not declared by the manifest
```

Two things make it a demo rather than a screenshot: policy runs before consent
(an operator is never asked to approve a path the jail already refuses), and a
denial is a receipt, so `attest` afterwards produces a signed proof that the
app was blocked. The bundled "Totally Normal App" tries its own folder, the
private keys, the parent DOM (`SecurityError`, cross-origin) and parent
`localStorage` (also blocked), so the isolation is observable in one click.

Scope: isolation is the browser's iframe origin boundary, not a kernel; the
broker is the only intended path to the VFS and denials are local policy, not
a claim about a compromised browser. Apps are in-file manifests today; there is
no signing, store or update path yet.

### pip and installed programs

`pip install <package>` installs into the in-browser Pyodide Python
(micropip; pure-Python/Pyodide wheels only). Console-script entry points are
registered as terminal commands, so after `pip install cowsay` the command
`cowsay` works like a system program: arguments and quoting
(`cowsay -t "hello world"`), and `>` redirection writes the output to a file.
The command registry is kept in localStorage and the package tree in
IndexedDB, so installed commands survive an OS reload without reinstalling.
Built-in command names are never replaced; `pip uninstall` removes the
command.

Build the two kernels and check they still match the shipped bytes:

```bash
cd product/qmesh_studio
make kernels            # rebuild site/*.wasm through the SVL gate
make verify-kernels     # (add) rebuild + compare sha256 with the checked-in files
```

`make kernels` writes the wasm; `python3 build_kernels.py --check` rebuilds to
memory and fails if any artifact drifts from the checked-in bytes. As of this
writing both rebuilds are byte-identical:

```
qminsky_qsim_batch.wasm  sha256=93af7eccd2d7c8ca  2027B
qminsky_grover256.wasm   sha256=eb92dd1b1b8fd012  2201B
```

Build/check the Seed kernel and run its differential test:

```bash
cd product/qmesh_studio
python3 build_seed.py             # writes site/qminsky_seed.wasm
python3 build_seed.py --check     # rebuild to memory, compare sha256
node test_seed_core.js            # 11 cases vs Node crypto SHA-256
python3 -m pytest tests/test_qminsky_seed_core.py -q   # from the svl/ root
```

Serve and open it (must be HTTP, the wasm and fonts are fetched):

```bash
cd product/qmesh_studio && make serve     # http://127.0.0.1:8000/qminsky_os.html
```

`make serve` runs `tools/serve_stack.py`, which starts `proxy_server.py`
(:8000) and, if it is not already listening, `wg_server.py` (:8765) for the
Workgroups app. `make serve-proxy` runs only the proxy. The proxy serves
`site/` and adds the host-side `/proxy?url=...` endpoint used by the `fetch`
command.
`make serve-static` keeps the old plain `python3 -m http.server` if you only
want static files (then `fetch` reports a proxy error). Workgroups needs the
proxy: on a static-only server its login form explains that `make serve` is
required.

Verified in a real browser at the shipped 780×437 headless viewport (the page
is responsive; the studio's 1440×900/390×844 smoke does not cover this page):

- boot completes, status `running`, no console/page errors; all eight apps
  (terminal, files, tasks, QMinSky, QNN lab, editor, snake, calculator) open
  and mount non-empty content;
- `qgrep quantum` and `qfind scheduler.svl` return the correct candidate and
  file with `p_target` ≈ 0.99997 (Grover kernel, 12 iterations, 256 entries);
- filesystem round trip: `echo … > file`, `cat`, `mkdir`, `cp`, `mv`, `rm`,
  `ls`, `ls -l`, `ls` on an empty directory, `qfind`, `top`, `mem`;
- editor: type → Ctrl+S → the text is in the filesystem and readable from a
  second surface (terminal `cat`);
- snake: clicking a direction changes the canvas pixels (full-canvas hash
  differs) and the score advances when food is eaten;
- QNN lab: Train builds a restart pool (6, or 10/16 while the best validation
  accuracy stays below 0.8/0.7), then averages the top-k models by validation
  accuracy (k<=5, chosen on val; ties by val loss) and reports
  `done · ensemble of k (top k by val) · val X% · test Y%` (or
  `best of N by val` when k=1). Verified: default checker/L3/100 → test 100.0%
  (val 100%, k=1, 6 restarts); moons/L3/100 → test 80.0% (val 73.3%, k=1,
  extended to 10); moons/L3/60 → test 77.8% (val 55.6%, k=1, extended to 16);
  circles/L4/160 → test 95.8% (k=1 in a fresh run, k=4 in an earlier run).
- `qnn` shell command: `qnn train [dataset] [layers] [samples] [lr] [restarts N]`
  trains asynchronously in chunks (UI stays responsive) and reports the staged
  pool, best restart, ensemble k, and per-restart metrics; `restarts N` fixes
  the pool; `qnn train ... > /qnn_report.txt` writes the report (verified with
  `cat`); `qnn open [dataset] [layers] [samples]` opens the QNN Lab preconfigured.
  Verified: `qnn train moons 3 100 0.08` → 10 restarts (6→10 at val 73.3%),
  k=4, val 73.3%, test 80.0%; `qnn train moons 3 60 0.08` → 16 restarts
  (6→16 at val 55.6%), k=1, val 55.6%, test 77.8%; `qnn train checker 3 60
  0.08 restarts 16` → fixed 16, best restart 9, val 77.8%, test 77.8%, k=1.
- Desktop app icons are grouped into Demos / Quantum / System (installed sites
  land in an Installed group); demos are listed first.
- The Start menu uses category submenus (Demos, Quantum, Network, System, All
  apps). The active category updates the app pane, and the pane scrolls when a
  category has more apps than the menu height; the menu itself is capped to the
  viewport so it cannot run off the top at the shipped 780×437 headless size.
- Windows keep a clear left desktop-icon rail (150 px on wide screens, 104 px
  on narrow screens), so demo icons stay visible when a window is open. Geometry
  is clamped on create, drag, resize, workspace restore, and viewport changes.
- A persistent taskbar **Demos** button opens the Start menu on the Demos
  category; it is hidden only below 420 px, where the Start button remains.
- Seed app: launched from the start menu and from a desktop icon; auto-derives
  the empty string on open, and `Derive`/Enter re-runs the exact input. Verified
  in a real browser (780×437 headless) with no console/page errors: empty →
  0.227/0/275°/92°, 0.152/0/39°/28°, 0.154/1/343°/281°, 0.153/1/260°/50°;
  `scored_0892|1,2,3|4,5,6,7` → 0.164/1/330°/288°, 0.151/0/106°/279°,
  0.253/0/172°/87°, 0.048/0/202°/275°; UTF-8 `π|α,β|γ,δ,ε,ζ` →
  0.141/0/140°/345°, 0.098/0/317°/306°, 0.188/1/111°/220°, 0.009/0/333°/23°.
  Close/reopen destroys the instance and reloads the wasm; the Node core test
  covers 11 cases (empty, ASCII, UTF-8, newline/CR/tab, 200/1000 bytes).
- `llm` shell commands: `llm train [file] [steps] [dModel] [layers]`,
  `llm sample [prompt] [n] [temperature]`, and `> /llm_report.txt` redirect.
  Verified in a real browser: `llm train demo 250 32 2` prints
  `step 100/250` and `step 200/250` with running loss, then
  `val loss after 3.7139 (ppl 41.01)` and `trained 250 steps in 21071 ms`.
  With the tab hidden it prints the throttling note and does not train; after
  the tab is focused it prints `resumed` and completes. A hidden-tab start
  used to stall forever with the old chunk loop. `llm train 200 64 4`
  (d64/L4, 206,464 params) runs ~96 s in headless Chrome (~0.48 s/step) and
  stays responsive (`echo alive` mid-run); `llm sample` before any training
  prints `no model yet`.
- `fetch` shell command (SVL HTTP/1.1 client + host proxy): `fetch
  https://example.com/` prints `STATUS 200 LEN 577` and the page body in
  ~700 ms; `fetch http://127.0.0.1:8765/utf8` prints UTF-8 correctly
  (`héllo — ✓ ünïcode ✓`, LEN 28); `fetch https://example.com/nope` prints
  `STATUS 404 LEN 577` with the upstream 404 body, so status codes survive;
  non-http schemes and missing args print errors. The same adapter under Node
  against a local upstream: JSON 200/26, chunked 200/19 (`chunk one chunk
  two`), empty 200/0, 404/4, example.com 200/577. GET only; redirects are not
  followed and the terminal body display caps at 4 KB.
- `git` shell command (SVL git core + host VFS store): `git init`, `git add
  [-A|-f]`, `git rm`, `git commit -m`, `git status`, `git branch`, `git
  checkout`/`switch`, fast-forward `git merge`, `git tag [-a]`, `git log
  [--oneline]`, `git show [--stat]`, `git diff [--stat|--cached|--name-status]`,
  `git ls-files`, `git ls-tree`, `git cat-file -t|-p`, `git rev-parse`.
  Verified in a real browser (780×437) through the terminal: a repository with
  8 commits, two branches, a fast-forward merge, an annotated tag and a
  lightweight tag, a staged deletion via `git rm`, and a root `.gitignore`
  hiding `*.log`/`build/`; `git diff`, `--stat`, `--cached` and `--name-status`
  print unified hunks. The same VFS exported to a real repository passes
  `git fsck --strict`; HEAD, branch and tag refs, the annotated tag peel,
  `git log`/`ls-tree -r` and `git status --porcelain` agree with the OS, and
  deleted paths are gone. Kernel checks: 88 (hash-object/tag -a/write-tree/
  commit-tree/check-ignore oracles plus LCS diff). Objects are base64 of the
  canonical uncompressed object because the OS VFS is text-only; packs,
  three-way merge, rebase, rename detection, `add -p`, submodules and symlink/
  exec modes are not implemented (see `examples/git_svl/README.md`).
- `qmany` shell command / Control Plane app (many-body register): keeps up to
  12 qubits (4,096 amplitudes) across an 8-tick epoch, applies an Ry layer
  from priority/memory/wait plus a CNOT ring, measures once per tick and
  dispatches the measured set instead of one marginal pick. `qsim many on`,
  `qsim field`, `qsim pin`, `qsim verify <seq>` drive it; each tick can be
  receipted (state SHA-256, angle history, dispatch) and replayed on a fresh
  kernel instance. Sharing: `Share` in the panel (or `QMany.share(true)`)
  elects a leader tab with the Web Locks API; the leader broadcasts tick,
  angle history and state hash, every other window replays it on its own
  kernel and refuses to dispatch if the hash disagrees. Verified across two
  browser tabs: identical tick hashes, a flipped broadcast angle logged as
  `ok:false` (MISMATCH) and refused, and leader close → follower promotes at
  the same epoch step (48→56 ticks, step 6) with receipts still matching. Snapshot / time travel: `qsim snap [path]` writes
  `/var/qmany/snap-<tick>.json` (base64 float32 amplitudes, epoch angle
  history, policy weights, SHA-256) and keeps the latest in localStorage;
  `qsim restore [path|last]` rehydrates the kernel, refuses a payload whose
  hash disagrees (a one-character amplitude edit is rejected), and resumes at
  the saved epoch step; `qsim fork [path] [delta]` restores and shifts the
  priority weight so the same state decides differently. Verified across a
  page reload: restore reproduced `bdcb6045…` at step 1, the next live tick
  advanced to step 2 with a new hash, repeated forks were byte-identical
  (`28fcd2eb…`) and differed from the control branch (`d1f50522…`). Teleportation: `teleport` runs the protocol
  on the gate kernel (examples/qminsky_gates.svl → site/qminsky_gates.wasm,
  2,187 B, sha256 c4a38f04…) — Bell pairs, Bell-basis rotation, host-side
  measurement/collapse and Pauli feed-forward. Verified: payload and
  receiver Q15 digests match, fidelity 1.000000, source qubits collapse, and
  the harness (38/38) shows random circuits match NumPy to <1e-6 plus two
  negative controls (skipped correction, extra X) that destroy the state.
  `teleport share` publishes the 2k-bit record and digest on the teleport
  channel; another window logs it and acknowledges (digest agreement), which
  is the honest limit: a classical simulator cannot split an entangled pair
  across pages without shipping amplitudes, so reconstruction stays in the
  window that owns the kernel and other windows audit the record. Encoded control qubit: `qec [shots]` runs a
  3-qubit repetition code on a 5-qubit circuit (data 0..2, syndrome ancillas
  3/4) with a seeded bit-flip channel, syndrome extraction, correction and a
  logical Z readout; `qec fault` injects one and two faults. Verified at
  6,000 shots/point: p=0.01 0.000% vs theory 0.030%, p=0.05 0.950% vs 0.725%,
  p=0.10 2.750% vs 2.800% (|z| 1.3 / 2.1 / 0.2), and the fault demo corrects
  a single error while two errors produce a logical failure. The NumPy
  reference (examples/qec_harness.py, 15/15) checks the syndrome table is a
  bijection, weight-1 errors are corrected, weight-2/3 fail and the law is
  exactly 3p^2-2p^3. This pass also fixed a real RNG bias in both engines:
  xs31 output is 31-bit but was divided by 2^32, so thresholds above 0.5 were
  unreachable and every sampled probability was squashed into [0, 0.5). The scheduler can now use the code: `qsim many encoded on` replaces the
  raw measurement of dispatch bit 0 with the encoded readout of the
  register qubit's conditional state (prepare a|000>+b|111>, inject faults at
  `qsim many noise <p>`, extract/correct, measure logical Z). At p=0 it is an
  identity readout (4,000 shots: 0/4,000 errors for |0_L>; 49.78% for a
  balanced state); at p=0.05 it measured 0.95% and at p=0.20 10.9%, matching
  3p^2-2p^3. The panel/report shows the syndrome, the correction and the
  encoded bit each tick. The encoded readout is now the real
  mixed-state channel: `qsim many channel` composes the code over the four
  basis matrices and compares the 4x4 logical superoperator with the analytic
  bit-flip channel, matching to 2.2e-16 at p=0.01/0.05/0.20. The scheduler
  passes the reduced 2x2 density matrix of qubit 0 (not a pure slice), and at
  p=0 the encoded marginal equals the raw marginal exactly (0.205729 both);
  at p=0.05 it maps 0.1971 -> 0.2015 (=0.99275*0.1971+0.00725*0.8029). Phase errors are handled by a Shor
  [[9,1,3]] decoder (`qec shor [shots]`): 6 Z-type and 2 X-type generators,
  a weight-1 syndrome lookup and a GF(2) stabilizer-membership test on the
  residual, sampled as a Pauli-frame Monte Carlo. Measured vs exact
  enumeration (4^9 patterns): p=0.001 0.0000% vs 0.0031%, p=0.01 0.350% vs
  0.296%, p=0.05 5.675% vs 6.184% (|z| 0.4/0.6/1.3); the 28-check oracle is
  examples/qec_shor_harness.py (`make verify-shor`). `qec phase` shows the
  bit-flip code failing under Z noise (24.6% vs theory 24.4% at p=0.1),
  which is exactly what the Shor code fixes. Measurement error is now modelled:
  `qec noisy [shots]` runs R repeated syndrome measurements per bit (error
  probability q), takes the per-bit majority vote and applies one correction.
  At p=q=0.01 the exact model gives 1.98% / 0.088% / 0.032% for R=1/3/5 while
  the browser measured 1.83% / 0.150% / 0.033% (|z| 0.8/1.2/0.1); at p=q=0.10
  it is 18.0% / 7.22% / 4.16% exact vs 18.5% / 7.37% / 4.53% measured.  The
  residual floor is the data law 3p^2-2p^3 (0.030% and 2.800%), so rounds
  suppress the measurement part but not the floor.  Exact model:
  examples/qec_noisy_harness.py (`make verify-noisy`). A space-time decoder closes the loop:
  `qec space [shots]` runs an optimal Viterbi pass over the 2^d data-error
  states (space-time matching for this code) with a noiseless final syndrome,
  for d=3 and d=5. Exact model: d=3 loses 0.25/1.35/6.05/16.60/28.40/35.85%
  and d=5 0.12/0.75/5.62/15.25/30.63/40.38% at p=q=0.01/0.03/0.06/0.10/0.15/
  0.20 — a crossing between 0.10 and 0.20. Browser at 1,000 shots: 0.400/0.200,
  2.100/0.600, 18.000/14.400, 33.500/42.200%. Decoder verified against
  exhaustive MAP on every d=3,T=2 instance (28/28, `make verify-space`). This
  is a phenomenological-noise threshold (~12%), not a circuit-level one. The register now has a workload and a
  measured comparison (`bench [seeds]`): 8 jobs x 20 units, CPU budget 3,
  exclusive net/gpu claims and a strict collision rule (an overcommitted
  dispatch wastes the tick). Over 5 seeds, independent marginal sampling
  produced 266.2 collisions and 8/8 deadline misses in 361.6 ticks (mean
  completion 314.4); constraint-projected joint sampling produced 0
  collisions, 0 misses and 93.6 ticks (mean 64.6). The projection masks every
  basis state that breaks the budget, duplicates an exclusive claim, or
  dispatches nothing, then renormalises and measures. Caveat: this measures
  sampler quality under a strict overcommit rule; apps still do not implement
  onTick, so it is a scheduler prototype, not the live OS loop. The live loop now gates work: `spawn 8` creates job
  processes with units, CPU cost, exclusive claims and a deadline; the
  scheduler decrements a unit only for dispatched jobs, and an overcommitted
  dispatch wastes the tick. With constraint projection off (independent
  marginals) a run took 289 ticks, made 209 overcommitted dispatches and 2
  deadline misses (mean completion 117.9); with projection on it took 200
  ticks, 0 overcommitted ticks and 1 miss (mean 48.9). `work` lists jobs and
  counters, `jobs`-style windows show live progress, and
  `qsim many project on|off` toggles the mask. The generic app.onTick hook is
  still unused; job units are advanced by the scheduler itself. Fault-tolerant dispatch is now wired
  into the same loop: the highest-priority job's decision bit passes through
  the code channel (`qsim many encoded on`, `qsim many fault <p>`), and
  `qsim many ft` reports per-decision flips. At p=0.05 over 400 live ticks
  the naive path flipped 6.0% of decisions and the encoded path 0.75%; at
  p=0.20, 17-23% naive vs 9.3-10.3% encoded; p=0 gave 0/0. Constraint
  violations stayed 0 in those runs because an encoded decision that would
  break the budget or duplicate a claim falls back to the measured bit.
Fault tolerance now covers the whole decision, not one bit: `qsim many
  encmode set` runs three measurement shots per bit of the dispatch set and
  majority-votes each of them, so every dispatched job's bit carries the
  repetition code. Measured over 2,000 live ticks with 9 active bits at
  p=0.05: per-bit 5.06% → 0.65% (theory 5.0 -> 0.725) and whole-set error
  (any bit wrong) 38.3% → 5.65%; at p=0.10 9.72% -> 2.58% and 59.7% → 21.3%;
  at p=0.20 19.7% -> 10.7% and 87.1% -> 63.8%; p=0 gave 0/0 on both. The
  joint draw was checked independently: P(2 of 3 votes flip) 0.0289/0.0074/
  0.1036 against theory 0.028/0.00725/0.104. `qsim many encmode bit` restores
  the single-bit path and `qsim many ft` prints whichever mode is active.
  This is repetition coding on the measured set — the same law, applied to
  every bit — not a stronger code; a real quantum improvement needs a code
  that fits the 12-qubit register, which repetition does not (9 bits × 3 =
  27 qubits). Under it a corrupted set that breaks the budget still falls
  back to the ideal measurement, so encoded decisions stay feasible.
Work is no longer synthetic: `train [steps] [layers]` launches a trainer
  process whose `onTick` advances a real 2-qubit variational classifier
  (QNNCore, moons dataset, full-batch parameter-shift steps, 2 steps per
  dispatched tick), and the terminal reports the loss curve. Measured solo:
  60 steps over 30 dispatches in 31 ticks, loss 1.7144 → 0.4410, accuracy
  68.3%. Under contention (4 jobs, budget 4) the mask-projected joint
  scheduler finished the same 60 steps in 73 ticks with 0 infeasible
  dispatches, while the legacy single-pick path took 108 ticks and made 13
  infeasible dispatches (the trainer ran even when its gpu claim clashed —
  counted, not prevented). `train report` prints steps, dispatched ticks,
  loss first/last/min and accuracy; the Trainer window draws the loss
  sparkline from the dispatches it actually got. Caveat: units are still
  counted by the scheduler and the trainer is small, so this demonstrates
  that dispatch advances real work — not throughput. App-level onTick is no
  longer unused: one app implements it, and its unit count is real.
Policy learning closes the feedback loop: `learn` searches the three angle
  weights against measured completion on seeds 101-110 (45-point grid plus a
  local refinement), then reports two seed sets it never trained on — 8
  held-out seeds (4242-4245, 5001-5004) for the accept/reject decision and 8
  blind seeds (7001-7008) printed as confirmation. Measured: train objective
  66.38 → 60.06; held-out 66.05 → 61.26 (−7.3%, 6/8 seeds faster); blind
  65.44 → 61.37 (−6.2%, 8/8 faster); a third untouched set (8001-8006) gave
  67.8 → 61.0 (−10.1%) on loose deadlines and 65.9 → 60.6 with misses
  6.0 → 5.7 on tight ones. The tuned weights {prio 0.25, mem 2.125, wait 0.5}
  are kept only if the held-out gain is at least 3%, otherwise the fixed
  weights are restored. Accepted weights are written to localStorage, so the
  OS boots with what it learned (a fork's weight shift is deliberately not
  persisted); `policy` prints the current weights and `bench`
  re-measures under them (joint 60.24 mean, 0 collisions — the 64.6 quoted
  above was measured before the normalisation fix below). Each accepted step
  is recorded and re-scored (`replay MATCH`; a tampered recorded value fails).
  This pass also found why the weights looked dead: priority was divided by a
  fixed constant, so every urgent job saturated at 1 and `policy.prio` had no
  effect at all. Normalising against the strongest priority in the tick made
  the knob live; only then did the search have anything to tune. Caveat: this
  is the 8-job synthetic benchmark with a mean-completion objective — the
  learner is not yet wired into the live job loop, and it does not tune epoch
  length, the constraint mask or the decoder.

- Shell toolset (pipelines + SVL hashing): the terminal now parses unquoted
  `|` pipelines (quote-aware) and resolves `>`/`>>` against the cwd; stderr
  lines bypass the pipe. Tools: `grep [-n|-i|-v|-c]`, `head`/`tail -n`,
  `wc [-l|-w|-c]`, `sort [-n|-r|-u]`, `uniq [-c]`, `base64 [-d]`, `tree [-L]`,
  `du [-s]`, `file`, `open`, `diff [--stat]` (SVL LCS), `sha1sum`/`sha256sum`/
  `md5sum` (SVL hash kernel), `history`, `alias`, `export`/`$VAR`, `env`,
  `which`, `time`, `sleep`, `jobs`, `fg`, `kill %n`, `sh <script>`, and
  `verify <path>` against an `audit bind` receipt. `time` and `git`/`fetch`/
  `browser` expose completion promises, so `cmd &` tracks jobs and
  `git ls-files | wc -l` / `git log --oneline | head -3` work. Tab completes
  commands, man topics, aliases, paths and git subcommands; Ctrl-R searches
  history, Ctrl-L clears, Ctrl-C cancels and marks running jobs.
  Measured in a real browser (780×437): `sha256sum a.txt` =
  2c8b08da…4806 for `one\n`; `cat a.txt | sha256sum` gives the same digest;
  `sha256sum a.txt | wc -c` = 72; `ls | sort | head -1` = `a.txt`; base64
  encode/decode round-trips (`b25lCg==`); `diff a.txt b.txt` prints
  `@@ -1 +1 @@ -one +two`; `sleep 3 &` + `jobs` + `kill %1` reports
  `cancelled`; `audit bind` + edit + `verify` reports CHANGED. The hash kernel
  is 40/40 against hashlib (SHA-1/SHA-256/MD5, 55/56/63/64/65-byte boundaries,
  mutated-constant control).
- The demo plateau is capacity, not block size: at 400 steps d64/L4 b32
  reaches 3.5505 (b16 3.6482, worse); a 320-char cyclic corpus gives NaN
  val (short-val edge case, unrelated to the Tanakh path).
- Tanakh corpus (WLC Hebrew, `site/tanakh.txt`, 2.66 MB / 1,455,831 chars):
  the shell fetches it shortly after boot (~2.5 s, not on the boot path) and
  accepts `llm train tanakh ...` as the file once it has loaded.
  Measured on the same core (block 32, d64/L4, 8 heads, batch 8, lr 0.1,
  val capped at 40k tokens so each eval is seconds; train split 1,310,247
  tokens; vocab 30 char-level): 800 steps take val 3.4221 → 3.2312,
  1000 steps 3.2290, 1500 steps 3.2238 — at d64/L4 the curve flattens
  near 3.22, so extra steps alone are not the lever. A d128/L6 lr0.05
  1000-step run reached 3.2367 (worse than d64/L4's 3.2290 at 1000, with
  noisier samples), and a d64/L6 lr0.1 1000-step run reached 3.2893 (worse
  still), so width/depth in this range with this lr is not the lever either;
  d64/L4 lr0.1 remains the best measured config (1500 steps: 3.2238).
  (ppl 30.63 → 25.31, acc 0.131); sample from "בראשית" →
  "בראשיתל יתתוימיריי טואי ונוא טלנואללנאמינתאמ וטו־מך ה לעותמטולתעמע".
  That is Hebrew-shaped (letter/word statistics), not fluent at 800 steps
  on this tiny char-level model. The shell defaults lr to 0.1 for tanakh, so
  `llm train tanakh 300 64 4` is a ~3 min quick run (val ≈ 3.25 at step 300)
  and `llm train tanakh 2000 64 4` the strong shell run; the 5th argument
  overrides lr (`llm train tanakh 1000 64 4 0.05`).
- QMinSky panel: live branch table (bp 2 with two runnable processes), call
  counter and tick trace update every 500 ms.

### Python and pip in the terminal

The terminal boots a Pyodide (Python 3.13.2) runtime and micropip 0.10.1 on
first use, loaded from
`https://cdn.jsdelivr.net/pyodide/v0.28.1/full/` (~10 MB; needs network).
The runtime runs in the browser; there is no host Python bridge.

```
python -c "print('hello')"
python script.py
python --version
pip install <package> [...]
pip install -r requirements.txt
pip list
pip show <package>
pip uninstall <package> [...]
pip freeze
pip --version
```

- `pip install` prints per-package progress and errors; requirements files
  accept comments, blank lines, and specifiers (`pkg>=1.0`). Redirections
  work (`pip list > /pip_list.txt`), and the shell's `>`/`>>` splitting is
  quote-aware, so `echo 'pkg>=1.0' > requirements.txt` writes the line
  instead of treating `>` as a redirect.
- Installed distributions persist across reloads in IndexedDB (snapshot
  `/qms_backup.json` restored into `/pyodide/site-packages`); the OS
  filesystem itself persists in localStorage. `pip freeze` shows the
  installed set (micropip plus any dependency left behind by uninstall, as
  pip does).
- `pip` is micropip, not CPython pip: Pyodide-compatible/PyPI pure-Python
  wheels only. A package without a Pyodide wheel fails with its fetch error
  (`pip install no-such-package` shows the metadata error); native builds
  and non-Pyodide ABIs are not supported.
- First use downloads Pyodide (~10 MB); offline use fails until it is cached.
- `python` runs `-c`, a script file, or `--version`; redirects capture
  stdout/stderr. The shell's `>`/`>>` splitting is quote-aware.

Verified in a real browser: install pygments + python-dateutil from a
requirements file, import both (`2.19.1`, `2.9.0.post0`), `pip list/show/
freeze`, uninstall both, reinstall from the same file, and persistence after
reload. Uninstall of a not-installed package prints micropip's
`Skipping ... as it is not installed` warning.

### Comparing QNNText and LLMCore

`node product/qmesh_studio/compare_text_models.js` runs both existing text
models on the same 70/15/15 splits and adds an independent order-2 n-gram
baseline. It is a small, fixed-seed comparison, not a compute-matched
benchmark: QNNText uses full-batch parameter-shift updates, while LLMCore uses
mini-batch Adam. QNNText also gets a restart pool selected on validation;
LLMCore is a single run, so the comparison differs in selection as well as
optimizer. The reported wall times and parameter counts make those
differences explicit.

Two tasks:

- `cyclic4`: `'abcd'.repeat(80)`, 320 chars, vocab 4, QNN q=2. QNNText uses
  L3/300 steps/4 restarts; LLMCore uses d32/L3/600 steps.
- `natural-demo`: `LLMCore.demoCorpus()`, 742 chars, vocab 42, QNN q=6.
  QNNText uses L2/100 steps/2 restarts; LLMCore uses d32/L3/600 steps.

Measured results (val split):

| task | model | params | steps | wall | val loss | val acc |
|---|---|---:|---:|---:|---:|---:|
| cyclic4 | order-2 n-gram | — | — | — | 0.0341 | 100.0% |
| cyclic4 | QNNText q2/L3 | 12 | 300 x4 | 4.5 s | 0.2766 | 100.0% |
| cyclic4 | LLMCore d32/L3 | 38,560 | 600 | 16.3 s | 0.7483 | 81.3% |
| natural-demo | order-2 n-gram | — | — | — | 3.1636 | 27.0% |
| natural-demo | QNNText q6/L2 | 24 | 100 x2 | 35.3 s | 4.2526 | 11.9% |
| natural-demo | LLMCore d32/L3 | 40,992 | 600 | 19.0 s | 3.6297 | 12.5% |

The QNN reaches 100% on the toy cyclic task with 12 parameters and about a
quarter of the GPT's wall time at these settings, but the n-gram also reaches
100%, so that task does not separate the models. On the tiny 742-char natural
demo both neural models underfit, and the n-gram beats both: the QNN is worse
than the GPT there, and the GPT is still worse than the n-gram. This is a
budget comparison, not a claim that the QNN cannot learn longer text; it is a
claim that the current `QNNText` is a tiny character model, not an LLM, and
that the classical GPT is the practical text model in this OS.

The harness also runs full cyclic4 determinism (two full runs, exact params
and metrics), a short two-run determinism check, and a shuffled-label
negative control (the GPT on shuffled training tokens should not generalize
to the original validation split). It prints `RESULT OK` and exits 0 only
when all assertions pass.

### LLM optimizer fix and regression

The LLMCore trainer had a real indexing bug: AdamW's `m`/`v` state was sized
`model.params.length` (one slot per parameter tensor) but indexed by the
parameter index and then used to index each tensor's element array. Only the
first ~29 elements of every tensor were updated; the rest stayed frozen. The
gradient check and parameter count still passed because they never look at the
optimizer state, so the suite could go green on a model that could not fit
beyond ~29 elements per tensor.

`site/llm_core.js` now keeps per-parameter Adam state (`m[i]`/`v[i]` sized to
each tensor) and updates every element. Verified with:

- `node test_llm_core.js` (exit 0): analytic gradients vs finite differences
  (1848 params, max diff 1.56e-7); parameter count 39,776; 4-cycle 1.418 →
  0.351 (val acc 87.5%, greedy generation `abcaabcdabcdabc`); 16-cycle
  regression 2.781 → 0.0001, acc 1.000, generation
  `abcdefghijklmnopabcdefghijklmnopabcdefg`; demo smoke 3.762 → 2.764.
- `node test_hybrid_core.js` (exit 0): FD gradients for classical/quantum and
  quantum-trainable embeddings, parameter counts, determinism, and a learning
  smoke (all finite, below 6.0).
- `node test_qnn_text.js` and `node test_qnn_core.js`: exit 0.

The 16-cycle block is a separate regression, not a loosened threshold: the
4-cycle assertion still uses its original 0.35 bound and passes at 0.3509,
but a model that only updates the first ~29 elements per tensor stalls near
chance on the 16-cycle (2.66, ~12–20% accuracy), so the new block is the
guard that would have caught the bug.

Hybrid comparison at 400 steps, d32/L2, batch 8, seeds 7/17/27 (lower val is
better):

| model | val mean ± sd | test mean ± sd |
|---|---:|---:|
| GPT | 3.3545 ± 0.0679 | 3.0235 ± 0.1060 |
| classical | 2.9330 ± 0.1277 | 2.9356 ± 0.1165 |
| quantum | 3.0257 ± 0.1098 | 2.9411 ± 0.0237 |

Paired classical−GPT: −0.4215 mean, 0/3 wins. Quantum−classical: +0.0927
mean, 1/3 wins. At 120 steps the ordering is different (quantum 2.8831,
classical 2.8986, GPT 2.9054; q−c −0.0155, 1/3), so the classical-vs-quantum
gap is seed- and budget-dependent, not a settled ranking; both harness runs
print `RESULT OK` and exit 0 only when their assertions pass. The full
800-step harness completes with the same caveat: natural-demo gpt 2.9395,
classical 2.8513, quantum 3.2233, ngram2 0.9513; cyclic4 is 0.0000 for all
three models and 0.0959 for ngram2, with determinism and shuffled-train
controls passing (`RESULT OK`, exit 0).

In-browser check (fixed core, demo corpus, 40 steps, d32/L2, lr 0.01):
val 3.7729 → 2.6708, acc 0.203, generation `QMine ittaninyne f an fha al`
— the same pipeline the shell exposes (`llm train`, `hybrid train/sample`).

### Hybrid embedding: fixed vs trainable circuit

The hybrid token embedding has three modes. `classical` feeds the tanh-projected
token angles straight through; `quantum` passes them through a fixed 3-qubit,
2-layer RY/RZ + CNOT ansatz and reads the three qubit-zero marginals; the new
`quantum-train` mode adds the 12 circuit angles to the parameter set and trains
them with exact parameter-shift gradients (no autodiff, no finite differences).
The embedding Jacobian for the encoding angles stays exact, and the circuit
angles get their own parameter-shift term; finite differences agree to 3e-10.
Circuit angles are excluded from weight decay so the ansatz is not biased
toward the identity.

Same corpus/seed/budget (demo corpus, block 24, d32/L1, batch 8, lr 0.01, seed 1):

| budget | classical | quantum (fixed) | quantum-train |
|---|---:|---:|---:|
| 40 steps (node) | 2.7112 | 2.8941 | 2.8718 |
| 120 steps (node) | 2.6197 | 2.8572 | 2.6106 |
| 30 steps (in-browser) | 2.8100 | 2.8864 | 2.8834 |

Training the circuit narrows the gap and at 120 steps matches the classical
control, at roughly +32% step cost (38.4 vs 29.0 ms/step at d32 in node). That
is a small-corpus, one-seed result, not a quantum-advantage claim; the shell
command prints the same caveat.

`hybrid compare [file] [steps] [dModel] [layers]` runs all three modes on one
corpus/seed and prints the val-loss ranking, parameter counts and ms/step. In a
hidden tab the comparison keeps running on throttled timers and says so; the
reported ms/step is compute time inside the step loop, with wall time shown
separately so throttled ticks are not mistaken for slow arithmetic.

Training defaults changed with this pass:

- **Warmup + cosine decay** are on by default (`lr` → `lr/10`, linear warmup of
  5% of the run). `flat` disables the decay; `lr=0.003` overrides the base rate.
- **Best-on-validation checkpoint**: validation is measured every `steps/8`
  (minimum 25) and the lowest-loss parameter snapshot is restored before
  sampling and reporting. This matters because a 100k model on the 742-char demo
  corpus turns up after ~250 steps: measured 2.681 at step 250, 6.33 at step
  1,000, restored 2.681. The final state is no longer reported as the result.
- **Tanakh default lr is now 0.01, not 0.1.** At 800 steps with d32/L8 (103,916
  params): lr 0.01 → val 2.6980, lr 0.1 → val 3.0454. Both are stable under the
  schedule; 0.01 learns more per step.
- The command warns when the parameter count exceeds the training-token count,
  because that is exactly when the best checkpoint starts to matter.

`test_hybrid_core.js` now also asserts the warmup/cosine shape (warmup reaches
the base rate, decay is monotonic, the floor is `minLr`) and that `restoreBest`
reproduces the snapshotted parameters exactly.
Zero-token input (`llm train` on an empty file) now prints
`llm train: corpus must be a non-empty string` and leaves the shell responsive;
a 7-character corpus still auto-selects block 2 and trains.

### QNN lab: architecture and selection

- The 2-qubit ansatz now closes the CNOT ring in both directions for q=2
  (CNOT 0→1 and 1→0 per layer), giving every layer a second entangling path.
  Single-run mean over moons/circles at L3/L4, 3 seeds each: 0.706 before →
  0.789 with the ring (circles L4 0.711→0.867, moons L4 0.644→0.756,
  circles L3 0.756→0.822).
- The lab uses a three-way split (70/15/15 for 100 samples, 112/24/24 for
  160, 42/9/9 for 60). Training builds a pool of restarts from fresh inits on
  the same split and keeps expanding it while the best validation accuracy is
  weak: 6 restarts, 10 if val < 0.8, 16 if val < 0.7. It then averages the
  top-k models by validation accuracy (k = 1..5, chosen by val accuracy, ties
  by val loss), so the reported model is an ensemble when that improves val.
  Test accuracy is reported for the selected model but never used to choose it.
- The shell command and the tests share the staged policy and selection:
  `qnn train` runs the same 6→10→16 rule and `selectEnsemble` (chunked per
  restart so the UI stays responsive), while the tests exercise
  `trainWithStagedEnsemble`/`trainPoolRange` directly.
- Shipped-path bench (24 configs: moons/circles x L3/L4 x splits 11/7 x 3
  inits): single best 0.786 mean / 0.733 worst → ensemble 0.839 mean / 0.733
  worst (mean k 3.0; 18/24 configs used k>1); the hard moons split still
  reaches 0.800 at k=3. A 16-restart pool rescues a basin that 10 misses
  (moons split 11 init base 5: 0.53 at K=10 → 0.80 at K=16).
- Limits of this approach: a few val-overfit cases stay at the selected model
  (e.g. circles L3 split 11 base 10: val 0.93 / test 0.73 at every pool size),
  and on these tiny 2-qubit models many restarts converge to the same basin
  (e.g. checker 60: all 16 restarts identical; moons 100: restarts 3-9
  identical), so extra restarts do not always add diversity; a bad basin can
  still need the full 16. Pressing Train again draws a new init.

Fixed during this pass:

- the Calculator window crashed on open (`mount` queried three elements that
  the app never inserted); it now renders its own `.calc-app` markup and
  evaluates (`7 + 8 =` → 15, `12 / 4 =` → 3);
- `ls -l <path>` treated `-l` as the path; flags are now skipped and the
  first non-flag token is the path;
- `ls` on an existing empty directory said "no such file or directory"; it
  now prints `(empty)` in both modes, and a missing path still errors;
- short-form `ls` returned a raw string where the shell expects line objects,
  so it printed a blank line; it now returns an `L` line;
- the taskbar memory readout printed a raw float (`0.000858306884765625 /
  16 MB`); it is formatted to three decimals.

Limits: the qsim is a classical statevector simulator, not hardware; the
filesystem is localStorage per browser profile; the QNN lab is the JavaScript
implementation in `qnn_core.js` (only the qsim and Grover kernels are SVL/
WASM); each restart runs at most 240 steps, with 6/10/16 restarts depending on
validation accuracy (below 0.8/0.7) and an ensemble of up to 5 models chosen
on validation; nothing here
claims timing or energy measurements on real hardware.

## Workgroups

`product/qmesh_studio` also runs a small SSO-style workgroup service:
`python3 wg_server.py --port 8765` serves `/wg.html` and a JSON API. Login uses
the QMS account store; an HttpOnly `wg_session` cookie carries the browser
session. `make serve` starts this server alongside the :8000 proxy (reusing it
if one is already running); run `wg_server.py` directly if you want to manage
it separately. A workgroup has owner/admin/member roles, join requests, approvals,
revocations and re-joins; all schema, state transitions and authorization are
in the SVL kernel `wg_core.svl` (compiled to `site/wg_core.wasm`), with
`wg_db.py` as the host bridge and `wg_server.py` as the HTTP layer. Full API,
run instructions and limits are in [docs/workgroups.md](docs/workgroups.md).
The server persists an atomic `WGB1` snapshot, signs browsers out on restart
(sessions are in-memory), and rate-limits password failures per IP/username.

The app ships inside the QMinSky OS: launch **Workgroups** (W icon) from the
desktop or Start menu. It embeds `/wg.html` in a same-origin iframe, and
`proxy_server.py` forwards `/wg.html`, `/wg_app.js`, `/wg.css` and `/api/wg/*`
to the workgroup server (:8765 by default; 8001 is the SSH bridge, not the
workgroup server). Verified in the OS at the shipped 780×437 viewport: alice
signs in and creates a group; carol requests to join and sees `Request pending`;
alice approves; carol then sees Bravo Four as `MEMBER` with 3 members.

## Files

- `qmesh.svl` — the six-MZI table and qsim kernels.
- `build.py` — SVL compile + Wasmtime conversion, exporting the kernels.
- `generate_presets.py` — exact synthesis, 129-point index search, preset JSON.
- `verify.py` — the build/browser gate: wasm vs `mesh_int` vs `mesh_real`,
  identity, index/angle ranges, and a negative control.
- `site/index.html`, `site/styles.css`, `site/app.js` — the studio.
- `site/qmesh_studio.wasm`, `site/presets.json` — generated artifacts.
- `site/attest_core.js` — builds the signed session-proof bundle in the page;
  `tools/verify_session.py` — the standalone verifier (no project imports).
- `site/sandbox_app.js` — the App Sandbox: iframe jail, capability broker,
  operator consent, receipted allow/deny.
- `wg_core.svl` / `site/wg_core.wasm` — workgroup records, roles, join
  approval/revocation/rejoin, and the `WGB1` snapshot.
- `wg_db.py` — Wasmtime host bridge (array marshalling, atomic snapshots,
  per-request arena reset).
- `wg_server.py` — HTTP host: QMS login, `wg_session` cookie/CSRF, token auth,
  rate limits, JSON routes.
- `site/wg.html`, `site/wg_app.js`, `site/wg.css` — workgroup login/dashboard
  UI (create, discover, join, approve, members, roles, revoke).
- `tests/host/test_workgroups.py` — end-to-end workgroup HTTP/restart/rate-limit
  test; wired into `make test-host`.

## Limits

Scheduler fairness was a real defect and is now fixed by a second sampler.
The entangled state is sharply peaked: at 10 qubits its top basis state
carries 9.2% of the probability and the top ten 44%, so masking it starves
most bits (measured over 300 ticks with 11 processes: one process appeared in
95% of dispatches, another in 1%, CV 0.95). `qsim many sampler product`
samples the mean-field distribution instead — independent Bernoulli draws
from the register's own marginals, restricted to feasible sets — and the same
300-tick run gives 17%..38% per process, CV 0.29, no infeasible dispatches.
`qsim many sampler joint` restores the entangled sampler, which is still the
default because it is the one whose correlations the receipts describe.
The regression test is `bench fair [n] [seeds]`: it runs both samplers over n
synthetic processes for 3 seeds x 120 ticks and fails the product mode unless
every process gets at least 5% of the dispatches and the coefficient of
variation stays under 0.5. Measured: n=6 joint min 7% / max 78% / cv 0.59 vs
product 26% / 52% / 0.24; n=11 joint 1% / 94% / 1.21 vs product 11% / 40% /
0.37 PASS; n=12 joint starves one process (0%) and reaches 95% on another
(cv 1.32) while product stays 9% / 38% / 0.38 PASS. The joint sampler is
reported, not scored, because it is the behaviour being documented.
A cheaper mitigation was tried and only partly works: `qsim many dither on`
adds a per-tick pseudo-random offset to the phase map so the entangled
sampler's bias rotates instead of pinning the same bits (the dither is part of
the recorded angle history, so replay is unaffected). Measured with
`bench fair`: n=6 cv 0.59 → 0.29, n=11 1.21 → 0.72, n=12 1.32 → 0.75 with the
starved process recovering (1/12 → 0/12). In the live loop over a 64-tick
window it moved cv 1.03 → 0.77 but a process still sat at 0%, while the
product sampler held cv 0.36 with min 13% / max 47%. Verdict: dither removes
hard starvation at 12 processes but does not meet the 5% / cv 0.5 bar, so
`sampler product` remains the only mode that passes the test and the joint
sampler stays the documented default.
Tempering was the next try: `qsim many temp <T>` samples the feasible set
from |a|^(2/T) instead of the Born rule, and `bench temp [n] [seeds]` sweeps T.
At 11 processes the sweep reads cv 1.21 (T=1), 0.86 (1.5), 0.76 (2), 0.55 (3),
0.44 (5, first pass), 0.35 (10), 0.32 (100); at 12 processes T=1 starves one
process (cv 1.38) and T=5 gives cv 0.39. So a passing temperature exists. The
uncomfortable part is why it has to: the per-process marginals are flat
(0.39–0.56 across 11 processes), so the register carries almost no preference
between processes, and T=5 is already close to uniform over the feasible set.
Correlation between a process's share and its mean marginal measured -0.57 at
T=1, 0.14 at T=5, 0.25 at T=100 — no consistent preference signal survives at
any temperature. Fairness and priority are not in tension here because there
is barely a priority signal to lose; the joint sampler's unfairness is an
entanglement artifact, and flattening it is the whole fix.
Priority is a separate problem, and measurement says the register cannot
carry it. With priorities decoupled from pid (10 processes, 60 ticks) the
default angle map produces flat marginals - 0.499 to 0.500, correlation with
priority -0.02 - because the phase is dominated by the pid term. A
priority-first map (`qsim many angles priority`, u rising 0.25 -> 0.49 with
priority) raises that correlation to 0.68, but the marginals still only span
0.478-0.554: the angles imply per-process probabilities of 0.56-0.999 while
the kernel reports 0.47-0.56 for the same tick, because the CNOT ring averages
per-qubit bias away. So `qsim many sampler priority` weights the feasible sets
by the angle probabilities directly (p = sin^2(pi*u)) instead of the kernel
marginals. That does make priority drive dispatch - share-vs-priority
correlation 0.89 over 80 ticks - but the allocation is not monotone
(priorities 1..10 got 8/0/6/17/2/20/62/76/77/91% with pids shuffled) and the
bottom of the queue is starved. Three samplers, three measured behaviours:
joint is priority-blind and unfair (corr 0.24, cv 1.2), product is priority-
blind and fair (corr 0.10-0.14, cv 0.36), priority is priority-driven and
unfair (corr 0.89, min share 0%). Fairness and importance are a real trade
here, and the register does not supply importance on its own.
The set-score sampler closes most of that gap: `qsim many sampler score`
(with `qsim many score <alpha> <age>`) weights each feasible set by
exp(alpha * mean(priority + age*wait)) over its members, so priority orders the
queue and a long wait raises a process's claim. Sweep with pids shuffled
against priorities 1..10, 120 ticks: alpha 0.5/age 0 gives correlation 0.03
and a 13% floor; alpha 2/age 1 gives 0.53/13%; alpha 5/age 0 gives 0.84 but
drops the floor to 5%; alpha 5/age 3 keeps 0.85 and restores the floor to 13%
(shares 17-33%). Live with 8 jobs over a 64-tick window: cv 0.22, min 14%,
max 31%, nothing starved. Ordering is still not strictly monotone - the
constraint mask decides which sets exist, and a high-priority process that
needs two slots and an exclusive claim cannot be in every set - so the honest
claim is "priority orders the queue and aging protects the tail", not "the
shares are monotone in priority".
All four samplers were then measured on the same 8-job benchmark (budget 3,
five seeds): marginal 341.22 mean completion / 379.4 ticks / 293.8 collisions;
joint 65.82 / 90.8 / 0; product 72.96 / 96.4 / 0; priority 79.86 / 119 / 0;
score 81.74 / 92 / 0. Fairness at 11 and 12 processes: joint cv 1.21 / 1.32
(one process starved at 12), score 0.62 / 0.56 with a 5% floor, product
0.37 / 0.38 with a 9-11% floor and the only PASS. The default stays `joint`:
it is both the fastest here and the one the receipts describe, while `score`
buys priority ordering and a protected tail at a ~24% completion cost without
clearing the fairness bar. Choosing between them is a policy decision, so it
stays opt-in via `qsim many sampler score`.
The one unexplained infeasible dispatch from the trainer runs was tracked
down to duplicate processes: every `train` launched another trainer window,
the old one kept running, and two processes ended up sharing a pid, so the
mask counted one of them while the dispatch carried both (`cpu 8/4`). `train`
now closes previous trainer windows and the cost/mask helpers count each pid
once. A second, still-unexplained case reproduced cleanly: `cpu 4/4 clash
job2 + train` under projection, where both hold the gpu claim and the mask
should have rejected the set. Rather than leave the dispatcher trusting its
sampler, the selected set is now re-validated against the constraint
predicate before it is applied; a failing set is replaced by the
highest-priority feasible single process and counted as a guard firing
(`qsim many viol` prints the count and the last offending sets). Verified: 23
guard firings and 0 violations over 150 ticks with projection off, 0 firings
and 0 violations over 206 ticks with projection on. The guard makes infeasible
dispatch impossible, but it also hides the underlying mask bug, so the sampler
now audits itself: every many-body tick recomputes the predicate for the bits
it produced and records a `maskFail` (with the index, the bits and whether the
empty-dispatch fallback fired) when they disagree. After the duplicate-process
fix, 300 consecutive ticks under projection produced 0 mask failures, 0 guard
firings and 0 violations, so the earlier two-slot collision no longer
reproduces. It is not proven fixed: the mechanism was never isolated, only the
symptom removed, and that distinction is recorded here rather than glossed.
The mitigation moved to the right place afterwards: pids are now allocated with
an invariant (advance past any live pid and count the collision) instead of the
mask silently skipping a duplicate, and the dedupe was removed from the
predicate and the cost function so neither can hide a collision. Verified: three
consecutive `train` launches give one trainer and unique pids with 0
collisions; 400 ticks under projection give 0 mask failures, 0 guard firings,
0 violations. A guard firing seen in one earlier 300-tick run (2 firings, 0
mask failures - the mask approved sets the cost function rejected) did not
reproduce afterwards, and the guard now logs the offending names, cost, sampler
and pass count so a recurrence is diagnosable rather than invisible.
The same statistic is now visible where dispatch happens: `top` prints the
dispatch share of every process over a sliding window of the last 64 ticks
(and the lifetime tick count beside it), with the coefficient of variation.
The window matters because the joint sampler's bias moves with the epoch
phase: one 64-tick window showed job4 93.8% and job5 1.6% (cv 0.96, lifetime
205 ticks), a different window showed job8 91.3% — averaging over the whole
run hides both. Switching to `sampler product` and running 120 more ticks
moved the window to cv 0.33 while the lifetime counter still read 339, which
is exactly the before/after an operator needs. `top` also no longer crashes on
an undefined pass entry when the many-body path sets no pass lists (found by
this test).

Real SO(4) only: no complex phases, no 8/16-mode scaling, no loss/noise/
drift, no calibration. The "phase plate" preset is a real 0.90 rad rotation
on modes 2/3, not a complex single-mode phase; the studio's mesh is real
SO(4). The 129-point table is the shipped table; the 2π table profile is
not used by this studio. All numbers are code/tests/model measurements, not
hardware measurements.

## Pilot operations

`make check` is the gate: `verify.py` (wasm/model truth table), the fast core
tests (`test_qnn_core.js`, `test_seed_core.js`, `test_qnn_text.js`,
`test_hybrid_core.js`), the host guard tests and the browser acceptance suite.
`make test-llm` runs the heavy LLM core sweep (full finite-difference pass,
~3 min) on demand. `make test-e2e` alone runs the suite; `make test-qnn` adds
the full QNN training pass. The suite needs Node 22+ (`WebSocket`) and
`CHROME_BIN` or a chromium/chrome on `PATH`, boots a clean profile, serves
`site/` on a random port, and drives 20 scenarios through the real UI: boot and
26 app icons, crash isolation, SHA-256 seed branches, Bell 0.5/0.5, Grover
96.1%, vault write/kill/read/rotate, reload persistence, legacy migration,
bundle export/import across a reset, QKD key/send/rotate, scheduler RR q=4
metrics, cluster map-reduce verify and frozen completion time, self-heal
restore, the hybrid three-way comparison, the agent planning a cold goal and
writing a real file, live tasks, the qminsky register machine, the audit
viewer's pin and verify, and the audit chain. It fails on any `window.__errs`
entry.

The built-in `agent` command is deterministic first: `agent run <goal>` parses
ordinary file instructions (write, append, read, list, copy, move, delete), opens
real app windows (`open the calculator`) and runs shell commands (`run help`),
with no model in the loop, so it works on a
cold profile. It also drives app widgets: `click <app> <label>`, `type <app>
<text>` and `screen <app>` act on the real window, and `compute 12 * 8` opens
Calculator, presses 1 2 × 8 = and reads 96 from the display. `agent eval` scores eight held-out file tasks (8/8 via plans);
`agent eval model` measures the same tasks with only the 31k-parameter GPT and
is expected to be weak — the plan path is the shipped behaviour.

`agent params [nano|small|large|100m]` prints exact parameter counts without allocating
a model. The hybrid trainer can express a 100M brain (dModel 1024, 8 layers,
block 64: **100,941,824 params**) but this runtime cannot train it: measured on
the shipped trainer, a 6.3M model runs 2.99 s/step, a 25.3M model 15.6 s/step,
and a 100.9M forward pass costs 48.7 s for 32 tokens (0.13 GFLOP/s). One
block-64/batch-8 step on the 100M model is ~40 min and 1,000 steps ~663 h;
weights alone are 770 MB as f64, and weights+grads+Adam are ~3.1 GB. `agent
train` therefore refuses models above 5M params with that cost printed. A 100M
model is a candidate for an offline/GPU train with weights imported for
inference, not for in-tab training.

Vault storage is IndexedDB (`site/qms_store.js`): `kv` holds node state and
file metadata (name, sizes, IV only — no key or ciphertext copies), `shards`
holds one record per node and a file's four shards commit in one transaction.
Legacy `qms_vc_*` localStorage records are imported once on first open.
`QMSVaultStore.integrity()` reports files below the repair threshold, and the
app's Export/Import buttons move a whole vault (metadata + every shard) as one
JSON bundle, which is how a pilot moves data between browser profiles or
machines without a backend.

Host services are gated for pilots: `--token` (or `QMS_PROXY_TOKEN`) requires a
valid token on `/proxy`, `/img`, `/scan`, `/api/hop` and `/anchors`; open
`/qminsky_os.html?token=<token>` once to receive the HttpOnly cookie.
`--tokens-file` accepts `label:token` lines so a small pilot team has named
tokens (labels are recorded with every host anchor). Per-client rate limits
apply (120 proxy requests/10 s, 6 scans/min, 10 anchors/min), POST bodies are
capped, and responses carry `X-Content-Type-Options: nosniff` and
`Referrer-Policy: no-referrer`. Proxy targets that resolve to loopback,
private, link-local or reserved addresses are refused by default; pass
`--allow-private` only for local development. Keep the listener on 127.0.0.1
unless a token is set and the exposure is intentional.

Audit heads can be pinned outside the browser: the Audit Ledger's “Pin host”
POSTs the current count/head to `/anchors`, which appends a JSON line to
`--anchor-file` (default `~/.qms/anchors.jsonl`) and fsyncs it; “Verify host”
re-checks the live chain against that host-side pin. This closes the
profile-local-pin gap — the log and the pin no longer live in the same
storage — and each record names the token label that wrote it.

Per-user accounts and quotas: `tools/qms_accounts.py` manages an accounts JSON
(`--accounts-file`), storing only SHA-256 token hashes and printing each token
once. Quotas are per account: requests/min, scans/hour, anchors/hour,
collab events/min for the relay, and proxy MB/day. The server reloads the file
when its mtime changes, so `add`,
`disable`, `enable` and `rotate` take effect without a restart; a disabled
account gets 403, a rotated-out token stops working immediately, and quota
violations return 429 with `Retry-After` and a JSON body naming the scope,
limit and used count. Usage is appended to `--usage-file` and replayed into the
rolling counters at startup, so a restart does not reset quotas. Clients can
read their identity and usage from `/whoami`; the desktop shows the signed-in
account in the top bar when the server provides one.

Password login and sign-out: when `--accounts-file` is set, `/qminsky_os.html`
serves the `#loginGate` sign-in panel instead of the desktop; `POST /login`
takes `{username, password}`, verifies a scrypt hash (n=16384, r=8, p=1,
16-byte salt, 32-byte key) and sets an HttpOnly, SameSite=Strict `qms_token`
cookie with a 30-day Max-Age. `POST /logout` clears the session; `/whoami`
reports `mode` as `password` (fresh login), `account` (cookie), `token`
(bearer) or `open`. Ten bad attempts per IP per minute return 429 with
`Retry-After`, and a wrong password is delayed 250 ms before the 401. Sessions
are in-memory, so a proxy restart signs everyone out. Accounts are
created/enabled with `tools/qms_accounts.py add --password-stdin` and passwords
changed with `set-password --label … --password-stdin`; the accounts file
stores only scrypt hashes and stays 0600. Token-only accounts keep working with
`X-QMS-Token` or the bootstrap cookie, but get 401 on the password form; in
`open` mode (no accounts/token) the gate is skipped and `/whoami` reports
`mode: open`.

Multi-session collaboration: two browsers (or two accounts) share a room
through the host relay, not BroadcastChannel (which only spans one profile).
`GET /collab/stream?room=…&sid=…&since=…` is an SSE stream authorized by the
same cookie; `POST /collab/publish {room, sid, event}` appends one event and
the server stamps `seq` plus the author's account label (a client cannot claim
another identity). A room keeps the last 300 events plus the latest document
snapshot, so a session that joins late receives the current text immediately
and can replay what it missed; EventSource reconnects replay through
`Last-Event-ID`. Guardrails: room names `[A-Za-z0-9._-]{1,64}`, 16 clients per
room, 64 rooms (LRU), 96 KB per event, 256 KB per document, and
`collab_per_min` (default 900) counted per account and rebuilt from the usage
log after a restart. Rooms are durable: every published event is appended to
`--collab-dir/<room>.jsonl` and fsynced (default `~/.qms/collab`), and the log
is compacted every 200 events to the last 300 events plus one snapshot record.
A server restart rehydrates the room's sequence and document, so a late joiner
still converges and `seq` continues to increase. Room files are created 0600
inside a 0700 directory — the document text is plaintext at rest, so treat the
collab directory like the rest of the host state. The Collaborative Editor joins
room `meeting-notes` (room
field in its header) and QKD Link joins `qkd-link`; both keep BroadcastChannel
for same-profile tabs and dedupe the same message arriving over both
transports by `msgId`. Cluster and Raft remain single-profile protocol
simulations — they model nodes inside one browser, so relaying them would
misrepresent what is being tested. Access logs redact `token=` so the
bootstrap credential never lands in a log line.

App failures are contained: if an app's `mount()` throws, that window renders
an error card (label, message, short stack, Close button), a toast fires, an
`os.app-crash` receipt is appended to the audit ledger, and the rest of the
desktop keeps working. The e2e suite covers it by registering a deliberately
crashing app, asserting the card, opening Terminal beside it, and closing the
failed window.


How the apps authenticate: the bootstrap response sets an HttpOnly,
SameSite=Strict `qms_token` cookie (30-day Max-Age, so an installed desktop or
a reopened tab still works; `rotate`/`disable` revoke it immediately because
the server matches the hash). Every app transport — the Browser's
`/proxy?url=…`, the Audit Ledger's `/anchors` POST/GET, the Nmap app's `/scan`,
TinyBrowser's `/api/hop`, `innerHTML` images via `/img` — is a same-origin
request and therefore authorized by that cookie, with no token in the page and
no header plumbing per app. `site/qms_auth.js` adds the remaining pieces:
it captures a `?token=` from the address bar once (then strips it), sends
`X-QMS-Token` for hosts that authorize by header, and turns unsuccessful host
responses into readable reasons — "not signed in…", "host service refused:
account disabled", or "account quota reached: anchors_per_hour 1/1 — retry in
3559s". `tests/host/test_app_transports.py` drives the real bootstrap with a
cookie jar and asserts `/whoami`, `/proxy`, `/anchors` POST/GET work with the
cookie alone while `/scan` without it is refused.

Remote desktop through the host bridge: the Remote Desktop app opens a
WebSocket to `/vnc?host=…&port=…` on the SSH bridge (:8001). The bridge
authenticates to the real VNC server with type 2 (DES) when the app supplies a
password and type 1 otherwise, using `qms_vnc_auth.py`; it then presents the
SVL wasm client a synthetic type-1 handshake carrying the real ServerInit and
consumes the client's chosen/ClientInit, so the browser never sees the type-2
challenge. The bridge was verified against a fake type-2 server: a correct
password relays framebuffer updates and a wrong password returns `VNC auth
failed`. Known limitation: `vnc2.wasm` does not publish framebuffer dimensions
from the synthetic ServerInit (it returns err=1 with a 0×0 framebuffer), so the
in-OS pane stays blank even though the bridge relays updates; a plain-RFB
renderer or a wasm build with a working handshake path is the follow-up. The
bridge's auth does not depend on the wasm display.


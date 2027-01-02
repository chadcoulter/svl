<div class="memo">

## 00. Investor memo at a glance

**QMinSky OS is a working browser desktop with 28 apps on it, not a mockup.** One page delivers a window manager, a virtual filesystem, a process table, a hash-chained audit ledger, a per-account identity and quota layer, a session relay for multiplayer apps, a host workgroup service with roles and approvals, signed session proofs, a capability-brokered App Sandbox, and 28 desktop applications: eleven fault-injection and distributed-systems labs, ten quantum/verification tools, and seven system apps; Control Plane, Job and Trainer are installed job/utility windows rather than desktop icons. Each app is a real process with a PID, priority, state, memory accounting and CPU ticks. A live process table read during this report shows shell 900 B, QMinSky 4,096 B, Browser 4,096 B and Files 1,536 B.

**Problem.** Teams that work on quantum-ML experiments, self-healing data, and remote access assemble a simulator, a notebook, a key-management tool and a remote desktop from different vendors. The pieces do not share a filesystem, an audit trail, an identity, or a way to demonstrate failure behaviour. Most demos also stop at the happy path, so a buyer cannot tell a resilient system from a confident one.

**Solution.** QMinSky puts one shell, one VFS, one scheduler, one audit chain and one browser tab around those pieces, and it makes the failure paths first-class: a vault shard is corrupted and repaired with a certificate checked without the decoder; two nodes are killed and the data is reconstructed from survivors; a key is rotated and the old key is shown to fail; a watchdog restores corrupted files and re-hashes them independently; a scheduler asserts coverage instead of silently dropping runnable work. The same page now carries a real identity layer (accounts, quotas, token rotation, password login), a realtime relay, a host workgroup service with owner/admin/member roles and join approvals, a signed session-proof exporter, a capability-brokered App Sandbox, a spatial 3D desktop mode, and a live qsim field behind the wallpaper, so two sessions in different browsers can share a document, a QKD key exchange, a map-reduce job, or a workgroup.

**Measured, in this snapshot (14 December 2026).**

| What | Measured result |
|---|---|
| Desktop surface | 28 desktop icons, 38 registered app definitions (35 in four Start categories plus 3 Installed job/utility windows), boot to `running` in **243 ms** warm |
| Memory model | **9,092 B** minimal stack (shell 900 + Browser 4,096 + QMinSky 4,096) inside a 10 KiB envelope; live 4-process table **10,628 B**; 16 MiB simulated machine |
| Vault (h86v2) | 929 B file hash-matched after a 2-byte shard repair and after two node losses; repair certificate 10 B, `rc=2`, verified without the decoder; old key fails after rotation |
| Vault Cluster | 85 B plaintext → 101 B ciphertext, 4 shard pairs; killed 2 of 4 IndexedDB nodes; read recovered 85 B from 2 shards; rotation rejected the old ciphertext and the new readback matched |
| Grover Race | N=1024, target 238, **25** iterations, target probability **0.99946124**, measured index 238, probabilities sum 1.000000000000 |
| Scheduler Lab | RR q=4 on six processes: avg wait **17.0**, avg turnaround **24.5**, avg response **8.0**, 10 context switches, 100% CPU utilisation |
| Scheduler policy | Four samplers measured on one 8-job benchmark; set-score buys priority ordering (corr 0.85) and a 13% floor at ~24% completion cost; joint stays default; fairness regression n=6/11/12 passes for product and score, joint starves at n=12 |
| Snapshot Lab | 17 files, 17 directories, 12 audit receipts; verify PASS on format, manifest hash, audit chain, file bindings, directory list |
| Self-Healing Console | config.json corrupted, watchdog detected drift, 3 files restored, 3 independently re-hashed, audit receipt seq 14 |
| Identity / quotas | Per-account token, `/whoami` with four quotas, disabled and rotated tokens 403; usage survives restart; access log redacts the bootstrap token; password login uses scrypt and an HttpOnly cookie |
| Workgroups | 86 host checks pass: create/join/pending/approve/promote/step-down/revoke/rejoin, last-owner guard, CSRF, rate limits, restart persistence and owner transfer |
| Session proofs | `.qmp` binds the ledger and every served asset, signed by the host Ed25519 witness key; standalone verifier passes 9 tamper classes |
| Multiplayer relay | Two browsers, late joiner converged from the first frame, presence listed both accounts, edits matched with SHA-256 diff 0; QKD Link derived the same fingerprint in both sessions |
| Gate | `make check` green: verify 7 presets, five host suites (18/22/9/23/86 checks), e2e **27 scenarios**; separate login suite **18 checks**; e2e **28 scenarios** with QNN |
| Build | `build_kernels.py --check` OK; qsim `93af7eccd2d7c8ca` 2,027 B, Grover `eb92dd1b1b8fd012` 2,201 B; workgroup kernel rebuilt |

**What is real and what is simulated.** The window manager, VFS, process table, scheduler, identity/quota layer, relay, audit chain, IndexedDB store and all cryptography (WebCrypto AES-256-GCM, SHA-256, HMAC) are real code executing in the browser. The h86v2 erasure codec is the real C library compiled to wasm. The quantum circuits are classical statevector simulations; the node network, QKD photon source and "remote" services are simulated inside the page or served by a local host process. No claim is made about quantum hardware, FIPS validation, multi-tenant cloud isolation, or paid customers.

**The ask (proposed).** **$1.5M seed** — 45% engineering/product, 25% independent audit, 20% design partners/pilots, 10% distribution/operations. The next 12 months buy a clean tagged release, a vault scale curve, external review, and three design partners with one paid pilot.

</div>

<div class="page-break"></div>

## 1. Executive summary

QMinSky OS is a single-page desktop environment served over HTTP. It boots in a browser tab and exposes an operating-system surface: a shell, a virtual filesystem, a window manager, a process table, a scheduler, an audit ledger, an identity and quota layer, a session relay, a workgroup service, and 28 desktop applications. The current tree registers 38 app definitions; 28 appear on the desktop in three groups (System 7, Demos 11, Quantum 10). The Start menu's four categories hold 35 entries, and an Installed group adds Control Plane, Job and Trainer, which are utility/job windows rather than desktop icons. Two definitions (Cluster and Raft) are registered by their own modules when they load, which is why adding an app file is enough to make it a desktop citizen.

The desktop is not a gallery of screenshots. Every app is a process. The live table below was read from the shell in this snapshot with QMinSky, Browser and Files open:

```text
PID  1  running  prio  0  mem    1KB  cpu  51  tick  22  shell *
PID  2  ready    prio  1  mem    4KB  cpu   0  tick   2  QMinSky
PID  3  ready    prio  1  mem    4KB  cpu   0  tick   2  Browser
PID  4  running  prio  1  mem    2KB  cpu  73  tick   1  Files *
```

Those four numbers are QMinSky's emulated accounting: 900 B for the shell, 4,096 B each for QMinSky and Browser, 1,536 B for Files — 10,628 B total, which the status bar rounds to `mem 0.010 / 16 MB`. The minimal stack quoted throughout this report is shell + Browser + QMinSky = **9,092 B**, 88.8% of a 10 KiB design envelope. That figure describes the OS layer, not the host page: the simulated machine has 16 MiB of address space, of which 15,073,280 B is preallocated qsim scratch and 1,048,576 B is Grover scratch, and the delivery page is a static web app whose JS heap is measured separately.

**Why the product exists.** Three ordinary problems converge:

1. **Fragmentation.** Quantum-ML work, encrypted storage, and remote access usually live in different tools with different install stories and no shared audit trail.
2. **Distribution.** A browser/WASM target runs on a commodity laptop with no local toolchain — useful for demos, teaching, field/edge work and design-partner pilots, provided the host-side services are explicit.
3. **Verification as a feature.** Buyers are tired of confident output. This system shows boundary paths and negative results: a repair certificate verified without the decoder, an unrecoverable case reported as unrecoverable, a wrong data set rejected, an old key failing after rotation, a scheduler proving coverage rather than truncating silently, and a watchdog that re-hashes every restored file.

**What changed since the previous revision of this report.** The product is no longer a 13-app single-profile demo. It now has:

- **Demos group (11 apps):** Chaos Mode, Vault Cluster, QKD Chat, QKD Link, Grover Race, Snapshot Lab, Scheduler Lab, Self-Healing Console, Collaborative Editor, Cluster, Raft.
- **Quantum group (10 apps):** QMinSky, QNN Lab, Seed, Vault, Audit Ledger, Circuit Studio, Mission Runner, Nebula, Retro Cluster, Interference.
- **System group (7 apps):** Terminal, Browser, Files, Tasks, VNC, Nmap, Workgroups.
- **Start-menu only:** SSH, Editor, Calculator, Snake, Browser (SVL), Browser (SVL static). **Installed:** Control Plane, Job, Trainer.
- **Platform additions:** per-account identity and quotas with token disable/rotation and scrypt password login behind an in-OS gate; an HttpOnly-cookie credential model shared by every app transport; a session relay (`/collab/stream`, `/collab/publish`) with server-stamped authorship and bounded replay; a host workgroup service (`/api/wg/*`, `wg_core.wasm`, WGB1 snapshots, CSRF and rate limits); signed `.qmp` session proofs with a standalone verifier; a capability-brokered App Sandbox with receipted denials; an IndexedDB shard store with transactional writes; an isolated app-crash boundary; a spatial 3D desktop mode and a live qsim field behind the wallpaper; an Apps launcher with value-ordered categories; window snapping; a learned scheduler policy with outcome-gated weights and a set-score sampler; and a versioned service-worker cache (v406 with aligned precache URLs).

**The near-term product story.** The strongest wedge is the vault family: a browser-deployed, self-healing encrypted store with key rotation, decode-free repair verification, and now four-node reconstruction over durable IndexedDB shards. Workgroups is the adjacent collaboration wedge: SSO-style login, owner/admin/member roles, join approvals and revocation, all enforced in an SVL kernel and persisted through an atomic snapshot. QMinSky, Nebula, Retro Cluster and the interference workbench are the showcase and teaching surface. The OS shell is the distribution layer that makes all of it easy to try. That ordering matters: the vault has a clear operational pain; the workbench is differentiated but not a mass market on its own.

**The investment thesis.** QMinSky OS is a browser-delivered, verification-first environment for secure-data work and quantum-ML experimentation. Its near-term product is self-healing encrypted storage with decode-free repair and key rotation; its workbench is the showcase that makes the stack legible; its OS layer is small enough to audit in a table of numbers. The team measures its own claims, fixes real bugs, and exposes the checks in the runtime.

**What is not true yet.** There is no paid customer, no external security audit, no server-side tenancy, no vault scale curve beyond small files, and no hardware path. The quantum layer is simulation. The relay is a single host process with per-host room files. The distributed-systems labs are single-profile simulations. Workgroup sessions are in-memory (a proxy restart signs everyone out, though the WGB1 snapshot persists), there is no invite-token flow (the slug is the invite) and no cross-host fan-out; every authenticated user can see the workgroup list. The VNC bridge authenticates correctly, but the in-OS pane stays blank because `vnc2.wasm` does not publish framebuffer dimensions from the synthetic ServerInit. The qdozer numbers are one 4-node/8-core box, not a scale curve. Those limits are stated in §6 and §10 rather than smoothed over.

---

## 2. The product on one page

| Group | Apps | What the group is for |
|---|---|---|
| Demos | Chaos Mode, Vault Cluster, QKD Chat, QKD Link, Grover Race, Snapshot Lab, Scheduler Lab, Self-Healing Console, Collaborative Editor, Cluster, Raft | Executable failure paths and distributed-systems teaching: fault injection, repair, consensus, scheduling, snapshots, multi-session collaboration |
| Quantum | QMinSky, QNN Lab, Seed, Vault, Audit Ledger, Circuit Studio, Mission Runner, Nebula, Retro Cluster, Interference | Simulation, training, deterministic seeding, storage, audit, integrated mission verification, a live 3D state field, host-side retrosynthesis, and a statevector interferometer |
| System | Terminal, Browser, Files, Tasks, VNC, Nmap, Workgroups | The working desktop: shell, rendering engine, filesystem, process view, remote desktop, network inventory, and workgroup membership |
| Start-menu only | SSH, Editor, Calculator, Snake, Browser (SVL), Browser (SVL static) | Secondary surfaces registered in the same app registry and process model |
| Installed | Control Plane, Job, Trainer | Utility/job windows (many-body register, scheduled work unit, scheduler-advanced training) that are not desktop icons |

Every app is created from one registry entry that declares its label, icon, kind, priority and base memory, and a `create()` factory. The Start menu is generated from the same registry, so adding an app makes it reachable from the launcher, the desktop groups and the process table at once.

**The 20-minute evaluation.** Open the page, watch the boot line, open Tasks to see processes and scheduler state, open QMinSky to read dispatches/coverage, run the Vault or Vault Cluster demo to see a hash match after faults and an old key rejected, run Grover Race to see a measured amplitude amplification, run Snapshot Lab to see a five-check PASS, run Self-Healing Console to see detect→restore→re-hash→receipt, and open two sessions of QKD Link or the Collaborative Editor to see the relay carry state between them. Then open Retro Cluster (with `make qdozer` running) to see a verified route and a 2.4× bench, launch Nebula or Interference to see the live state field/interferometer, toggle `3d on` or `field on` to change the desktop, run Workgroups (with `make serve`) to sign in and approve a join, and run **attest** to download and verify a signed `.qmp`. That sequence exercises every claim class in this report: simulation, cryptography, storage, scheduling, audit, identity, realtime, host compute and presentation.

---

## 3. How the OS works

### 3.1 Shell, window manager, app registry

The page loads one HTML file, one stylesheet, the app modules and a set of WebAssembly kernels. The window manager owns z-order, drag, resize, minimise, maximise, close, snapping and a taskbar of running windows. The Start menu is built from `DESKTOP_GROUPS` and `START_GROUPS`, with a value-ordered Apps launcher (Demos 11, Quantum 10, Network 3, System 11, Installed 3), a searchable "All apps" surface whose count equals the registry, and a command palette. The desktop renders grouped icons; the taskbar shows running apps, a qsim activity chip (`qsim A 23 · B 4 · 1p · 2d · 0µs` in one live read), a clock, the signed-in identity chip, and an Aurora/Field background toggle. Ctrl+Arrow halves/maximizes/restores the active window and dragging it to a screen quarter snaps it; both are e2e-tested.

Two design choices matter for the investor story:

- **One registry, three surfaces.** Desktop icons, Start menu and process creation read the same registry, so the product cannot drift into "menu apps" that are not real processes.
- **Isolated app failure.** A crashing app is contained to its window rather than taking down the desktop; the e2e suite asserts this (`app crash is isolated to its window`).
- **Presentation modes.** The topbar Aurora/Field toggle (or `field on / off / status`) swaps a calm CSS 2D quantum aurora for the WebGL2 qsim field; `3d on / off / toggle / status` puts the window layer on a CSS-3D plane. Both are presentation only: geometry, hit-testing and app behavior are unchanged, and the choices persist in localStorage.

The shell is the front door. It parses commands against the VFS, supports pipes and redirection for the built-in tool set, keeps history, and runs long jobs (QNN training, LLM training, fetches) asynchronously so the UI stays responsive. The tree also ships a small Git implementation over the text-only VFS: a live session ran `git init`, `git add -A`, `git commit`, `git log --oneline` and `git status` and produced a real commit hash and a clean-tree report. That is useful for reproducible snapshots of experiment notes, not a replacement for server-side version control.

### 3.2 Process model, memory and scheduler

Each app declares a `baseMem` value. The kernel allocates it in the emulated process table and reports PID, state, priority, memory, CPU ticks and tick count. The current assignments:

| Process | baseMem | Role |
|---|---:|---|
| shell | 900 B | command interpreter |
| Calculator | 512 B | arithmetic |
| VNC / Nmap / Editor / Tasks / Workgroups / Interference | 2,048 B | system and lab apps |
| Files | 1,536 B | file manager |
| SSH / Snake / Seed | 1,024 B | small clients |
| Browser variants | 4,096 B | rendering engine |
| QMinSky / Vault / Mission Runner / Vault Cluster / Retro Cluster | 4,096 B | heavy apps |
| Nebula | 3,072 B | 3D state field |
| QNN Lab / Circuit Studio / Chaos / QKD / Snapshot / Self-Healing / Cluster / Raft | 3,072–4,096 B | lab apps |

The scheduler is a cooperative tick loop. The QMinSky control plane is a small register machine with control/data register pairs, a six-step instruction sequence, a branch table, and two banks (A and B). Work is dispatched in 16-candidate chunks; a multi-pass path unions coverage across banks so a large runnable set is not silently truncated at a per-bank batch limit. The live panel exposes dispatches, selected PIDs, coverage (`4/4` in this run), passes, per-bank call counts, per-process dispatch share and a register trace. The design rejects a plain prefix/suffix split because it can strand high-priority work on one side; the coverage assertion is part of the contract, not a debug print.

**Learning and fairness.** The scheduler can learn dispatch weights from outcomes, gated on held-out seeds, and persist them across reloads. On one 8-job benchmark the four samplers measure: marginal 341.22 mean completion / 379.4 ticks / 293.8 collisions; joint 65.82 / 90.8 / 0; product 72.96 / 96.4 / 0; priority 79.86 / 119 / 0; set-score 81.74 / 92 / 0. Set-score weights each feasible set by `exp(alpha * mean(priority + age*wait))`; at alpha 5/age 3 it reaches correlation 0.85 with a 13% floor (shares 17–33%), while alpha 5/age 0 falls to a 5% floor. It is opt-in because joint is faster and is the sampler the receipts describe; set-score costs about 24% completion for priority ordering and a protected tail. The masked sampler previously starved high-index processes (11 processes: one at 95% of dispatches, another at 1%, CV 0.95); product mode gives 17–38% per process at CV 0.29. The dispatcher now re-validates the selected set, PID uniqueness is an invariant, the mask is audited against its own output, fault-tolerant dispatch handles constraint-projected jobs, duplicate-PID launches from overlapping trainer windows are fixed, and the scheduler can advance real training steps instead of only moving an animation. Phase dither and temperature scaling are available mitigations, but on the fairness bench neither beats product mode: dither moves n=12 CV 1.32 → 0.75 and still leaves a 0% process live, while T=100 reaches CV 0.32 at 11 processes only by flattening the register's already-flat marginals.

### 3.3 Storage: VFS, IndexedDB, snapshots

There are three storage tiers, and the report keeps them separate:

1. **VFS in localStorage.** Text files and directories, per browser profile, synchronous and roughly 5 MB per origin. It is what Terminal, Files, Editor, Mission Runner and Snapshot Lab operate on. It persists across reloads in one profile; it is not synced and not a server database.
2. **IndexedDB shard store (`qms_store.js`).** Used by Vault Cluster. A database with a `kv` store (nodes and file metadata, never key material) and a `shards` store (`{id, fileId, node, fileShardB64, keyShardB64, ts}`). All shard writes for one file commit in a single transaction, so a kill or quota failure cannot leave half a shard set behind. Legacy localStorage shards are imported once on first open.
3. **Snapshot files.** A canonical JSON export of the VFS plus the audit ledger, with a manifest hash and per-file SHA-256; verifiable in a fresh profile and restorable into an isolated sandbox before install.

The reason for the IndexedDB tier is stated in the source and worth repeating: a vault that can lose a shard mid-write is not a vault. localStorage has no atomicity across keys and silently drops data on quota errors; a transactional store is the minimum credible substrate for shard sets.

### 3.4 Identity, accounts and quotas

The single-profile demo became multi-account without adding per-app tokens:

- A `qms_accounts.py` CLI creates accounts (`init`, `add --label alice --anchors-per-hour …`, `list`, `disable`, `rotate`). An account record carries an id, label, hashed token, quota set and disabled flag.
- The host serves the desktop only through a bootstrap URL that sets an **HttpOnly `qms_token` cookie**. `/whoami`, `/proxy`, `/anchors`, `/scan` and `/collab/*` all authorize from that cookie. Apps never hold a token in JS, so a compromised page cannot mint its own identity.
- Default quotas are 120 requests/min, 100 MB/day through the proxy, 6 scans/hour, 10 anchors/hour and 900 collab publishes/min, with endpoint-specific rate limits on top (`/proxy` 120/10 s, `/img` 120/10 s, `/api/hop` 240/10 s, `/scan` 6/60 s, `/anchors` 10/60 s, `/collab/publish` 900/60 s, `/collab/stream` 30/60 s).
- Usage is appended to `~/.qms/usage.jsonl` with the method and endpoint; counters are rebuilt from the log at startup, so a restart does not reset abuse limits. `/whoami` returns identity, quotas and recent usage.
- Disabling or rotating a token takes effect immediately: the host tests assert 403 on `/anchors` and `authenticated:false` on `/whoami` for both cases.
- The access log is overridden to redact `token=` so a bootstrap credential never lands in stderr; a host test asserts the redaction.

In the UI this appears as a toolbar chip: `signed in: alice` with a title listing all quotas. On a static server with no `/whoami`, the chip stays hidden and the desktop behaves exactly as before — the identity layer is additive, not a hard dependency.

**Password login is a second, separate mode.** When the host is started with `--accounts-file`, `/qminsky_os.html` serves a `#loginGate` panel instead of the desktop. `POST /login` takes `{username, password}`, verifies a scrypt hash (n=16384, r=8, p=1, 16-byte salt, 32-byte key), and sets an HttpOnly, SameSite=Strict `qms_token` cookie with a 30-day Max-Age; `POST /logout` clears it. Ten bad attempts per IP per minute return 429 with `Retry-After`, and a wrong password is delayed 250 ms before the 401. Token-only accounts keep working with `X-QMS-Token` or the bootstrap cookie but get 401 on the password form; in `open` mode (no accounts/token) the gate is skipped. Sessions are in-memory, so a proxy restart signs everyone out; the accounts file stores only scrypt hashes and stays 0600. Accounts are created with `tools/qms_accounts.py add --password-stdin` and passwords changed with `set-password --label … --password-stdin`.

**Workgroups use their own session cookie.** The workgroup server never stores account passwords: it checks the QMS scrypt hash and keeps an opaque per-account auth reference, then issues an HttpOnly `wg_session` cookie (SameSite=Strict, 12 h default) and requires a same-origin `Origin`/`Referer` on state-changing requests. Token-only accounts can call `/api/wg/*` with `X-QMS-Token` or a bearer token and skip the CSRF check. The workgroup app embeds `/wg.html` in a same-origin iframe; the proxy forwards it and `/api/wg/*` to the workgroup server on port 8765.

### 3.5 Realtime relay and multiplayer

BroadcastChannel only spans one profile on one origin, so it cannot connect two sessions in different browsers or accounts. The host therefore exposes a small relay:

```text
GET  /collab/stream?room=…&sid=…&since=…   SSE, cookie-authorized
POST /collab/publish {room, sid, event}    one event, server-stamped seq
```

Rooms are keyed by a validated name (`[A-Za-z0-9._-]{1,64}`), capped at 64 with LRU eviction and 16 subscribers each, and keep a bounded replay log (300 events, 96 KB/event, 256 KB document) plus the latest document snapshot, so a late joiner converges from the first frame instead of waiting for the next keystroke. Each publish is appended to a per-room JSONL file under `~/.qms/collab/` with `fsync`, and a room rehydrates its events and document from that file when the host restarts; the stream itself reconnects every 600 s. A room is therefore durable on one host, not a cross-host service. The **server stamps the author** from the authenticated account label; payload-supplied names are ignored, so a peer cannot claim another identity. Streams are separate from `requests_per_min` and have their own quota.

Apps opt in rather than depend on it: `qms_bus.js` probes `/whoami` first; if the host does not answer, the bus reports "offline" and the app keeps its BroadcastChannel behaviour. The Collaborative Editor, QKD Link, Cluster and Raft use the relay where available. A two-browser test (alice and bob, separate profiles) produced a late-joiner document snapshot, presence for both accounts, bidirectional edits with SHA-256 diff 0, and matching QKD fingerprints.

### 3.6 Host services and the security boundary

The browser page has no raw sockets. Four host services are explicit:

| Service | Purpose | Guard |
|---|---|---|
| `/proxy` | HTTP fetch for the Browser app | token required; private/loopback targets refused; size and timeout caps |
| `/img` | image fetch for rendering | token required; rate-limited |
| `/scan` | real `nmap` execution for the Nmap app | token required; 6/hour quota; output parsed into cards |
| `/api/hop` + SSH/VNC bridges | remote access transports | token required; WebSocket bridges documented as host services; the VNC bridge authenticates to the real server with type-2 DES and presents a synthetic type-1 handshake to the wasm client |
| `/login` / `/logout` | password gate and session clear | scrypt verification, HttpOnly cookie, per-IP failure throttling |
| `/api/wg/*` | workgroup service on :8765 | QMS login, `wg_session` cookie, CSRF, rate limits, WGB1 snapshot |
| `/qdz/*` | qdozer retrosynthesis fork pool on :8791 | host compute with audit receipts; the browser only orchestrates |

The proxy guard suite covers 401 without a token, bootstrap redirect, 403 without a token, refusal of a private target, anchor authentication and validation, per-token labels, and a 429 on the anchor rate limit. This is the correct shape for a local pilot: the boundary is visible, credentialled and rate-limited, and a deployment can document exactly which services it exposes and to whom.

### 3.7 Build, tests and CI

`make check` is the release gate and runs four layers:

1. `verify.py` — seven presets, identity check, negative control (`RESULT OK`).
2. Core JS tests — `test_qnn_core`, `test_seed_core`, `test_qnn_text` including gradient checks.
3. Five host suites in `make check` — proxy guard **18**, accounts **22**, app transports **9**, collab relay **23**, workgroups **86** checks — plus the separate login suite at **18** checks.
4. Browser e2e — **27 scenarios** in `make check`, and **28 with `--with-qnn`**, covering app launch, the Apps launcher, crash isolation, seed derivation, circuit presets, the interference hologram (click collapses, eraser restores fringes), vault-cluster migration/kill/reload/bundle, QKD rotation, scheduler metrics, cluster map-reduce, self-heal, the hybrid three-way comparison, the agent planning a cold goal, tasks, qminsky dual-bank, the live field, Nebula, 3D desktop, Retro Cluster, audit chain, window snapping and a page-error check.

Kernel reproducibility is part of the build, not a claim: `python3 build_kernels.py --check` rebuilds both shipped kernels and compares hashes — `qminsky_qsim_batch.wasm` `93af7eccd2d7c8ca` (2,027 B) and `qminsky_grover256.wasm` `eb92dd1b1b8fd012` (2,201 B) — both OK in this snapshot. A GitHub Actions workflow is configured to run the same gate on push.

---

## 4. The feature catalogue

The rest of this section is the core of the report: every feature with **what it does**, **how it works**, and **the problem it solves**, followed by the evidence and the limit. Measurements are labelled by source: *live* (run for this report, 14 Dec 2026), *recorded* (measured earlier in the same working tree and reproducible via the gate), or *simulated* (the mechanism is a model, not hardware).

### 4.1 Demos — executable failure paths

#### 4.1.1 Chaos Mode

**What it does.** Runs a scripted incident against the vault and the audit ledger, then shows the independent verifier catching each failure and the system recovering. Vault faults are real (corrupt a shard, kill two nodes, rotate the key); ledger drills run on clones so the live chain is not destroyed.

**How it works.** The app creates a hidden vault instance, writes a file, then injects faults through the same code paths the Vault app uses. After each fault it calls the verifier rather than reading a success flag: certificate check for the repaired shard, reconstruction from survivors, decrypt with the old key expected to fail. Ledger drills clone the chain, tamper with a receipt or a bound file, and run the verifier against the clone; the one drill that modifies a live file restores it afterwards.

**Problem it solves.** Resilience claims are usually demonstrated once, on a good day. Chaos Mode makes the failure path a button: a buyer can watch detection, repair and verification happen, and can see what the system reports when recovery is impossible.

**Evidence / limit.** The drills execute real code on real shard data; the node network and photon source remain simulated. It is a demonstration harness, not a production chaos scheduler with blast-radius controls.

#### 4.1.2 Vault Cluster

**What it does.** Spreads an encrypted file and its key across four nodes, lets the operator kill nodes, and reconstructs from the survivors. Rotating the key re-encrypts and redistributes; the old ciphertext is then rejected.

**How it works.** A file is encrypted with AES-256-GCM. Both the ciphertext and the key are Reed–Solomon encoded 2+2 over GF(256) and distributed as one file-shard plus one key-shard pair per node. Each node owns an isolated shard set in IndexedDB via `qms_store.js`; a kill destroys that node's records. With two of four nodes alive, both the ciphertext and the key are reconstructed, so reads continue. Metadata (names, sizes, IVs) lives in the same database but never stores the raw AES key or a second copy of the ciphertext — the only copy of the key is the shard set, which is what makes a kill meaningful.

**Problem it solves.** Two failures at once: a single-copy key (backup the file, forget the key) and a store that can half-write a shard set on quota or crash. It demonstrates durable, fault-tolerant custody of both data and key on a client, with a rotation path that proves the old material is dead.

**Evidence / limit (live).** 85 B plaintext → 101 B ciphertext, 4 shard pairs distributed. Two nodes killed; `Read pilot-note.txt from 2 shard(s); 85 B recovered`, with the correct plaintext preview. Rotation: `new key cannot read old ciphertext; new readback matches (2 shards)`. The gate also covers legacy migration, reload persistence and bundle export/import. Four nodes is a demo topology; there is no scale curve, no cross-device replication, and IndexedDB is still browser-local.

#### 4.1.3 QKD Chat

**What it does.** Two parties run a simulated BB84 exchange, derive a key, exchange AES-256-GCM messages, enable an eavesdropper, rotate the key, and verify that the old key no longer decrypts.

**How it works.** The app models a photon source and channel: bits and bases are generated, sifted on matching bases, a public sample is compared, and a QBER estimate decides whether to proceed. Privacy amplification and HKDF produce AES-256 and MAC keys; messages use real WebCrypto. The Eve toggle intercepts and re-sends with random bases, which raises the sifted error rate above the threshold.

**Problem it solves.** Key lifecycle education and demonstration: generation, detection, rotation and negative testing in one window. It shows why a QKD link is only useful with authentication and why rotation must be tested, not assumed.

**Evidence / limit.** The symmetric crypto is real; the quantum channel is simulated. QBER behaviour is a protocol model, not a detector model, and no hardware or key-rate claim is made.

#### 4.1.4 QKD Link

**What it does.** Two windows — or two browsers, via the host relay — act as Alice and Bob, exchange qubit descriptions, derive a key locally, and exchange encrypted messages. Eve can intercept; the sifted error rate should reveal it.

**How it works.** Each side generates bits and bases for 64 qubits. The descriptions travel over BroadcastChannel (same profile) or a `/collab` room (different sessions). Bob measures with his own bases; both sift on matches, compare a public sample of 16, and derive an AES-256-GCM key locally. **The key is never transmitted** — only a fingerprint is compared. Eve re-sends with random bases, which decorrelates the sample and pushes the error rate above the 10% threshold. Message IDs and dedupe prevent the announce ping-pong that a naive first implementation produced once the relay carried it.

**Problem it solves.** It proves that two independent sessions can agree on a key without transmitting it, and that the relay can carry a protocol handshake with server-stamped identity so a peer cannot impersonate the other account. It is also the clearest demo of why authentication matters: without it, an active attacker is a man-in-the-middle regardless of QBER.

**Evidence / limit (recorded).** Two separate profiles (alice, bob) auto-assigned Alice/Bob across sessions and derived the same fingerprint `1bd56c8958ee151723a8b7b3…`; edits and messages flowed both ways. Simulated channel, software QKD, no hardware claim.

#### 4.1.5 Grover Race

**What it does.** Runs a real statevector Grover search step by step alongside the classical linear-search cost, showing amplitude amplification and the measured index.

**How it works.** For N = 64, 256, 1024 or 4096, the app builds an exact statevector, applies an oracle that phase-flips the target and a diffusion operator, and iterates `floor(π/4·√N)` times. It reports the target probability, the measured index, the probability sum (a sanity check), the oracle-query count and the classical average/worst case (N/2 and N), and appends a receipt to the audit ledger.

**Problem it solves.** Grover is routinely oversold. This lab makes the quadratic gap concrete and honest: 25 oracle queries versus 512 average classical guesses at N=1024, with a visible probability distribution and a numerical invariant that must sum to 1.

**Evidence / limit (live).** N=1024, target 238: 25 iterations, target probability **0.99946124**, measured index 238, `probabilities sum 1.000000000000 ok`, receipt appended. Classical simulation; not a hardware timing or cryptanalysis claim.

#### 4.1.6 Snapshot Lab

**What it does.** Exports the virtual filesystem and the audit ledger into one JSON snapshot, computes a canonical manifest hash and per-file SHA-256, verifies the audit chain, restores into an isolated sandbox, and optionally installs back into the live OS with a receipt.

**How it works.** The snapshot carries files, directories, audit entries and metadata in a canonical ordering. Verification recomputes the manifest from the payload, re-verifies the hash chain, checks each file binding, and checks the directory list. Isolated restore runs the same checks against a sandbox namespace, so a bad snapshot is rejected before it can touch live state. Install writes the files back and appends a restore receipt to the ledger.

**Problem it solves.** Backup is easy to claim and hard to trust. This makes restore a tested, reversible operation with a manifest a third party can recompute. It also produces the recovery artifact the Self-Healing Console exports, so the two tools interoperate.

**Evidence / limit (live).** Created a snapshot with 17 files, 17 directories and 12 audit receipts; manifest `8670b74a82ff885e9379233ce9a202516199442539326e2fa1cda401caa005c9`; verification `PASS — Format:ok; Manifest hash:ok; Audit chain:ok; File bindings:ok; Directory list:ok`. The snapshot is evidence with a hash, not a signed trust anchor; pin the manifest in the audit ledger if an external reference is required.

#### 4.1.7 Scheduler Lab

**What it does.** Simulates classic CPU scheduling policies — FCFS, non-preemptive SJF, non-preemptive priority, and round-robin with a tunable quantum — draws the full Gantt chart, animates a playhead, and compares every policy on the same workload.

**How it works.** A workload generator (interactive, batch, mixed, random) produces processes with arrival time, burst, and priority. Each policy builds a schedule, computes wait, turnaround, response, throughput, CPU utilisation and context switches, and animates execution. The comparison mode reruns the same process set under six policy/quanta combinations so differences are attributable to the policy, not the workload.

**Problem it solves.** Scheduling is where "the OS" becomes real to a buyer, and where intuition is usually wrong: SJF minimises average wait but starves long jobs; priority inverts under load; round-robin trades turnaround for responsiveness. The lab makes those trade-offs measurable and gives the OS a shared vocabulary (arrival, burst, priority) with its process table.

**Evidence / limit (live).** Mixed workload, six processes, RR q=4: avg wait **17.0**, avg turnaround **24.5**, avg response **8.0**, throughput 0.13/time, CPU utilisation **100%**, **10** context switches. The e2e suite asserts the RR q=4 metrics. It is a teaching simulator, not the desktop's real-time scheduler.

#### 4.1.8 Self-Healing Console

**What it does.** Watches a small set of protected files, detects corruption, deletion or a simulated partition, restores the last known-good baseline, independently re-hashes every file, and appends an audit receipt.

**How it works.** Three protected files under `/tmp/selfheal` are baselined into a manifest. A watchdog re-hashes them every 1.5 s. Fault buttons inject a bad payload, delete a file, or flip the network-partition probe. On drift the console restores from the baseline, recomputes the manifest, compares it to the baseline, and writes a `selfheal.restore` receipt. The recovery snapshot is exported in the Snapshot Lab v2 format so Snapshot Lab can load and verify it too.

**Problem it solves.** Configuration drift and silent corruption are the failure mode operators actually hit. The console demonstrates the full loop — detect, restore, prove — instead of only the restore, and it makes the proof independent of the component that performed the repair.

**Evidence / limit (live).** `config.json` corrupted → watchdog detected 1 drift event → 3 files restored → `Independent re-hash verified all 3 files against the baseline` → audit receipt seq 14; mismatches 0 of 3. Faults are local and deterministic; this is a resilience demo, not a claim about hardware failure rates or real-time recovery.

#### 4.1.9 Collaborative Editor

**What it does.** Two instances of the app share one document across tabs (same profile) and across browsers (host relay), with live presence, caret positions, a peer-text hash, and a line diff when the copies disagree.

**How it works.** Each window keeps a full text snapshot and a monotonic version. A newer snapshot wins by `(version, timestamp, windowId)` — last-writer-wins, not a CRDT. Transport is BroadcastChannel when available and the `/collab` relay when the host answers `/whoami`; the relay keeps the latest document so a late joiner starts converged. Presence carries names, colours and carets. Every window independently SHA-256 hashes its own text and the peer's, and renders a diff when they differ. The document is mirrored in localStorage for reload survival.

**Problem it solves.** Multi-session editing usually requires standing up a server and a sync engine. This gives a working two-session editor on the existing relay, with an explicit consistency model and a visible convergence check, which is enough for a pilot and honest about what it is not.

**Evidence / limit (recorded + gate).** Two browsers, late joiner received the snapshot, presence listed both accounts, edits matched with SHA-256 diff 0; relay suite 23 checks covers auth, replay, sequence continuity across restart, room validation and quotas. LWW snapshots lose concurrent edits by design; there is no operational transform, no CRDT, and no offline merge.

#### 4.1.10 Cluster

**What it does.** Runs a distributed map-reduce word count across OS windows/tabs acting as nodes: a coordinator dispatches shard ranges, workers return partial counts, and the coordinator merges, runs a single-node reference count, and reports PASS/FAIL.

**How it works.** Nodes discover each other over BroadcastChannel with `hello`/`heartbeat`/`welcome`/`who` messages. The coordinator assigns one shard range per worker, tracks liveness, reassigns shards when a worker closes, merges `map-result` messages, and compares the merged counts to a local reference over the same corpus. A completed job freezes its elapsed time and emits `job-complete` with the verification verdict.

**Problem it solves.** Distributed data processing is normally taught with a cluster the student does not have. This makes sharding, straggler handling, reassignment and independent verification observable in tabs, and gives the team a harness for testing merge logic.

**Evidence / limit (recorded + gate).** A 300,000-token corpus map-reduced and verified PASS; the e2e suite covers map-reduce verification and elapsed-time freezing. Nodes are simulated in one browser profile over BroadcastChannel; there is no network partition, no cross-machine transport, and no fault model beyond tab close.

#### 4.1.11 Raft

**What it does.** Demonstrates Raft consensus across simulated nodes: leader election with randomized timeouts, append-only log replication, majority commit, and application to a small key-value state machine, with buttons to kill or partition the leader and heal the cluster.

**How it works.** Each tab is a node. Nodes discover each other over BroadcastChannel, run elections with randomized timeouts, replicate client entries (`set key=value`, `inc key`), commit once a majority has an entry, and apply entries in index order so state machines converge. Fault buttons stop heartbeats or split the group; healing triggers a new election and rebalancing.

**Problem it solves.** Consensus is the canonical "I read the paper" claim. Running elections, replication and majority commit in front of a buyer — and then breaking them — is a much stronger signal than a diagram.

**Evidence / limit.** Working lab implementation of the protocol mechanics in a browser. It is explicitly **not** production Raft: no persistence, no log snapshots, no membership changes beyond the fixed 1–3 node demo, and no linearizable read-index lease across partitions. Nodes are simulated in one profile.

### 4.2 Quantum and verification

#### 4.2.1 QMinSky

**What it does.** The compute showcase: batched quantum-circuit marginals for up to 8 qubits, driven by a four-register control plane with two scheduling banks, live register trace and coverage accounting.

**How it works.** `qminsky_qsim_batch.wasm` (2,027 B, rebuilt byte-identically) preallocates 230 pages of 64 KiB and computes full or partial marginals for batched candidates; the JS layer supplies gate parameters and host transcendentals. The control plane holds control/data register pairs, executes a six-step instruction sequence, and selects runnable processes from a branch table with probability thresholds and cumulative selection. The scheduler dispatches 16-candidate chunks across banks A and B in multiple passes and asserts that the union of executed PIDs covers the runnable set.

**Problem it solves.** Two problems in one surface: a fast, small statevector kernel that runs in a tab, and a scheduler that can prove it did not drop work. Coverage assertions are rare in demos and valuable in production; the panel makes them visible.

**Evidence / limit (live + recorded).** Live panel: `2 dispatches · 2 selected · 4/4 covered · 1 passes`, calls A 23 / B 4, `mem 0.010 / 16 MB`. Recorded benchmarks: batched kernel 2.10–3.80× faster per candidate than the old per-gate driver across bp 4–20; 160,000 branch/gate evaluations in 4.00 ms; at bp 16 the kernel is 87% of cost. O(bp·2^bp) complexity is unchanged — the speedup is a constant factor, not a complexity change.

#### 4.2.2 QNN Lab

**What it does.** Trains a 2-qubit variational classifier in the browser: a 12-parameter ansatz with RY/RZ rotations and a CNOT ring, exact parameter-shift gradients, restart pooling, and a top-k ensemble selected on validation accuracy.

**How it works.** The ansatz is a fixed two-qubit circuit; gradients come from the parameter-shift rule, so there is no autodiff and no finite-difference approximation. Training builds a restart pool (6, extended to 10 or 16 while validation accuracy is weak), tracks train/validation curves, and can average a top-k ensemble (k ≤ 5) chosen on validation — never on test. The UI renders the circuit, Bloch vectors, readout probabilities and the training curve.

**Problem it solves.** Quantum-ML tutorials usually hide the optimiser behind a framework. This lab exposes the exact gradient, the selection rule and the failure modes on small datasets, which is what a researcher needs to trust a result and what an investor needs to see that the "AI" is not a black box.

**Evidence / limit (recorded + gate).** Documented harness runs: 100.0% checker, 95.8% circles, 80.0% moons; 12 parameters; parameter-shift gradient agrees with finite differences to 5.01e-8; a 1,848-parameter gradient check agrees to 1.56e-7. Live training reached 100% at step 56/240 in one stochastic run, but the curve is noisy at this size — the harness numbers are the stable claim. Simulation only; tiny datasets; no claim of quantum advantage.

#### 4.2.3 Seed

**What it does.** Derives four deterministic branch seeds from one input using an SVL-compiled WASM kernel with a SHA-256 core, so a stochastic experiment can be reproduced exactly.

**How it works.** The kernel takes a user seed, runs the four-branch derivation in WASM, and returns four 256-bit values plus a registry entry the OS stores. Every app that needs randomness can take a branch from the same derivation, so a run is described by one seed and a branch index.

**Problem it solves.** Reproducibility. "It trained to 96%" is not a result unless the run can be replayed; deterministic branch derivation is the smallest credible mechanism, and doing it in the same WASM pipeline as the rest of the compute keeps the story consistent.

**Evidence / limit (gate).** `seed derives SHA-256 branches` passes in e2e; the derivation is deterministic and byte-stable across reloads. It is a seeding mechanism, not a guarantee that every stochastic path in every app consumes it.

#### 4.2.4 Vault

**What it does.** The original self-healing vault: an encrypted file split 6+2 across eight simulated nodes, with bit-rot repair verified by a decode-free certificate, reconstruction from survivors, and key rotation with a negative test.

**How it works.** AES-GCM encrypts the file under a key derived from a BB84-style exchange and HKDF. The ciphertext is split into 6 data + 2 parity shards over 8 nodes. Each shard carries a 414-byte h86v2 block: header, data, parity, fingerprint and a 32-byte anchor, using two systematic RS(186,182) codes over GF(256), t = 2 per half. A corrupted shard is repaired and a short certificate is verified by `check_cert` **without running the decoder**; missing nodes are reconstructed by a GF solve over the survivors. Rotation re-encrypts under a fresh exchange and the old key must fail.

**Problem it solves.** Storage that heals itself is only useful if verification is cheap and the key lifecycle is real. Decode-free certificates make repair auditable without a full decode; rotation with a negative test proves the old material is no longer sufficient.

**Evidence / limit (recorded, code unchanged in this snapshot).** 929 B file: 2 bytes flipped in one shard → repaired, certificate 10 B `010a00ff00010a005a00` with `rc=2`, certificate verified without decoder, read hash `db4ad4805a42ca6a10ac…` matched. Two nodes offline → 6/8 shards present, two reconstructed by 6×6 GF solve, same hash. Rotation → `old-key decrypt FAIL`. Timings (encode 28.30 ms, repair 2.00 ms, read 22.50 ms, reconstruct 4.10 ms, read 28.10 ms) are page-local and vary with cache. 929 B is a mechanism proof, not a scale curve; the vault is not FIPS-validated and has not been externally audited.

#### 4.2.5 Audit Ledger

**What it does.** Records every stage as a hash-chained receipt, verifies the chain independently, runs tamper drills on clones, pins an external head, and re-reads bound files to confirm they still match.

**How it works.** Each receipt carries the previous hash, an action, a payload digest and a sequence number, so altering any entry breaks the chain. The verifier recomputes the chain from the log, checks the pinned head, and re-hashes bound files. Drills clone the log, tamper with a receipt or a file, run the verifier, and show the exact failure; the live log is never edited during a drill.

**Problem it solves.** Audit is usually a log nobody checks. This makes the check executable and gives every other app a place to write evidence: the Vault, Mission Runner, Grover Race, Snapshot Lab and Self-Healing Console all append receipts.

**Evidence / limit (gate).** `audit app verifies and pins the chain` and `audit chain verifies after the run` pass; tamper drills detect modified receipts and bound files. The chain is tamper-evident, not tamper-proof: an attacker with write access to the whole log and the pin can rewrite both, which is why the head is exportable and intended for external pinning.

#### 4.2.6 Circuit Studio

**What it does.** Builds and runs classical statevector circuits, including Grover search presets, shows counts, probabilities and Bloch vectors, and appends a receipt for the run.

**How it works.** A circuit description (gates, qubits, shots, seed) is executed by the statevector core; the app renders the circuit, the resulting distribution and per-qubit Bloch vectors, and writes a receipt with the parameters and result digest. Presets make the common demos one click.

**Problem it solves.** It gives the user the exact circuit behind a headline number. When Mission Runner reports a Grover target probability, Circuit Studio is where that number can be re-derived and inspected.

**Evidence / limit (gate).** Bell preset gives 0.5/0.5 on 00 and 11; Grover-4 finds the target in 3 iterations at 96.1%; receipts append. Classical simulation; no hardware execution.

#### 4.2.7 Mission Runner

**What it does.** Runs one deterministic end-to-end mission — audit receipts → Grover-4 → vault write, shard repair, node-loss reconstruction, key rotation with old-key rejection → independent re-derivation — and writes a machine-readable report.

**How it works.** The app uses a fresh `/vault/mission-demo-<base36>-<rand>` folder per run, clears the ledger and head pin when "clean ledger" is checked, and executes four stages against the real audit core, circuit core and a real Vault instance. The verification stage **re-runs the circuit and re-reads and re-decrypts the vault** rather than trusting the stage summaries, then writes `/tmp/mission_report.json` with receipts, checks and the final audit head.

**Problem it solves.** It is the acceptance test a buyer can run: one button, one chain of evidence, and a verifier that recomputes instead of trusting. It also demonstrates that the separate tools compose into a workflow rather than a feature list.

**Evidence / limit (recorded).** Grover-4 target `0101`, 3 iterations, 58 gates, 4096 shots, seed 1234, target probability 0.9613189697265577, observed 3929/4096 (0.9592 share), state sum ≈ 1.0; vault: 159 B file, 8 shards of 552 B, one repair with certificate check, two nodes killed and two shards reconstructed, key rotated with old-key rejection and post-rotation hash matching the manifest; all ten independent checks true; chain `ok`, 4 receipts. Timings are page-local; the node network, photon source and filesystem are simulated.

#### 4.2.8 Nebula

**What it does.** A live 3D state field: 32k WebGL2 points on a sphere shell plus a tilted orbit ring, displaced by the basis amplitudes the qsim scheduler publishes, with audit receipts firing a collapse wave.

**How it works.** `field_core.js` publishes amplitudes (`pushAmps`/`subscribe`) every `2^bp` batch, so the desktop and Nebula bend with what the register machine actually measures. Nebula renders those amplitudes as point displacement; drag orbits, wheel/pinch zooms, clicking a point collapses it, and ⛶ goes fullscreen. It adapts render scale and drops the bloom pass when measured fps is low (software GL). The field is a presentation of the state, not a diffraction measurement.

**Problem it solves.** It makes the abstract register/state visible and ties the desktop backdrop to the scheduler's own measurements instead of a decorative animation, which is the difference between a demo that looks quantum and one that is driven by the computed state.

**Evidence / limit.** e2e `nebula renders a live WebGL state field` and `live field is wired to the qsim and toggles` pass. It is a classical simulation and a visualizer; no hardware, timing or energy claim.

#### 4.2.9 Interference

**What it does.** A quantum interference hologram: a 1/2/4/8-slit grating modelled as a real statevector with a path qubit, a marker qubit and grating qubits; path coherence and a quantum eraser control fringe visibility.

**How it works.** The app builds the circuit, records the path, projects the marker in X (eraser) or measures it, and selects Outcome −1/+1; Rephase/Play/Clear drive the impacts. Recording the path destroys fringes; projecting the marker in X restores them, and the outcome flip moves the path Bloch vector to −x at π. The panel reports the path vector (x, y, z), coherence, CNOT, marker entanglement and the marker measurement.

**Problem it solves.** It makes wave–particle duality and the eraser observable as statevector operations rather than a diagram, and gives a reusable interferometer primitive for Circuit Studio and Mission Runner.

**Evidence / limit (live).** e2e: coherence 100% → click → 0% → Rephase → 100%; Path recorded → 0%; Quantum eraser → 100%; Outcome +1 then −1 with the path vector at −x; the circuit contains CNOT and `H M_X`; the panel reports marker entangled and marker measured X. It is a schematic of interference, not a diffraction integral or a hardware demo.

#### 4.2.10 Retro Cluster

**What it does.** A control-plane console for retrosynthesis route search on the host qdozer fork pool: worker telemetry, a single solve with independent second-node verification, a 6-molecule batch, a serial-vs-parallel bench, recent runs and copy/export, with Portfolio/Bench/Constellation views.

**How it works.** The browser never computes retrosynthesis. It calls `/qdz/solve`, `/qdz/batch` and `/qdz/bench` through the proxy, falling back to `127.0.0.1:8791`. The host loads 350,373 templates (~40 s, ~1 GB RSS), forks N workers so template pages are shared copy-on-write, and runs MCTS per molecule; `/solve` with `verify` re-runs on another node with seed+97 and compares the precursor multiset. Every solve/batch/bench appends `qdozer.*` receipts to the OS audit ledger. If the cluster is down the window says so and keeps polling; nothing is faked in the browser.

**Problem it solves.** Retrosynthesis is normally a local Python/RDKit workflow. This puts route search, independent verification and bench scaling behind the same desktop, process and audit model, useful for lab notebooks and design-partner demos.

**Evidence / limit (recorded).** On one 4-node/8-core/8 GB box: library load 39.1 s, RSS 993 MB; aspirin `CC(=O)Oc1ccccc1C(=O)O` 2 steps, value 0.942, ~0.4 s, verify PASS on a second node; 6-molecule batch 6/6 in 1607 ms; bench 4 jobs serial 1.37 s vs parallel 0.57 s (2.4×, not 4×, because each MCTS run finishes ~200 rollouts in ~0.3 s). Limits: MCTS is per-molecule; the pool parallelises molecules (and optional verification), not one search tree; 350k templates cost ~1 GB/40 s; RDKit is required; there is no cross-target tree splitting. e2e `retro cluster console mounts and reports state` passes.

#### 4.2.11 Control Plane (`qmany`)

**What it does.** A many-body register and fault-dispatch testbed: up to 12 qubits (4,096 amplitudes) across an 8-tick epoch, an RY layer driven by priority/memory/wait plus a CNOT ring, per-tick measurement and correlated dispatch, receipts and replay, tab sharing via Web Locks, snapshot/restore/fork, teleportation, encoded control qubits with syndrome decoding, a Shor [[9,1,3]] phase decoder, repeated noisy syndrome majority, a space-time Viterbi decoder, constraint-projected joint scheduling, whole-set fault-tolerant dispatch, real training work, and learned policy weights.

**How it works.** `qm_many.js` implements the register, the sampler set (joint/product/priority/set-score with aging), the encoding/decoding stack and the scheduler loop. `qsim many encoded on` replaces the raw dispatch-bit measurement with a repetition-code readout; `qsim many fault <p>` injects bit flips; `qsim many encmode set` majority-votes three shots per bit of the whole dispatch set; `qsim many project on` masks every basis state that breaks the CPU budget, duplicates an exclusive claim, or dispatches nothing, then renormalises. Snapshots write `/var/qmany/snap-<tick>.json` (base64 float32 amplitudes, epoch angle history, policy weights, SHA-256); restore rejects a hash mismatch; fork shifts the priority weight so the same state decides differently. Teleportation uses the gate wasm (`qminsky_gates.wasm`, 2,187 B) with Bell pairs, Bell-basis rotation, host-side collapse and Pauli feed-forward; `teleport share` publishes the record for another window to audit. The Shor decoder uses 6 Z-type and 2 X-type generators, a weight-1 syndrome lookup and a GF(2) stabilizer-membership test; the space-time decoder runs an optimal Viterbi pass over `2^d` data-error states. The live loop gates work with `spawn 8` job units, CPU costs, exclusive claims and deadlines, and can advance a real 2-qubit QNN trainer's parameter-shift steps.

**Problem it solves.** It turns the control plane from a demo register into a replayable, fault-tolerant testbed for encoding/decoding and dispatch policy, with receipts and forks so a claimed improvement can be re-run and compared rather than trusted from a single plot.

**Evidence / limit (recorded).** Encoded readout at p=0.05 measured 0.95% logical error versus 3p²−2p³ = 0.725%; the Shor [[9,1,3]] decoder measured 5.675% versus 6.184% exact at p=0.05; noisy repeated syndromes (R=3) measured 0.150% versus 0.088% exact at p=q=0.01; the space-time Viterbi decoder matched exhaustive MAP on every d=3,T=2 instance (28/28) and gave a phenomenological threshold near 12%. Constraint-projected joint sampling: 0 collisions, 0 deadline misses, 93.6 ticks (mean 64.6) versus independent marginals' 266.2 collisions, 8/8 misses, 361.6 ticks (mean 314.4) over 5 seeds. The live gated loop: 200 ticks, 0 overcommitted dispatches, 1 miss (mean 48.9) versus 289 ticks, 209 overcommitted dispatches, 2 misses (mean 117.9) with projection off. Fault-tolerant dispatch at p=0.05: 0.75% flipped decisions encoded vs 6.0% naive; whole-set error 5.65% vs 38.3%; at p=0.20, 10.7% vs 19.7% per bit and 63.8% vs 87.1% whole-set. Real training: 60 steps in 31 ticks solo (loss 1.7144→0.4410, 68.3% accuracy); under 4-job contention, 73 ticks with 0 infeasible dispatches versus 108 ticks and 13 infeasible on the legacy single-pick path. Policy learning: train objective 66.38→60.06; held-out 66.05→61.26 (−7.3%, 6/8 seeds faster); blind 65.44→61.37 (−6.2%, 8/8); a third untouched set 67.8→61.0 (−10.1%) on loose deadlines. Limits: classical simulation only; repetition coding needs 9 bits × 3 = 27 qubits, so it does not fit the 12-qubit register for a full set; the noise threshold is phenomenological (~12%), not circuit-level; the generic app `onTick` hook is still unused by most apps; and policy learning is a measured prototype on one benchmark, not a production scheduler. e2e `qminsky dual-bank machine advances` and the gate's verifier presets exercise the control plane.

### 4.3 System apps

#### 4.3.1 Terminal

**What it does.** The shell: filesystem commands, pipes and redirection, history, async jobs, and domain commands (`qgrep`, `qsim`, `qnn train`, `llm train`, `hybrid train/compare`, `fetch`, `git`).

**How it works.** Commands are parsed against the VFS and dispatched to built-ins or app-backed handlers. Long jobs run asynchronously and stream progress to the window so the desktop stays responsive. `git` is implemented in JS over the text VFS (objects base64-encoded), giving init/add/commit/log/status for experiment notes. The shell also exposes the process table (`ps`) and the audit commands.

**Problem it solves.** Power users need a scriptable surface, and reproducibility needs a textual record. The shell is where a result can be reproduced and where the OS proves it is an OS rather than a set of buttons.

**Evidence / limit (live).** Boot line, `ps` table, and a working `git init → commit → log → status` cycle were exercised in this snapshot. The shell runs in the page; it is not a POSIX shell and does not execute native binaries.

#### 4.3.2 Browser

**What it does.** A browser-shaped app inside the desktop, with a rendered page, real clicks, typing and form submission, bookmarks, history, find, an ad-block toggle and an install action. Two variants expose the SVL transcript drawer or a transcript-only mode.

**How it works.** The default app uses the TinyBrowser engine (compiled to WASM) to parse and lay out pages, with host `/proxy` and `/img` supplying network content under the account cookie and quota. The SVL drawer shows the engine's extracted text/links/forms so the boundary between rendering and extraction is inspectable.

**Problem it solves.** It completes the desktop metaphor and gives the OS a real rendering path for documentation, demos and web-shaped workflows, while keeping the network boundary explicit and credentialled.

**Evidence / limit.** Real rendering and interaction paths; the engine is not Chromium, and complex sites will degrade. The browser's fetches are host-proxied and quota-limited, not direct sockets.

#### 4.3.3 Files

**What it does.** A file manager: folders, previews, create/rename/delete, and handoff to Editor or Terminal.

**How it works.** It reads the same VFS the shell and other apps use, renders directories, previews text and sizes, and emits open-with events that the window manager routes to the right app.

**Problem it solves.** Shared state. Files created in the Terminal appear here, and files saved in the Editor can be opened from here — the simplest end-to-end proof that the desktop is one system.

**Evidence / limit (live).** The live process table includes Files at 1,536 B; the e2e suite launches it and checks mounted content.

#### 4.3.4 Tasks

**What it does.** Process list, scheduler state, qminsky registers and resource readout.

**How it works.** It reads the kernel's process table and scheduler counters and renders them live, including per-process state, priority, memory, CPU ticks and tick counts, plus the qsim register/step state.

**Problem it solves.** Operational visibility. A buyer can see that the apps are processes and that the scheduler is doing work, without reading source code.

**Evidence / limit (gate).** `tasks shows live processes and ticks` passes; the live `ps` output above is the same table.

#### 4.3.5 VNC

**What it does.** Views a remote desktop using an RFB client compiled to WASM, with binary frames carried over the host WebSocket bridge.

**How it works.** The client performs the RFB handshake, negotiates encodings, and renders framebuffer updates into a canvas. The bridge is a host service behind the account cookie; the page never opens a raw socket.

**Problem it solves.** Remote access is a permanent operational need and a natural fit for a browser desktop. It also demonstrates the host-service boundary with a real binary protocol rather than JSON.

**Evidence / limit.** A real RFB client path; it needs a reachable VNC server and the host bridge. No claim about performance over high-latency links.

#### 4.3.6 Nmap

**What it does.** Runs a real `nmap` scan on the host or parses pasted output, then renders devices and ports as inventory cards.

**How it works.** `/scan` executes nmap host-side under the account token with a six-per-hour quota; the app parses the output into structured device/port records (with an SVL/WASM core for parsing) and renders them. Paste-and-parse supports offline analysis.

**Problem it solves.** Network inventory from the same desktop, with a quota and an auditable host boundary — useful for field kits and lab networks where installing a scanner on the endpoint is undesirable.

**Evidence / limit.** Real nmap execution via the host service; gated by auth and rate limits. Scanning third-party networks without authorization is out of scope and the quota exists partly to make abuse visible.

#### 4.3.7 Workgroups

**What it does.** An SSO-style workgroup app: sign in, create or join a group by slug, see pending requests, approve/reject members, change owner/admin/member roles, revoke connections, rejoin, and open shared files or tasks.

**How it works.** The app embeds `/wg.html` in a same-origin iframe; the proxy forwards it and `/api/wg/*` to `wg_server.py` on port 8765. `wg_core.svl`, compiled to `wg_core.wasm`, owns the records, roles, join approval/revocation/re-join and an atomic `WGB1` snapshot; `wg_db.py` is the Wasmtime host bridge; `wg_server.py` handles QMS login, an HttpOnly `wg_session` cookie, CSRF, rate limits and token auth. The creator is owner; the last owner cannot be demoted or revoked; ownership can move by promoting another owner and stepping down. The slug is the invite, and `/api/wg/workgroups` plus Discover expose all workgroups to any authenticated user.

**Problem it solves.** Group collaboration and access control usually mean standing up an identity provider and a separate app. This gives a pilot a working group model — roles, approvals, revocation, auditable state — inside the existing account store, without claiming to be a full IdP.

**Evidence / limit.** 86 host checks pass, covering create/join/pending/approve/promote/step-down/revoke/rejoin, the last-owner guard, CSRF, rate limits, restart persistence, roster/owner-field correctness and token-only accounts. The README walkthrough (alice creates Bravo Four, carol joins as pending, alice approves, carol sees MEMBER with 3 members) was exercised at the shipped 780×437 viewport. Limits: single host, in-memory sessions (a restart signs everyone out; the WGB1 snapshot persists), no invite tokens, no cross-host fan-out, no SSO/OIDC, no scale curve, and no per-room access control beyond being signed in and knowing the room/group name.

### 4.4 Start-menu-only surfaces

| App | What it does | How it works | Problem it solves |
|---|---|---|---|
| SSH | Interactive remote shell | WebSocket bridge to the host's SSH client; terminal UI in a window | Remote administration without leaving the desktop; explicit host boundary |
| Editor | Text editing with save/new/open | Reads/writes the VFS; Ctrl/Cmd+S commits to the same files Files and Terminal see | A minimal authoring surface that closes the edit→save→read loop |
| Calculator | Arithmetic | Small expression evaluator in a window | Desktop completeness; baseline app for the window manager |
| Snake | Arcade game | Canvas game loop driven by the scheduler tick | Proves ordinary UX (input, animation, scoring) works in the same window model |
| Browser (SVL) / (SVL static) | Browser variants | Same engine with a transcript drawer, or transcript-only | Makes the engine/extraction boundary explicit for demos and debugging |

### 4.5 Platform features (cross-cutting)

| Feature | What it does | How it works | Problem it solves |
|---|---|---|---|
| App registry + launcher | 38 definitions drive icons, Start menu and process creation; the Apps view is value-ordered (Demos 11, Quantum 10, Network 3, System 11, Installed 3) | Declarative entries with `create()` factories; launcher sorts by value within category | Prevents menu/app drift; one place to add a surface |
| Window snapping | Ctrl+Arrow halves/maximizes/restores; drag to a screen quarter | DOM window geometry plus pointer handling; e2e-tested | A usable desktop without a separate window-manager service |
| Desktop field / Aurora | `field on / off / status`; topbar Aurora/Field; WebGL2 filaments energized by qsim amplitudes, receipt ripples; adaptive resolution and plain-desktop fallback | WebGL2 canvas behind the UI, pointer-transparent; qsim publishes amplitudes | A desktop that responds to the computed state, with a calm fallback |
| Spatial 3D desktop | `3d on / off / toggle / status`; CSS-3D plane with yaw/pitch camera | CSS transforms; geometry and hit-testing unchanged | Presentation depth without changing the window model |
| Session proofs (`attest`) | `.qmp` binds the ledger and asset hashes, signed by the host Ed25519 witness key; standalone verifier | Host witness key outside the page; verifier imports no QMinSky code | A portable, tamper-evident statement of what the ledger/site were at signing time |
| App Sandbox | iframe jail, capability broker, operator consent, receipted allow/deny | Opaque-origin iframe; manifest capability ceiling; per-app path jail; policy before consent | Third-party apps without handing them the VFS or DOM |
| Workgroups service | `/api/wg/*` roles, approvals, revocation, WGB1 snapshot | SVL kernel + Wasmtime bridge + HTTP host; QMS login, CSRF, rate limits | Group access control without a separate IdP |
| Password login / VNC bridge | scrypt login gate + HttpOnly cookie; VNC type-2 auth with a synthetic type-1 handshake | `qms_password.py`, `qms_vnc_auth.py`, proxy | Real credentials and remote access without raw sockets in the page |
| Learned scheduler policy | Outcome-gated weights, set-score sampler, persisted across reloads | Held-out-seed gating; `qsim many sampler score` | Dispatch that adapts to priority/aging without abandoning coverage |
| Window manager | Drag, resize, z-order, min/max/close, taskbar | DOM windows with a z-index stack and focus model | A credible desktop, not a page of panels |
| Crash isolation | A failing app cannot take down the OS | Per-window error boundary; e2e asserts isolation | One bad app must not end a demo or a pilot session |
| Process table + scheduler | PID, state, priority, memory, CPU, tick; cooperative dispatch | Emulated accounting plus a tick loop over runnable processes | Makes "OS" measurable and observable |
| Identity + quotas | Accounts, token rotation, per-endpoint limits | Hashed token in accounts JSON; HttpOnly cookie; append-only usage log | Multi-user pilots without per-app secrets; abuse limits that survive restart |
| Session relay | Cross-browser rooms for multiplayer apps | SSE stream + publish endpoint, server-stamped author, bounded replay | Two sessions can collaborate without a custom backend |
| IndexedDB shard store | Transactional shard sets | One transaction per file's shards; `kv` metadata without key material | A vault that cannot half-write |
| Audit core | Hash-chained receipts and verifier | Prev-hash chain, head pin, file bindings, clone drills | Every claim has an executable check |
| Snapshot format | Portable, verifiable backup | Canonical JSON + manifest hash + per-file SHA-256 | Restore can be tested before it is trusted |
| Service worker / PWA | Offline cache and install | Versioned cache (v212) with precached assets | A browser tab is not a distribution strategy by itself |
| Proxy guard | Safe host fetch/scan boundary | Token, private-target refusal, size/time caps, rate limits | Host services are the risk surface; make them explicit |
| Accounts CLI | Operator control of accounts | `init/add/list/disable/rotate` against the accounts JSON | Pilot administration without a UI build |
| Test gate + CI | Reproducible release gate | `make check`: verify, core, host, e2e; kernel hash check | Claims stay true as the tree changes |

---

## 5. Measured evidence

### 5.1 This snapshot's gate and live run

Run on 14 December 2026, same machine, working tree:

| Check | Result |
|---|---|
| `verify.py` | `RESULT OK (7 presets, identity, negative control)` |
| Host: proxy guard | 18 checks PASS |
| Host: accounts | 22 checks PASS |
| Host: app transports | 9 checks PASS |
| Host: collab relay | 23 checks PASS |
| Host: workgroups | 86 checks PASS |
| Host: login (separate suite) | 18 checks PASS |
| Browser e2e (with QNN) | **28 scenarios passed**, including no uncaught page errors; `make check` runs **27** without the QNN scenario |
| Kernel rebuild | both hashes OK (qsim `93af7eccd2d7c8ca`, Grover `eb92dd1b1b8fd012`) |
| Live boot | `QMinSky OS booted in 243 ms` (warm), status `running` |
| Live surface | 28 desktop icons; 38 registered definitions; 35 Start-menu category entries plus 3 Installed; 4 processes in `ps` |
| Live launcher | Apps view counts Demos 11 / Quantum 10 / Network 3 / System 11 + Installed 3; first entries chaos, vault-cluster, qkd and retro, vault, audit |
| Live QMinSky | 2 dispatches, 2 selected, 4/4 covered, 1 pass; calls A 23 / B 4; `mem 0.010 / 16 MB` |

The e2e count is a scenario count, not 28 independent proofs: scenarios share fixtures and the same page build. The five `make check` host suites are similarly scoped to the host surfaces, and the separate login suite adds credential/session coverage. Together they cover the claims this report makes about the OS layer, the host boundary and the app surfaces, but they do not constitute a security audit.

### 5.2 Vault family

| Claim | Evidence | Result |
|---|---|---|
| Repair without the decoder | 2 bytes flipped in one h86v2 shard; certificate verified by `check_cert` | repaired; certificate 10 B, `rc=2`; read hash matched |
| Algebraic boundary | 4 errors (2 per half) | reported unrecoverable — no silent success |
| Certificate binding | wrong data, and a certificate from another block | both rejected |
| Node loss | two of eight nodes offline | 6/8 shards, two reconstructed by 6×6 GF solve, hash matched |
| Key rotation | new BB84/HKDF key, old key tried | `old-key decrypt FAIL` |
| Four-node cluster | 85 B file, 4 shard pairs in IndexedDB, 2 nodes killed | 85 B recovered from 2 shards; rotation rejected old ciphertext and new readback matched |
| Legacy migration | localStorage shards imported once | gate PASS; no duplication on reload |
| Bundle portability | export/import across a reset | gate PASS |

The throughput numbers are small-file, page-local measurements. They prove the mechanism; they do not establish a scale curve, a recovery-time objective or a cost per gigabyte.

### 5.3 Compute and scheduling

| Claim | Measurement | Context |
|---|---|---|
| Batched qsim speedup | 2.10×–3.80× per candidate vs the old per-gate driver, bp 4–20 | constant factor; O(bp·2^bp) unchanged |
| Control-plane throughput | 160,000 branch/gate evaluations in 4.00 ms | ~40M evaluations/s, in-process |
| Control-loop throughput | 1,600,000 evaluations in 26.71 ms median | 200k iterations, 8 branches each |
| Kernel share at bp 16 | 2.69 ms kernel + 0.36 ms host + 0.03 ms floor = 3.07 ms | kernel 87% of cost |
| Scheduler dispatch | 66k–84k dispatches/s across 8–128 runnable tasks | 100% coverage at every size |
| Tick rate | 39,474 ticks/s at n=16; 4,124 at n=128 | more candidates per tick as n grows |
| Grover-256 | 200 searches in 4.4 ms (22 µs/search) | small kernel path, not cryptographic throughput |
| Grover Race live | N=1024, 25 iterations, p=0.99946124, index 238 | exact statevector |
| Scheduler Lab live | RR q=4: wait 17.0, turnaround 24.5, response 8.0, ctx 10 | six-process mixed workload |
| Fairness regression | joint vs product at n=6/11/12: joint CV 0.59/1.21/1.32 (one process starved at n=12); product CV 0.24/0.37/0.38 with 9–11% floors — PASS | synthetic processes, 3 seeds × 120 ticks |
| Four-sampler benchmark | marginal 341.22 completion / 379.4 ticks / 293.8 collisions; joint 65.82 / 90.8 / 0; product 72.96 / 96.4 / 0; priority 79.86 / 119 / 0; score 81.74 / 92 / 0 | 8 jobs, budget 3, five seeds |
| Set-score sweep | alpha/age 0.5/0 → corr 0.03, floor 13%; 2/1 → 0.53/13%; 5/0 → 0.84/5%; 5/3 → 0.85/13%, shares 17–33% | pids shuffled, priorities 1..10, 120 ticks |
| Set-score live | 8 jobs, 64 ticks: CV 0.22, min 14%, max 31%, nothing starved | live scheduler with jobs |
| Masked-sampler fix | 11 processes: old masked 95%/1% share, CV 0.95; product 17–38%, CV 0.29 | 300 ticks |
| Priority sampler | correlation 0.89 with priority, but minimum share 0% | priorities 1..10 |
| Phase dither | n=6/11/12 joint CV 0.59/1.21/1.32 → 0.29/0.72/0.75; the 12-process starved job goes 1/12 → 0/12; live 64 ticks CV 1.03 → 0.77 but one process still 0% | `bench fair`, 3 seeds × 120 ticks |
| Temperature | 11 processes: CV 1.21 (T=1) → 0.32 (T=100); 12 processes T=1 starves (CV 1.38), T=5 → 0.39 | `bench temp` sweep |
| Control Plane bench | independent marginals 266.2 collisions / 8 misses / 361.6 ticks (mean 314.4) vs constraint-projected joint 0 / 0 / 93.6 (mean 64.6) | 8 jobs × 20 units, budget 3, 5 seeds |
| Live gated loop | 289 ticks / 209 overcommitted / 2 misses (mean 117.9) vs projection on 200 / 0 / 1 (mean 48.9) | `spawn 8`, units/CPU/claims/deadlines |
| Fault-tolerant dispatch | p=0.05: 6.0% → 0.75% decision flips; whole-set 38.3% → 5.65%; p=0.20: 19.7% → 10.7% per bit, 87.1% → 63.8% whole-set | 400/2,000 live ticks, 9 active bits |
| Encoded / Shor / noisy / Viterbi | p=0.05 encoded 0.95% vs 0.725% theory; Shor 5.675% vs 6.184% exact; noisy R=3 0.150% vs 0.088%; Viterbi 28/28 MAP | small-block classical decoders |
| Policy learning | train 66.38→60.06; held-out 66.05→61.26 (−7.3%, 6/8); blind 65.44→61.37 (−6.2%, 8/8) | seeds 101–110 train, 4242–4245/5001–5004 held-out, 7001–7008 blind |
| Real training | 60 steps in 31 ticks solo (loss 1.7144→0.4410, 68.3%); contention 73 ticks / 0 infeasible vs 108 / 13 | 2-qubit QNN, full-batch parameter shift |

**What the numbers mean.** Joint remains the default: it is fastest on this benchmark and the receipts describe it. Set-score buys priority ordering and a 13% floor at about 24% completion cost; product is the only mode that clears the fairness bar at 11/12 processes; priority is priority-driven but starves the bottom of the queue. These are in-process synthetic measurements, not production scheduler rates.

These are software ceilings on a development machine. They are not FLOPS, quantum advantage, or production scheduler rates, and the browser numbers exclude rendering and window management.

### 5.4 Quantum ML and language modelling

| Claim | Result | Note |
|---|---|---|
| 2-qubit classifier, checker | 100.0% test | 100 samples, L3, k=1, 6 restarts |
| circles | 95.8% test | L4, 160 samples |
| moons | 80.0% test | L3, 100 samples; 73.3% validation |
| Parameter-shift gradient | max diff 5.01e-8 | exact rule, no autodiff |
| Larger gradient check | 1.56e-7 on 1,848 parameters | after the optimizer fix |
| LLM on Tanakh | validation 3.2238 at 1,500 steps | 1,455,831 characters; plateaus near 3.22 |
| Optimizer bug regression | 2.781 → 0.0001 on a 16-cycle task | the guard that would have caught the bug |

The LLM number is a character-level model on a 2.66 MB corpus; it is a demonstration of the training stack, not a competitive language model.

**Hybrid embedding, extended in this snapshot.** The tiny GPT can replace its token embedding with a 3-qubit variational circuit. Three modes are available: `classical` (a matched control), `quantum` (a fixed feature map), and `quantum-train` (the same map with its 12 circuit angles trained by exact parameter-shift gradients, verified against finite differences to 3e-10). On the demo corpus at d32/L1, batch 8, seed 1: at 40 steps, classical 2.7112, fixed quantum 2.8941, trainable 2.8718; at 120 steps, classical 2.6197, fixed quantum 2.8572, trainable 2.6106. Training the circuit narrows the gap and at this budget matches the classical control, at roughly +32% step cost. The shell's `hybrid compare [file] [steps] [dModel] [layers]` runs all three and prints the ranking with the caveat that this is one corpus and one seed, not a quantum-advantage claim. Runs now warm up and cosine-decay the learning rate and keep the best-on-validation checkpoint. That matters at scale: on the demo corpus a 100k-parameter model peaks at val 2.681 around step 250 and reaches 6.331 by step 1,000; restoring the checkpoint reports the peak instead of the diverged state. On Tanakh at lr 0.01 the same model reaches 2.698 after 800 steps (ppl 14.85), versus 3.045 at the old 0.1 default.

### 5.5 Identity, transports and relay

| Claim | Evidence | Result |
|---|---|---|
| Per-account identity | CLI created account `u_f6641973` labelled alice | quotas 120 req/min, 100 MB/day, 6 scans/h, 10 anchors/h |
| Cookie-only transports | cookie jar, no headers | `/whoami`, `/proxy`, POST/GET `/anchors` succeed; headerless `/scan` 403 |
| Disable / rotate | operator CLI, then requests | 403 on `/anchors`; `authenticated:false` on `/whoami` |
| Usage durability | restart the host | counters rebuilt from the append-only JSONL |
| Log redaction | bootstrap URL with token | access log prints `[REDACTED]`, asserted by a test |
| Cross-browser relay | alice and bob, separate profiles | late joiner snapshot, presence both, SHA-256 diff 0 |
| Relay identity | forged author in payload | server stamps the account label; payload names ignored |
| Relay quota | 900 publishes/min | publish bursts return 429 |
| Password login | 18 checks | wrong password 401, HttpOnly cookie set, token-only account 401 on password form, disabled account 403, logout, 429 after repeated failures, scrypt hash at rest |
| Workgroups | 86 checks | roles, last-owner guard, CSRF, rate limits, restart persistence, owner transfer, roster/owner field, token-only accounts |
| Session proofs | 9 checks | edited receipt, dropped tail, replayed entry, swapped asset, changed site and witness-log tampering all fail |
| VNC bridge | fake type-2 server | correct password relays framebuffer updates; wrong password returns `VNC auth failed`; the in-OS pane stays blank (`vnc2.wasm` 0×0 limitation) |
| App Sandbox | demo/manual | bundled app tries its own folder, private keys, parent DOM and parent localStorage; broker receipts allow/deny; policy runs before consent |

### 5.6 Build reproducibility and payload

| Artifact | Size | SHA-256 (first 16) |
|---|---:|---|
| `qminsky_os.js` | 635,390 B | `800202532c914b43` |
| `qminsky_os.css` | 91,430 B | `2d6f2a5e1fc11e42` |
| `qminsky_os.html` | 14,443 B | `204b6f683eb057ce` |
| `retro_app.js` / `.css` | 102,038 / 36,546 B | `cfe9b08825569fe3` / `5878cea7e2531ada` |
| `nebula_app.js` | 16,315 B | `d22bc1059771fc81` |
| `field_core.js` | 14,268 B | `cbbc9ad1c124cfd0` |
| `desktop3d.js` | 6,949 B | `c57f9e55e9872176` |
| `interference_app.js` / `.css` | 40,929 / 6,125 B | `8df544ac6af52909` / `33cbfbe50605743a` |
| `wg_core.wasm` | 35,483 B | `9038eb5d9c64752a` |
| `vault_app.js` | 48,753 B | `b82f0ef5609ca716` |
| `vault_cluster_app.js` | 33,487 B | — |
| `cluster_app.js` | 84,270 B | — |
| `raft_app.js` | 57,807 B | — |
| `qms_store.js` | 9,147 B | `5654646fc051c513` |
| `qms_bus.js` | 5,070 B | `fcea09f117ed111f` |
| `qms_auth.js` | 4,440 B | `9f2ff959e4dd9a03` |
| `qminsky_qsim_batch.wasm` | 2,027 B | `93af7eccd2d7c8ca` |
| `qminsky_grover256.wasm` | 2,201 B | `eb92dd1b1b8fd012` |
| `h86v2.wasm` | 16,154 B | `761295ba827d44a3` |
| `browser.wasm` | 41,387 B | `e65e15828d844c06` |

The 72-file boot payload (HTML, CSS, every app module the page loads, shipped kernels and icons) is **2,086,271 B raw / 538,895 B gzip**. That excludes the 2.66 MB Tanakh corpus and test fixtures, which are not part of a product download. The page is a static app; there is no server-rendered component.

---

## 6. What is real, what is simulated, and what is not proven

**Real, executing code.**

- Window manager, app registry, launcher, snapping, VFS, process table, scheduler tick, taskbar, command palette, service worker cache, 3D desktop plane and live field.
- WebCrypto AES-256-GCM, SHA-256 and HKDF; the h86v2 C codec compiled to wasm; Reed–Solomon encode/repair/reconstruct; the workgroup SVL kernel and its WGB1 snapshot.
- The host server: static serving, bootstrap cookie, `/login`, `/logout`, `/whoami`, `/proxy`, `/img`, `/scan`, `/anchors`, `/collab/*`, `/api/wg/*`, `/qdz/*`, quota accounting, usage log, access-log redaction, scrypt password verification and the VNC type-2 auth bridge.
- The relay's SSE framing, replay buffer, room LRU, author stamping and quotas.
- The audit hash chain and verifier, snapshot manifest and verification, self-heal baseline/restore/re-hash, and the host-signed `.qmp` session proof.
- The identity CLI, account/quota enforcement, scrypt password verification, workgroup roles/authorization and WGB1 snapshots, and the app-sandbox capability broker (browser iframe boundary plus host policy).
- The qdozer host fork pool (350,373 templates, forked workers, independent verify re-run) and the Retro Cluster console's `/qdz/*` orchestration; the 3D desktop plane and the qsim-fed field are real rendering paths, not simulations of the desktop.

**Simulated (the mechanism is a model).**

- Quantum circuits: statevector simulation; no QPU, no photonic hardware, no quantum advantage.
- QKD: BB84 protocol model producing bits, sifted keys and QBER statistics; not a quantum channel, not a detector model.
- Storage nodes: eight simulated nodes in the Vault, four IndexedDB-backed nodes in Vault Cluster; no network replication.
- Cluster and Raft: multi-tab simulations over BroadcastChannel; not multi-machine, no real partitions.
- Remote services: SSH, VNC and Nmap depend on host bridges and a reachable target; the desktop does not ship a remote host.

**Not proven.**

- No paid customer, pilot contract, price, revenue or willingness-to-pay data.
- No external security audit, no FIPS/CMVP validation, no penetration test.
- No vault scale curve; the largest demonstrated file is under 1 KB.
- No server-side multi-tenancy, SSO/OIDC, or durable cloud storage; identity is a local account file and usage log.
- No production scheduler benchmark under real workloads; the scheduler numbers are a tight in-process loop.
- No hardware adapter; the "run the same kernel on a QPU" path is roadmap, not code.
- Rooms are single-host files under `~/.qms/collab/` with a bounded replay window; there is no cross-host fan-out, no per-room access control beyond being signed in and knowing the room name, and no retention or compaction policy yet.
- Workgroup sessions are in-memory (a restart signs everyone out; the WGB1 snapshot persists), there is no invite-token flow (the slug is the invite), every authenticated user can list all workgroups, and there is no cross-host fan-out or per-group access control beyond the kernel's roles.
- The VNC bridge authenticates correctly, but the in-OS pane stays blank because `vnc2.wasm` does not publish framebuffer dimensions from the synthetic type-1 ServerInit; a plain-RFB renderer or a wasm build with a working handshake path is required.
- The qdozer numbers are one 4-node/8-core/8 GB box, not a scale curve; the 350k-template library costs ~1 GB and ~40 s per restart.
- The App Sandbox is browser iframe isolation plus host policy, not a kernel; apps are in-file manifests with no signing, store or update path.
- `.qmp` is a signed statement of the ledger and served assets at signing time, not a trusted timestamp authority or hardware attestation; the 3D/field presentation has no performance claim on software GL.

These absences are the investment case's central caveat, and they are the reason the roadmap is milestones with acceptance criteria rather than a feature list.

---

## 7. Comparable systems

The comparison is order-of-magnitude and about footprint and deployment, not feature parity.

| System | What it is | Minimum RAM | Deployment |
|---|---|---|---|
| ChromeOS Flex | Full Linux-based OS | 4 GB | Certified device or UEFI/USB install |
| Ubuntu Desktop VM | Full desktop in a VM | 4 GB usable (8 GB recommended) | Hypervisor + 25 GB disk |
| Android Emulator | Full Android guest | 4 GB for the AVD; 16 GB host | Development tool |
| AWS t3.micro | Linux cloud VM | 1 GiB, 2 vCPU | Network service, ~$0.0104/h |
| v86 | x86 PC emulator in JS/WASM | 64 MiB guest default | Disk image in a browser |
| JSLinux | Linux/Windows 2000 in a tab | Host + guest wasm memory | Browser, image load |
| FreeRTOS | Microcontroller RTOS | 10 KiB heap is a documented config | MCU, no browser UI |
| **QMinSky OS** | Browser desktop + WASM kernels | **9,092 B emulated OS layer**; 16 MiB simulated machine | Any modern browser; host services for fetch/scan/SSH/VNC |

The OS layer sits in the same class as a 10 KiB RTOS heap while adding a window manager, filesystem and 28 apps. The whole simulated machine is one quarter of a 64 MiB v86 guest and one sixty-fourth of a 1 GiB cloud VM. The delivery page is a 2.09 MB raw / 539 KB gzip static payload (72 files), not a multi-gigabyte image. That is the contrast that matters: QMinSky does not ask for a Chromebook-class device or a cloud VM to run the desktop and the workbench.

**A different product shape.** It is a workbench and a secure-data platform, not a general-purpose consumer OS. The comparison is about footprint and deployment, not feature parity.

---

## 8. Market and business model

Published estimates are context, not a forecast. They were checked on 10 December 2026 and vary by definition and scope.

| Market | 2026 estimate | Forecast | CAGR | Source |
|---|---:|---:|---:|---|
| Edge computing | $111.34B–$257.76B | $317.39B–$479.97B by 2031 | 13.24–23.3% | Research and Markets / GlobeNewswire |
| Quantum machine learning | $1.99B | $5.58B by 2030 | 29.4% | The Business Research Company |
| QML software | $0.62B | $2.49B by 2031 | 32.06% | Mordor Intelligence |
| IDE-as-a-service | $4.2B | $7.2B by 2030 | 14.4% | Research and Markets |
| Cloud development environments | ~$6.65B | ~$25B by 2035 | ~14.2% | Industry estimate |
| Desktop-as-a-Service / cloud browser OS | $6.2B (+ $7.4B adjacent) | $24B+ by 2032 | 14.5–18.2% | Industry estimate |

**Bottom-up worksheet.** Reachable accounts × devices per account × annual price. For example, 1,000 × 100 × $1,000 = $100M serviceable; 1% share = $1M ARR. This is a worksheet: replace the units with design-partner data before using it in a plan.

**Three revenue paths (proposed).**

1. **SaaS lab/workbench subscriptions** for researchers, students and hardware teams — hosted identity, persistence and collaboration.
2. **Enterprise/security licences** for self-healing storage, key management and audit — the vault wedge, sold on recovery evidence and rotation policy.
3. **Embedded/runtime and adapter licensing** — the SVL/WASM kernels and a documented QPU/cloud backend interface.

**Go-to-market.** Three design partners across the three wedges; paid or firm pilots with a defined success metric; case studies; conversion to subscription or enterprise contract. The first commercial metric is pilot-to-paid conversion and a customer-visible outcome (recovery time, audit findings closed, experiment throughput), not a feature count.

**What must be validated.** Price, willingness to pay, retention and the buyer's actual failure budget. This report does not claim a win, a price or a market share.

---

## 9. Roadmap and milestones

Workstreams and acceptance criteria, not a dated Gantt chart.

**M1 — Clean, verifiable release (0–4 months).**

- Tag the shipped tree; separate demo surfaces from release surfaces; keep the app registry as the single source of truth.
- Run `make check` in CI on every change; keep the kernel hash check and the e2e gate blocking.
- Independent review of the vault/crypto path, the host proxy/bridges and the relay's room model.
- Package as a PWA with a documented host-service deployment (what `/proxy`, `/scan`, `/login`, `/api/wg/*`, `/qdz/*`, SSH and VNC expose, to whom).
- Done means: clean tree, reproducible kernel hashes, green gate, audit findings triaged, a release a third party can run.

**M2 — Productisation and scale (4–9 months).**

- Server-side persistence and multi-tenant identity: accounts beyond a local JSON file, SSO/OIDC, per-tenant usage and backup/restore.
- Vault scale curve: encode/repair/reconstruct/read versus file size, shard count and node count; publish the numbers including the bad ones.
- Key management: external custody, rotation policy, audit export, tenant binding. Relay: retention/compaction, per-room access control, and multi-host fan-out.
- Hardware/QPU adapter: a documented interface that runs the same circuit description on a simulator or a real backend, with agreement tests.
- Done means: measured recovery at a stated file size, restart survival, working adapter in a lab, and a pilot-grade deployment document.

**M3 — Commercial pilots (6–12 months).**

- Three design partners: secure/edge storage, quantum-ML research/workbench, secure remote access.
- Paid or firm pilot commitments with a written integration and support plan.
- Done means: at least one repeat use case, one measurable customer-visible outcome, and a path to a price.

---

## 10. Investment case and diligence

**What is genuinely notable.**

- A working browser desktop with 28 apps, a real process table, a shared VFS and a real identity/quota layer, including scrypt password login — not a mockup.
- An interlocking verification stack: coverage assertions, decode-free repair certificates, key rotation with a negative test, a hash-chained audit ledger, snapshot manifests, host-signed `.qmp` session proofs, a capability-brokered sandbox with receipted denials, and byte-identical kernel rebuilds.
- A coherent failure-path story across five apps (Vault, Vault Cluster, Chaos Mode, Snapshot Lab, Self-Healing Console), which is rare in a demo and directly relevant to buyers.
- Real multi-session collaboration on a small relay with server-stamped identity, plus a QKD handshake that never transmits the key and a workgroup service with enforced roles, approvals and revocation.
- A host-side qdozer fork pool for retrosynthesis with independent second-node verification, and a live 3D state field/3D desktop that presentation layers on top of the same scheduler and audit signals.
- A team that measures its own weak claims and fixes real bugs: the Adam optimizer-state bug, the scheduler truncation risk, the h86v2 boundary, the QKD announce storm.

**Business thesis.** The near-term product is the vault family: a browser-deployed, self-healing encrypted store with key rotation, decode-free repair and four-node reconstruction. The buyer is a team or operator who needs data and keys to survive node loss, bit rot or rotation without running a full decoder every time. The workbench is the research/education showcase; the OS shell is the distribution layer.

**Why now.** Browser/WASM delivery is mature; quantum-ML experimentation is active; edge/field and backup scenarios need self-healing storage; remote access is permanent. QMinSky can bundle these into one environment with one verification stack instead of asking a team to assemble four tools.

**Use of funds (proposed $1.5M seed).**

| Category | Share | Amount | What it buys |
|---|---:|---:|---|
| Engineering/product | 45% | $675k | Tagged release, CI, vault scale curve, server persistence/identity, relay durability, production scheduler benchmark |
| Security/crypto audit + independent review | 25% | $375k | External review of vault/crypto, host bridges, relay rooms; remediation and audit summary |
| Design partners/pilots | 20% | $300k | Three design partners, paid pilots, integration/support, customer-visible outcomes |
| Distribution/operations | 10% | $150k | PWA packaging, documentation, developer experience, pilot operations |
| **Total** | **100%** | **$1.5M** | **Clean release + scale curve + audit + three design partners + one paid pilot** |

**Team and operating model.** Founders Robert Garrison and Chad Coulter built the OS, the WASM kernels, the vault, the relay and the measurement harnesses. The immediate hiring plan is a security/crypto lead, a storage/integration engineer, and a pilot/developer-experience lead. Key-person risk is managed by documenting the build, keeping the gate in CI, and pairing on the vault and relay paths. Cap table, IP assignments and org chart are in the data room.

**Diligence responses.**

| Question | Answer / current status | Milestone |
|---|---|---|
| Which customer use case is paid? | None yet; design-partner stage. Vault Cluster is the first wedge. | M3: one paid pilot with a measurable outcome |
| What is the moat beyond a demo? | The verification stack: coverage assertions, decode-free repair certificates, rotation negative tests, audit chain, reproducible kernels, and now identity/quotas/relay. | M1/M2: audit summary, production benchmark |
| Is the quantum part real? | Classical statevector simulation with exact gradients and honest limits; no hardware claim. | M2: QPU/cloud adapter with agreement tests |
| Who manages keys? | Browser-local BB84/HKDF and rotation in the demos; external custody and policy are M2. | M2: key management/audit |
| Can two sessions collaborate? | Yes, over the host relay with cookie auth and server-stamped identity; rooms persist per host and rehydrate after restart, with a bounded replay window. | M2: retention policy and multi-host fan-out |
| Do quotas survive restart? | Yes: usage is an append-only JSONL rebuilt at startup; tokens can be disabled or rotated. | M1: operator docs, alerting |
| What does CI cover? | Verify presets, core JS (QNN, seed, hybrid, text), five host suites (18/22/9/23/86 checks), a separate 18-check login suite, 27 e2e scenarios (28 with QNN), and the kernel hash rebuild. | M1: blocking gate on tagged release |
| Can a third party rebuild artifacts? | `build_kernels.py --check` passes; a tagged release and signed build are M1. | M1: clean tagged release |
| Can teams run workgroups? | Yes: `make serve` starts the workgroup server on :8765; the app embeds `/wg.html`, roles are enforced in `wg_core.wasm`, and 86 host checks pass. Sessions are in-memory; the WGB1 snapshot persists. | M2: durable sessions and multi-host fan-out |
| Are session proofs independently verifiable? | Yes: the standalone verifier imports no QMinSky code and passes 9 tamper-class checks; the witness key stays off-page. | M1: publish the verifier and witness-key ceremony |
| Does the in-OS VNC pane work? | The bridge authenticates and relays frames (verified against a fake type-2 server), but `vnc2.wasm` reports a 0×0 framebuffer, so the pane is blank; a plain-RFB renderer is the fix. | M2: VNC display path |

The data room should hold: a clean release, the test report, an audit summary, a pilot log, a reproducible build, and the vault scale measurements.

---

## 11. What we will measure next

| Workstream | Question | Metric | Why it matters |
|---|---|---|---|
| Vault scale | How do repair/reconstruction behave at larger files and more nodes? | Encode/repair/reconstruct/read ms vs file size and shard count | The wedge needs a scale curve, not a 929 B demo |
| Durability | Do VFS, IndexedDB shards and relay rooms survive restart and backup/restore? | Success rate, hash after restart, room recovery | Multi-user and enterprise use need durable storage |
| Identity at scale | Do quotas, rotation and audit hold with many accounts and tenants? | Enforcement accuracy, usage lag, admin time | The identity layer is the pilot's control plane |
| Relay | What are the limits of SSE rooms under load and reconnects? | Events/s, reconnect convergence, memory per room | Collaboration is a headline feature; it needs numbers |
| Security audit | What do independent reviewers find? | Findings, severity, time to triage | Crypto and host services need external validation |
| Scheduler production | How does the dual-bank scheduler behave on real workloads? | Ticks/s, latency, coverage, priority inversion | The control plane is the differentiator |
| QPU adapter | Can the same circuit description run on a real backend? | Agreement with simulation, latency, cost | The workbench needs a path to hardware |
| Workgroups | Do roles, approvals and revocation hold under load, restarts and many groups? | Checks/s, approval latency, snapshot size, restart convergence | Collaboration is a second wedge; it needs operational numbers |
| Login and brute force | How do scrypt login, throttling and token-only accounts behave under attack? | Latency per attempt, 429 timing, success rate under load | Credentialed access is now a primary entry point |
| Session proofs | Does the verifier hold across hosts, witnesses and asset sets? | Tamper-class pass rate, verification time, key rotation | Proofs are only useful if third parties can check them |
| Presentation cost | What do 3D desktop and the qsim field cost on software GL? | FPS, frame time, fallback trigger | The desktop must stay smooth on commodity hardware |
| Retro scale | How does the qdozer pool scale with nodes, templates and molecule count? | Solve/batch/bench throughput vs nodes and budget | The chemistry wedge needs a scale curve, not one box |
| QNN/LLM scale | Do the training ideas hold with more qubits/params/data? | Accuracy, stability, time | The labs are showcases; credibility needs a scale curve |

**What success looks like.** A buyer opens the page, runs the vault demo, sees the hash match after faults, sees the old key fail, reads the scheduler coverage, opens two sessions and watches them converge — then asks for the scale numbers and the audit. The company should have those answers ready.

---

## Appendix A — Reproduce the demo

```bash
cd /home/sudosudo/svl/product/qmesh_studio
make serve                 # static site + host services on http://127.0.0.1:8000
# open http://127.0.0.1:8000/qminsky_os.html
```

The page must be served over HTTP because it fetches WASM and JSON. A static server is enough for the shell, files, QNN, QMinSky and the labs; `fetch`, SSH, VNC, Nmap and the relay need the host server.

Twenty-minute path:

1. Wait for `QMinSky OS booted in … ms` and `running`; open **Tasks** and read the process table.
2. **QMinSky** → read dispatches, selected, coverage, passes and the register trace.
3. **Vault** → **full demo**: write, corrupt/repair, kill nodes/reconstruct, rotate/old-key-fail. Or **Vault Cluster** → write, kill two nodes, read, rotate.
4. **Grover Race** → **Run** (N=1024) and read 25 iterations, p≈0.9995, measured index.
5. **Snapshot Lab** → **Create**, then **Verify** (five checks), then **Restore isolated**.
6. **Self-Healing Console** → **Run auto incident**; read detect → restore → re-hash → receipt.
7. **QKD Link** or **Collaborative Editor** in two windows/browsers; watch the relay carry state.
8. **Mission Runner** → **Run mission** → **Write report** → `/tmp/mission_report.json`.
9. **Retro Cluster** → with `make qdozer` running (4 nodes on :8791, proxy forwards `/qdz/*` on :8000), paste a SMILES or pick a molecule, keep **verify** on, press **Solve**; then **Bench** (4 jobs) and read the serial/parallel times and the `qdozer.*` receipts.
10. **Workgroups** → with `make serve` (proxy :8000 + workgroup server :8765), sign in with a QMS account that has a password, create a group, have a second account join, approve it, and check the roster/roles; revoke and rejoin to see the pending flow.
11. **Nebula** and **Interference** → watch the field follow qsim ticks; in Interference, click the canvas to collapse, use **Rephase**, record the path, then **Quantum eraser** and flip **Outcome** to −1; read the coherence/path-vector panel.
12. Desktop presentation → topbar **Aurora/Field** (or `field on / off / status`) and the **3D** button (or `3d on / off / toggle / status`); drag a window to a screen quarter and press Ctrl+Arrow to snap/maximise/restore.
13. **attest** → download the `.qmp`, then verify it with `python3 tools/verify_session.py <file>.qmp --site http://127.0.0.1:8000 --anchor-log ~/.qms/attest.jsonl`; expect `result: PROVEN`.

Kernel rebuild check:

```bash
cd /home/sudosudo/svl/product/qmesh_studio
python3 build_kernels.py --check
```

Expected: OK for both kernels with the shipped SHA-256 prefixes.

---

## Appendix B — Snapshot manifest

Snapshot: 14 December 2026, HEAD `8d3fc79` plus a large uncommitted working tree (Apps launcher/field/3D, Interference and Retro integration, workgroup kernel rebuild, e2e additions). Service-worker cache `qminsky-os-v406`; HTML script tags include `qminsky_os.js?v=336`, `qminsky_os.css?v=40`, `qm_many.js?v=39`, `tinybrowser/client.js?v=17`, `retro_app.css?v=4`, `interference_app.css?v=2`, and the worker precache list matches every HTML reference exactly.

| File | Size | SHA-256 (first 16) |
|---|---:|---|
| `qminsky_os.js` | 635,390 B | `800202532c914b43` |
| `qminsky_os.css` | 91,430 B | `2d6f2a5e1fc11e42` |
| `qminsky_os.html` | 14,443 B | `204b6f683eb057ce` |
| `retro_app.js` / `.css` | 102,038 / 36,546 B | `cfe9b08825569fe3` / `5878cea7e2531ada` |
| `nebula_app.js` | 16,315 B | `d22bc1059771fc81` |
| `field_core.js` | 14,268 B | `cbbc9ad1c124cfd0` |
| `desktop3d.js` | 6,949 B | `c57f9e55e9872176` |
| `interference_app.js` / `.css` | 40,929 / 6,125 B | `8df544ac6af52909` / `33cbfbe50605743a` |
| `wg_core.wasm` | 35,483 B | `9038eb5d9c64752a` |
| `vault_app.js` | 48,753 B | `b82f0ef5609ca716` |
| `vault_cluster_app.js` | 33,487 B | — |
| `qms_store.js` | 9,147 B | `5654646fc051c513` |
| `qms_bus.js` | 5,070 B | `fcea09f117ed111f` |
| `qms_auth.js` | 4,440 B | `9f2ff959e4dd9a03` |
| `qminsky_qsim_batch.wasm` | 2,027 B | `93af7eccd2d7c8ca` |
| `qminsky_grover256.wasm` | 2,201 B | `eb92dd1b1b8fd012` |

Repository state: HEAD `8d3fc79 feat(qminsky): drive the desktop field from the live qsim state`, with a large uncommitted working tree (launcher/field/3D, Interference and Retro integration, workgroup kernel rebuild, e2e additions). The manifest is the authority for what was measured; measurements apply to this snapshot, not to later edits.

---

## Appendix C — File inventory (core)

- `qminsky_os.html` / `.js` / `.css` — shell, registry, window manager, Terminal, QMinSky, QNN, Seed, Tasks, VFS, identity chip.
- `vault_app.js` — h86v2 vault UI, shards, repair, rotation.
- `vault_cluster_app.js`, `qms_store.js` — four-node IndexedDB vault and its transactional store.
- `chaos_app.js`, `snapshot_app.js`, `selfheal_app.js`, `scheduler_lab_app.js`, `grover_lab_app.js` — failure-path and teaching labs.
- `retro_app.js` / `.css`, `nebula_app.js`, `field_core.js`, `desktop3d.js`, `interference_app.js` / `.css` — Retro control plane, live 3D state field, spatial desktop, and the interference hologram.
- `qkd_chat_app.js`, `qkdlink_app.js`, `qms_bus.js` — QKD demos and the room bus.
- `collab_app.js` — collaborative editor (BroadcastChannel + relay).
- `wg_core.svl` / `site/wg_core.wasm`, `wg_db.py`, `wg_server.py`, `site/wg.html` / `wg_app.js` / `wg.css`, `docs/workgroups.md` — workgroup records, roles, approvals, WGB1 snapshot, HTTP host and UI.
- `qms_password.py`, `qms_vnc_auth.py` — scrypt login gate and VNC type-2 auth bridge.
- `cluster/qdozer_cluster.py`, `cluster/README.md` — host qdozer fork pool and its measured notes.
- `site/attest_core.js`, `tools/verify_session.py` — in-page proof builder and the standalone verifier.
- `site/sandbox_app.js` — App Sandbox iframe jail and capability broker.
- `cluster_app.js`, `raft_app.js` — distributed-systems labs.
- `audit_core.js`, `audit_app.js` — hash chain, verifier, drills, pin.
- `circuit_core.js`, `circuit_app.js`, `mission_app.js` — statevector circuits, studio, integrated mission.
- `qnn_core.js`, `qnn_text.js`, `llm_core.js` — QNN and character-level training.
- `qm_many.js`, `qm_gates.js`, `qm_learn.js`, `qm_bench.js`, `qminsky_gates.wasm` — Control Plane register, samplers, encoders/decoders, policy learning, bench and gate/teleport kernels.
- `agent_brain.js` (agent: deterministic file-goal planner plus a 31k-parameter GPT), `svl_browser.js`, `svl_fetch.js`, `qms_auth.js`, `git_core.js`.
- `qminsky_qsim_batch.wasm`, `qminsky_grover256.wasm`, `h86v2.wasm`, `browser.wasm`, `vnc2.wasm`, `qminsky_seed.wasm`.
- `proxy_server.py` — static host, `/login`, `/logout`, `/whoami`, `/proxy`, `/img`, `/scan`, `/api/hop`, `/anchors`, `/collab/*`, `/api/wg/*`, `/qdz/*`, the VNC bridge, quotas, usage log.
- `tools/qms_accounts.py` — account CLI (`init`, `add`, `list`, `disable`, `enable`, `rotate`, `set-password`).
- `tests/host/*.py`, `tests/e2e/run.mjs`, `Makefile`, `.github/workflows/qmesh-check.yml` — the gate.

---

## Appendix D — Glossary

- **qsim:** classical statevector simulation of quantum circuits; not hardware.
- **Grover:** amplitude amplification, simulated classically; the 256-entry kernel and the Grover Race lab are computational demonstrations, not cryptanalysis claims.
- **QNN:** variational quantum circuit simulated classically; parameter-shift gradients are exact for the simulated circuit.
- **BB84:** a quantum key distribution protocol; here a software model producing keys and QBER statistics, not a real quantum channel.
- **h86v2:** an erasure-coded storage block with systematic Reed–Solomon codes, fingerprints and an HMAC-style anchor; unkeyed mode detects but does not authenticate.
- **RS(186,182):** Reed–Solomon over GF(256), 182 data symbols and 186 total per half (t = 2 per half in the base scheme).
- **Decode-free certificate:** a short repair certificate a verifier can check without running the full decoder.
- **RS 2+2:** four shards, any two sufficient; used by Vault Cluster for both ciphertext and key.
- **IndexedDB:** transactional browser database; durable across reloads in one profile, not synced.
- **localStorage:** per-profile persistence; synchronous, ~5 MB, no atomicity across keys.
- **Relay / room:** host-side SSE fan-out with a bounded replay log; persisted per host as a JSONL file, single-host and best-effort.
- **Coverage:** the scheduler's assertion that every runnable PID was dispatched at least once in a pass.
- **baseMem:** per-app emulated memory assignment (shell 900 B; Browser/QMinSky 4,096 B; Files 1,536 B; Retro Cluster 4,096 B; Nebula 3,072 B; Workgroups/Interference 2,048 B).
- **WGB1:** the workgroup kernel's atomic snapshot format, written by `wg_db.py` and verified across a server restart.
- **.qmp:** the signed session-proof bundle (ledger receipts + asset hashes + Ed25519 witness signature).
- **scrypt:** the password KDF used by `/login` (n=16384, r=8, p=1, 16-byte salt, 32-byte key).
- **Workgroups:** an SSO-style group service with owner/admin/member roles, join approvals, revocation and re-join, backed by `wg_core.wasm`.
- **Field / 3D desktop:** presentation modes — a WebGL2 qsim-fed wallpaper and a CSS-3D window plane — with no change to geometry or hit-testing.
- **Evidence labels:** *live* (run for this report), *recorded* (earlier run, reproducible via the gate), *simulated* (model, not hardware).

---

## Appendix E — Measurement method

- **Boot / app surface:** headless Chromium at 780×437; boot to `running`; count desktop icons, Start-menu entries and processes; launch apps and check mounted content. Boot time includes page/WASM load and is cache/device sensitive.
- **Process memory:** `baseMem` from the app registry plus the kernel's process table; the status bar rounds to two decimals of MB. The two memory layers (emulated OS vs host page) are reported separately.
- **Kernel throughput:** SVL/WASM warm-up, then best or median of repeated calls; compile time excluded; full marginals `nmeas=bp`; the old per-gate driver is the baseline.
- **Scheduler:** in-page multi-pass tick on the live page, warm run, wall clock around the whole tick, coverage assertion at every size.
- **Vault:** live UI demo; timings include browser/JS/filesystem work and vary with cache and leftover files; the functional evidence is the hash match and the negative rotation result.
- **Labs:** Grover Race, Snapshot Lab, Self-Healing Console, Scheduler Lab and Vault Cluster were exercised through the UI in this snapshot; the numbers quoted are the values the apps rendered.
- **Gate:** `make check` with the five host suites and 27 e2e scenarios (28 with QNN), plus the separate 18-check login suite; scenario counts are not independent proofs.
- **Workgroups/login:** real `wg_server.py` and proxy on ephemeral ports, real accounts CLI, HTTP calls with cookies/tokens/Origins, restart between phases; the workgroup suite runs 86 checks, the login suite 18.
- **Payload:** the 72-file boot payload is the union of every HTML-referenced local file, shipped `.wasm` and icons, gzip-compressed as one stream; it excludes the Tanakh corpus and test fixtures.
- **Limits:** software simulation and development-machine timings; the vault demos are functional prototypes; the market figures are published estimates, not forecasts.

---

## Appendix F — Sources and market data

Market and system data checked 10 December 2026. Market estimates vary by definition and scope; they are context, not a forecast. Comparable-system minimums are published configurations, order-of-magnitude.

| Claim | Source | Reference |
|---|---|---|
| Edge computing $111.34B (2026) → $317.39B (2031), 23.3% CAGR | Research and Markets via GlobeNewswire, 15 Sep 2026 | globenewswire.com/news-release/2026/09/15/3361722 |
| Edge computing $257.76B (2026) → $479.97B (2031), 13.24% CAGR | GlobeNewswire, 4 Nov 2026 | globenewswire.com/news-release/2026/11/04/3395442 |
| Quantum machine learning $1.49B (2025) → $1.99B (2026) → $5.58B (2030), 29.4% | The Business Research Company, Sep 2026 | thebusinessresearchcompany.com/report/quantum-machine-learning-global-market-report |
| QML software $0.62B (2026) → $2.49B (2031), 32.06% | Mordor Intelligence | mordorintelligence.com/industry-reports/quantum-machine-learning-qml-software-market |
| IDE-as-a-service $3.66B (2025) → $4.2B (2026) → $7.2B (2030), 14.4% | Research and Markets | researchandmarkets.com/reports/6226095 |
| Cloud development environments ~$6.65B (2026) → ~$25B (2035), ~14.2% | Industry estimate / curated directory | github.com/ishandutta2007/Awesome-Cloud-Development-Environment |
| Desktop-as-a-Service / cloud browser OS $6.2B (2026), adjacent $7.4B, $24B+ by 2032 | Industry estimate / curated directory | github.com/ishandutta2007/Awesome-Cloud-Browser-OS |
| ChromeOS Flex 4 GB RAM / 16 GB storage | Google ChromeOS Flex documentation | google.com/chromeos/what-is-chromeos-flex |
| Ubuntu Desktop 4 GB usable, 8 GB recommended, 25 GB disk | Canonical Ubuntu tutorial | ubuntu.com/tutorials/install-ubuntu-desktop |
| Android emulator 4 GB AVD RAM; 16 GB host RAM/disk | Android developer documentation | developer.android.com/studio/run/emulator |
| AWS t3.micro 2 vCPU / 1 GiB; ~$0.0104/hour | AWS EC2 pricing | aws.amazon.com/ec2/pricing/ |
| v86 64 MiB guest default; 128 MB–1 GB configurable | v86 documentation | copy.sh/v86/ |
| JSLinux Linux/Windows/FreeDOS in a tab; ~100 MIPS on 2017 Firefox | JSLinux / Fabrice Bellard | bellard.org/jslinux/ |
| FreeRTOS 236 B scheduler; 5–10 KB ROM; 128 KB per image | FreeRTOS documentation / AWS | freertos.org |

---

*This document describes a working prototype and a proposed plan. It is not an offer of securities, a valuation, or investment advice. Measurements are labelled by source; simulated mechanisms are identified as such; no customer, revenue, price, hardware result or security certification is claimed.*

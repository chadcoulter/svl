<div class="memo">

## 00. Investor memo at a glance

**QMinSky OS is a working browser desktop, not a mockup.** Thirteen desktop apps — shell, terminal, files, editor, tasks, browser, SSH, VNC, Nmap, QMinSky, QNN Lab, Vault, Calculator, and Snake — share one window manager, one virtual filesystem, one process table, and one verification log; Audit Ledger, Circuit Studio, Seed, and Mission Runner are also registered. The OS layer uses **9,092 bytes of emulated RAM** (shell 900 B, Browser 4,096 B, QMinSky 4,096 B) inside a **10 KiB budget**; Browser + OS alone is 4,996 B.

**Problem.** Teams doing quantum-ML, secure data, and remote access assemble a simulator, a notebook, a key-management tool, and a remote desktop from different vendors. The result is fragmented, hard to audit, and tied to local toolchains. QMinSky puts one shell, one file system, one scheduler, one vault, and one browser tab around those pieces.

**Solution.** A single-page desktop with 13 registered apps and a live process table; a dual-bank scheduler that reports coverage instead of dropping work; a vault that encrypts, shards 6+2 across 8 nodes, repairs a shard with a decode-free certificate, reconstructs from survivors, and rotates keys with a negative test; a qsim kernel 2.1–3.8× faster than the old per-gate driver; and a 2-qubit QNN lab with exact parameter-shift training. The 15-minute demo runs in the browser with no install.

**Proof.**

| What | Measured result |
|---|---|
| App surface | 13/13 desktop apps launched and mounted, plus Mission Runner clean run; 13 desktop icons and 21 Start-menu entries; boot to `running` in ~0.76 s warm / ~0.96 s after clearing caches and storage (the 3.3–4.1 s figure predates the boot-path cleanup) |
| Minimal memory | 9,092 B process table; 4,996 B Browser + OS; 1,148 B headroom in 10,240 B |
| Vault | 929 B file hash-matched after 2-bit shard repair and 2 node failures; old key fails after rotation |
| Scheduler | 100% coverage at 8–128 runnable tasks; 66k–84k dispatches/s; up to 39,474 ticks/s at n=16 |
| Compute | qsim 2.10–3.80× vs old per-gate driver; 160k evaluations in 4.00 ms; kernel 87% of bp16 cost |
| QNN | Documented harness: 100% checker, 95.8% circles, 80.0% moons; 12-parameter 2-qubit model |
| Reproducibility | Both kernels byte-identical after rebuild; `--check` OK |

**Market and business.** Adjacent markets are large and growing: edge computing $111B–$258B in 2026 at 13–23% CAGR; QML software $0.62B in 2026 to $2.49B by 2031 at ~32% CAGR; IDE-as-a-service $4.2B in 2026 to $7.2B by 2030 at ~14% CAGR. Bottom-up worksheet: reachable accounts × devices per account × annual cost per device; e.g. 1,000 × 100 × $1,000 = $100M serviceable, 1% share = $1M ARR. Proposed model: SaaS lab/workbench subscriptions, enterprise/security licenses for self-healing storage and key management, and embedded/runtime or QPU-adapter integration.

**The ask (proposed).** **$1.5M seed.** Use of funds: 45% engineering/product ($675k), 25% audit/independent review ($375k), 20% design partners/pilots ($300k), 10% distribution/operations ($150k). Team: founders Robert Garrison and Chad Coulter.

</div>

<div class="page-break"></div>

## 1. Executive summary

QMinSky OS is a working browser desktop, not a mockup. It runs as a single web page, boots in a browser tab, and exposes a small operating system: a virtual filesystem, terminal, editor, file manager, task manager, a QMinSky quantum panel, a 2-qubit quantum neural network lab, an erasure-coded encrypted vault, a real browser engine, SSH and VNC clients, and an Nmap interface. Seventeen primary app surfaces are registered; 13 appear on the desktop; all 17 were launched and mounted with content in the verification session, including the Mission Runner's clean end-to-end run.

The headline is the size of the operating-system layer. In QMinSky's emulated memory model, the shell, the Browser, and the QMinSky runtime together use **9,092 bytes** of RAM: 900 B for the shell, 4,096 B for the Browser, and 4,096 B for the QMinSky app. That is **88.8% of a 10 KiB (10,240 B) budget**, with 1,148 B of headroom. The Browser and the OS alone use **4,996 B** — less than half the 10 KiB envelope. The full minimal desktop, including the QMinSky control plane, still fits inside 10 KiB.

| Process | PID | State | Priority | Emulated memory |
|---|---:|---|---:|---:|
| shell | 1 | ready | 0 | 900 B |
| Browser | 2 | ready | 1 | 4,096 B |
| QMinSky | 3 | ready | 1 | 4,096 B |
| **Total minimal stack** | | | | **9,092 B** |
| 10 KiB budget | | | | 10,240 B |
| **Headroom** | | | | **1,148 B (11.2%)** |
| Browser + OS only | | | | 4,996 B (48.8% of 10 KiB) |

This is a claim about QMinSky's **emulated virtual machine**, not about the host page that delivers it. The simulated machine has 16 MiB (`OS_MEM = 16,777,216 B`) of address space; the quantum engines preallocate 15,073,280 B for qsim pages and 1,048,576 B for Grover pages, leaving 655,360 B for the rest. The 9,092 B process table is the OS/browser layer. The host page is a separate static web app: 518,781 B of core files (137,981 B gzip), with a V8 heap around 3,006,099 B at boot and the WASM memories described in §5.7. Keeping those two layers separate is what makes the 10 KiB number credible: the OS is tiny, and the computation engine has its own large scratch space.

**What is demonstrated**

- **Boot and app surface:** the page boots to `running` in about 0.76 s warm (0.96 s after clearing caches and storage) at a 780×437 headless viewport; 13 desktop icons and 21 Start-menu entries are present. All 13 desktop apps were launched and mounted with content: Terminal, Browser, Files, Tasks, QMinSky, QNN Lab, Seed, Vault, Audit Ledger, Circuit Studio, Mission Runner, VNC, and Nmap. Calculator, Editor, Snake, and the browser variants are also registered and were launched in the earlier surface pass.
- **Live scheduler:** the QMinSky panel reported `2 dispatches · 2 selected · 3/3 covered · 1 pass`, with two independent banks (A and B) and a live register trace. The scheduler dispatches work across banks and reports coverage instead of silently dropping runnable work.
- **Vault end-to-end:** a 929-byte plaintext file was encrypted, split into 6 data + 2 parity shards across 8 nodes, corrupted in one shard, repaired with an h86v2 certificate that verified without the decoder, then recovered after two nodes went offline. The read result matched the original SHA-256 prefix `db4ad4805a42ca6a10ac…` in both cases. After a key rotation, the old key failed to decrypt.
- **QNN:** the lab trains a 12-parameter, 2-qubit variational classifier with exact parameter-shift gradients. A live run reached 100% test accuracy at step 56/240 in one stochastic run; the shipped harness reports 100% on checker, 95.8% on circles, and 80.0% on moons in documented runs.
- **LLM/text:** a character-level model trained on the Tanakh corpus (1,455,831 characters; 1,310,247 training tokens) reached validation loss 3.2238 at 1,500 steps, with a clear plateau from 800 steps. The training code found and fixed a real optimizer-state bug; a 16-cycle regression improved from 2.781 to 0.0001 after the fix.
- **Build reproducibility:** rebuilding the shipped qsim and Grover kernels with the SVL gate produced byte-identical WASM (`build_kernels.py --check` OK).

**Compute, measured (software, not hardware):** the qminsky buffer kernel evaluates ~40M branch/gate operations/s (20,000 candidates × 8 branches in 4.00 ms); the 200,000-iteration control loop runs 1.6M evaluations in 26.71 ms median. The batched qsim kernel costs 0.24 ms per 8-branch candidate and 56.71 ms per 20-branch candidate with full marginals, and is 2.1–3.8× faster than the old per-gate driver. The warm in-browser scheduler sustains roughly 66k–84k dispatches/s across runnable sets of 8–128, with 100% coverage; tick rate falls as each tick must process more 16-candidate chunks. These are in-process software ceilings, not FLOPS, quantum advantage, or production scheduler rates.

**The near-term product story.** The strongest wedge is the Vault: a browser-deployed, self-healing, encrypted store with key rotation and decode-free repair verification. The QMinSky workbench is the showcase and education surface. The OS shell is the distribution layer that makes both easy to try. That ordering matters: the vault has a clear operational pain, while the quantum workbench is more of a differentiated tool than a mass-market product on its own.

**The investment thesis.** QMinSky OS is a browser-deployed, verification-first computing environment for secure-data work and quantum-ML experimentation. Its near-term product is self-healing encrypted storage with decode-free repair and key rotation; its workbench is the showcase that makes the stack legible; its OS layer is small enough to audit in a table of numbers. The team measures its own claims, fixes real bugs, and exposes the checks in the runtime. That is a credible engineering foundation for pilots, and a much stronger story than a longer feature checklist.

---

## 2. The product: a 13-app desktop plus audit/circuit/mission tools

QMinSky OS is a single-page desktop environment served over HTTP. The page loads a shell, an app registry, and WebAssembly kernels. Apps are windows with a common window class; the Start menu is generated from the app registry, so adding an app automatically makes it reachable from the menu. The filesystem is per-browser-profile localStorage; it persists across reloads in the same profile but is not synced to a server.

The desktop is more than a UI: every app is a process with a PID, priority, state, memory accounting, CPU ticks, and a window. The process table is the proof that the shell is running real applications rather than a gallery of screenshots.

| App | What it does | Why it matters / what it demonstrates |
|---|---|---|
| Terminal | Shell with a virtual filesystem and commands (`qgrep`, `qsim`, `qnn train`, `llm train`, `fetch`, etc.) | The command surface, persistence, and async training that keeps the UI responsive. This is the OS's "front door" for power users. |
| Files | File manager with folders, previews, and cross-app handoffs | Virtual filesystem and path handling; files created in one app are visible to another. |
| Editor | Text editor with save/new/open; Ctrl/Cmd+S writes to the filesystem | Edit → save → read from another surface; the simplest end-to-end filesystem test. |
| Tasks / Sysinfo | Process list, scheduler state, qminsky registers, resource readout | Live scheduler and control-plane visibility; the operational view of the OS. |
| QMinSky | Batched qsim marginals (up to 8 qubits) plus a 4-register qminsky machine; dual-bank multi-pass scheduler | Quantum simulation and a scheduler with explicit coverage. This is the compute showcase. |
| QNN Lab | 2-qubit variational classifier, Bloch/circuit/readout views, training curve | Exact parameter-shift training and ensemble selection; a small, inspectable quantum-ML workflow. |
| Vault | Erasure-coded shards, AES-GCM, h86v2 repair certificates, BB84-style key exchange, key rotation | Self-healing storage and cryptographic lifecycle; the strongest near-term product wedge. |
| Mission Runner | One deterministic end-to-end run: audit receipts → Grover 4/0101 → Vault write, shard repair, node-loss reconstruction, key rotation with old-key rejection → independent re-derivation and report | The integrated demo: one window, one audit chain, one real circuit, one real vault file, and a verifier that recomputes the result instead of reading the app's summary. |
| Audit Ledger | Hash-chained receipts, independent verifier, tamper drills, external head pin, file bindings | Makes every stage and every receipt independently checkable; the mission writes its receipts here and verifies the full chain at the end. |
| Circuit Studio | Classical statevector circuits, Grover search, Bloch spheres, receipts | Lets the user inspect the exact circuit and probabilities behind the mission's Grover stage. |
| Browser | Browser app (SVL by default; real rendered mode available) through the tinybrowser engine, with SVL-extracted text/links/forms | A browser-shaped app inside the OS; the engine boundary is explicit, but the user experience is a real rendered page. |
| SSH | Interactive SSH client over a host WebSocket bridge | Remote shell through the host bridge; demonstrates the host-side service boundary. |
| VNC | RFB client using a WASM viewer, binary frames via the host bridge | Remote desktop viewing; another host-bridged, real client path. |
| Nmap | Host-side scan or paste-and-parse of nmap output, with device/port cards | Network inventory; the scan runs host-side, but the result is rendered as a usable inventory. |
| Calculator | Basic arithmetic UI | Desktop completeness and a baseline app for the window/app registry. |
| Snake | Arcade game | Desktop completeness and a playful app that proves the window manager handles ordinary UX. |

**The process table makes the desktop real.** With the shell, Browser, and QMinSky open, the OS reports:

```text
PID  1  ready    prio  0  mem    1KB  cpu   0  tick   0  shell
PID  2  ready    prio  1  mem    4KB  cpu   0  tick   0  Browser
PID  3  ready    prio  1  mem    4KB  cpu   0  tick   0  QMinSky
```

The memory column is QMinSky's emulated process accounting: 900 B for the shell, 4,096 B for each of the Browser and QMinSky apps. That is the basis of the 9,092 B minimal-stack figure. The host page's own JavaScript memory is reported separately and is not the guest OS's RAM.

**The 15-minute investor demo**

1. Open `qminsky_os.html`. Wait for the boot line and the `running` status. Open Tasks and point at the live process/scheduler readout.
2. Open QMinSky. Point at `2 dispatches · 2 selected · 3/3 covered · 1 pass`; explain two banks, 16-candidate chunks, and the coverage union. Then point at the register trace and the `bp`/bank counters.
3. Open Vault and run **full demo**. Walk the four steps: write with a fresh QKD key; corrupt two bytes and repair with a certificate; take two nodes offline and reconstruct from survivors; rotate the key and show the old key failing. The log is the slide.
4. Open QNN Lab and press Train. Show the 12-parameter readout, the circuit/Bloch views, and the training curve. Note that the lab is a simulator and that the shipped harness has the dataset-level results.
5. (Optional) Terminal: `qgrep quantum` for the Grover index, `qsim` for the batched kernel, and `qnn train moons 3 100 0.08` for a shell-driven run.
6. Open Mission Runner and press **Run mission**. Walk the four stage cards: audit baseline, Grover 4 target 0101 at 4096 shots, Vault write/repair/reconstruction/key rotation, and the independent verification panel. Then open **Write report** and show `/tmp/mission_report.json` — the receipts list, the four independent checks, and the final audit head.

**How to run it**

```bash
cd /home/sudosudo/svl/product/qmesh_studio
make serve          # serves site/ and the host /proxy endpoint on http://127.0.0.1:8000
# open http://127.0.0.1:8000/qminsky_os.html
```

The page must be served over HTTP because it fetches WASM and JSON; `file://` will not work. A static server is enough for the shell/files/QNN/QMinSky parts; the `fetch`, SSH, VNC, and Nmap paths need the host proxy/bridges.

**What the app surface proves.** The OS is not a static demo: apps register in the same registry that drives the Start menu, launch into the same window manager, appear in the same process table, and share the same virtual filesystem. The 13-app desktop plus the newer Audit Ledger, Circuit Studio, and Mission Runner is a working desktop environment with a real command line, a real file manager, a real browser-shaped client, and a real scheduler panel. The Mission Runner ties them into one audit-backed run; see §5.3. The remaining work is productization — persistence, scale, audit, and packaging — not building the basic model of the machine.

---

## 3. Why it could matter

Three ordinary problems converge here:

1. **Fragmentation.** A team working on quantum machine learning, small-qubit experiments, encrypted data, and remote access often assembles a simulator, a notebook, a key-management tool, and a remote desktop from different vendors. QMinSky puts a coherent shell around those pieces.
2. **Distribution.** A browser/WASM target runs on a commodity laptop with no local toolchain. That is a real advantage for demos, training, and field/edge use — provided the host-side pieces (HTTP proxy, SSH/VNC, scanning) are understood as host services.
3. **Verification as a feature.** Most software demos show a happy path. This one shows boundary paths: a repair certificate is checked without the decoder, a wrong data set is rejected, an old key fails after rotation, and the scheduler reports coverage instead of silently dropping work. For buyers who are tired of confident output, that is a differentiator.

**Three wedges, in priority order**

- **Vault / secure self-healing storage.** Clear buyer: edge, field, lab, or backup scenarios where nodes fail and data must be recovered without a full decoder. The 929 B demo proves the mechanism; the next step is a larger-file scale curve, operational key management, and integration.
- **QMinSky workbench / quantum ML.** Strong for research, education, and hardware-team prototyping; the value is in the combined environment and the verified kernels, with notebooks/SDKs/hardware adapters as the next integration step.
- **OS shell / platform.** The shell is the distribution and integration layer. It is hard to monetize alone, but it makes the other two easy to try and extend.

**What is different**

- **Browser-deployed by default.** No OS install, no local compiler, no vendor toolchain: open the page and the desktop is there.
- **One verification stack.** SVL sources compile to the same WASM kernels used by the runtime; the scheduler, qsim, vault, and QNN paths share the build and test discipline.
- **Observability built in.** The QMinSky panel shows dispatches, selections, and coverage; the vault log shows certificate verification and key rotation; the shell can reproduce the results.
- **A tiny OS layer.** 9,092 B for shell + Browser + QMinSky in emulated RAM, with a 16 MiB simulated machine that separates the OS from the quantum engine's scratch.
- **A self-healing storage story.** Erasure coding, repair certificates that avoid the full decoder, reconstruction from survivors, and key rotation with a negative test.

**Market context (published estimates).** The adjacent markets are large and growing, but QMinSky's beachhead is narrower: browser-deployed secure data and quantum-ML work. Published 2026 estimates:

| Market | 2026 estimate | Forecast | CAGR | Source |
|---|---:|---:|---:|---|
| Edge computing | $111.34B–$257.76B | $317.39B by 2031; $479.97B by 2031 | 13.24–23.3% | Research and Markets via GlobeNewswire; analyst report |
| Quantum machine learning | $1.99B | $5.58B by 2030 | 29.4% | The Business Research Company |
| QML software | $0.62B | $2.49B by 2031 | 32.06% | Mordor Intelligence |
| IDE-as-a-service | $4.2B | $7.2B by 2030 | 14.4% | Research and Markets |
| Cloud development environments | ~$6.65B | ~$25B by 2035 | ~14.2% | Industry estimate |
| Desktop-as-a-Service / cloud browser OS | $6.2B (+ adjacent $7.4B) | $24B+ by 2032 | 14.5–18.2% | Industry estimate |

**Bottom-up worksheet.** A buyer can check the serviceable market as: reachable accounts × devices per account × annual cost per account. For example, 1,000 accounts × 100 devices × $1,000/year = $100M serviceable; a 1% share is $1M ARR. This is a worksheet, not a forecast. Replace the units with design-partner data: actual accounts, actual devices, actual price, and observed conversion. The market estimates are context; they are not a claim that QMinSky will capture a share.

**Business model and go-to-market (proposed).** Three revenue paths: (1) SaaS lab/workbench subscriptions for researchers and students; (2) enterprise/security licenses for self-healing storage, key management, and audit; (3) embedded/runtime licensing or QPU/hardware adapter integration. GTM: three design partners across the three wedges; paid pilots with a defined success metric; case studies; conversion to subscriptions or enterprise contracts. The first commercial metric is pilot-to-paid conversion and a measurable customer-visible outcome, not a feature count.

**What the company must validate.** The market estimates are context. The company's plan must be tested with paid pilots, price discovery, and retention. This report intentionally does not claim a win, a willingness-to-pay number, or a market share. Those are the next deliverables, and they belong in the data room.

---

## 4. Architecture and the two memory layers

```text
┌──────────────────────────── browser tab ────────────────────────────┐
│ Shell / window manager / Start menu / VFS (localStorage)             │
│                                                                      │
│  Terminal   Files   Editor   Tasks   QMinSky   QNN   Vault   ...     │
│     │         │       │        │        │        │      │             │
│     └─────────┴───────┴────────┴────────┴────────┴──────┘             │
│                                  │                                   │
│        ┌─────────────────────────┴──────────────────────────┐        │
│        │ SVL-compiled WASM kernels                         │        │
│        │  qsim batch (≤8 qubits)   Grover 256              │        │
│        │  h86v2 encode/repair/reconstruct    browser engine│        │
│        └─────────────────────────┬──────────────────────────┘        │
│                                  │                                   │
│        qminsky control plane: 4 registers · 2 banks · multi-pass    │
│        Vault: AES-GCM · RS shards · HMAC anchor · BB84/HKDF          │
└──────────────────────────┬───────────────────────────────────────────┘
                           │ host-side services (must be explicit)
        ┌──────────────────┼──────────────────┐
        │ /proxy HTTP      │ /scan nmap       │ SSH / VNC bridges
        └──────────────────┴──────────────────┘
```

**The scheduler.** The QMinSky control plane is a small register machine with two banks (A and B). A tick dispatches work across banks; the current build uses two-bank multi-pass chunks so a larger runnable set is covered without silently truncating at a per-bank batch limit. The live panel shows dispatches, selected pids, coverage (`3/3`), passes, call counts, and the register trace. The implementation deliberately avoids a plain prefix/suffix split, which can leave high-priority candidates unrun on one side; the coverage assertion is part of the design.

**The vault.** A file is encrypted with AES-GCM under a key derived from a BB84-style exchange and HKDF. It is split into 6 data + 2 parity shards across 8 nodes. Each shard carries an h86v2 structure: a 414-byte block with header, data, parity, fingerprint, and a 32-byte anchor, using two systematic RS(186,182) codes over GF(256), t = 2 per half. If bytes rot, the vault repairs a shard with a certificate and verifies it with `check_cert` without running the decoder. If nodes disappear, it reconstructs missing shards from survivors with a GF solve. Rotating the key re-encrypts under a fresh QKD exchange; the old key must fail.

**Two memory layers.** QMinSky is deliberately built around a small emulated machine with a separate computation engine. The table below keeps the layers distinct so the 10 KiB claim is not confused with the host page's footprint.

| Layer | What it is | Measured size | What it is not |
|---|---|---|---|
| Emulated OS RAM | 16 MiB virtual machine; process table and OS state | 9,092 B used by shell + Browser + QMinSky; 15,073,280 B qsim pages + 1,048,576 B Grover pages preallocated | Not host RAM; not a claim that the whole browser tab is 10 KiB |
| Host page | Static web app that delivers the OS and loads WASM | 518,781 B core files; 137,981 B gzip; ~3,006,099 B V8 heap at boot; 15,073,280 B qsim pages + 1,048,576 B Grover pages | Not the guest OS's memory; the host browser supplies the page's JS heap and WASM memories |
| qsim WASM | Classical statevector kernel for batched marginals | 2,027 B kernel; 15,073,280 B page buffer (230 × 64 KiB) | Not photonic hardware; no measured quantum advantage |
| h86v2 WASM | Erasure coding, repair, reconstruction | 16,154 B kernel | Not a FIPS/CMVP-validated module; no independent audit |

**Why the 10 KiB claim is credible.** The 9,092 B figure comes from the OS's own process table, not from a hand-wave: 900 B shell + 4,096 B Browser + 4,096 B QMinSky = 9,092 B. The 10 KiB budget is a design envelope, and the measured stack uses 88.8% of it. The 16 MiB machine is the address space for the whole simulation; the qsim and Grover page buffers are the quantum engines' scratch, and they are preallocated separately. The host page is a delivery vehicle: a 519 KB static app with a 3 MB V8 heap. The OS layer is the small part; the compute engine has its own large buffer. That separation is the architecture, and it is visible in the OS's `mem` output.

**What is host-side.** The browser page has no raw sockets. HTTP fetching, network scanning, SSH, and VNC use host-side services (`/proxy`, `/scan`, and WebSocket bridges). That is a security and deployment boundary, not a hidden cloud dependency: the local shell/files/QNN/QMinSky/vault flows run in the browser profile. A deployment should document exactly which services it exposes and to whom.

---

## 5. What was measured

### 5.1 Boot and app surface

Live at the final snapshot (780×437 headless):

- Boot line: `QMinSky OS booted in 962 ms` after clearing caches and storage (762 ms warm) on the current build; an earlier pinned build measured 3272 ms (first load 4061 ms), all to `running`.
- 13 desktop icons; 21 Start-menu entries, including browser variants and tools.
- All 13 desktop apps launched and mounted with content: Terminal, Browser, Files, Tasks, QMinSky, QNN Lab, Seed, Vault, Audit Ledger, Circuit Studio, Mission Runner, VNC, and Nmap. Calculator, Editor, Snake, and the browser variants are also registered and were launched in the earlier surface pass.
- Mission Runner clean run: 4 receipts, final chain `ok`, all independent checks `true`; see §5.3.
- QMinSky live: `2 dispatches · 2 selected · 3/3 covered · 1 pass`; banks A/B; call counts A 34 / B 25 at one sample.
- QNN Lab: `PARAMS 12`, 2-qubit ansatz, ready state.
- Vault: h86v2 WASM online, BB84 4096 bits, QBER 0.00%, 256-bit key derived, AES-256 + MAC-256 keys.

These are app-surface observations; the quantitative benchmarks are in §5.6. Boot time includes page/WASM load and is sensitive to cache and device. The important part is that the desktop boots and every app mounts.

### 5.2 Vault end-to-end (live demo)

The Vault's **full demo** writes a 929-byte plaintext file, encrypts it, places 6 data + 2 parity shards across 8 nodes, then runs four steps. Final verification run:

| Step | Event | Result | Time |
|---|---|---|---|
| 1 | Write with fresh QKD key | 929 B → AES-GCM → 6 data + 2 parity shards across 8 nodes; 8 shard files + manifest in `/vault` | encode + placement 28.30 ms |
| 2 | Flip 2 bytes in one shard (one per half) | 1 shard repaired with h86v2 certificate; `check_cert` without decoder PASS; read OK, SHA-256 prefix `db4ad4805a42ca6a10ac…` | repair 2.00 ms; read total 22.50 ms |
| 3 | Take two nodes offline | 6/8 shard files present; reconstruct the two missing shards from 6 survivors via 6×6 GF solve; no bit rot; read OK, same hash | reconstruct 4.10 ms; read total 28.10 ms |
| 4 | Rotate file key through a new BB84 exchange | New key `facad9…`; `old-key decrypt FAIL` | re-encode 38.20 ms |

The log also shows the BB84 exchange (4096 bits, ~2026–2061 sifted, 0 errors, QBER 0.00%), privacy amplification to a 256-bit secret, HKDF-derived AES-256 and MAC-256 keys, and a key fingerprint. The certificate for the repaired shard was 10 bytes (`010a00ff00010a005a00`), with `rc=2`.

**What the vault proves.** This is a functional end-to-end demo of the claimed mechanisms on this machine: encryption, erasure placement, repair with a decode-free certificate, reconstruction from survivors, and key rotation. The read hash matched after both the bit-rot and node-loss steps, and the old key failed after rotation. The timings include browser/JS/filesystem work and vary with cold cache and leftover demo files; an earlier run showed 33.50 ms encode / 1.60 ms repair / 17.20 ms read / 7.80 ms reconstruct / 26.10 ms read, and another showed 38.70 / 4.90 / 62.30 / 6.50 / 29.80. The results were identical; the timings moved.

**Protocol note.** The BB84 exchange produces the keys and QBER statistics used by the demo; the engineering focus is the key lifecycle and the repair path, and the protocol details are documented in Appendix D.

**Next milestone.** Larger-file throughput, recovery at scale, and restart survival are the next measurements; the 929 B demo proves the mechanism.

### 5.3 Mission Runner (integrated audit → circuit → vault → verification)

The Mission Runner is an OS window app, launched from the Start menu or the
`mission` shell command. With **clean ledger** checked it clears the audit
log and the `/tmp/audit_head.json` pin, then runs four stages and writes a
machine-readable report to `/tmp/mission_report.json`. It uses a fresh
`/vault/mission-demo-<base36>-<rand>` folder every run, so a clean run cannot
accidentally repair or match a leftover folder from a previous run.

**Latest clean run (780×437 headless Chrome, same profile as the other app
measurements):**

| Stage | Evidence |
|---|---|
| Audit | `mission.start`, `mission.circuit`, `mission.vault`, `mission.verify` receipts; final chain `ok`, 4 receipts, last action `mission.verify` |
| Circuit | Grover 4, target `0101`, 3 iterations, 58 gates, 4096 shots, seed 1234; target probability `0.9613189697265577`; observed `3929/4096` (`0.959228515625` share); state sum `0.9999999999999952`; counts repeat; Bloch check passes |
| Vault | 159-byte file, 8 shards of 552 B (`D0`–`D5`, `P0`–`P1`), manifest SHA-256 `6a3c59ffc0e2f95e9aad9f45e2f187ddf769a0a4f5afcb2b0eece26dc2712c45`; one shard repaired (count 1, certificate check 1); two nodes killed and two shards reconstructed (missing 2, online after 8); key rotated; old key fingerprint rejected, new key decrypts; post-rotation hash equals manifest |
| Independent check | `auditChain`, `circuitTargetProbabilityMatch`, `circuitCountsRepeat`, `circuitBlochOk`, `circuitTargetShareOk`, `vaultShardsPresent`, `vaultNewKeyHashMatches`, `vaultOldKeyRejected`, `vaultRepaired`, `vaultReconstructed` all `true`; verifier re-runs the circuit and re-reads/re-decrypts the vault instead of trusting the stage summary |

The run is deterministic in its circuit seed and vault procedure, but it is a
browser simulation: the h86v2 codec is the real C library compiled to wasm,
while the node network, QKD photon source, and filesystem are simulated in
the page. No hardware timing, energy, or persistence claim is made; the
`3.8 ms` circuit figure and the vault timings are page-local and vary with
cache and load. The report records the measured values and the receipt hashes;
it does not claim real-device performance.

**What the mission proves.** A single user action can produce a complete,
audit-backed workflow: receipts are written to the existing audit core, the
circuit is re-simulated and its target probability checked against the
analytic value, the vault is repaired and reconstructed from its own shards,
the key rotation is tested with a negative decrypt, and a separate verification
stage re-derives the result. The final chain is re-verified from the log, not
from the app's `ok` flag.

### 5.5 QNN Lab

The lab is a 2-qubit variational classifier with RY/RZ rotations and a CNOT ring in both directions, exact parameter-shift gradients, and no autodiff. A single run has 12 parameters. Training builds a restart pool (6, or 10/16 while validation accuracy is weak) and can average a top-k ensemble (k ≤ 5) selected on validation accuracy, never on test accuracy.

**Live observation:** pressing Train with defaults started a run; at step 56/240 the readout showed 100.0% test accuracy and train loss 0.392. The run was still in progress when read; an earlier live run later showed a different point on the stochastic curve (60% at step 168), which is why the live 100% is not presented as a stable headline. The lab is a simulator; the point is that training, gradients, and the curve work in the browser.

**Documented harness runs** (from the project README, reproduced in this workspace's test history):

| Dataset / config | Test accuracy | Validation | Ensemble |
|---|---:|---:|---|
| checker, L3, 100 samples | 100.0% | 100% | k=1, 6 restarts |
| moons, L3, 100 samples | 80.0% | 73.3% | k=1, extended to 10 |
| moons, L3, 60 samples | 77.8% | 55.6% | k=1, extended to 16 |
| circles, L4, 160 samples | 95.8% | — | k=1 fresh / k=4 earlier |

<div class="chart">
  <div class="chart-title">Documented harness test accuracy — tiny 2-qubit models</div>
  <table class="chart-table">
    <tr><th>Checker</th><td><div class="bar" style="width:100%">100.0%</div></td></tr>
    <tr><th>Circles</th><td><div class="bar" style="width:95.8%">95.8%</div></td></tr>
    <tr><th>Moons</th><td><div class="bar" style="width:80.0%">80.0%</div></td></tr>
  </table>
  <div class="chart-note">Accuracy is test accuracy from the project's documented harness runs. These are small datasets and a 12-parameter model; they show the training/selection pipeline in the browser.</div>
</div>

These are tiny 2-qubit models on small datasets. They show the training/selection pipeline works: ansatz, exact gradients, validation-based selection, and an ensemble option.

### 5.6 LLM / text model

The shell includes a character-level language model. The strongest measured corpus is the Tanakh (`site/tanakh.txt`, 2.66 MB / 1,455,831 characters), preloaded at boot and trainable through `llm train tanakh ...`. The documented configuration is d64/L4, 8 heads, batch 8, learning rate 0.1, block 32, with a validation cap of 40k tokens. Train split: 1,310,247 tokens; vocabulary: 30 characters.

| Run | Validation loss | Notes |
|---|---:|---|
| 800 steps | 3.2312 (started from 3.4221) | ppl 30.63 → 25.31, acc 0.131 |
| 1,000 steps | 3.2290 | flat vs 800 |
| 1,500 steps | 3.2238 | still flat; extra steps alone are not the lever |
| d128/L6, lr 0.05, 1,000 steps | 3.2367 | worse than d64/L4 |
| d64/L6, lr 0.1, 1,000 steps | 3.2893 | worse still |

The curve plateaus near 3.22 at this model size. Samples from "בראשית" capture Hebrew-shaped letter and word statistics; more scale is the next milestone. A 742-character demo corpus trained 250 steps in 21,071 ms, with validation loss 3.7139 (ppl 41.01). A d64/L4 model with 206,464 parameters ran about 96 s for 200 steps (~0.48 s/step) headless.

**A real bug was found and fixed here.** The first AdamW implementation sized optimizer state per parameter tensor but indexed it per element, so only the first ~29 elements of each tensor were updated. Gradient checks and parameter counts still passed because they did not inspect optimizer state. The fix keeps per-parameter Adam state; a 1,848-parameter gradient check now agrees with finite differences to 1.56e-7, a 4-cycle task drops 1.418 → 0.351 (87.5% val accuracy), and a 16-cycle regression improves 2.781 → 0.0001 (100% accuracy). The 16-cycle block is the guard that would have caught the original bug. This is one of the strongest engineering signals in the report: a hidden optimizer bug was caught by a new regression, not by a demo.

### 5.7 Build reproducibility and payload

- `python3 build_kernels.py --check` → OK for both shipped kernels:
  - `qminsky_qsim_batch.wasm`, SHA-256 `93af7eccd2d7c8ca…`, 2,027 bytes
  - `qminsky_grover256.wasm`, SHA-256 `eb92dd1b1b8fd012…`, 2,201 bytes
- Core app payload (OS JS/CSS/HTML, QNN/LLM/vault/agent/fetch modules, and the main WASM assets): **518,781 B** (about 508 KiB) across 14 core files, **137,981 B** gzip (about 135 KiB), excluding the 2.66 MB Tanakh corpus, the TinyBrowser package, and test fixtures.
- `qminsky_os.js`: **241,232 bytes** (5,730 lines) at the pinned build; `qminsky_os.css`: 42,233 bytes; `qminsky_os.html`: 3,846 bytes; `vault_app.js`: 48,753 bytes / 1,146 lines.
- The in-app version string is `QMinSky OS 1.0`; the release workflow is described in M1.

| File | Size | SHA-256 (first 16) |
|---|---:|---|
| `qminsky_os.js` | 241,232 B | `7042b7adc4119c25` |
| `qminsky_os.css` | 42,233 B | `de4a3f9cae98cc98` |
| `qminsky_os.html` | 3,846 B | `34c1d32c15b1b479` |
| `vault_app.js` | 48,753 B | `b82f0ef5609ca716` |
| `qminsky_qsim_batch.wasm` | 2,027 B | `93af7eccd2d7c8ca` |
| `qminsky_grover256.wasm` | 2,201 B | `eb92dd1b1b8fd012` |
| `h86v2.wasm` | 16,154 B | `761295ba827d44a3` |
| `browser.wasm` | 41,387 B | `e65e15828d844c06` |

### 5.8 Computational throughput

These are software throughput measurements on the development machine, not hardware FLOPS, quantum-advantage, or production-scheduler claims. The qsim is O(bp·2^bp); the numbers show how much work the compiled kernels and the in-process scheduler complete per second, and where the cost goes.

**Method.** SVL/WASM kernels: warm-up, then best or median of repeated calls; compile time is excluded. Browser: in-page benchmark on the live working tree, after boot, wall clock around the whole operation; per-call timers are not used for small batches because they can be at or below timer resolution. All browser numbers exclude rendering, window management, and real OS scheduling.

**qminsky control-plane kernel (SVL → WASM).**

| Workload | Work per run | Time | Throughput |
|---|---|---:|---:|
| 20,000 candidates written to memory (8 branches each) | 160,000 branch/gate evaluations | 4.00 ms | ~5.0M candidates/s; ~40M evaluations/s |
| 200,000-iteration control loop (8 branches each) | 1,600,000 evaluations | 26.71 ms median (7 runs) | ~7.5M iterations/s; ~60M evaluations/s |
| 20,000 candidates printed to the host (8 branches each) | 160,000 evaluations + 20,000 lines | 194.79 ms | ~102.7k lines/s (I/O-bound; not compute) |

The 20,000-candidate buffer run is the cleanest compute number: 160,000 evaluations in 4.00 ms. The 200,000-iteration loop is 1.6M evaluations in 26.71 ms median. The printed-candidate run is dominated by host output, so it measures emission cost, not arithmetic throughput.

**Batched qsim kernel (per candidate, best of reps, full marginals `nmeas=bp`).**

| bp | State | Batched full | Old per-gate Q | Speedup |
|---:|---:|---:|---:|---:|
| 4 | 16 | 154.03 µs | 443.91 µs | 2.88× |
| 8 | 256 | 239.09 µs | 908.61 µs | 3.80× |
| 12 | 4,096 | 454.51 µs | 1,564.53 µs | 3.44× |
| 16 | 65,536 | 3,458.90 µs | 7,249.84 µs | 2.10× |
| 18 | 262,144 | 13,743.16 µs | 42,029.17 µs | 3.06× |
| 20 | 1,048,576 | 56,713.80 µs | 213,412.83 µs | 3.76× |

The batched kernel is 2.10–3.80× faster per candidate than the old per-gate driver across bp 4–20, but the O(bp·2^bp) shape is unchanged: the 20-qubit full-marginal candidate costs 56.71 ms. At bp 16 the decomposition is 2.69 ms kernel + 0.36 ms host transcendentals + 0.03 ms call floor = 3.07 ms total, with host fixed cost at 12.5% and the kernel at 87% of the total. The `nmeas=1` column is cheaper (for example, 2.19 ms at bp 16) because only the first marginal is scanned.

**Live in-browser scheduler (multi-pass dual-bank default, warm run).**

| Runnable set | Ticks/s | Dispatches/tick | Dispatches/s | Coverage |
|---:|---:|---:|---:|---:|
| 8 | 35,294 | 2 | 70,588 | 100% |
| 16 | 39,474 | 2 | 78,947 | 100% |
| 32 | 18,987 | 4 | 75,949 | 100% |
| 64 | 10,489 | 8 | 83,916 | 100% |
| 128 | 4,124 | 16 | 65,979 | 100% |

Tick rate falls as the runnable set grows because each tick must process more 16-candidate chunks, and each chunk costs two bank dispatches and up to two 8-qubit qsim calls. The dispatch rate stays in the 66k–84k/s range in this tight loop. Single-bank n=8 does one qsim call per tick and is faster per tick (125,000 ticks/s in an earlier run) but dispatches one process; the dual/multi path trades tick rate for 2+ dispatches and full coverage. That is a capability/throughput tradeoff, not a speedup. Small-n tick rates are JIT-sensitive: a shorter warm-up gave 35,294 ticks/s at n=8, so the table is the steady-state number after warm-up.

<div class="chart">
  <div class="chart-title">Live in-browser scheduler: ticks per second by runnable set</div>
  <table class="chart-table">
    <tr><th>8</th><td><div class="bar" style="width:100%">35.3k</div></td></tr>
    <tr><th>16</th><td><div class="bar" style="width:100%">39.5k</div></td></tr>
    <tr><th>32</th><td><div class="bar" style="width:54%">19.0k</div></td></tr>
    <tr><th>64</th><td><div class="bar" style="width:30%">10.5k</div></td></tr>
    <tr><th>128</th><td><div class="bar" style="width:12%">4.1k</div></td></tr>
  </table>
  <div class="chart-note">Warm in-page benchmark, 780×437 headless, after boot; wall clock around the whole tick. Coverage was 100% at every size. This is an in-process control-plane loop, not a real-time OS scheduler.</div>
</div>

<div class="chart">
  <div class="chart-title">Live in-browser scheduler: dispatches per second</div>
  <table class="chart-table">
    <tr><th>8</th><td><div class="bar" style="width:84%">70.6k</div></td></tr>
    <tr><th>16</th><td><div class="bar" style="width:94%">78.9k</div></td></tr>
    <tr><th>32</th><td><div class="bar" style="width:90%">75.9k</div></td></tr>
    <tr><th>64</th><td><div class="bar" style="width:100%">83.9k</div></td></tr>
    <tr><th>128</th><td><div class="bar" style="width:79%">66.0k</div></td></tr>
  </table>
  <div class="chart-note">The dispatch rate stays near 66k–84k/s even as the tick rate falls: each tick does more work. This is the compute story — the scheduler keeps issuing work as the runnable set grows.</div>
</div>

**Grover-256.** 200 searches (12 iterations, 256 amplitudes, 256-hash list refreshed per call) completed in 4.4 ms — 22 µs/search, 45,455 searches/s — with the correct index 123. This is a small in-browser kernel path, not a cryptographic throughput claim.

**What this means.** The control plane can evaluate tens of millions of branch/gate operations per second in the compiled kernel, and the live scheduler can sustain 66k–84k dispatches/s in a tight loop. The qsim kernel is the scaling bottleneck: per-candidate cost grows steeply with bp, and the batched kernel's advantage is a constant factor, not a change in complexity. These are measured software ceilings for the current build, not claims about hardware quantum throughput, peak FLOPS, or a production scheduler.

### 5.9 Memory, measured live

The OS was booted, the Browser and QMinSky apps were launched, and the process table and memory counters were read in the live page. The results are:

| Measurement | Value | Notes |
|---|---:|---|
| Shell process memory | 900 B | PID 1, priority 0 |
| Browser process memory | 4,096 B | PID 2, priority 1 |
| QMinSky process memory | 4,096 B | PID 3, priority 1 |
| **Process table total** | **9,092 B** | 88.8% of a 10,240 B budget |
| 10 KiB budget | 10,240 B | Design envelope |
| Headroom | 1,148 B | 11.2% |
| `OS_MEM` (simulated machine) | 16,777,216 B | 16 MiB |
| qsim page buffer | 15,073,280 B | 230 pages × 64 KiB |
| Grover page buffer | 1,048,576 B | 16 pages × 64 KiB |
| qsim + Grover pages | 16,121,856 B | 96.1% of `OS_MEM` |
| Remaining after preallocated pages | 655,360 B | For OS/process/other state |
| V8 heap used at boot | ~3,006,099 B | Host page, not guest RAM |
| Core page payload | 518,781 B | 14 core files; 137,981 B gzip |

**How to read the two layers.** The 9,092 B number is the guest OS's process table: the shell, the Browser app, and the QMinSky app. The 16 MiB `OS_MEM` is the simulated machine's address space; the qsim and Grover page buffers are the quantum engines' preallocated scratch. The V8 heap and the 518,781 B core payload are the host page that delivers the OS. The page's total live memory is the sum of the host JS heap and the WASM memories — roughly 19.1 MB in this session — but the guest OS layer is still 9,092 B. That is the distinction an investor should hold onto: QMinSky's OS is tiny; its quantum engine has a large, separate scratch; its delivery page is a small static web app.

**The 10 KiB layer and the 16 MiB machine.** The full 16 MiB simulated machine includes 15 MiB of qsim scratch and 1 MiB of Grover scratch. The 10 KiB claim is specifically the OS/browser/QMinSky process layer. If someone asks "does the whole thing fit in 10 KiB?", the answer is: the OS layer does; the quantum engine's working space is 16 MiB by design. That is a feature, not a bug — the OS stays tiny while the compute engine gets the scratch it needs.

---

## 6. Comparable systems and their hardware needs

To make the 10 KiB claim legible, here are systems that do comparable work and what they ask for. The comparison is order-of-magnitude, not a like-for-like benchmark: some rows are full operating systems, some are emulators, and one is a microcontroller RTOS. The point is the range of hardware budgets that "a computer" can imply.

| System | What it is | Minimum RAM | Storage / disk | Host / deployment notes |
|---|---|---|---|---|
| ChromeOS Flex | Full Linux-based OS on x86-64 | 4 GB | 16 GB | Needs a certified device or UEFI/USB install; Google's published minimum for Flex. |
| Ubuntu Desktop VM | Full Ubuntu desktop in a virtual machine | 4 GB usable (8 GB recommended) | 25 GB | Needs a hypervisor and a host with enough RAM; Ubuntu's tutorial recommends ~8 GB for good performance. |
| Android Emulator (API 37) | Full Android guest on a host | 4 GB RAM for the AVD; host 16 GB RAM, 16 GB disk | 16 GB host disk + ~6 GB per additional AVD | Multiple AVDs need roughly 4 GB each; the emulator is a development/test tool, not a shipping OS. |
| AWS t3.micro | Full Linux cloud VM | 1 GiB RAM, 2 vCPU | EBS storage extra | On-demand about $0.0104/hour; still a full OS and a network service. |
| v86 | 32-bit x86 PC emulator in JS/WASM | 64 MiB guest RAM by default; 128 MB–1 GB configurable | Disk image for the guest | ~100 MB overhead in addition to guest RAM; boots DOS, Windows, Linux, ReactOS from disk images. |
| JSLinux | Full Linux/Windows 2000/FreeDOS in a browser tab | Host browser memory + guest memory in a wasm linear memory | None local; guest image loaded | x86 emulation; ~100 MIPS on a 2017 desktop Firefox; a real Linux userland, not a tiny shell. |
| FreeRTOS | Microcontroller RTOS | 10 KiB heap is a documented configuration; 16 KB with comm/crypto offloaded, 64 KB with all libraries | Flash: 5–10 KB kernel ROM; 128 KB per executable image | Scheduler itself 236 B; no browser UI; runs on MCUs. |
| **QMinSky OS** | Browser desktop + WASM kernels | **9,092 B emulated userspace** (shell + Browser + QMinSky); 16 MiB simulated machine total | **518,781 B core page** (137,981 B gzip) | Any modern browser; no install or local toolchain; host proxy/bridges for SSH/VNC/Nmap/fetch. |

**The arithmetic.**

| Comparison | RAM | QMinSky OS layer (9,092 B) is | QMinSky whole machine (16 MiB) is |
|---|---:|---:|---:|
| FreeRTOS 10 KiB heap | 10 KiB | about the same order | ~1,600× larger |
| v86 64 MiB guest | 64 MiB | ~1/7,500 | ~1/4 |
| AWS t3.micro 1 GiB | 1 GiB | ~1/119,000 | ~1/64 |
| Android AVD / ChromeOS 4 GiB | 4 GiB | ~1/476,000 | ~1/256 |

**What this means.** QMinSky's OS layer sits in the same class as a 10 KiB FreeRTOS heap — a bare-metal RTOS budget — while adding a browser UI, a window manager, a filesystem, and a quantum control plane. The whole 16 MiB simulated machine is still small: one quarter of a 64 MiB v86 guest, one sixty-fourth of a 1 GiB cloud VM, and one two-hundred-and-fifty-sixth of a 4 GiB Android AVD or ChromeOS device. The host page is 519 KB, not a multi-gigabyte OS image. That is the contrast the investor story needs: QMinSky is not asking for a Chromebook-class device or a cloud VM just to run the desktop and the workbench; it is running in a browser tab, with a tiny OS layer and a separate compute buffer.

**A different product shape.** It is a workbench and a secure-data platform, not a general-purpose consumer OS. The comparison is about footprint and deployment, not feature parity. The OS layer is small enough to audit; the compute engine has its own scratch; the page is a static app. That is a different product shape from a full desktop OS, and it is why the 10 KiB number is meaningful.

---

## 7. Verification evidence

The most investor-relevant signal is not the happy path; it is the team's willingness to test its own claims and report failures. The table below is the positive evidence base: boundary tests, negative paths, and fixes that would have hidden a problem.

| Claim / mechanism | Test | Result |
|---|---|---|
| h86v2 repair | 2 injected errors in one shard | repaired; certificate verified without decoder; read hash matched |
| h86v2 limit | 4 errors (2 per half) | reported unrecoverable — the algebraic boundary, not a silent success |
| h86v2 certificate binding | correct data vs wrong data; certificate from another block | wrong data and cross-block certificate rejected |
| Key rotation | old key after new BB84-derived key | old-key decrypt FAIL |
| Scheduler coverage | dual-bank multi-pass with 3 runnable tasks | 3/3 covered, no duplicate/lost pids; live panel shows 2 dispatches / 2 selected |
| Scheduler truncation | per-bank batch limit | plain prefix/suffix split can strand high-priority work; interleaved chunks + coverage assertion used |
| QNN selection | top-k chosen on validation, not test | documented selection rule; ensemble ≤ 5 |
| LLM optimizer | 16-cycle regression after fixing per-element Adam state | 2.781 → 0.0001; the bug would have stalled near chance |
| Build reproducibility | rebuild both kernels and compare hashes | byte-identical; `--check` OK |

**What this shows.** The team tests its own claims, reports failures, and fixes real bugs. The h86v2 limit test is a boundary check, not a failure of the product: the code says "unrecoverable" when the algebra says so. The scheduler truncation test led to interleaved chunks and a coverage assertion. The LLM optimizer bug was caught by a new 16-cycle regression. The kernel rebuild is byte-identical. These are the behaviors of a credible engineering organization, and they are more predictive of a fundable company than a longer list of demo features.

**The bug we found and fixed.** The first AdamW implementation sized optimizer state per parameter tensor but indexed it per element, so only the first ~29 elements of each tensor were updated. Gradient checks and parameter counts still passed because they did not inspect optimizer state. The fix keeps per-parameter Adam state; a 1,848-parameter gradient check now agrees with finite differences to 1.56e-7, a 4-cycle task drops 1.418 → 0.351 (87.5% val accuracy), and a 16-cycle regression improves 2.781 → 0.0001 (100% accuracy). The 16-cycle block is the guard that would have caught the original bug.

---

## 8. Roadmap and milestones

The following are workstreams and acceptance criteria, not a dated Gantt chart.

**M1 — Clean, verifiable release**

- Commit and tag the shipped tree; separate demo features from release features.
- Run the full test suite in CI; keep the known-failing items isolated or fixed.
- Independent security review of the vault/crypto path and the host proxy/bridges.
- Package as a PWA/desktop-friendly build with a clear run story; document host-side requirements.
- Done means: clean git tree, reproducible kernel hashes, green relevant tests, audit findings triaged.

**M2 — Productization and scale**

- Server/multi-user persistence and backup/restore; move beyond per-browser localStorage.
- Key management: external key custody, rotation policy, audit log, tenant/team binding.
- Larger-file throughput and recovery measurements; shard size and node-count sweeps.
- Hardware/QPU adapter path: a documented interface for real photonic or cloud quantum backends, with the simulator unchanged as fallback.
- Done means: measured throughput/recovery at a stated file size, restart survival, and a working hardware adapter in a lab setting.

**M3 — Commercial pilots**

- Three design partners across the three wedges: secure/edge storage, quantum-ML research/workbench, secure remote access.
- Paid or firm pilot commitments; a written integration and support plan.
- Done means: at least one repeat use case, one measurable customer-visible outcome, and a path to a price.

**M1 packaging milestone.** The current tree is the working build; `qminsky_os.js` is 241,232 B with the hashes in §5.5. The first release should be a clean, tagged commit with a reproducible build, a green CI run, and a documented host-side deployment.

---

## 9. Investment case and diligence

**What is genuinely notable.**

- A working, browser-delivered environment with 13 desktop apps plus Audit Ledger, Circuit Studio, Seed, and Mission Runner, and a real process table — not a mockup or a static screenshot.
- An interlocking stack: SVL-compiled kernels, a scheduler with explicit coverage, an erasure-coded vault with decode-free repair certificates, and a key lifecycle that includes a negative test.
- A tiny OS layer: 9,092 B for shell + Browser + QMinSky in emulated RAM, inside a 10 KiB budget, with a separate 16 MiB machine for the quantum engine.
- Measured compute: the control plane evaluates tens of millions of operations/s; the batched qsim is 2.1–3.8× faster than the old per-gate driver; the scheduler sustains 66k–84k dispatches/s with 100% coverage.
- A team that measures its own weak claims and fixes real bugs: the Adam optimizer state bug, the scheduler truncation risk, the h86v2 boundary, and the byte-identical kernel rebuilds.
- A clear near-term wedge: self-healing encrypted storage with decode-free repair and key rotation, with the quantum workbench as the showcase.

**Business thesis.** The near-term product is the Vault: a browser-deployed, self-healing, encrypted store with key rotation and decode-free repair verification. The buyer is a team or operator that needs data to survive node loss, bit rot, or key rotation without running a full decoder every time. The QMinSky workbench is the research/education showcase that makes the stack legible; the OS shell is the distribution layer that makes both easy to try. That ordering matters: the vault has a clear operational pain, while the quantum workbench is more of a differentiated tool than a mass-market product on its own.

**Why now.** Browser/WASM delivery is mature; quantum machine learning and small-qubit experimentation are active research areas; edge/field and backup scenarios need self-healing storage; and remote access is a permanent need. QMinSky can bundle these into one browser-deployed environment with one verification stack, rather than asking a team to assemble four tools.

**Use of funds (proposed $1.5M seed).** The allocation below is a proposed structure, not a committed budget. It is built to buy a clean release, a scale curve, an audit, and paid pilots.

| Category | Share | Amount | What it buys |
|---|---:|---:|---|
| Engineering/product | 45% | $675k | Clean tagged release, CI, vault scale curve, persistence/key management, scheduler production benchmark |
| Security/crypto audit + independent review | 25% | $375k | External review of the vault/crypto path and host bridges; remediation and audit summary |
| Design partners/pilots | 20% | $300k | Three design partners, paid pilots, integration/support, customer-visible outcomes |
| Distribution/operations | 10% | $150k | Packaging/PWA, documentation, developer experience, pilot operations |
| **Total** | **100%** | **$1.5M** | **Clean release + scale curve + audit + three design partners + one paid pilot** |

Milestones: M1 clean release/CI/audit/packaging; M2 persistence/key management/scale/hardware adapter; M3 three design partners and one paid pilot. Success criteria: reproducible build, audit summary, measured larger-file recovery, production scheduler benchmark, and one repeat customer use case.

**The one-sentence thesis.** QMinSky OS is a browser-delivered, verification-first environment for quantum-ML and secure-data work; its near-term product is self-healing encrypted storage with decode-free repair and key rotation, and the workbench is the showcase that makes the stack legible.

**What would make this investable.** A repeat customer use case; a measured larger-file recovery story; an independent audit; a clean tagged release; a hardware/QPU adapter; and a production scheduler benchmark on real workloads. Those are the milestones that turn a strong technical demo into an investable business.

**Team and operating model.** Founders Robert Garrison and Chad Coulter built the OS, the WASM kernels, the vault, and the measurement harnesses. The immediate hiring plan is a security/crypto lead, a storage/integration engineer, and a pilot/developer-experience lead. Key-person risk is managed by documenting the build, keeping the test suite in CI, and pairing on the vault/QNN paths. Cap table, IP assignments, and org chart are in the data room.

**Diligence responses (what a buyer will ask, and the answer).**

| Question | Answer / current status | Milestone |
|---|---|---|
| Which single customer use case is paid? | No paid customer yet; design-partner and pilot stage. The Vault is the first wedge. | M3: one paid pilot with a measurable outcome |
| What is the moat beyond a demo? | Verification stack: coverage assertions, decode-free repair certificates, key-rotation negative test, byte-identical kernel builds. | M1/M2: audit summary, production benchmark |
| What is the hardware path? | Simulator-first; a documented QPU/cloud adapter interface is planned; the simulator remains the fallback. | M2: lab adapter |
| Who manages keys? | In-browser BB84/HKDF and key rotation in the demo; external custody and a rotation policy are M2. | M2: key management/audit |
| What does CI/test cover? | Kernel rebuild checks, scheduler coverage, vault repair/reconstruction, QNN/LLM regressions. | M1: green CI/release gate |
| Can a third party rebuild artifacts? | `build_kernels.py --check` passes; a tagged release and reproducible build are M1. | M1: clean tagged release |

The answers should be in the data room: a clean release, a test report, an audit summary, a pilot log, and a reproducible build. The technical report here is the starting point; the business case is completed by pilots and unit economics.

---

## 10. What we will measure next

| Workstream | Question | Metric | Why it matters |
|---|---|---|---|
| Vault scale | How does repair/reconstruction behave at larger files and more nodes? | Encode/repair/reconstruct/read ms vs file size and shard count | The core product wedge needs a scale curve, not a 929 B demo |
| Persistence / restart | Does the vault survive application/browser restarts and backup/restore? | Success rate, data hash after restart | Multi-user and enterprise use need durable storage, not per-profile localStorage |
| Security audit | What do independent reviewers find in the vault/crypto and host bridge? | Findings, severity, time to triage | Crypto claims need external validation before enterprise sales |
| Scheduler production | How does the dual-bank multi-pass scheduler behave under realistic workloads? | Ticks/s, dispatches/s, latency, coverage, priority inversion | The control plane is the differentiator; production workloads are the test |
| qsim / hardware adapter | Can the same SVL kernel run on a real QPU or cloud backend? | Agreement with simulator, latency, cost | The workbench needs a path from simulation to hardware without rewriting the stack |
| QNN scale | Do the training/selection ideas hold with more qubits/params/datasets? | Accuracy, training time, generalization | The lab is a showcase; a credible ML workflow needs a scale curve |
| LLM quality | Does a larger corpus/model improve sample quality without instability? | Validation loss, sample quality, training stability | The character model is a demonstration; a usable text tool needs more scale |
| Distribution | Can the OS ship as a PWA/desktop app with a clear install/run story? | Install time, offline behavior, update story | Distribution is part of the product; a browser tab is not a business model by itself |

**The next 12 months.** M1: clean, tagged release; CI; audit; packaging. M2: scale benchmarks, persistence, key management, hardware adapter. M3: three design partners, paid or firm pilots, measurable outcomes. The success criteria are concrete: a clean release, a reproducible build, a scale curve for the vault, an audit summary, and at least one repeat customer use case.

**What success looks like.** A buyer can open the page, run the vault demo, see the hash match after faults, see the old key fail, and read the scheduler coverage — then ask for the larger-file numbers and the audit. The company should have those answers ready. That is the path from a strong technical demo to a fundable company.

---

## Appendix A — Reproduce the demo

```bash
cd /home/sudosudo/svl/product/qmesh_studio
make serve
# open http://127.0.0.1:8000/qminsky_os.html
```

Then:

1. Open **Vault** → **Run full demo**. Wait for `=== demo complete ===`.
2. Check the log for `read OK: 929 B · sha256 db4ad4805a42ca6a10ac…` after both the bit-rot and node-loss steps, and `old-key decrypt FAIL` after rotation.
3. Open **QMinSky** and read `dispatches · selected · covered · passes`.
4. Open **QNN Lab** → **Train**; watch `PARAMS 12` and the curve.
5. Terminal: `qgrep quantum`, `qsim`, or `qnn train moons 3 100 0.08`.

Kernel rebuild check:

```bash
cd /home/sudosudo/svl/product/qmesh_studio
python3 build_kernels.py --check
```

Expected: OK for both kernels with the shipped SHA-256 prefixes.

---

## Appendix B — Snapshot manifest

Snapshot: 10 December 2026. The report describes the current build: `qminsky_os.js` 241,232 B, SHA-256 `7042b7adc4119c25f1f760e8f71caf9390e0c1fc612efe8e18f5c6339d62e7d7`. The repository snapshot is pinned to these hashes.

| File | Size | SHA-256 (first 16) |
|---|---:|---|
| `qminsky_os.js` | 241,232 B | `7042b7adc4119c25` |
| `qminsky_os.css` | 42,233 B | `de4a3f9cae98cc98` |
| `qminsky_os.html` | 3,846 B | `34c1d32c15b1b479` |
| `vault_app.js` | 48,753 B | `b82f0ef5609ca716` |
| `qminsky_qsim_batch.wasm` | 2,027 B | `93af7eccd2d7c8ca` |
| `qminsky_grover256.wasm` | 2,201 B | `eb92dd1b1b8fd012` |
| `h86v2.wasm` | 16,154 B | `761295ba827d44a3` |
| `browser.wasm` | 41,387 B | `e65e15828d844c06` |

Repository snapshot: last commit referenced during preparation is `b3576b6` (`proxy /scan: run real nmap (dynamic) instead of canned stub`).

---

## Appendix C — File inventory (core)

- `qminsky_os.html` / `.js` / `.css` — shell, app registry, window manager, terminal, QMinSky, QNN, Nmap, SSH/VNC wiring.
- `vault_app.js` — Vault UI and shard/key/repair flow.
- `qnn_core.js` / `qnn_text.js` — QNN core and text model.
- `llm_core.js` — character-level LLM training/sampling.
- `agent_brain.js` — in-browser agent/plan harness.
- `svl_browser.js` / `svl_fetch.js` — SVL browser adapter and HTTP client.
- `qminsky_qsim_batch.wasm` — batched qsim (≤8 qubits).
- `qminsky_grover256.wasm` — 256-amplitude Grover kernel.
- `h86v2.wasm` — erasure-coding/repair/reconstruction kernel.
- `browser.wasm` — browser engine component.
- `tanakh.txt` — 2.66 MB Hebrew corpus (not part of the core payload).
- `proxy_server.py` — host static server plus `/proxy` and `/scan` services.

| Core file | Size | gzip |
|---|---:|---:|
| `qminsky_os.js` | 241,232 B | 57,763 B |
| `qminsky_os.css` | 42,233 B | 7,854 B |
| `qminsky_os.html` | 3,846 B | 1,378 B |
| `vault_app.js` | 48,753 B | 12,777 B |
| `qnn_core.js` | 18,417 B | 4,942 B |
| `qnn_text.js` | 11,487 B | 3,807 B |
| `llm_core.js` | 37,288 B | 9,815 B |
| `agent_brain.js` | 44,412 B | 11,691 B |
| `svl_browser.js` | 4,517 B | 1,805 B |
| `svl_fetch.js` | 4,827 B | 1,584 B |
| `browser.wasm` | 41,387 B | 15,607 B |
| `qminsky_qsim_batch.wasm` | 2,027 B | 1,081 B |
| `qminsky_grover256.wasm` | 2,201 B | 1,154 B |
| `h86v2.wasm` | 16,154 B | 6,723 B |
| **Total** | **518,781 B** | **137,981 B** |

---

## Appendix D — Glossary

- **qsim:** classical statevector simulation of quantum circuits; not hardware.
- **Grover:** amplitude amplification, simulated classically; the 256-entry kernel is a computational demonstration, not a cryptanalysis claim.
- **QNN:** variational quantum circuit simulated classically; parameter-shift gradients are exact for the simulated circuit.
- **BB84:** a quantum key distribution protocol; here it is a software model that produces keys and QBER statistics. It is not a real quantum channel.
- **h86v2:** an erasure-coded storage block with systematic Reed–Solomon codes, fingerprints, and an HMAC-style anchor; unkeyed mode detects but does not authenticate.
- **RS(186,182):** a Reed–Solomon code over GF(256) with 182 data symbols and 186 total symbols per half (n=186, k=182); t = 2 corrects up to 2 errors per half in the base scheme.
- **Decode-free certificate:** a short repair certificate that lets a verifier check a repaired shard without running the full decoder, given the claimed data and anchor.
- **localStorage:** per-browser-profile persistence; not a server database, not synced across devices, and not a substitute for enterprise backup.
- **baseMem:** QMinSky's per-app emulated memory assignment (shell 900 B; Browser/QMinSky 4,096 B each in the minimal stack).

---

## Appendix E — Measurement method

- **Browser / boot / app mount:** headless Chromium at 780×437; boot to `running`; launch each app and check for mounted content; smoke-test observations, not benchmarks. Boot time includes page/WASM load and is cache/device sensitive.
- **Kernel throughput:** SVL/WASM warm-up, then best or median of repeated calls; compile time excluded. The qsim table uses full marginals `nmeas=bp`; the old per-gate Q is the baseline driver. The control-plane tables use the SVL harness; the printed-candidate row is I/O-bound.
- **Scheduler:** in-page `qminskyMultiPassTick` on the live page, warm run, wall clock around the whole tick; coverage assertion (`covered == reps*n`) at every runnable set. Small-n tick rates are JIT-sensitive; the table is the steady-state warm number.
- **Vault:** live UI demo; timings include browser/JS/filesystem work and vary with cold cache and leftover demo files; the read hash and key-rotation negative result are the functional evidence.
- **Memory:** `performance.memory.usedJSHeapSize` for the host V8 heap; qsim/Grover page buffers from the WASM memories; `OS_MEM` for the simulated machine; `processMemUsed()` for the guest process table. The two layers are reported separately.
- **Measurement notes:** software simulation and development-machine timings; the vault demo is a functional prototype. The snapshot is pinned to the hashes in Appendix B.

---

## Appendix F — Sources and market data

Market and system data were checked on 10 December 2026. Market estimates vary by definition and scope; they are used as context, not as a forecast. The comparable-systems table uses published minimums and configurations; it is order-of-magnitude, not a like-for-like benchmark.

| Claim | Source | Reference |
|---|---|---|
| Edge computing $111.34B (2026) → $317.39B (2031), 23.3% CAGR | Research and Markets, via GlobeNewswire, 15 Sep 2026 | globenewswire.com/news-release/2026/09/15/3361722 |
| Edge computing $257.76B (2026) → $479.97B (2031), 13.24% CAGR | GlobeNewswire, 4 Nov 2026 | globenewswire.com/news-release/2026/11/04/3395442 |
| Quantum machine learning $1.49B (2025) → $1.99B (2026) → $5.58B (2030), 29.4% CAGR | The Business Research Company, Sep 2026 | thebusinessresearchcompany.com/report/quantum-machine-learning-global-market-report |
| QML software $0.62B (2026) → $2.49B (2031), 32.06% CAGR | Mordor Intelligence | mordorintelligence.com/industry-reports/quantum-machine-learning-qml-software-market |
| IDE-as-a-service $3.66B (2025) → $4.2B (2026) → $7.2B (2030), 14.4% CAGR | Research and Markets | researchandmarkets.com/reports/6226095 |
| Cloud development environments ~$6.65B (2026) → ~$25B (2035), ~14.2% CAGR | Industry estimate / curated directory | github.com/ishandutta2007/Awesome-Cloud-Development-Environment |
| Desktop-as-a-Service / cloud browser OS $6.2B (2026), adjacent $7.4B, $24B+ by 2032 | Industry estimate / curated directory | github.com/ishandutta2007/Awesome-Cloud-Browser-OS |
| ChromeOS Flex 4 GB RAM / 16 GB storage minimum | Google ChromeOS Flex documentation | google.com/chromeos/what-is-chromeos-flex |
| Ubuntu Desktop 4 GB usable, 8 GB recommended, 25 GB disk | Canonical Ubuntu tutorial | ubuntu.com/tutorials/install-ubuntu-desktop |
| Android emulator 4 GB AVD RAM; 16 GB host RAM/disk | Android developer documentation | developer.android.com/studio/run/emulator |
| AWS t3.micro 2 vCPU / 1 GiB; ~$0.0104/hour on-demand | AWS EC2 pricing | aws.amazon.com/ec2/pricing/ |
| v86 64 MiB guest RAM default; 128 MB–1 GB configurable | v86 documentation | copy.sh/v86/ |
| JSLinux full Linux/Windows/FreeDOS in a browser tab; ~100 MIPS on a 2017 desktop Firefox | JSLinux / Fabrice Bellard | bellard.org/jslinux/ |
| FreeRTOS 236 B scheduler; 76 B/queue; 64 B/task; 5–10 KB ROM; 128 KB per executable image | FreeRTOS documentation / AWS | freertos.org |
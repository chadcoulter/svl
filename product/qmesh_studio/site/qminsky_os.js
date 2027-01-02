window.__OS_FILE_MARK = 'qminsky_os.js';
/* =========================================================================
   QMinSky OS — a browser operating system whose scheduler is a batched SVL
   qsim and whose control plane is the qminsky register machine.

   Design:
     · qminsky_qsim_batch.wasm   — batched marginals for up to 8 qubits
     · qminsky_grover256.wasm    — Grover search, 256 amplitudes, 12 iterations
     · qminsky control plane     — 4x ctr/ctl register machine, 6 steps
     · cooperative scheduler     — qminsky selects a runnable process each tick
   ========================================================================= */
'use strict';

/* ------------------------------------------------------------------ utils */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowMs = () => performance.now();
const fmtInt = (n) => Number(n).toLocaleString('en-US');
const fmtMs = (ms) => (ms < 1 ? `${(ms * 1000).toFixed(0)}µs` : `${ms.toFixed(2)} ms`);
const fmtPct = (v) => `${(v * 100).toFixed(1)}%`;
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hash31 = (s) => {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h & 0x7fffffff;
};
const xs31 = (s) => {
  let x = s >>> 0;
  x ^= (x << 13) & 0x7fffffff;
  x ^= x >>> 17;
  x ^= (x << 5) & 0x7fffffff;
  return x >>> 0;
};
const wordsOf = (s) => String(s).toLowerCase().match(/[a-z0-9]+/g) || [];
const shortHex = (n) => '0x' + (n >>> 0).toString(16).padStart(8, '0');

/* ------------------------------------------------------------------ OS state */
const OS_MEM = 16 * 1024 * 1024;          // simulated OS RAM
const QSIM_AMPS = 0x100000;
const QSIM_OUT = 0x900000;
const QSIM_PAGES = 230;
const G_HASHES = 0x10000;
const G_AMPS = 0x20000;
const G_OUT = 0x24000;
const G_PAGES = 16;

const OS = {
  ready: false,
  running: false,
  pidSeq: 0,
  windowSeq: 0,
  tickId: 0,
  processes: [],
  windows: [],
  fs: null,
  shells: [],
  qminskyApp: null,
  sysinfoApp: null,
  lastRec: null,
  lastRec2: null,
  lastDual: null,
  lastMulti: null,
  // Two-bank multi-pass is on by default; `qsim multi off` returns to single.
  dual: true,
  // 'legacy' = dual-bank marginal scheduler; 'qmany' = many-body register.
  schedMode: 'legacy',
  cpuBudget: 4,
  schedProject: true,
  schedFault: 0,
  schedEncMode: 'bit',
  schedSampler: 'joint',
  ftTicks: 0,
  ftNaive: 0,
  ftEnc: 0,
  ftNaiveSet: 0,
  ftEncSet: 0,
  schedShare: {},
  schedTicks: 0,
  schedHist: [],
  schedViolLog: [],
  schedViolations: 0,
  schedMisses: 0,
  schedEncoded: false,
  schedNoise: 0.05,
  fsListeners: [],
  commands: {},
  startedAt: 0,
  shutdownAt: 0,
  qsimEx: null,
  groverEx: null,
  qsimMem: null,
  groverMem: null,
};

/* ------------------------------------------------- pip-installed programs */
// micropip installs distributions, not shell commands. Keep a registry of
// console_scripts entry points so `pip install cowsay` also makes `cowsay`
// a terminal command. The registry survives reloads in localStorage; the
// handler lazily restores the Pyodide package tree on first use.
var QMS_consoleScripts = (function () {
  try { return JSON.parse(localStorage.getItem('qminsky_console_scripts_v1') || '{}') || {}; }
  catch (e) { return {}; }
})();
var QMS_consoleOwned = {};

function qmsWriteConsoleRegistry() {
  try { localStorage.setItem('qminsky_console_scripts_v1', JSON.stringify(QMS_consoleScripts)); } catch (e) {}
}

const QMIN = {
  ctr: [0, 0, 5, 0],
  ctl: [0, 0, 2, 0],
  reg: 2,
  pc: 0,
  step: 0,
  seed: 0x9e3779b9,
  calls: 0,
  totalMs: 0,
  history: [],
  last: null,
};

// Second independent QMIN bank for two-bank multi-pass scheduling. It has
// its own counters, program counter, seed, and history; the two banks are
// advanced by every pass but do not share state.
const QMIN2 = {
  ctr: [0, 0, 5, 0],
  ctl: [0, 0, 2, 0],
  reg: 2,
  pc: 0,
  step: 0,
  seed: 0x27d4eb2f,
  calls: 0,
  totalMs: 0,
  history: [],
  last: null,
};

/* ------------------------------------------------------------- wasm calls */
async function loadQsim() {
  const bytes = await (await fetch('qminsky_qsim_batch.wasm', { cache: 'no-store' })).arrayBuffer();
  const mod = new WebAssembly.Module(bytes);
  const inst = await WebAssembly.instantiate(mod, {
    env: {
      cos_pi_u: (u) => Math.cos((Math.PI * u) / 131072.0),
      sin_pi_u: (u) => Math.sin((Math.PI * u) / 131072.0),
    },
  });
  OS.qsimEx = inst.exports;
  OS.qsimMem = inst.exports.memory;
  const pages = OS.qsimMem.buffer.byteLength / 65536;
  if (pages < QSIM_PAGES) OS.qsimMem.grow(QSIM_PAGES - pages);
}

async function loadGrover() {
  const bytes = await (await fetch('qminsky_grover256.wasm', { cache: 'no-store' })).arrayBuffer();
  const mod = new WebAssembly.Module(bytes);
  const inst = await WebAssembly.instantiate(mod, {});
  OS.groverEx = inst.exports;
  OS.groverMem = inst.exports.memory;
  const pages = OS.groverMem.buffer.byteLength / 65536;
  if (pages < G_PAGES) OS.groverMem.grow(G_PAGES - pages);
}

function callQsim(bp, sh, seed) {
  const nmeas = bp;
  const n = 1 << bp;
  const mem = OS.qsimMem.buffer;
  const dv = new DataView(mem);
  dv.setInt32(QSIM_AMPS, n, true);
  dv.setInt32(QSIM_OUT, nmeas, true);
  const t0 = nowMs();
  const ret = OS.qsimEx.qminsky_qsim_batch_qsim_batch(QSIM_AMPS, QSIM_OUT, bp, nmeas, sh, seed);
  const dt = nowMs() - t0;
  if (ret !== bp) throw new Error(`qsim_batch returned ${ret}, expected ${bp}`);
  return {
    p: new Float32Array(mem, QSIM_OUT + 4, nmeas).slice(),
    amps: new Float32Array(mem, QSIM_AMPS + 4, n).slice(),
    dt,
  };
}

function groverSearch(hashes, target, iters) {
  const N = hashes.length;
  const mem = OS.groverMem.buffer;
  const dv = new DataView(mem);
  dv.setInt32(G_HASHES, N, true);
  for (let i = 0; i < N; i++) dv.setInt32(G_HASHES + 4 + i * 4, hashes[i] | 0, true);
  dv.setInt32(G_AMPS, N, true);
  dv.setInt32(G_OUT, N, true);
  const t0 = nowMs();
  const ret = OS.groverEx.grover_os_grover(G_HASHES, target | 0, iters | 0, G_AMPS, G_OUT);
  const dt = nowMs() - t0;
  if (ret < 0 || ret >= N) throw new Error(`grover returned ${ret}`);
  const amps = new Float32Array(mem, G_OUT + 4, N).slice();
  return { index: ret, amps, iters, dt };
}

/* ---------------------------------------------------------------- qminsky */
function qminskyTick(runnable, tickId, bank = QMIN) {
  if (!runnable.length) return null;
  const bp = Math.min(8, runnable.length);
  const reg = bank.reg;
  const sh = Math.trunc((173 * bank.ctr[reg] + 419 * bank.ctl[reg]) * 128 / 6283) | 0;
  const seed = (bank.seed + (tickId | 0) * 0x9e3779b1 + 0x1234) | 0;
  const { p, amps, dt } = callQsim(bp, sh, seed);
  if (window.QMSField && amps) window.QMSField.pushAmps(amps, bp);
  bank.calls++;
  bank.totalMs += dt;

  const thrs = new Array(bp);
  const bits = new Array(bp);
  for (let q = 0; q < bp; q++) {
    const x = xs31((seed + q * 0x9e3779b1 + 0x85ebca6b) | 0);
    const thr = (x >>> 20) & 4095;
    thrs[q] = thr;
    bits[q] = thr * 10000 < p[q] * 4096 ? 1 : 0;
  }
  const ones = bits.reduce((a, b) => a + b, 0);

  const total = p.reduce((a, b) => a + b, 0) || 1;
  const cum = new Array(bp);
  let acc = 0;
  for (let q = 0; q < bp; q++) {
    acc += p[q] / total;
    cum[q] = acc;
  }
  const draw = (xs31((seed ^ (bank.step * 0x9e3779b1)) | 0) >>> 0) & 4095;
  let sel = bp - 1;
  for (let q = 0; q < bp; q++) {
    if (draw < cum[q] * 4096) { sel = q; break; }
  }
  const selected = runnable[Math.min(sel, runnable.length - 1)];

  const beforePc = bank.pc;
  const beforeReg = bank.reg;
  const beforeCtr = bank.ctr[reg];
  const beforeCtl = bank.ctl[reg];
  bank.ctr[reg] = (bank.ctr[reg] + ones) & 0xffff;
  bank.ctl[reg] = (bank.ctl[reg] + 1) & 0xffff;
  bank.reg = (bank.reg + 1) & 3;
  bank.pc = (bank.pc + 1) % 6;
  bank.step++;

  const rec = {
    bank: bank === QMIN2 ? 'B' : 'A',
    step: bank.step,
    tick: tickId,
    pc: beforePc,
    reg: beforeReg,
    ctr: beforeCtr,
    ctl: beforeCtl,
    sh,
    seed,
    bp,
    ones,
    draw,
    p: p.slice(),
    amps: amps.slice(),
    thrs,
    bits,
    cum,
    selected: selected.name,
    selectedPid: selected.pid,
    sel: Math.min(sel, runnable.length - 1),
    dt,
    calls: bank.calls,
    totalMs: bank.totalMs,
    qminsky: { ctr: bank.ctr.slice(), ctl: bank.ctl.slice(), reg: bank.reg, pc: bank.pc },
  };
  bank.history.unshift(rec);
  if (bank.history.length > 12) bank.history.pop();
  bank.last = rec;
  return rec;
}

// Two-bank multi-pass: chunk the runnable set into disjoint 16-candidate
// blocks, split each block 8/8 (or the remainder), and advance both banks on
// every chunk.  Each call still selects one process per bank, so a 128-candidate
// tick makes 8 passes and 16 dispatches while every candidate is covered.
function qminskyMultiPassTick(runnable, tickId) {
  const passes = Math.max(1, Math.ceil(runnable.length / 16));
  const recs = [];
  const passLists = [];
  const selectedPids = new Set();
  const coveredPids = new Set();
  for (let p = 0; p < passes; p++) {
    const chunk = runnable.slice(p * 16, p * 16 + 16);
    const split = Math.ceil(chunk.length / 2);
    const aList = chunk.slice(0, split);
    const bList = chunk.slice(split);
    const subTick = tickId + p * 1000003;
    const a = qminskyTick(aList, subTick, QMIN);
    const b = qminskyTick(bList, subTick, QMIN2);
    if (a) {
      a.pass = p;
      recs.push(a);
      selectedPids.add(a.selectedPid);
    }
    if (b) {
      b.pass = p;
      recs.push(b);
      selectedPids.add(b.selectedPid);
    }
    passLists.push({ pass: p, a: aList, b: bList, aRec: a || null, bRec: b || null });
    for (const q of chunk) coveredPids.add(q.pid);
  }
  // Keep the old two-slot view pointed at the first pass for callers that
  // still expect it; the UI and commands use lastMulti for the full batch.
  OS.lastDual = passLists.length ? { a: passLists[0].a, b: passLists[0].b } : null;
  OS.lastMulti = {
    tickId,
    passes,
    recs,
    passLists,
    selectedPids: Array.from(selectedPids),
    coveredPids: Array.from(coveredPids),
    dispatches: recs.length,
  };
  OS.lastRec = recs[0] || null;
  OS.lastRec2 = recs[1] || null;
  return OS.lastRec;
}

// Backwards-compatible alias for the single-pass dual helper.
function qminskyDualTick(runnable, tickId) {
  return qminskyMultiPassTick(runnable, tickId);
}

/* ------------------------------------------------------------------ FS */
const FS_KEY = 'qminsky_os_fs_v1';
const DEMO_FILES = {
  '/README': {
    updated: Date.now() - 1000 * 60 * 60 * 20,
    content: `QMinSky OS
============

A browser operating system whose scheduler is evaluated by a batched SVL
qsim and whose control plane is the qminsky register machine.

Try these:
  qgrep quantum          Grover search over the indexed words
  qfind qminsky          Grover search over filenames
  qsim                   one scheduler tick and the qsim marginals
  ps / top               processes and the last scheduler decision
  files                  file manager
  qminsky                live qsim field and branch table
  help                   command list

The qsim is a classical SVL/WASM statevector simulator. It is not a
quantum hardware claim; the demo shows the scheduler and control plane
running on a real compiled kernel. The qgrep Grover kernel is compiled
from SVL with no host imports, so the browser only feeds buffers.

Files live in memory and are persisted to localStorage under
qminsky_os_fs_v1. Use sync after edits, resetfs to start over.
`,
  },
  '/notes/welcome': {
    updated: Date.now() - 1000 * 60 * 60 * 5,
    content: `Welcome to QMinSky OS.

The scheduler runs a qminsky register machine. Its qsim batch evaluates
the current quantum state and returns marginals for up to eight runnable
processes. The qminsky registers advance through six program steps and
use the resulting bits to update the control plane.

The qgrep app indexes words from the file system and calls the compiled
Grover kernel. The qsim finds a candidate; the OS verifies the candidate
against the index and shows the final amplitude. That verification is
deliberate: the quantum answer is a hypothesis, the classical index is
the check.
`,
  },
  '/notes/qminsky': {
    updated: Date.now() - 1000 * 60 * 60 * 4,
    content: `qminsky control plane
--------------------

The register machine has four ctr/ctl register pairs and six steps:
Q-seed, Marginals, Threshold, Bits, Update, Advance.

Each scheduler tick:
  · the qsim batch runs with a shift derived from the current register
  · the qminsky thresholds the marginals and counts the set bits
  · the qminsky updates its register and advances the program counter
  · the qsim's weighted marginals select the next runnable process

The loop is small, but every number is real: the wasm module is compiled
from SVL, the buffers are linear-memory arrays, and the qsim call is a
measured kernel. The QMinSky panel shows the field and the branch table
while it runs.
`,
  },
  '/projects/qos/README': {
    updated: Date.now() - 1000 * 60 * 60 * 3,
    content: `qos / the scheduler project
==========================

Goal: make a browser page that reads as a small VM supercomputer rather
than a single-kernel demo. The qsim is the engine; the qminsky is the
control plane; the shell, filesystem and apps are the userspace.

Current capabilities:
  · live qsim/qminsky scheduler in the taskbar and QMinSky panel
  · Grover qgrep over a 256-amplitude compiled kernel
  · terminal with redirection, process control and persistence
  · file manager, editor, calculator, snake and sysinfo
  · qminsky trace with the last twelve scheduler decisions

The project is deliberately honest about the sandbox: the qsim is a
classical statevector simulator, not hardware. The value is the stack:
SVL source, WASM kernel, host buffers, scheduler, and userspace.
`,
  },
  '/projects/qos/scheduler.svl': {
    updated: Date.now() - 1000 * 60 * 60 * 2,
    content: `module qos_scheduler
func schedule(hashes: [i32], target: int, iters: int, amps: [f32], out: [f32]) type int
  let n: int = 64
  let q: int = 0
  while q < 6 {
    let i: int = 0
    while i < n {
      amps[i] = 0.0
      i = i + 1
    }
    amps[0] = 1.0
    let inv: f32 = 0.70710678
    let h: int = 0
    while h < 6 {
      let i: int = 0
      while i < n {
        let a: f32 = amps[i]
        let b: f32 = amps[i + (1 << h)]
        amps[i] = (a + b) * inv
        amps[i + (1 << h)] = (a - b) * inv
        i = i + 1
      }
      h = h + 1
    }
    let it: int = 0
    while it < iters {
      let i: int = 0
      while i < n {
        if i == target { amps[i] = -amps[i] }
        i = i + 1
      }
      let sum: f32 = 0.0
      let i: int = 0
      while i < n {
        sum = sum + amps[i]
        i = i + 1
      }
      let mean: f32 = sum / f32(64.0)
      let i: int = 0
      while i < n {
        amps[i] = 2.0 * mean - amps[i]
        i = i + 1
      }
      it = it + 1
    }
    let best: int = 0
    let bestv: f32 = -1.0
    let i: int = 0
    while i < n {
      let a: f32 = amps[i]
      if a > bestv { best = i; bestv = a }
      i = i + 1
    }
    out[0] = f32(best)
    out[1] = bestv
    return best
  }
  return -1
end
`,
  },
  '/projects/qos/grover.svl': {
    updated: Date.now() - 1000 * 60 * 60,
    content: `module qminsky_grover
func grover(hashes: [i32], target: int, iters: int, amps: [f32], out: [f32]) type int
  let n: int = 128
  let q: int = 0
  while q < 7 {
    let i: int = 0
    while i < n {
      amps[i] = 0.0
      i = i + 1
    }
    amps[0] = 1.0
    let inv: f32 = 0.70710678
    let h: int = 0
    while h < 7 {
      let i: int = 0
      while i < n {
        let a: f32 = amps[i]
        let b: f32 = amps[i + (1 << h)]
        amps[i] = (a + b) * inv
        amps[i + (1 << h)] = (a - b) * inv
        i = i + 1
      }
      h = h + 1
    }
    let it: int = 0
    while it < iters {
      let i: int = 0
      while i < n {
        if i == target { amps[i] = -amps[i] }
        i = i + 1
      }
      let sum: f32 = 0.0
      let i: int = 0
      while i < n {
        sum = sum + amps[i]
        i = i + 1
      }
      let mean: f32 = sum / f32(128.0)
      let i: int = 0
      while i < n {
        amps[i] = 2.0 * mean - amps[i]
        i = i + 1
      }
      it = it + 1
    }
    let best: int = 0
    let bestv: f32 = -1.0
    let i: int = 0
    while i < n {
      let a: f32 = amps[i]
      if a > bestv { best = i; bestv = a }
      i = i + 1
    }
    out[0] = f32(best)
    out[1] = bestv
    return best
  }
  return -1
end
`,
  },
  '/poem.txt': {
    updated: Date.now() - 1000 * 60 * 30,
    content: `a quiet machine

the scheduler wakes in a browser
and a field of amplitudes bends
around eight small runnable threads

the control plane counts the bits
and the register advances slowly
while the qsim measures what is possible

a word is sought in the index
not by walking, but by turning
the amplitudes toward the answer

the machine is classical, the stack is real
and the scheduler is awake
`,
  },
  '/docs/commands.txt': {
    updated: Date.now() - 1000 * 60 * 10,
    content: `QMinSky OS commands
==================

help                 command list
man <command>        one command
ls [-l] [path]       list files
cd <path>            change directory
pwd                  print working directory
cat <path>           print a file
echo <text> > <path> write a file
echo <text> >> <path> append
mkdir <path>         make a directory
touch <path>         make an empty file
rm <path>            remove a file or directory
cp <src> <dst>       copy
mv <src> <dst>       move or rename
find <name>          find filenames
qfind <name>         Grover filename search
qgrep <word>         Grover word search
qsim                 one scheduler tick, branch table
top                  process table and last scheduler decisions
ps                   process table
qnn train [file]     train the qubit QNN (qnn help for options)
qnn text [file]      train/test the character QNN language model
llm train [file] [steps] [dModel] [layers]   train a tiny char-level GPT
                                          use 'tanakh' as the file for the full WLC text (2.66M chars)
  llm sample [prompt] [n] [temperature]         generate from the last trained model
  hybrid train [file] [steps] [dModel] [layers] [quantum|quantum-train|classical]
                                     train with the quantum or classical token embedding
  hybrid compare [file] [steps] [dModel] [layers]   classical vs quantum vs trainable circuit
  hybrid sample [prompt] [n] [temperature]         generate from the last hybrid model
kill <pid>           terminate a process
mem / free           OS memory
df                   filesystem usage
sync                 persist the filesystem
reboot / shutdown    power the VM
resetfs              clear the filesystem and reboot
whoami / date / uptime
calc / editor <path> / snake / files / tasks / qminsky / terminal
  chaos / vc / qkd / groverlab / snapshot / sched / selfheal / collab / qkdlink   open the labs (chaos, vault cluster, QKD, Grover race, snapshot, scheduler, self-healing, collaboration, QKD link)
`,
  },
};

function fsClone(x) { return JSON.parse(JSON.stringify(x)); }

function backupPayload() {
  return { format: 'qminsky-backup-v1', savedAt: new Date().toISOString(), fs: fsClone(OS.fs) };
}

function exportFS(filename = 'qminsky_backup.json') {
  try {
    const blob = new Blob([JSON.stringify(backupPayload(), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return true;
  } catch (e) {
    console.warn('qminsky: backup export failed', e);
    return false;
  }
}

function validateFSObject(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('backup is not an object');
  if (!obj.files || typeof obj.files !== 'object' || Array.isArray(obj.files)) throw new Error('backup missing files map');
  if (!obj.dirs || !Array.isArray(obj.dirs)) throw new Error('backup missing dirs array');
  for (const [p, meta] of Object.entries(obj.files)) {
    if (typeof p !== 'string' || !p.startsWith('/')) throw new Error('backup has invalid path: ' + p);
    if (!meta || typeof meta.content !== 'string') throw new Error('backup has invalid file content: ' + p);
  }
  for (const d of obj.dirs) {
    if (typeof d !== 'string' || !d.startsWith('/')) throw new Error('backup has invalid directory: ' + d);
  }
  return true;
}

function importFSObject(obj) {
  const fsObj = obj && obj.fs && obj.fs.files ? obj.fs : obj;
  validateFSObject(fsObj);
  const old = OS.fs;
  OS.fs = sanitizeFS(fsObj);
  if (!saveFS()) {
    OS.fs = old;
    throw new Error('filesystem save failed: quota exceeded or storage unavailable');
  }
  notifyFSListeners();
  return true;
}

function pickBackupFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json';
    input.onchange = () => resolve(input.files && input.files[0] ? input.files[0] : null);
    input.oncancel = () => resolve(null);
    document.body.appendChild(input);
    input.click();
    input.remove();
  });
}

function sanitizeFS(fs) {
  const src = fs && typeof fs === 'object' ? fs : {};
  const out = { files: {}, dirs: ['/'], nextId: Number(src.nextId) || 1, rev: Number(src.rev) || 0, deleted: {} };
  const addDir = (d) => {
    const p = normalizePath(d, '/');
    const parts = p.split('/').filter(Boolean);
    let cur = '';
    for (const part of parts) {
      cur = cur ? cur + '/' + part : '/' + part;
      if (!out.dirs.includes(cur)) out.dirs.push(cur);
    }
  };
  for (const d of Array.isArray(src.dirs) ? src.dirs : []) addDir(d);
  for (const raw of Object.keys(src.files || {})) {
    const p = normalizePath(raw, '/');
    out.files[p] = src.files[raw];
    addDir(p.slice(0, p.lastIndexOf('/')) || '/');
  }
  // Deletion tombstones: a merged save must not resurrect a file that another
  // tab still carries in its stale copy.  A tombstone is (path -> ms); a file
  // newer than its tombstone survives (it was edited after the delete).
  for (const raw of Object.keys(src.deleted || {})) {
    const p = normalizePath(raw, '/');
    const ts = Number(src.deleted[raw]) || 0;
    if (p !== '/' && ts > 0 && !out.files[p]) out.deleted[p] = ts;
  }
  return out;
}

function markDeleted(p, ts) {
  if (!OS.fs.deleted) OS.fs.deleted = {};
  OS.fs.deleted[normalizePath(p, '/')] = ts;
}

function applyTombstones(fs) {
  if (!fs || !fs.files || !fs.deleted) return false;
  let changed = false;
  for (const [p, ts] of Object.entries(fs.deleted)) {
    const meta = fs.files[p];
    if (meta && (Number(ts) || 0) >= (Number(meta.updated) || 0)) {
      delete fs.files[p];
      changed = true;
    }
  }
  return changed;
}

const TOMBSTONE_TTL_MS = 7 * 24 * 3600 * 1000;

function pruneTombstones() {
  if (!OS.fs.deleted) return;
  const cut = Date.now() - TOMBSTONE_TTL_MS;
  for (const [p, ts] of Object.entries(OS.fs.deleted)) {
    if ((Number(ts) || 0) < cut) delete OS.fs.deleted[p];
  }
}

function defaultFS() {
  return sanitizeFS({ files: DEMO_FILES, dirs: ['/notes', '/projects', '/projects/qos', '/docs'], nextId: 1, rev: 0 });
}

function loadFS() {
  try {
    const raw = localStorage.getItem(FS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.files && parsed.dirs) {
        parsed.rev = Number(parsed.rev) || 0;
        return sanitizeFS(parsed);
      }
    }
  } catch (e) {
    console.warn('qminsky: could not load filesystem', e);
  }
  return defaultFS();
}

let fsLastError = null;
let fsChannel = null;

function initFSSync() {
  if ('BroadcastChannel' in window) {
    try {
      fsChannel = new BroadcastChannel('qminsky_fs_v1');
      fsChannel.onmessage = (event) => {
        const data = event.data;
        if (!data || data.type !== 'fs-sync') return;
        const rev = Number(data.rev || 0);
        if (rev <= (OS.fs.rev || 0)) return;
        try {
          OS.fs = sanitizeFS(data.fs);
          applyTombstones(OS.fs);
          notifyFSListeners();
        } catch (e) {
          console.warn('qminsky: cross-tab filesystem message invalid', e);
        }
      };
    } catch (e) {
      console.warn('qminsky: broadcast channel unavailable', e);
      fsChannel = null;
    }
  }
  window.addEventListener('storage', (event) => {
    if (event.key !== FS_KEY || !event.newValue) return;
    try {
      const parsed = JSON.parse(event.newValue);
      if (parsed && parsed.files && parsed.dirs && (Number(parsed.rev) || 0) > (OS.fs.rev || 0)) {
        OS.fs = sanitizeFS(parsed);
        applyTombstones(OS.fs);
        notifyFSListeners();
      }
    } catch (e) {
      console.warn('qminsky: cross-tab filesystem payload invalid', e);
    }
  });
}

function mergeWithStorage() {
  // Another tab may have saved a newer version of a file while this tab was
  // idle. Persisting our whole tree would silently clobber it, so merge per
  // file before writing: the newer `updated` wins and remote-only files stay.
  let raw = null;
  try { raw = localStorage.getItem(FS_KEY); } catch (e) { return; }
  if (!raw) return;
  let remote;
  try { remote = JSON.parse(raw); } catch (e) { return; }
  if (!remote || !remote.files || !Array.isArray(remote.dirs)) return;
  if (!OS.fs.deleted) OS.fs.deleted = {};
  for (const [p, ts] of Object.entries(remote.deleted || {})) {
    const np = normalizePath(p, '/');
    if ((Number(ts) || 0) > (Number(OS.fs.deleted[np]) || 0)) OS.fs.deleted[np] = Number(ts);
  }
  let changed = false;
  for (const [p, meta] of Object.entries(remote.files)) {
    const np = normalizePath(p, '/');
    const tomb = Number(OS.fs.deleted[np]) || 0;
    if (tomb && tomb >= (Number(meta.updated) || 0)) {
      if (OS.fs.files[np]) { delete OS.fs.files[np]; changed = true; }
      continue;
    }
    const local = OS.fs.files[np];
    if (!local) { OS.fs.files[np] = meta; changed = true; }
    else if ((Number(meta.updated) || 0) > (Number(local.updated) || 0)) {
      OS.fs.files[np] = meta;
      changed = true;
    }
  }
  if (applyTombstones(OS.fs)) changed = true;
  for (const d of remote.dirs) {
    const nd = normalizePath(d, '/');
    if (!OS.fs.dirs.includes(nd)) { OS.fs.dirs.push(nd); changed = true; }
  }
  if (changed) {
    OS.fs.rev = Math.max(Number(OS.fs.rev) || 0, Number(remote.rev) || 0);
    notifyFSListeners();
  }
}

function saveFS() {
  mergeWithStorage();
  applyTombstones(OS.fs);
  pruneTombstones();
  const prevRev = OS.fs.rev || 0;
  try {
    OS.fs.rev = prevRev + 1;
    localStorage.setItem(FS_KEY, JSON.stringify(OS.fs));
    if (fsChannel) {
      try {
        fsChannel.postMessage({ type: 'fs-sync', rev: OS.fs.rev, fs: fsClone(OS.fs) });
      } catch (e) {
        console.warn('qminsky: cross-tab filesystem broadcast failed', e);
      }
    }
    fsLastError = null;
    return true;
  } catch (e) {
    OS.fs.rev = prevRev;
    fsLastError = e;
    console.warn('qminsky: could not save filesystem', e);
    return false;
  }
}

function normalizePath(path, base) {
  let p = String(path || '/');
  if (!p.startsWith('/')) p = (base || '/') + '/' + p;
  const parts = p.split('/').filter(Boolean);
  const out = [];
  for (const part of parts) {
    if (part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return '/' + out.join('/');
}

function fsEntries() {
  return Object.keys(OS.fs.files).filter((p) => normalizePath(p) === p).sort();
}

function listDir(path) {
  const p = normalizePath(path, '/');
  const prefix = p === '/' ? '/' : p + '/';
  const base = p === '/' ? 1 : p.length + 1;
  const dirs = new Set();
  const files = new Set();
  for (const d of OS.fs.dirs) {
    const nd = normalizePath(d, '/');
    if (nd === p) continue;
    if (nd.startsWith(prefix)) {
      const rest = nd.slice(prefix.length);
      if (rest && !rest.includes('/')) dirs.add(nd);
    }
  }
  for (const f of Object.keys(OS.fs.files)) {
    const nf = normalizePath(f, '/');
    if (nf === p) continue;
    if (nf.startsWith(prefix)) {
      const rest = nf.slice(prefix.length);
      if (rest.includes('/')) {
        const idx = rest.indexOf('/');
        dirs.add(normalizePath(p + '/' + rest.slice(0, idx), '/'));
      } else {
        files.add(nf);
      }
    }
  }
  const out = [];
  for (const d of dirs) out.push({ path: d, name: d.slice(base) || '/', type: 'dir', size: 0 });
  for (const f of files) {
    const meta = OS.fs.files[f];
    out.push({ path: f, name: f.slice(base), type: 'file', size: new TextEncoder().encode(meta.content || '').length, updated: meta.updated });
  }
  out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
  return out;
}

function readFile(path) {
  const p = normalizePath(path, '/');
  const meta = OS.fs.files[p];
  return meta ? String(meta.content || '') : null;
}

function ensureDirNoSave(p) {
  p = normalizePath(p, '/');
  const parts = p.split('/').filter(Boolean);
  let cur = '';
  for (const part of parts) {
    cur = cur ? cur + '/' + part : '/' + part;
    if (!OS.fs.dirs.includes(cur)) OS.fs.dirs.push(cur);
  }
}

function writeFileRaw(path, content, append = false) {
  const p = normalizePath(path, '/');
  const old = OS.fs.files[p];
  const oldDirs = OS.fs.dirs.slice();
  const oldRev = OS.fs.rev || 0;
  const text = append ? String(old ? old.content : '') + String(content) : String(content);
  if (OS.fs.deleted && OS.fs.deleted[p]) delete OS.fs.deleted[p];
  OS.fs.files[p] = { content: text, updated: Date.now() };
  ensureDirNoSave(p.slice(0, p.lastIndexOf('/')) || '/');
  if (!saveFS()) {
    if (old) OS.fs.files[p] = old; else delete OS.fs.files[p];
    OS.fs.dirs = oldDirs;
    OS.fs.rev = oldRev;
    const e = new Error('filesystem save failed: quota exceeded or storage unavailable');
    e.code = 'ENOSPC';
    throw e;
  }
  notifyFSListeners();
  return text;
}

function recordVersion(p, content) {
  try {
    ensureDirNoSave('/.versions');
    const name = Date.now() + '__' + p.replace(/^\/+/, '').replace(/\//g, '__');
    writeFileRaw('/.versions/' + name, content);
  } catch (e) {
    console.warn('qminsky: version snapshot failed', e);
  }
}

function writeFile(path, content, append = false) {
  const p = normalizePath(path, '/');
  const old = OS.fs.files[p];
  if (old && !append) recordVersion(p, old.content);
  return writeFileRaw(p, content, append);
}

function isParentDir(p) {
  const i = p.lastIndexOf('/');
  if (i <= 0) return true;
  const parent = p.slice(0, i) || '/';
  return OS.fs.dirs.includes(parent);
}

function mkdir(path) {
  const p = normalizePath(path, '/');
  if (p === '/') return false;
  const parent = p.slice(0, p.lastIndexOf('/')) || '/';
  if (!OS.fs.dirs.includes(parent)) return false;
  if (OS.fs.dirs.includes(p) || OS.fs.files[p]) return false;
  const oldDirs = OS.fs.dirs.slice();
  const oldRev = OS.fs.rev || 0;
  OS.fs.dirs.push(p);
  if (!saveFS()) {
    OS.fs.dirs = oldDirs;
    OS.fs.rev = oldRev;
    return false;
  }
  notifyFSListeners();
  return true;
}

function removePath(path) {
  const p = normalizePath(path, '/');
  if (p === '/') return false;
  const hadFile = Object.prototype.hasOwnProperty.call(OS.fs.files, p);
  const hadDir = OS.fs.dirs.includes(p);
  if (!hadFile && !hadDir) return false;
  const oldFiles = fsClone(OS.fs.files);
  const oldDirs = OS.fs.dirs.slice();
  const oldDeleted = fsClone(OS.fs.deleted || {});
  const oldRev = OS.fs.rev || 0;
  const ts = Date.now();
  const prefix = '/.trash/' + ts + '__';
  ensureDirNoSave('/.trash');
  const files = Object.keys(OS.fs.files).filter((f) => f === p || f.startsWith(p + '/'));
  const dirs = OS.fs.dirs.filter((d) => d === p || d.startsWith(p + '/'));
  for (const d of dirs) {
    const rel = d === p ? '' : d.slice(p.length + 1);
    const td = prefix + (rel ? rel.replace(/\//g, '__') : 'root');
    if (!OS.fs.dirs.includes(td)) OS.fs.dirs.push(td);
  }
  for (const f of files) {
    const rel = f === p ? '' : f.slice(p.length + 1);
    const tf = prefix + (rel ? rel.replace(/\//g, '__') : 'root');
    OS.fs.files[tf] = {
      content: OS.fs.files[f].content,
      updated: OS.fs.files[f].updated || Date.now(),
      orig: f,
    };
  }
  for (const f of files) { markDeleted(f, ts); delete OS.fs.files[f]; }
  OS.fs.dirs = OS.fs.dirs.filter((d) => d !== p && !d.startsWith(p + '/'));
  if (!saveFS()) {
    OS.fs.files = oldFiles;
    OS.fs.dirs = oldDirs;
    OS.fs.deleted = oldDeleted;
    OS.fs.rev = oldRev;
    return false;
  }
  notifyFSListeners();
  return true;
}

function purgePath(path) {
  const p = normalizePath(path, '/');
  if (p === '/') return false;
  const hadFile = Object.prototype.hasOwnProperty.call(OS.fs.files, p);
  const hadDir = OS.fs.dirs.includes(p);
  if (!hadFile && !hadDir) return false;
  const oldFiles = fsClone(OS.fs.files);
  const oldDirs = OS.fs.dirs.slice();
  const oldDeleted = fsClone(OS.fs.deleted || {});
  const oldRev = OS.fs.rev || 0;
  const prefix = p + '/';
  const gone = Object.keys(OS.fs.files).filter((f) => f === p || f.startsWith(prefix));
  const now = Date.now();
  for (const f of gone) { markDeleted(f, now); delete OS.fs.files[f]; }
  OS.fs.dirs = OS.fs.dirs.filter((d) => d !== p && !d.startsWith(prefix));
  if (!saveFS()) {
    OS.fs.files = oldFiles;
    OS.fs.dirs = oldDirs;
    OS.fs.deleted = oldDeleted;
    OS.fs.rev = oldRev;
    return false;
  }
  notifyFSListeners();
  return true;
}

function copyPath(src, dst) {
  const s = normalizePath(src, '/');
  const d = normalizePath(dst, '/');
  if (OS.fs.files[d] || OS.fs.dirs.includes(d)) return false;
  const oldFiles = fsClone(OS.fs.files);
  const oldDirs = OS.fs.dirs.slice();
  const oldRev = OS.fs.rev || 0;

  if (OS.fs.dirs.includes(s)) {
    const prefix = s + '/';
    const fileCopies = Object.keys(OS.fs.files)
      .filter((f) => f.startsWith(prefix))
      .map((f) => [f, d.replace(/\/+$/, '') + f.slice(s.length)]);
    const dirCopies = OS.fs.dirs
      .filter((d0) => d0 !== s && d0.startsWith(prefix))
      .map((d0) => [d0, d.replace(/\/+$/, '') + d0.slice(s.length)]);
    for (const [, nd] of [...fileCopies, ...dirCopies]) {
      if (OS.fs.files[nd] || OS.fs.dirs.includes(nd)) return false;
    }
    if (OS.fs.files[d] || OS.fs.dirs.includes(d)) return false;
    if (!OS.fs.dirs.includes(d)) OS.fs.dirs.push(d);
    for (const [d0, nd] of dirCopies) {
      if (!OS.fs.dirs.includes(nd)) OS.fs.dirs.push(nd);
    }
    for (const [f, nd] of fileCopies) {
      OS.fs.files[nd] = { content: OS.fs.files[f].content, updated: OS.fs.files[f].updated || Date.now() };
    }
    ensureDirNoSave(d.slice(0, d.lastIndexOf('/')) || '/');
    if (!saveFS()) {
      OS.fs.files = oldFiles;
      OS.fs.dirs = oldDirs;
      OS.fs.rev = oldRev;
      return false;
    }
    notifyFSListeners();
    return true;
  }

  const meta = OS.fs.files[s];
  if (!meta) return false;
  OS.fs.files[d] = { content: meta.content, updated: meta.updated || Date.now() };
  ensureDirNoSave(d.slice(0, d.lastIndexOf('/')) || '/');
  if (!saveFS()) {
    OS.fs.files = oldFiles;
    OS.fs.dirs = oldDirs;
    OS.fs.rev = oldRev;
    return false;
  }
  notifyFSListeners();
  return true;
}

function movePath(src, dst) {
  const s = normalizePath(src, '/');
  const d = normalizePath(dst, '/');
  if (s === d) return true;
  const oldFiles = fsClone(OS.fs.files);
  const oldDirs = OS.fs.dirs.slice();
  const oldRev = OS.fs.rev || 0;
  const meta = OS.fs.files[s];
  if (meta) {
    if (OS.fs.files[d] || OS.fs.dirs.includes(d)) return false;
    OS.fs.files[d] = meta;
    delete OS.fs.files[s];
    ensureDirNoSave(d.slice(0, d.lastIndexOf('/')) || '/');
    if (!saveFS()) {
      OS.fs.files = oldFiles;
      OS.fs.dirs = oldDirs;
      OS.fs.rev = oldRev;
      return false;
    }
    notifyFSListeners();
    return true;
  }
  if (OS.fs.dirs.includes(s)) {
    const prefix = s + '/';
    const fileMoves = Object.keys(OS.fs.files)
      .filter((f) => f.startsWith(prefix))
      .map((f) => [f, d.replace(/\/+$/, '') + f.slice(s.length)]);
    const dirMoves = OS.fs.dirs
      .filter((d0) => d0 !== s && d0.startsWith(prefix))
      .map((d0) => [d0, d.replace(/\/+$/, '') + d0.slice(s.length)]);
    for (const [, nd] of [...fileMoves, ...dirMoves]) {
      if (OS.fs.files[nd] || OS.fs.dirs.includes(nd)) return false;
    }
    if (OS.fs.files[d] || OS.fs.dirs.includes(d)) return false;
    if (d.startsWith(s + '/')) return false;
    if (d !== '/' && !OS.fs.dirs.includes(d)) OS.fs.dirs.push(d);
    for (const [f, nd] of fileMoves) {
      OS.fs.files[nd] = OS.fs.files[f];
      delete OS.fs.files[f];
    }
    for (const [d0, nd] of dirMoves) {
      if (!OS.fs.dirs.includes(nd)) OS.fs.dirs.push(nd);
    }
    OS.fs.dirs = OS.fs.dirs.filter((d0) => d0 !== s && !d0.startsWith(prefix));
    ensureDirNoSave(d.slice(0, d.lastIndexOf('/')) || '/');
    if (!saveFS()) {
      OS.fs.files = oldFiles;
      OS.fs.dirs = oldDirs;
      OS.fs.rev = oldRev;
      return false;
    }
    notifyFSListeners();
    return true;
  }
  return false;
}

function notifyFSListeners() {
  for (const fn of OS.fsListeners) {
    try { fn(); } catch (e) { console.warn(e); }
  }
}

function fsUsage() {
  let bytes = 0;
  for (const meta of Object.values(OS.fs.files)) bytes += new TextEncoder().encode(meta.content || '').length;
  for (const d of OS.fs.dirs) bytes += 32;
  return bytes;
}

function refreshFileManagers() {
  for (const fn of OS.fsListeners) {
    try { fn(); } catch (e) { console.warn(e); }
  }
}

/* ------------------------------------------------------------- windows/app */
const windowsLayer = $('#windowsLayer');
const startMenu = $('#startMenu');
const startAppsEl = $('#startApps');
const taskbarApps = $('#taskbarApps');
const osStatus = $('#osStatus');
const osStatusText = $('#osStatusText');
const tbMetrics = $('#tbMetrics');
const taskQsim = $('#taskQsim');
const taskClock = $('#taskClock');
const clockEl = $('#clock');
const bootEl = $('#boot');
const bootBar = $('#bootBar');
const bootStatus = $('#bootStatus');
const bootMeta = $('#bootMeta');
const toastEl = $('#toast');

const appRegistry = new Map();
let zTop = 20;
let focusedWin = null;
let toastTimer = null;
let clockTimer = null;
let schedulerTimer = null;

function toast(msg, kind = '') {
  toastEl.textContent = msg;
  toastEl.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.className = 'toast'; }, 2600);
}

function setStatus(text, kind = 'ok') {
  osStatusText.textContent = text;
  osStatus.className = `pill ${kind === 'ok' ? '' : kind}`;
}

function updateClock() {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const time = `${hh}:${mm}:${ss}`;
  if (clockEl) clockEl.textContent = time;
  if (taskClock) taskClock.textContent = `${hh}:${mm}`;
}

function updateTaskMetrics() {
  const used = OS.processes.reduce((a, p) => a + (p.mem || 0), 0);
  const memPct = clamp(used / OS_MEM, 0, 1);
  const cpu = clamp(Math.round(8 + (OS.tickId % 9) * 4 + memPct * 22 + (QMIN.last ? 6 : 0)), 0, 99);
  if (tbMetrics) tbMetrics.textContent = `cpu ${cpu}% · mem ${(used / (1024 * 1024)).toFixed(3)} / ${(OS_MEM / (1024 * 1024)).toFixed(0)} MB`;
  if (taskQsim) {
    if (OS.dual) {
      const dt = Math.max(QMIN.last ? QMIN.last.dt : 0, QMIN2.last ? QMIN2.last.dt : 0);
      const multi = OS.lastMulti;
      taskQsim.textContent = multi
        ? `A ${QMIN.calls} · B ${QMIN2.calls} · ${multi.passes}p · ${multi.dispatches}d · ${fmtMs(dt)}`
        : `A ${QMIN.calls} · B ${QMIN2.calls} · ${fmtMs(dt)}`;
    } else {
      taskQsim.textContent = `${QMIN.calls} calls · ${fmtMs(QMIN.last ? QMIN.last.dt : 0)}`;
    }
  }
}

function renderTaskbar() {
  if (!taskbarApps) return;
  taskbarApps.innerHTML = OS.windows
    .map((w) => {
      const active = focusedWin === w && !w.minimized;
      const mini = w.minimized ? ' minimized' : '';
      return `<button class="task-app${active ? ' active' : ''}${w.app.kind === 'shell' ? '' : ' other'}${mini}" data-win="${w.id}" title="${esc(w.app.label || w.app.name)}" aria-label="${esc(w.app.label || w.app.name)}">
        <span class="ta-dot"></span><span>${esc(w.app.label || w.app.name)}</span>
      </button>`;
    })
    .join('');
  updateTaskMetrics();
}

function focusWindow(win) {
  if (!win) return;
  if (win.minimized) {
    win.minimized = false;
    win.el.classList.remove('minimized');
  }
  updateWindowLabels();
  for (const w of OS.windows) w.el.classList.toggle('focused', w === win);
  focusedWin = win;
  zTop += 1;
  win.el.style.zIndex = String(zTop);
  renderTaskbar();
  if (typeof win.onFocus === 'function') {
    try { win.onFocus(); } catch (e) { /* ignore */ }
  }
}

function minimizeWindow(win) {
  if (!win) return;
  win.minimized = true;
  win.el.classList.add('minimized');
  if (focusedWin === win) focusedWin = null;
  renderTaskbar();
}

function removeWindow(win) {
  if (!win) return;
  const i = OS.windows.indexOf(win);
  if (i >= 0) OS.windows.splice(i, 1);
  if (win.el && win.el.parentNode) win.el.parentNode.removeChild(win.el);
  if (focusedWin === win) focusedWin = null;
  if (OS.qminskyApp === win.app) OS.qminskyApp = null;
  if (OS.sysinfoApp === win.app) OS.sysinfoApp = null;
  renderTaskbar();
  saveWorkspace();
}

const WORKSPACE_KEY = 'qminsky_workspace_v1';

function snapshotWorkspace() {
  return OS.windows.map((w) => {
    const r = w.el.getBoundingClientRect();
    let url = null;
    // The address bar is the authoritative current URL: it is updated when a
    // navigation is started, before the async page load finishes.  Reading
    // getCurrent() first could snapshot the pre-navigation/default URL and
    // persist the wrong target after a restore.
    const urlInput = w.el && w.el.querySelector('[data-url]');
    if (urlInput && /^https?:\/\/.+/i.test(urlInput.value)) url = urlInput.value;
    if (!url) {
      try { url = w.app && w.app.getCurrent ? w.app.getCurrent().url : null; } catch (e) { url = null; }
    }
    if (!url && w.app && w.app.siteUrl) url = w.app.siteUrl;
    let st = null;
    try { st = w.app && w.app.getCurrent ? w.app.getCurrent() : null; } catch (e) { st = null; }
    const hist = st && Array.isArray(st.history) && st.history.length ? st.history.slice(-200) : null;
    const hscrolls = st && Array.isArray(st.historyScrolls) && st.historyScrolls.length ? st.historyScrolls.slice(-200) : null;
    return {
      name: w.app.name,
      winId: w.id,
      url,
      scrollX: st && Number.isFinite(st.scrollX) ? Math.round(st.scrollX) : null,
      scrollY: st && Number.isFinite(st.scrollY) ? Math.round(st.scrollY) : null,
      history: hist,
      historyIndex: hist && st && Number.isFinite(st.index) ? Math.max(0, Math.min(hist.length - 1, st.index)) : null,
      historyScrolls: hscrolls && hist && hscrolls.length === hist.length ? hscrolls : null,
      historyKey: st && typeof st.historyKey === 'string' ? st.historyKey : null,
      // App-specific window state (editor buffer/path, terminal cwd/history).
      // Apps opt in with a getState/setState pair; browser windows return null.
      state: w.app && typeof w.app.getState === 'function' ? w.app.getState() : null,
      left: Math.round(r.left),
      top: Math.round(r.top),
      width: Math.round(r.width),
      height: Math.round(r.height),
      maximized: !!w.maximized,
      minimized: !!w.minimized,
    };
  });
}

var workspaceRestoreGuardUntil = 0;

function saveWorkspace(force) {
  // While a restore is creating its windows, live browser apps may still be
  // at their pre-restore scroll (or y=0) and would overwrite the restored
  // snapshot with a transient state.  Suppress those autosaves for a few
  // seconds; the restore itself forces one final write from the snapshot.
  if (!force && Date.now() < workspaceRestoreGuardUntil) return;
  try {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({ savedAt: Date.now(), windows: snapshotWorkspace() }));
  } catch (e) {
    console.warn('qminsky: workspace save failed', e);
  }
}

function restoreWorkspace() {
  let data = null;
  try {
    data = JSON.parse(localStorage.getItem(WORKSPACE_KEY) || 'null');
  } catch (e) {
    return;
  }
  // Ignore transient autosaves from the pre-restore windows; the final write
  // below is forced and comes from the snapshot, not the live y=0 state.
  workspaceRestoreGuardUntil = Date.now() + 3000;
  if (!data || !Array.isArray(data.windows) || !data.windows.length) {
    saveWorkspace(true);
    return;
  }
  const shellWs = data.windows.find((w) => w.name === 'shell');
  // Replace windows from a previous restore instead of skipping them.  The
  // saved winId is an identity for restore, not a live window; leaving the
  // old restored windows in place makes a second restore duplicate the
  // browser windows and silently ignore their snapshots.
  const savedIds = new Set(data.windows.map((w) => w.winId).filter((id) => id != null));
  for (const old of OS.windows.slice()) {
    if (old.app && old.app.name === 'shell') continue;
    if (old._restoreId != null || (old.id != null && savedIds.has(old.id))) {
      try { if (old.app && typeof old.app.destroy === 'function') old.app.destroy(); } catch (e) {}
      removeWindow(old);
    }
  }
  if (shellWs && OS.shells[0] && OS.shells[0].win) {
    const w = OS.shells[0].win;
    if (shellWs.maximized) w.toggleMaximize();
    else w.place({ left: shellWs.left, top: shellWs.top, width: shellWs.width, height: shellWs.height });
  }
  for (const ws of data.windows) {
    if (ws.name === 'shell') {
      // The boot shell is the live shell; restore its app state (cwd/history)
      // on it instead of skipping it, which used to drop the restored cwd.
      const sw = OS.shells[0] && OS.shells[0].win;
      if (sw && ws.winId != null) sw._restoreId = ws.winId;
      if (sw && ws.state && sw.app && typeof sw.app.setState === 'function') {
        try { sw.app.setState(ws.state); } catch (e) { console.warn('qminsky: workspace restore state failed for', ws.name, e); }
      } else if (!sw) {
        const win = launch('shell', { force: true, persist: false });
        if (win) {
          win._restoreId = ws.winId;
          ws.winId = win.id;
          win._restoreId = win.id;
          if (ws.state && win.app && typeof win.app.setState === 'function') {
            try { win.app.setState(ws.state); } catch (e) { console.warn('qminsky: workspace restore state failed for', ws.name, e); }
          }
        }
      }
      continue;
    }
    // Restore every window, including multiple instances of the same app.
    // The window id (not the app name) identifies a restored window so
    // e.g. two Browser (SVL) windows do not suppress each other.
    if (ws.winId && OS.windows.some((w) => w._restoreId === ws.winId)) continue;
    try {
      let url = ws.url;
      if (!url && ws.name && ws.name.indexOf('site:') === 0) {
        const def = appRegistry.get(ws.name);
        if (def && def.siteUrl) url = def.siteUrl;
      }
      const opts = { left: ws.left, top: ws.top, width: ws.width, height: ws.height, force: true, persist: false };
      if (url) opts.url = url;
      if (Number.isFinite(ws.scrollX) && Number.isFinite(ws.scrollY)) {
        opts.scroll = { x: ws.scrollX, y: ws.scrollY };
      }
      if (Array.isArray(ws.history) && ws.history.length) {
        opts.history = ws.history;
        opts.historyIndex = Number.isFinite(ws.historyIndex) ? ws.historyIndex : ws.history.length - 1;
        if (Array.isArray(ws.historyScrolls)) opts.historyScrolls = ws.historyScrolls;
        if (typeof ws.historyKey === 'string' && ws.historyKey) opts.historyKey = ws.historyKey;
      }
      const win = launch(ws.name, opts);
      if (win) {
        // Persist the restored entry with the live window id so a reload
        // keeps the same identity, while _restoreId marks it as a restored
        // instance for cleanup on the next restore.
        win._restoreId = ws.winId;
        ws.winId = win.id;
        win._restoreId = win.id;
        // Restore app-specific state (editor buffer/path, terminal cwd/history).
        if (ws.state && win.app && typeof win.app.setState === 'function') {
          try { win.app.setState(ws.state); } catch (e) { console.warn('qminsky: workspace restore state failed for', ws.name, e); }
        }
        // The snapshot's top-level scroll can lag behind its per-URL history
        // entries (the browser app may have y=0 while historyScrolls[index]
        // already holds the restored position).  Normalize from the history
        // entry so the final snapshot has a consistent current scroll.
        if (Array.isArray(ws.historyScrolls) && Array.isArray(ws.history) &&
            Number.isFinite(ws.historyIndex) && ws.historyIndex >= 0 &&
            ws.historyIndex < ws.historyScrolls.length) {
          const hs = ws.historyScrolls[ws.historyIndex];
          if (hs && Number.isFinite(hs.y)) ws.scrollY = hs.y;
          if (hs && Number.isFinite(hs.x)) ws.scrollX = hs.x;
        }
        if (ws.maximized) win.toggleMaximize();
      }
    } catch (e) {
      console.warn('qminsky: workspace restore failed for', ws.name, e);
    }
  }
  // Persist the restored snapshot with the live window ids immediately.  The
  // browser apps apply their saved scrolls asynchronously after launch, so
  // saving from the snapshot (not the still-at-top live state) keeps the
  // workspace correct before a reload.
  data.savedAt = Date.now();
  // Write the normalized snapshot itself (not the live windows, which may
  // still report y=0 before the browser app applies its restored scroll),
  // and keep the guard active so transient autosaves cannot overwrite it.
  try { localStorage.setItem(WORKSPACE_KEY, JSON.stringify(data)); } catch (e) {}
}

function tileWindow(dir) {
  const w = focusedWin;
  if (!w || w.minimized) return false;
  // Snap to the same rectangles dragging produces, so keyboard and pointer
  // can never disagree about where a window lives.
  const base = () => (w.snapRect ? (w.freeRect || w.currentRect()) : w.currentRect());
  if (dir === 'left' || dir === 'right') {
    if (w.maximized) w.toggleMaximize();
    w.snapTo(dir, base());
    return true;
  }
  if (dir === 'top') {
    if (w.maximized) { w.toggleMaximize(); return true; }
    w.snapTo('max', base());
    return true;
  }
  // bottom: undo a snap/maximize, otherwise tile the bottom corner
  if (w.maximized || w.snapRect) { w.restoreSnap(); return true; }
  const b = w.currentRect();
  w.snapTo((b.left + b.width / 2) < windowsLayer.clientWidth / 2 ? 'bl' : 'br', b);
  return true;
}

function installGlobalShortcuts() {
  window.addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    const mod = e.ctrlKey || e.metaKey;
    if (e.shiftKey && mod && e.key.toLowerCase() === 'n') return; // shell notifications panel owns Ctrl+Shift+N
    if (!mod) return;
    const key = e.key.toLowerCase();
    if (typing) return;
    if (key === 'arrowleft') { e.preventDefault(); tileWindow('left'); }
    else if (key === 'arrowright') { e.preventDefault(); tileWindow('right'); }
    else if (key === 'arrowup') { e.preventDefault(); tileWindow('top'); }
    else if (key === 'arrowdown') { e.preventDefault(); tileWindow('bottom'); }
    else if (key === 'w') { e.preventDefault(); if (focusedWin) closeWindow(focusedWin); }
    else if (key === 'm') { e.preventDefault(); if (focusedWin) minimizeWindow(focusedWin); }
    else if (key === 'n' || key === '`') { e.preventDefault(); launch('terminal'); }
    else if (key === 'q') { e.preventDefault(); launch('qminsky'); }
  });
}

function terminateProcess(pid, opts = {}) {
  const p = OS.processes.find((x) => x.pid === pid);
  if (!p) return false;
  if (p.pid <= 2 && !opts.force) {
    toast('refusing to kill the init/shell process', 'error');
    return false;
  }
  p.state = 'terminated';
  const win = OS.windows.find((w) => w.id === p.windowId);
  if (win) {
    removeWindow(win);
    if (win.app && win.app.destroy) {
      try { win.app.destroy(); } catch (e) { console.warn(e); }
    }
  } else if (p.app && p.app.destroy) {
    try { p.app.destroy(); } catch (e) { console.warn(e); }
  }
  p.app = null;
  return true;
}

function closeWindow(win) {
  if (!win || !win.el || win.el.parentNode !== windowsLayer) return;
  const app = win.app;
  if (app && app.proc && app.proc.state !== 'terminated') terminateProcess(app.proc.pid, { force: true });
  else if (app && app.destroy) {
    try { app.destroy(); } catch (e) { console.warn(e); }
  }
  removeWindow(win);
}

/* Keep windows clear of the desktop icon rail on wide screens. */
const desktopRail = () => {
  const w = windowsLayer.clientWidth;
  if (w >= 700) return 150;
  if (w >= 320) return 104;
  return 0;
};
const minWindowWidth = () => (desktopRail() ? 200 : 260);

const SNAP_BAND = 130;

function applyRect(el, r) {
  el.style.left = `${Math.round(r.left)}px`;
  el.style.top = `${Math.round(r.top)}px`;
  el.style.width = `${Math.round(r.width)}px`;
  el.style.height = `${Math.round(r.height)}px`;
}

// Snap rectangles live in window-layer coordinates (offsetLeft/offsetTop),
// so they stay correct even if the layer is not at the viewport origin.
function snapTarget(zone, layerW, layerH, rail) {
  const areaLeft = rail;
  const areaTop = 60;
  const areaW = Math.max(240, layerW - rail - 16);
  const areaH = Math.max(180, layerH - 108);
  const gap = 8;
  const halfW = (areaW - gap) / 2;
  const halfH = (areaH - gap) / 2;
  switch (zone) {
    case 'max':
      // Leave the desktop icon rail clear: a maximized window must not
      // bury the leftmost shortcuts (this used to start at x=12 and hide
      // them entirely behind the window).
      {
        const maxW = Math.max(240, layerW - rail - 24);
        const left = Math.min(rail + 12, Math.max(0, layerW - maxW - 12));
        return { left, top: 60, width: maxW, height: Math.max(240, layerH - 108) };
      }
    case 'left':
      return { left: areaLeft, top: areaTop, width: halfW, height: areaH };
    case 'right':
      return { left: areaLeft + halfW + gap, top: areaTop, width: halfW, height: areaH };
    case 'tl':
      return { left: areaLeft, top: areaTop, width: halfW, height: halfH };
    case 'tr':
      return { left: areaLeft + halfW + gap, top: areaTop, width: halfW, height: halfH };
    case 'bl':
      return { left: areaLeft, top: areaTop + halfH + gap, width: halfW, height: halfH };
    case 'br':
      return { left: areaLeft + halfW + gap, top: areaTop + halfH + gap, width: halfW, height: halfH };
    default:
      return null;
  }
}

// Zones hit while dragging: top edge maximizes, top band quarters,
// left/right edges halves. Layer-relative so it works at any viewport size.
function snapZoneAt(clientX, clientY, layerRect, layerW) {
  const x = clientX - layerRect.left;
  const y = clientY - layerRect.top;
  if (y < 34) return 'max';
  if (y < 34 + SNAP_BAND) return x < layerW / 2 ? 'tl' : 'tr';
  if (x < SNAP_BAND) return 'left';
  if (x > layerW - SNAP_BAND) return 'right';
  return null;
}

class Window {
  constructor(app, opts = {}) {
    this.id = ++OS.windowSeq;
    this.app = app;
    this.minimized = false;
    this.maximized = false;
    this.prevRect = null;
    this.onFocus = opts.onFocus || null;
    this.el = document.createElement('div');
    this.el.className = 'window';
    this.el.dataset.win = String(this.id);
    this.el.setAttribute('aria-label', `${app.label || app.name} window`);
    this.el.innerHTML = `
      <div class="titlebar">
        <div class="win-dots">
          <button class="win-dot min" type="button" title="Minimize" aria-label="Minimize window"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6h7" /></svg></button>
          <button class="win-dot max" type="button" title="Maximize" aria-label="Maximize or restore window"><svg viewBox="0 0 12 12" aria-hidden="true"><rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1" /></svg></button>
          <button class="win-dot close" type="button" title="Close" aria-label="Close window"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" /></svg></button>
        </div>
        <div class="win-title"><span style="color:var(--cyan);margin-right:6px">${esc(app.icon || '▪')}</span>${esc(app.label || app.name)}</div>
      </div>
      <div class="window-body"></div>
    `;
    this.body = this.el.querySelector('.window-body');
    this.titlebar = this.el.querySelector('.titlebar');
    /* In-app help: a ? button in the titlebar opens a panel with what the
       app does and how to drive it. It is per-window, so it never leaves
       the app's own frame. */
    this.helpBtn = document.createElement('button');
    this.helpBtn.className = 'win-help';
    this.helpBtn.type = 'button';
    this.helpBtn.textContent = '?';
    this.helpBtn.title = `Help: ${app.label || app.name}`;
    this.helpBtn.setAttribute('aria-label', `Help for ${app.label || app.name}`);
    this.titlebar.appendChild(this.helpBtn);
    this.helpBtn.addEventListener('click', (e) => { e.stopPropagation(); this.toggleHelp(); });
    this.makeHelpPanel();
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.helpPanel && !this.helpPanel.hidden) {
        e.stopPropagation();
        this.hideHelp();
      }
    });
    const handle = document.createElement('div');
    handle.className = 'resize-handle';
    handle.title = 'Resize window';
    handle.setAttribute('aria-label', 'Resize window');
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    this.el.appendChild(handle);
    this.resizeHandle = handle;
    this.makeControls();
    this.makeDraggable();
    this.makeResizable();
    this.el.addEventListener('pointerdown', () => focusWindow(this), true);
  }
  makeControls() {
    const min = this.el.querySelector('.win-dot.min');
    const max = this.el.querySelector('.win-dot.max');
    const close = this.el.querySelector('.win-dot.close');
    min.addEventListener('click', (e) => { e.stopPropagation(); minimizeWindow(this); });
    max.addEventListener('click', (e) => { e.stopPropagation(); this.toggleMaximize(); });
    close.addEventListener('click', (e) => { e.stopPropagation(); closeWindow(this); });
  }
  makeHelpPanel() {
    if (this.helpPanel) return;
    const panel = document.createElement('div');
    panel.className = 'app-help-panel';
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', `Help for ${this.app.label || this.app.name}`);
    panel.innerHTML =
      `<div class="ahp-head">` +
        `<span class="ahp-ico" aria-hidden="true">${esc(this.app.icon || '▪')}</span>` +
        `<strong>Help: ${esc(this.app.label || this.app.name)}</strong>` +
        `<button type="button" class="ahp-close" aria-label="Close help">×</button>` +
      `</div>` +
      `<div class="ahp-body"></div>`;
    this.el.appendChild(panel);
    this.helpPanel = panel;
    this.helpBody = panel.querySelector('.ahp-body');
    panel.querySelector('.ahp-close').addEventListener('click', (e) => { e.stopPropagation(); this.hideHelp(); });
  }

  toggleHelp() {
    if (!this.helpPanel) this.makeHelpPanel();
    if (!this.helpPanel.hidden) { this.hideHelp(); return; }
    /* Dynamic text passes through esc(); the row labels are static. */
    const html = appHelpRows(this.app.name, this.app).map(([k, v]) =>
      `<div class="ahp-row"><span class="ahp-k">${esc(k)}</span><p>${esc(v)}</p></div>`
    ).join('');
    this.helpBody.innerHTML = html;
    this.helpPanel.hidden = false;
    const close = this.helpPanel.querySelector('.ahp-close');
    if (close) close.focus();
  }

  hideHelp() {
    if (this.helpPanel) this.helpPanel.hidden = true;
  }

  currentRect() {
    return {
      left: this.el.offsetLeft,
      top: this.el.offsetTop,
      width: this.el.offsetWidth,
      height: this.el.offsetHeight,
    };
  }

  // Smart snapping: halves, quarters and maximize, with the pre-free rect
  // remembered so restore/undo returns exactly where the window came from.
  snapTo(zone, startRect) {
    const r = snapTarget(zone, windowsLayer.clientWidth, windowsLayer.clientHeight, desktopRail());
    if (!r) return;
    // Where the window sat before this drag (not mid-flight), so restore
    // puts it back where the user took it from.
    const base = startRect || this.currentRect();
    if (zone === 'max') {
      if (this.maximized) return;
      this.prevRect = base;
      this.maximized = true;
      this.el.classList.add('maximized');
      this.snapRect = null;
    } else {
      if (this.maximized) this.toggleMaximize();
      this.freeRect = base;
      this.snapRect = r;
      this.el.classList.remove('maximized');
    }
    // Let small quarters/halves win over the 300x190 window minima; the
    // minima come back when the window is restored or freed.
    this.el.style.minWidth = '0';
    this.el.style.minHeight = '0';
    applyRect(this.el, r);
    saveWorkspace();
  }

  restoreSnap() {
    if (this.maximized) { this.toggleMaximize(); return; }
    if (this.snapRect) {
      const r = this.freeRect || this.snapRect;
      applyRect(this.el, r);
      this.el.style.minWidth = '';
      this.el.style.minHeight = '';
      this.snapRect = null;
      this.freeRect = null;
      saveWorkspace();
    }
  }

  toggleMaximize() {
    if (this.maximized) {
      const r = this.prevRect || { left: 40, top: 80, width: 720, height: 480 };
      applyRect(this.el, r);
      this.el.style.minWidth = '';
      this.el.style.minHeight = '';
      this.maximized = false;
      this.prevRect = null;
      this.snapRect = null;
      this.freeRect = null;
      this.el.classList.remove('maximized');
    } else {
      if (!this.prevRect) this.prevRect = this.currentRect();
      this.maximized = true;
      this.snapRect = null;
      this.el.classList.add('maximized');
      this.el.style.minWidth = '0';
      this.el.style.minHeight = '0';
      applyRect(this.el, snapTarget('max', windowsLayer.clientWidth, windowsLayer.clientHeight, desktopRail()));
    }
    focusWindow(this);
    saveWorkspace();
  }

  makeDraggable() {
    let drag = null;
    const ensurePreview = () => {
      if (this.snapPreview) return this.snapPreview;
      if (!windowsLayer.__snapPreview) {
        windowsLayer.__snapPreview = document.createElement('div');
        windowsLayer.__snapPreview.className = 'snap-preview';
        // First child so windows paint above the ghost while dragging.
        windowsLayer.insertBefore(windowsLayer.__snapPreview, windowsLayer.firstChild);
      }
      this.snapPreview = windowsLayer.__snapPreview;
      return this.snapPreview;
    };
    const hidePreview = () => { if (this.snapPreview) this.snapPreview.hidden = true; };
    const is3D = () => {
      const d = document.querySelector('.desktop');
      return !!(d && d.classList.contains('d3d'));
    };

    this.titlebar.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      if (this.maximized) this.toggleMaximize();
      drag = {
        pointerId: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        left: this.el.offsetLeft,
        top: this.el.offsetTop,
        zone: null,
        moved: 0,
        startRect: this.currentRect(),
        layerRect: windowsLayer.getBoundingClientRect(),
      };
      this.el.classList.add('dragging');
      hidePreview();
      try { this.titlebar.setPointerCapture(e.pointerId); } catch (err) { /* synthetic/legacy */ }
      focusWindow(this);
    });
    this.titlebar.addEventListener('dblclick', (e) => {
      if (!e.target.closest('button')) this.toggleMaximize();
    });
    this.titlebar.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
      // Layout coordinates (offsetLeft/offsetTop), not viewport rects: the
      // layer can sit away from 0,0 and 3D mode transforms it.
      this.el.style.left = `${drag.left + dx}px`;
      this.el.style.top = `${drag.top + dy}px`;
      if (is3D()) { drag.zone = null; hidePreview(); return; }
      drag.zone = snapZoneAt(e.clientX, e.clientY, drag.layerRect, windowsLayer.clientWidth);
      const preview = ensurePreview();
      const r = drag.zone ? snapTarget(drag.zone, windowsLayer.clientWidth, windowsLayer.clientHeight, desktopRail()) : null;
      if (r) {
        preview.hidden = false;
        preview.style.left = `${r.left}px`;
        preview.style.top = `${r.top}px`;
        preview.style.width = `${r.width}px`;
        preview.style.height = `${r.height}px`;
      } else {
        preview.hidden = true;
      }
    });
    const end = (e) => {
      if (!drag) return;
      const zone = drag.zone;
      const startRect = drag.startRect;
      drag = null;
      this.el.classList.remove('dragging');
      try { this.titlebar.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      if (zone) {
        this.snapTo(zone, startRect);
      } else {
        // Free drop: clamp inside the desktop and forget any snap.
        const rail = desktopRail();
        const maxW = Math.max(rail, windowsLayer.clientWidth - rail - 8);
        const maxH = Math.max(48, windowsLayer.clientHeight - 110);
        const left = clamp(parseFloat(this.el.style.left) || 0, rail, maxW);
        const top = clamp(parseFloat(this.el.style.top) || 0, 48, maxH);
        applyRect(this.el, { left, top, width: this.el.offsetWidth, height: this.el.offsetHeight });
        this.el.style.minWidth = '';
        this.el.style.minHeight = '';
        this.snapRect = null;
        this.freeRect = null;
      }
      hidePreview();
      saveWorkspace();
    };
    this.titlebar.addEventListener('pointerup', end);
    this.titlebar.addEventListener('pointercancel', end);
  }
  makeResizable() {
    const handle = this.resizeHandle;
    let drag = null;
    const start = (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      const r = this.el.getBoundingClientRect();
      drag = { x: e.clientX, y: e.clientY, w: r.width, h: r.height, left: r.left, top: r.top };
      try { handle.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      e.preventDefault();
      focusWindow(this);
    };
    const move = (e) => {
      if (!drag) return;
      const rail = desktopRail();
      const minW = minWindowWidth();
      const w = clamp(drag.w + e.clientX - drag.x, minW, windowsLayer.clientWidth - rail - 8);
      const h = clamp(drag.h + e.clientY - drag.y, 180, windowsLayer.clientHeight - 96);
      const left = clamp(drag.left, rail, windowsLayer.clientWidth - w - 8);
      const top = clamp(drag.top, 48, windowsLayer.clientHeight - h - 48);
      this.el.style.width = `${w}px`;
      this.el.style.height = `${h}px`;
      this.el.style.left = `${left}px`;
      this.el.style.top = `${top}px`;
    };
    const end = (e) => {
      if (!drag) return;
      drag = null;
      try { handle.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      saveWorkspace();
    };
    handle.addEventListener('pointerdown', start);
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }
  place(opts = {}) {
    const rail = desktopRail();
    const minW = minWindowWidth();
    const maxW = Math.max(minW, windowsLayer.clientWidth - rail - 24);
    const w = clamp(opts.width || this.app.defaultWidth || 720, minW, maxW);
    const h = clamp(opts.height || this.app.defaultHeight || 480, 220, windowsLayer.clientHeight - 110);
    const off = (OS.windowSeq % 5 - 2) * 22;
    this.el.style.width = `${w}px`;
    this.el.style.height = `${h}px`;
    this.el.style.left = `${clamp(opts.left != null ? opts.left : (windowsLayer.clientWidth - w) / 2 + off, rail, windowsLayer.clientWidth - w - 12)}px`;
    this.el.style.top = `${clamp(opts.top != null ? opts.top : 72 + (OS.windowSeq % 4) * 16, 52, windowsLayer.clientHeight - h - 12)}px`;
  }
  open(opts = {}) {
    if (!OS.windows.includes(this)) OS.windows.push(this);
    windowsLayer.appendChild(this.el);
    this.place(opts);
    if (typeof this.app.mount === 'function') {
      // One app's mount must not take down the desktop: contain the throw,
      // keep the window closable, and tell the user which app failed.
      try {
        this.app.mount(this.body, this);
      } catch (err) {
        this.mountError = err;
        this.renderCrash(err);
      }
    }
    this.onFocus = this.app.onFocus || null;
    focusWindow(this);
    renderTaskbar();
    updateWindowLabels();
    return this;
  }

  renderCrash(err) {
    const label = this.app.label || this.app.name || 'App';
    const msg = (err && (err.message || String(err))) || 'unknown error';
    this.body.innerHTML = '';
    const card = document.createElement('div');
    card.className = 'win-crash';
    const icon = document.createElement('div');
    icon.className = 'win-crash-icon';
    icon.textContent = '⚠';
    const body = document.createElement('div');
    body.className = 'win-crash-body';
    const title = document.createElement('div');
    title.className = 'win-crash-title';
    title.textContent = label + ' failed to start';
    const p = document.createElement('p');
    p.className = 'win-crash-msg';
    p.textContent = msg;
    body.appendChild(title);
    body.appendChild(p);
    const stack = err && err.stack ? String(err.stack).split('\n').slice(0, 5).join('\n') : '';
    if (stack) {
      const pre = document.createElement('pre');
      pre.className = 'win-crash-stack';
      pre.textContent = stack;
      body.appendChild(pre);
    }
    const btn = document.createElement('button');
    btn.className = 'btn';
    btn.textContent = 'Close window';
    btn.addEventListener('click', () => closeWindow(this));
    body.appendChild(btn);
    card.appendChild(icon);
    card.appendChild(body);
    this.body.appendChild(card);
    console.error('app mount failed:', this.app && this.app.name, err);
    try {
      if (typeof notify === 'function') notify('App failed to start', label + ': ' + msg, 'bad');
    } catch (e) { /* notification is best-effort */ }
    try {
      if (window.QMSAudit && typeof window.QMSAudit.append === 'function') {
        window.QMSAudit.append('os.app-crash', { actor: 'os', process: this.app && this.app.name, error: msg }, [], []);
      }
    } catch (e) { /* audit is best-effort */ }
  }
}

function layoutWindows() {
  if (typeof OS === 'undefined' || !OS.windows || !windowsLayer) return;
  const w = windowsLayer.clientWidth;
  const h = windowsLayer.clientHeight;
  if (w <= 0 || h <= 0) return;
  OS.windows.forEach((win) => {
    if (!win.el || win.el.classList.contains('minimized')) return;
    const w = windowsLayer.clientWidth;
    const h = windowsLayer.clientHeight;
    if (win.maximized) {
      // A maximized window must track the desktop even if the shell was resized
      // after it was maximized (embedded views often start small and grow).
      const lw = windowsLayer.clientWidth;
      const lh = windowsLayer.clientHeight;
      win.el.style.width = `${Math.max(360, lw - 24)}px`;
      win.el.style.height = `${Math.max(240, lh - 108)}px`;
      win.el.style.left = '12px';
      win.el.style.top = '60px';
      return;
    }
    const curW = parseFloat(win.el.style.width) || win.app.defaultWidth || 720;
    const curH = parseFloat(win.el.style.height) || win.app.defaultHeight || 480;
    const rail = desktopRail();
    const minW = minWindowWidth();
    const nw = clamp(curW, minW, w - rail - 24);
    const nh = clamp(curH, 190, h - 110);
    win.el.style.width = `${nw}px`;
    win.el.style.height = `${nh}px`;
    win.el.style.left = `${clamp(parseFloat(win.el.style.left) || (w - nw) / 2, rail, Math.max(rail, w - nw - 8))}px`;
    win.el.style.top = `${clamp(parseFloat(win.el.style.top) || 72, 52, Math.max(52, h - nh - 12))}px`;
  });
}
window.addEventListener('resize', layoutWindows);
// The browser viewport can change without a window resize event (emulation,
// mobile URL-bar collapse, split-screen).  Re-clamp windows when the desktop
// layer resizes so no window is left wider or taller than its screen.  The
// interval is a cheap backstop for environments that throttle observers.
let lastLayoutW = 0, lastLayoutH = 0;
function layoutViewport() {
  const w = windowsLayer.clientWidth, h = windowsLayer.clientHeight;
  if (w === lastLayoutW && h === lastLayoutH) return;
  lastLayoutW = w; lastLayoutH = h;
  layoutWindows();
}
window.addEventListener('resize', layoutViewport);
if ('ResizeObserver' in window) {
  let layoutTimer = 0;
  const layerRO = new ResizeObserver(() => {
    if (layoutTimer) clearTimeout(layoutTimer);
    layoutTimer = setTimeout(() => { layoutTimer = 0; layoutViewport(); }, 80);
  });
  layerRO.observe(windowsLayer);
}
setInterval(layoutViewport, 500);

function launch(name, opts = {}) {
  const def = appRegistry.get(name);
  if (!def) return null;
  if (OS.processes.some((p) => p.app && p.app.name === name && p.state !== 'terminated' && !opts.force)) {
    const existing = OS.windows.find((w) => w.app && w.app.name === name && !w.minimized);
    if (existing) { focusWindow(existing); return existing; }
  }
  const app = def.create(opts);
  if (!app || typeof app !== 'object') {
    console.error('app create failed:', name);
    return null;
  }
  const proc = makeProcess({
    name: def.label,
    kind: def.kind || name,
    app,
    priority: def.priority || 0,
    mem: def.baseMem || 500,
  });
  app.proc = proc;
  app.name = name;
  app.label = def.label;
  app.icon = def.icon;
  const win = new Window(app, opts).open(opts);
  proc.windowId = win.id;
  app.win = win;
  if (name === 'qminsky') OS.qminskyApp = app;
  if (name === 'sysinfo') OS.sysinfoApp = app;
  renderTaskbar();
  if (opts.persist !== false) saveWorkspace();
  return win;
}

function makeProcess({ name, kind, app, priority = 0, mem = 500 }) {
  // Invariant: a pid identifies exactly one process.  Advance past any pid that
  // is still live rather than trusting the counter, and record a collision so a
  // silent duplicate cannot reach the scheduler (which counts by pid).
  const live = new Set((OS.processes || []).filter((q) => q && q.state !== 'terminated').map((q) => q.pid));
  let pid = OS.pidSeq + 1;
  while (live.has(pid)) { pid += 1; OS.pidCollisions = (OS.pidCollisions || 0) + 1; }
  OS.pidSeq = pid;
  const p = {
    pid,
    name,
    kind,
    state: 'ready',
    priority,
    mem,
    cpu: 0,
    ticks: 0,
    lastTick: 0,
    windowId: 0,
    app,
  };
  OS.processes.push(p);
  return p;
}

function killProcess(pid, opts = {}) {
  return terminateProcess(pid, opts);
}

/* ------------------------------------------------------------- boot UI */
function setBoot(pct, msg, meta) {
  if (bootBar) bootBar.style.width = `${clamp(pct, 0, 1) * 100}%`;
  if (bootStatus) bootStatus.textContent = msg;
  if (bootMeta) bootMeta.textContent = meta || '';
}

function startClock() {
  updateClock();
  if (clockTimer) clearInterval(clockTimer);
  clockTimer = setInterval(updateClock, 1000);
}

function startScheduler() {
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = setInterval(() => schedulerTick(++OS.tickId), 100);
}

/* ------------------------------------------------------------- shell */
function tokenize(s) {
  const out = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) quote = null;
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (/\s/.test(c)) {
      if (cur) { out.push(cur); cur = ''; }
    } else {
      cur += c;
    }
  }
  if (cur) out.push(cur);
  return out;
}

// Split a command at the first unquoted > or >>, respecting quotes.
function splitRedirect(s) {
  let quote = null, esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (esc) { esc = false; continue; }
    if (c === '\\' && quote !== "'") { esc = true; continue; }
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '\'' || c === '"') { quote = c; continue; }
    if (c === '>') {
      const append = s[i + 1] === '>';
      let j = i + (append ? 2 : 1);
      while (j < s.length && /\s/.test(s[j])) j++;
      return { before: s.slice(0, i), append, path: s.slice(j).trim() };
    }
  }
  return null;
}

const SHELL_ALIAS_KEY = 'qminsky_shell_aliases_v1';
const SHELL_ENV_KEY = 'qminsky_shell_env_v1';

function shellLoadJSON(key) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || 'null');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (e) { return {}; }
}

function shellSaveJSON(key, v) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* best effort */ }
}

// Split a command line on unquoted '|'.
function splitPipes(s) {
  const out = [];
  let cur = '';
  let quote = null;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (esc) { cur += c; esc = false; continue; }
    if (c === '\\' && quote !== "'") { cur += c; esc = true; continue; }
    if (quote) { cur += c; if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === '|') { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter((x, idx, arr) => x.length || arr.length === 1);
}

function endsWithBackground(s) {
  let quote = null;
  let esc = false;
  let lastSig = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (esc) { esc = false; lastSig = c; continue; }
    if (c === '\\' && quote !== "'") { esc = true; continue; }
    if (quote) { if (c === quote) quote = null; lastSig = c; continue; }
    if (c === '"' || c === "'") { quote = c; lastSig = c; continue; }
    if (!/\s/.test(c)) lastSig = c;
  }
  return lastSig === '&';
}

const ASYNC_MARKERS = ['__qnnAsync', '__llmAsync', '__hybridAsync', '__pyAsync', '__gitAsync',
  '__sleepAsync', '__fgAsync', '__pipeAsync', '__hashAsync', '__diffAsync', '__timeAsync',
  '__tpAsync', '__attestAsync'];

function isAsyncMarker(o) {
  return !!o && typeof o === 'object' && ASYNC_MARKERS.some((k) => o[k]);
}

function stdinLines(stdin) {
  if (stdin == null) return [];
  const t = String(stdin);
  return t.length ? t.replace(/\n$/, '').split('\n') : [];
}

function commandInput(tokens, sh, stdin, from = 1) {
  const files = tokens.slice(from).filter((a) => !a.startsWith('-'));
  if (!files.length) return { lines: stdinLines(stdin), files: [] };
  const out = [];
  for (const f of files) {
    const p = normalizePath(f, sh.cwd);
    const text = readFile(p);
    if (text == null) throw new Error(`${f}: no such file`);
    out.push(...(text.length ? text.replace(/\n$/, '').split('\n') : []));
  }
  return { lines: out, files };
}

class Shell {
  constructor({ cwd = '/', history = [] } = {}) {
    this.cwd = normalizePath(cwd, '/');
    this.history = history.slice();
    this.historyIdx = this.history.length;
    this.proc = null;
    this.pid = 0;
    this.win = null;
    this.output = null;
    this.input = null;
    this.onFocus = null;
    this.aliases = shellLoadJSON(SHELL_ALIAS_KEY);
    this.env = shellLoadJSON(SHELL_ENV_KEY);
    this.jobs = [];
    this.jobSeq = 0;
    this.lastMarker = null;
    this.cancelled = false;
    this.histSearch = this.history.length;
    this.histQuery = '';
  }
  prompt() { return `qminsky:${this.cwd}$ `; }
  getState() {
    return { cwd: this.cwd, history: this.history.slice(-120) };
  }
  setState(st) {
    if (!st) return;
    if (typeof st.cwd === 'string') this.cwd = normalizePath(st.cwd, '/');
    if (Array.isArray(st.history)) {
      this.history = st.history.slice(-120);
      this.historyIdx = this.history.length;
    }
    if (this.promptEl) this.promptEl.textContent = this.prompt();
  }
  mount(body, win) {
    this.win = win;
    body.innerHTML = `
      <div class="terminal">
        <div class="terminal-output"></div>
        <div class="terminal-input-row">
          <span class="terminal-prompt"></span>
          <input class="terminal-input" autocomplete="off" spellcheck="false" aria-label="QMinSky shell command" />
          <span class="terminal-hint">Enter run · ↑ history · clear</span>
        </div>
      </div>
    `;
    this.output = $('.terminal-output', body);
    this.input = $('.terminal-input', body);
    this.promptEl = $('.terminal-prompt', body);
    this.promptEl.textContent = this.prompt();
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    body.addEventListener('pointerdown', () => this.input.focus());
    this.onFocus = () => this.input.focus();
    if (win) win.onFocus = () => this.input.focus();
    this.printWelcome();
    this.input.focus();
  }
  printWelcome() {
    this.printLine('QMinSky OS 1.0 — browser VM · qsim scheduler · qminsky control plane', 'ok');
    this.printLine('Type help for commands. The qsim is a classical SVL/WASM statevector simulator, not hardware.', 'dim');
    this.printLine('Files persist in localStorage. Try: qgrep quantum · qsim · qnn train · qnn text · python · pip · help', 'dim');
    this.printLine('');
  }
  printLine(text, cls = 'out') {
    if (!this.output) return;
    const d = document.createElement('div');
    d.className = `term-line ${cls}`;
    d.textContent = text;
    this.output.appendChild(d);
    this.output.scrollTop = this.output.scrollHeight;
  }
  onKey(e) {
    if (e.ctrlKey && (e.key === 'c' || e.key === 'C')) {
      e.preventDefault();
      const pending = this.input.value;
      this.input.value = '';
      if (pending) this.printLine(this.prompt() + pending, 'cmd');
      this.printLine('^C', 'dim');
      this.cancelled = true;
      for (const job of this.jobs) if (job.status === 'running') job.status = 'cancelled';
      this.input.focus();
      return;
    }
    if (e.ctrlKey && (e.key === 'l' || e.key === 'L')) {
      e.preventDefault();
      this.output.innerHTML = '';
      return;
    }
    if (e.ctrlKey && (e.key === 'r' || e.key === 'R')) {
      e.preventDefault();
      this.reverseSearch();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      this.complete();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const line = this.input.value;
      this.input.value = '';
      if (!line.trim()) { this.input.focus(); return; }
      this.printLine(this.prompt() + line, 'cmd');
      this.history.push(line);
      if (this.history.length > 200) this.history.shift();
      this.historyIdx = this.history.length;
      this.histSearch = this.history.length;
      this.histQuery = '';
      if (line.trim() === 'clear') {
        this.output.innerHTML = '';
      } else {
        const out = this.execute(line);
        for (const l of out) this.printLine(l.text, l.cls || 'out');
      }
      this.input.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      this.histSearch = this.history.length;
      if (this.historyIdx > 0) {
        this.historyIdx -= 1;
        this.input.value = this.history[this.historyIdx] || '';
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.histSearch = this.history.length;
      if (this.historyIdx < this.history.length - 1) {
        this.historyIdx += 1;
        this.input.value = this.history[this.historyIdx] || '';
      } else {
        this.historyIdx = this.history.length;
        this.input.value = '';
      }
    }
  }

  reverseSearch() {
    const q = this.input.value.trim() || this.histQuery || '';
    if (!q) {
      this.printLine('(reverse-i-search) type a query, then Ctrl-R', 'dim');
      return;
    }
    this.histQuery = q;
    let i = Math.min(this.histSearch, this.history.length) - 1;
    while (i >= 0) {
      if (this.history[i].includes(q)) {
        this.histSearch = i;
        this.input.value = this.history[i];
        try { this.input.setSelectionRange(this.history[i].length, this.history[i].length); } catch (e) { /* ignore */ }
        return;
      }
      i -= 1;
    }
    this.printLine(`(reverse-i-search '${q}') no earlier match`, 'dim');
  }

  complete() {
    const val = this.input.value;
    const caret = this.input.selectionStart == null ? val.length : this.input.selectionStart;
    if (caret !== val.length) return;
    const m = /([^\s]*)$/.exec(val);
    const frag = m ? m[1] : '';
    const head = val.slice(0, val.length - frag.length);
    const trimmed = head.trim();
    let cands = [];
    if (!trimmed) {
      cands = Object.keys(OS.commands).filter((c) => c.startsWith(frag)).sort();
    } else {
      const toks = tokenize(trimmed);
      if (toks[0] === 'git' && toks.length === 1) {
        cands = ['add', 'branch', 'cat-file', 'checkout', 'commit', 'diff', 'help', 'init',
          'log', 'ls-files', 'ls-tree', 'merge', 'rev-parse', 'rm', 'show', 'status',
          'switch', 'tag'];
      } else if (toks[0] === 'man' && toks.length === 1) {
        cands = Object.keys(HELP).filter((n) => n.startsWith(frag)).sort();
      } else if (toks[0] === 'alias' && toks.length === 1) {
        cands = Object.keys(this.aliases).filter((n) => n.startsWith(frag)).sort();
      } else {
        cands = this.pathCandidates(frag);
      }
    }
    if (!cands.length) return;
    let cp = cands[0];
    for (const c of cands) {
      while (cp && !c.startsWith(cp)) cp = cp.slice(0, -1);
    }
    const prefix = head + cp;
    if (cands.length === 1) {
      this.input.value = prefix + (cp.endsWith('/') ? '' : ' ');
    } else if (cp.length > frag.length) {
      this.input.value = prefix;
    } else {
      this.printLine(this.prompt() + val, 'cmd');
      this.printLine(cands.join('   '), 'dim');
    }
    try { this.input.setSelectionRange(this.input.value.length, this.input.value.length); } catch (e) { /* ignore */ }
  }

  pathCandidates(frag) {
    const slash = frag.lastIndexOf('/');
    const dirPart = slash >= 0 ? frag.slice(0, slash + 1) : '';
    const base = slash >= 0 ? frag.slice(slash + 1) : frag;
    const absDir = normalizePath(dirPart || '.', this.cwd);
    let entries = [];
    try { entries = listDir(absDir); } catch (e) { return []; }
    return entries
      .filter((e) => e.name.startsWith(base))
      .map((e) => dirPart + e.name + (e.type === 'dir' ? '/' : ''))
      .sort();
  }

  expandVars(raw) {
    return String(raw)
      .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, n) => (this.env[n] != null ? this.env[n] : ''))
      .replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, n) => (this.env[n] != null ? this.env[n] : ''));
  }

  resolveAlias(raw) {
    const m = /^(\S+)([\s\S]*)$/.exec(raw);
    if (!m) return raw;
    const name = tokenize(m[1])[0];
    if (this.aliases[name]) return this.aliases[name] + m[2];
    return raw;
  }

  captureShell(caps) {
    const ctx = Object.create(this);
    ctx.printLine = (text, cls) => caps.push({ text: String(text), cls: cls || 'out' });
    ctx.__piped = true;
    return ctx;
  }

  runSegment(text, auditRaw, t0, stdin, finalStage, shCtx) {
    let cmdPart = String(text || '').trim();
    let redirectPath = null;
    let append = false;
    const redir = splitRedirect(cmdPart);
    if (redir) {
      cmdPart = redir.before.trim();
      redirectPath = normalizePath(redir.path, (shCtx || this).cwd);
      append = redir.append;
      if (!redir.path) return { lines: [{ text: 'qminsky: redirection target missing', cls: 'err' }] };
    }
    const tokens = tokenize(cmdPart);
    if (!tokens.length) return { lines: [] };
    const cmd = tokens[0];
    let handler = OS.commands[cmd];
    if (!handler && QMS_consoleScripts[cmd]) {
      handler = qmsMakeConsoleHandler(QMS_consoleScripts[cmd]);
      OS.commands[cmd] = handler;
      QMS_consoleOwned[cmd] = true;
    }
    if (!handler) return { lines: [{ text: `qminsky: ${cmd}: command not found (try help)`, cls: 'err' }] };
    let out;
    try {
      out = handler(tokens, shCtx || this, redirectPath, append, stdin) || [];
    } catch (err) {
      return { lines: [{ text: `qminsky: ${err && err.message ? err.message : err}`, cls: 'err' }] };
    }
    if (isAsyncMarker(out)) return { marker: out, redirectPath, append };
    const lines = Array.isArray(out) ? out : [{ text: String(out), cls: 'out' }];
    if (redirectPath) {
      const text = lines.map((l) => l.text).join('\n') + (lines.length ? '\n' : '');
      try {
        writeFile(redirectPath, text, append);
      } catch (err) {
        return { lines: [{ text: `qminsky: ${err && err.message ? err.message : err}`, cls: 'err' }] };
      }
      return { lines: [{ text: `[wrote ${redirectPath}]`, cls: 'ok' }], redirectPath, append, redirected: true };
    }
    return { lines, redirectPath, append };
  }

  runPipeline(segs, auditRaw, t0) {
    let stdin = null;
    for (let i = 0; i < segs.length; i++) {
      const last = i === segs.length - 1;
      if (last) {
        const r = this.runSegment(segs[i], auditRaw, t0, stdin, true, this);
        return r.marker ? { marker: r.marker, redirectPath: r.redirectPath } : r;
      }
      const caps = [];
      const ctx = this.captureShell(caps);
      const r = this.runSegment(segs[i], auditRaw, t0, stdin, false, ctx);
      if (r.marker) {
        if (!r.marker.done) {
          return { lines: [{ text: `qminsky: cannot pipe an async command ('${tokenize(segs[i])[0]}')`, cls: 'err' }] };
        }
        this.finishPipelineAsync(segs, i, caps, r.marker, stdin, auditRaw, t0);
        return { started: true };
      }
      const lines = caps.concat(r.lines || []).filter((l) => (l.cls || 'out') !== 'err');
      stdin = lines.map((l) => l.text).join('\n') + (lines.length ? '\n' : '');
      for (const l of caps.concat(r.lines || [])) if (l.cls === 'err') this.printLine(l.text, 'err');
    }
    return { lines: [] };
  }

  finishPipelineAsync(segs, at, caps, marker, stdin, auditRaw, t0) {
    const run = async () => {
      let acc = caps;
      let input = stdin;
      await Promise.resolve(marker.done).catch((err) => this.printLine(`qminsky: ${err && err.message ? err.message : err}`, 'err'));
      for (const l of acc) if (l.cls === 'err') this.printLine(l.text, 'err');
      const okLines = acc.filter((l) => (l.cls || 'out') !== 'err');
      input = okLines.map((x) => x.text).join('\n') + (okLines.length ? '\n' : '');
      for (let j = at + 1; j < segs.length; j++) {
        const last = j === segs.length - 1;
        if (last) {
          const r = this.runSegment(segs[j], auditRaw, t0, input, true, this);
          if (r.marker) {
            if (r.marker.done) await Promise.resolve(r.marker.done).catch(() => {});
            return;
          }
          for (const l of r.lines) this.printLine(l.text, l.cls);
          const text = r.lines.map((l) => l.text).join('\n') + (r.lines.length ? '\n' : '');
          qmsAuditExec(auditRaw, this, r.redirectPath || null, r.append || false, text, t0, !!r.redirected);
          return;
        }
        const caps2 = [];
        const ctx = this.captureShell(caps2);
        const r = this.runSegment(segs[j], auditRaw, t0, input, false, ctx);
        if (r.marker) {
          if (r.marker.done) await Promise.resolve(r.marker.done).catch(() => {});
        }
        const merged = caps2.concat(r.lines || []);
        for (const l of merged) if (l.cls === 'err') this.printLine(l.text, 'err');
        const good = merged.filter((l) => (l.cls || 'out') !== 'err');
        input = good.map((x) => x.text).join('\n') + (good.length ? '\n' : '');
      }
    };
    run().catch((err) => this.printLine(`qminsky: pipeline: ${err && err.message ? err.message : err}`, 'err'));
  }

  startBackground(body, auditRaw, t0) {
    const id = ++this.jobSeq;
    this.lastMarker = null;
    const out = this.execute(body);
    const marker = this.lastMarker;
    const job = { id, cmd: body, status: 'running', started: Date.now(), done: null };
    this.jobs.push(job);
    if (marker && marker.done) {
      job.done = marker.done;
      Promise.resolve(marker.done)
        .then(() => {
          if (job.status !== 'running') return;
          job.status = 'done';
          this.printLine(`[${id}] done  ${body}`, 'dim');
        })
        .catch((err) => {
          job.status = 'failed';
          this.printLine(`[${id}] failed  ${body}: ${err && err.message ? err.message : err}`, 'err');
        });
    } else {
      job.status = 'done';
    }
    return [{ text: `[${id}] ${body}`, cls: 'dim' }, ...(Array.isArray(out) ? out : [])];
  }

  execute(line) {
    const raw0 = String(line || '').trim();
    if (!raw0) return [];
    const t0 = performance.now();
    this.lastMarker = null;
    const expanded = this.resolveAlias(this.expandVars(raw0));
    const background = endsWithBackground(expanded);
    const body = background ? expanded.replace(/&\s*$/, '').trim() : expanded;
    if (background) return this.startBackground(body, raw0, t0);
    const segs = splitPipes(body);
    if (segs.length <= 1) {
      const text = segs[0] || body;
      const r = this.runSegment(text, raw0, t0, null, true, this);
      if (r.marker) {
        this.lastMarker = r.marker;
        qmsAuditAsync(raw0, this, r.redirectPath || null, t0);
        return [];
      }
      const outText = r.lines.map((l) => l.text).join('\n') + (r.lines.length ? '\n' : '');
      qmsAuditExec(raw0, this, r.redirectPath || null, r.append || false, outText, t0, !!r.redirected);
      return r.lines;
    }
    const res = this.runPipeline(segs, raw0, t0);
    if (res.started) {
      qmsAuditAsync(raw0, this, res.redirectPath || null, t0);
      return [];
    }
    if (res.marker) {
      this.lastMarker = res.marker;
      qmsAuditAsync(raw0, this, res.redirectPath || null, t0);
      return [];
    }
    const outText = res.lines.map((l) => l.text).join('\n') + (res.lines.length ? '\n' : '');
    qmsAuditExec(raw0, this, res.redirectPath || null, res.append || false, outText, t0, !!res.redirected);
    return res.lines;
  }
  run(line) {
    const out = this.execute(line);
    for (const l of out) this.printLine(l.text, l.cls || 'out');
    return out;
  }
}

/* ------------------------------------------------------------- commands */
const L = (text, cls = 'out') => ({ text: String(text), cls });

const HELP = {
  help: 'list commands',
  man: 'show command help: man <command>',
  ls: 'list a directory: ls [-l] [path]',
  cd: 'change directory: cd <path>',
  pwd: 'print working directory',
  audit: 'audit ledger: audit | audit verify | audit verify-pinned | audit pin | audit bind <path> | audit drill <kind> | audit export | audit clear confirm',
  attest: 'download a signed, offline-verifiable session proof (.qmp): attest',
  sandbox: 'open the App Sandbox: third-party apps in an iframe jail, every capability decision receipted',
  circuit: 'circuit grover [n] [target] [shots] · or open Circuit Studio',
  cat: 'print a file: cat <path>',
  echo: 'write text: echo <text> > <path>  (>> appends)',
  mkdir: 'make a directory: mkdir <path>',
  touch: 'make an empty file: touch <path>',
  rm: 'remove a file or directory: rm <path>',
  cp: 'copy a file: cp <src> <dst>',
  mv: 'move or rename: mv <src> <dst>',
  find: 'find filenames: find <name>',
  qfind: 'Grover filename search: qfind <name>',
  qgrep: 'Grover word search: qgrep <word>',
  fetch: 'fetch an http(s) URL through the host: fetch <url>',
  git: 'git in the OS filesystem: git init | status | add | commit -m | log | show | ls-files | cat-file | ls-tree | rev-parse (SVL core)',
  history: 'shell history: history [-c] [-N]',
  alias: 'shell aliases: alias | alias name=value',
  export: 'shell variables: export | export NAME=value (use $NAME)',
  env: 'list shell variables (alias for export)',
  which: 'locate a command: which <name>',
  time: 'time a command: time <command>',
  sleep: 'wait: sleep <seconds>   (works with &)',
  jobs: 'background jobs: jobs',
  fg: 'wait for a background job: fg [%n]',
  sh: 'run a script file: sh <script>',
  head: 'first lines: head [-n N] [file]',
  tail: 'last lines: tail [-n N] [file]',
  wc: 'count: wc [-l|-w|-c] [file]',
  sort: 'sort lines: sort [-n] [-r] [-u] [file]',
  uniq: 'collapse adjacent duplicates: uniq [-c] [file]',
  grep: 'search text: grep [-n] [-i] [-v] [-c] <pattern> [file...]',
  base64: 'base64 encode/decode: base64 [-d] [file]',
  sha1sum: 'SHA-1 of files or stdin: sha1sum [file...]',
  sha256sum: 'SHA-256 of files or stdin: sha256sum [file...]',
  md5sum: 'MD5 of files or stdin: md5sum [file...]',
  diff: 'unified diff of two files: diff [--stat] <a> <b>',
  tree: 'directory tree: tree [-L depth] [path]',
  du: 'directory sizes: du [-s] [path]',
  file: 'describe a file: file <path>...',
  open: 'open a file or directory: open <path>',
  verify: 'check a file against the audit ledger: verify <path> (bind with: audit bind <path>)',
  browser: 'fetch a page and print its title/text/links: browser <url>',
  gui: 'open the graphical browser: gui [url]',
   ssh: 'open an SSH terminal: ssh [user@]host[:port] [keyfile] (key in ~/.ssh)',
   nmap: 'scan a network: nmap <targets> [-p ports] [flags] — opens the Nmap GUI (dropdowns/checkboxes for flags)',
  vnc: 'open a VNC viewer: vnc [host] [port] (default 127.0.0.1:5900)',
  qnn: 'train a QNN from the shell: qnn train [dataset] [layers] [samples] [lr] [restarts] or qnn text [file] [ctx] [qubits] [layers] [steps] [restarts] (qnn open | qnn help)',
  vault: 'open the Vault storage app: vault [demo] (QKD + h86v2 repair + node-loss reconstruction)',
  llm: 'train/sample a tiny GPT from the shell: llm train [file] [steps] [dModel] [layers] | llm sample [prompt] [n] | llm help',
  python: 'run Python 3.13 in the browser (Pyodide): python -c "<code>" | python <file.py>',
  pip: 'install/list/uninstall PyPI packages in the browser Python (pip/micropip)',
  hybrid: 'train/sample the tiny GPT with a quantum or classical embedding: hybrid train [file] [steps] [dModel] [layers] [quantum|quantum-train|classical] | hybrid compare | hybrid sample [prompt] [n] | hybrid help',
  qsim: 'scheduler: qsim | qsim many on|off | qsim many project on|off | qsim many encoded on|off | qsim many fault <p> | qsim many ft | qsim many noise <p> | qsim many channel | qsim field | qsim pin | qsim verify | qsim snap | qsim restore | qsim fork | qsim multi on|off',
  qmany: 'open the many-body control plane: entropy field, dispatch, receipts',
  teleport: 'teleport the register slice: teleport (local) | teleport share (send the state to another window with 2 bits/qubit)',
  qec: 'encoded control qubit: qec [shots] · qec noisy [shots] · qec space [shots] · qec phase · qec shor [shots] · qec fault',
  bench: 'scheduler benchmark: marginal vs joint dispatch [seeds] · bench fair [n] [seeds] checks sampler fairness',
  spawn: 'spawn N scheduled jobs [N] [units]',
  train: 'run a real QNN training job the scheduler drives: train [steps] [layers] · train report',
  learn: 'tune the angle weights on measured outcomes, gate on a held-out seed set',
  policy: 'show the current angle weights',
  work: 'list scheduled jobs, violations and misses',
  budget: 'set the CPU slot budget [n]',
  top: 'process table, dispatch share per process and the last scheduler decisions',
  ps: 'process table',
  kill: 'terminate a process or job: kill <pid|name|%job>',
  mem: 'OS and qsim memory: mem',
  field: 'desktop background / field renderer: field on|off|status',
  bg: 'desktop background: bg aurora|field|status',
  '3d': 'spatial desktop: 3d on|off|toggle|status',
  nebula: 'open the live 3D state field',
  retro: 'qdozer retro cluster: retro [solve <smiles>|status]',
  free: 'alias for mem',
  df: 'filesystem usage',
  sync: 'persist the filesystem to localStorage',
  backup: 'download a JSON backup of the filesystem',
  restore: 'restore from a qminsky_backup.json file',
  trash: 'list items in the trash',
  restoretrash: 'restore a trashed path: restoretrash <trash-path>',
  versions: 'list filesystem versions',
  restoreversion: 'restore a version: restoreversion <version> <target>',
  reboot: 'reboot the VM (reload)',
  shutdown: 'power off the VM',
  resetfs: 'clear the filesystem and reboot',
  whoami: 'current user: root',
  date: 'current date and time',
  uptime: 'time since boot',
  calc: 'open the calculator',
  editor: 'open the editor: editor <path>',
  snake: 'open the snake game',
  files: 'open the file manager',
  tasks: 'open the task manager / sysinfo',
  qminsky: 'open the live QMinSky panel',
  terminal: 'open a new terminal',
  exit: 'the shell is your session; use shutdown to power off',
  clear: 'clear the terminal',
};

function selectedPids() {
  const s = new Set();
  if (OS.lastMulti) {
    for (const r of OS.lastMulti.recs) {
      if (!r) continue;
      if (Array.isArray(r.dispatch) && r.dispatch.length) for (const d of r.dispatch) s.add(d.pid);
      else if (r.selectedPid) s.add(r.selectedPid);
    }
  } else {
    if (OS.lastRec) s.add(OS.lastRec.selectedPid);
    if (OS.lastRec2) s.add(OS.lastRec2.selectedPid);
  }
  return s;
}

function psLines() {
  return OS.processes
    .filter((p) => p.state !== 'terminated')
    .slice()
    .sort((a, b) => a.pid - b.pid)
    .map((p) => {
      const sel = selectedPids().has(p.pid) ? ' *' : '';
      return `PID ${String(p.pid).padStart(2)}  ${p.state.padEnd(8)} prio ${String(p.priority).padStart(2)}  mem ${(p.mem / 1024).toFixed(0).padStart(4)}KB  cpu ${String(p.cpu).padStart(3)}  tick ${String(p.ticks).padStart(3)}  ${p.name}${sel}`;
    });
}

function processMemUsed() {
  return OS.processes.reduce((a, p) => a + (p.mem || 0), 0);
}

function firstShell() {
  return OS.shells.find((s) => s.proc && s.proc.state !== 'terminated') || null;
}

function fmtBytes(b) {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

function qfindSearch(query) {
  const q = String(query).split('/').pop().toLowerCase();
  const raw = [];
  const seen = new Set();
  const addEntry = (path, kind) => {
    const name = path.split('/').filter(Boolean).pop() || '/';
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    raw.push({ h: hash31(key), name, path, kind });
  };
  for (const d of OS.fs.dirs) addEntry(d, 'dir');
  for (const f of Object.keys(OS.fs.files)) addEntry(f, 'file');
  raw.sort((a, b) => a.path.localeCompare(b.path));
  const indexed = raw.slice(0, 256);
  const target = hash31(q);
  const used = new Set(indexed.map((e) => e.h));
  let pad = 0;
  while (indexed.length < 256) {
    const h = hash31('qfind:pad:' + pad);
    pad++;
    if (used.has(h) || h === target) continue;
    used.add(h);
    indexed.push({ h, name: '', path: '', kind: 'pad' });
  }
  const hashes = indexed.map((e) => e.h);
  const targetIdx = hashes.indexOf(target);
  if (targetIdx < 0) {
    return {
      query: q,
      entries: indexed,
      realEntries: raw.length,
      target,
      targetIdx,
      index: -1,
      candidate: null,
      verified: false,
      iters: 0,
      pTarget: 0,
      top: [],
      dt: 0,
      notFound: true,
    };
  }
  const iters = Math.floor((Math.PI / 4) * Math.sqrt(hashes.length));
  const res = groverSearch(hashes, target, iters);
  const candidate = indexed[res.index];
  const verified = !!candidate && candidate.kind !== 'pad' && candidate.name.toLowerCase() === q;
  return {
    query: q,
    entries: indexed,
    realEntries: raw.length,
    target,
    targetIdx,
    index: res.index,
    candidate,
    verified,
    iters,
    pTarget: targetIdx >= 0 ? res.amps[targetIdx] ** 2 : 0,
    top: (() => {
      const order = res.amps.map((a, i) => ({ i, p: a * a })).sort((a, b) => b.p - a.p).slice(0, 5);
      return order.map((x) => ({ index: x.i, p: x.p, word: indexed[x.i] ? indexed[x.i].name : '' }));
    })(),
    dt: res.dt,
  };
}

function qgrepSearch(query) {
  const q = query.toLowerCase().trim();
  if (!q) return { error: 'empty query' };
  const entries = [];
  const seen = new Map();
  for (const path of Object.keys(OS.fs.files)) {
    for (const w of wordsOf(OS.fs.files[path].content || '')) {
      if (seen.has(w)) continue;
      seen.set(w, path);
      entries.push({ h: hash31(w), word: w, file: path });
      if (entries.length >= 256) break;
    }
    if (entries.length >= 256) break;
  }
  entries.sort((a, b) => a.word.localeCompare(b.word));
  const target = hash31(q);
  const hashes = entries.map((e) => e.h);
  const iters = Math.floor((Math.PI / 4) * Math.sqrt(hashes.length));
  const res = groverSearch(hashes, target, iters);
  const candidate = entries[res.index];
  const targetIdx = hashes.indexOf(target);
  const verified = !!candidate && candidate.word === q;
  const top = res.amps
    .map((a, i) => ({ i, p: a * a }))
    .sort((a, b) => b.p - a.p)
    .slice(0, 5)
    .map((x) => ({ index: x.i, p: x.p, word: entries[x.i] ? entries[x.i].word : '' }));
  let snippet = '';
  if (verified && candidate) {
    const content = OS.fs.files[candidate.file] ? OS.fs.files[candidate.file].content : '';
    const lines = content.split('\n');
    const idx = lines.findIndex((l) => l.toLowerCase().includes(q));
    snippet = idx >= 0 ? lines[idx].trim().slice(0, 220) : '';
  }
  return {
    query: q,
    count: entries.length,
    target,
    targetIdx,
    index: res.index,
    candidate,
    verified,
    iters,
    pTarget: targetIdx >= 0 ? res.amps[targetIdx] ** 2 : 0,
    top,
    dt: res.dt,
    file: candidate ? candidate.file : '',
    snippet,
  };
}

/* ------------------------------------------------------------- host fetch */
/*
 * The SVL module owns the HTTP/1.1 exchange; this host proxy owns DNS/TCP/TLS
 * and the upstream connection.  The page cannot open sockets, so it asks
 * /proxy?url=... for the raw upstream response and the SVL wasm parses it.
 */
const FETCH_BODY_LIMIT = 4000;

function fetchCommand(args, sh) {
  const url = (args[1] || '').trim();
  if (!url) return [L('usage: fetch <http(s) url>', 'warn')];
  if (!/^https?:\/\//i.test(url)) return [L(`fetch: unsupported scheme in '${url}' (only http/https through the host)`, 'err')];
  if (typeof SvlFetch === 'undefined') return [L('fetch: svl_fetch.js failed to load', 'err')];
  sh.printLine(`fetch ${url}`, 'dim');
  sh.printLine('  via host proxy (SVL owns the protocol)', 'dim');
  const done = fetchRun(url, sh);
  return { __llmAsync: true, done };
}

async function fetchRun(url, sh) {
  const t0 = performance.now();
  let r;
  try {
    r = await SvlFetch.runFetch(url);
  } catch (err) {
    sh.printLine(`fetch: ${err && err.message ? err.message : err}`, 'err');
    return;
  }
  const out = String(r.output || '');
  const ms = Math.round(performance.now() - t0);
  const bi = out.indexOf('BODY:');
  const head = (bi >= 0 ? out.slice(0, bi) : out).trim();
  const body = bi >= 0 ? out.slice(bi + 4).replace(/^\n/, '') : '';
  if (r.rc !== 0 || /^FETCH FAIL/.test(head)) {
    sh.printLine(head || 'fetch failed', 'err');
    return;
  }
  sh.printLine(`${head}  ·  ${ms} ms`, 'ok');
  if (body.length > FETCH_BODY_LIMIT) {
    sh.printLine(body.slice(0, FETCH_BODY_LIMIT) + `\n… [${body.length - FETCH_BODY_LIMIT} more chars]`, 'out');
  } else {
    sh.printLine(body.replace(/\n$/, ''), 'out');
  }
}

/* ------------------------------------------------------------- SVL browser */
/*
 * browser <url> — fetch through the host proxy and run the SVL browser engine
 * (browser.svl -> browser.wasm), which owns response framing and HTML
 * extraction.  The transcript is printed as title/text/links.
 */
function guiCommand(tokens, sh) {
  const url = tokens[1] || '';
  if (url && !/^https?:\/\//i.test(url)) return [L(`gui: unsupported scheme in '${url}' (only http/https)`, 'err')];
  const existing = OS.windows.find((w) => w.app && w.app.name === 'browser' && !w.minimized);
  if (url && existing && typeof existing.app.load === 'function') {
    existing.app.load(url);
    focusWindow(existing);
    return [L(`gui ${url}`, 'dim')];
  }
  if (!url && existing) { focusWindow(existing); return [L('gui: focused the open browser', 'dim')]; }
  const w = launch('browser', url ? { url } : {});
  if (!w) return [L('gui: browser app unavailable', 'err')];
  return [L(`gui ${url || ''}`, 'dim')];
}

function sshCommand(tokens, sh) {
  const target = (tokens[1] || '').trim();
  const key = (tokens[2] || '').trim();
  if (!target) return [L('usage: ssh [user@]host[:port] [keyfile]', 'warn')];
  if (/[^\w@.:\[\]-]/.test(target)) return [L(`ssh: bad target '${target}'`, 'err')];
  const w = launch('ssh', { target, key, autostart: true });
  if (!w) return [L('ssh: SSH app unavailable', 'err')];
  return [L(`ssh ${target}`, 'dim')];
}

function nmapCommand(tokens, sh) {
  // nmap <targets> [-p ports]  -> opens the Nmap GUI app
  const positional = [];
  let ports = '';
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '-p') { ports = tokens[i + 1] || ''; i++; }
    else if (t.startsWith('-p')) ports = t.slice(2);
    else positional.push(t);
  }
  const targets = positional.join(',');
  if (!targets) return [L('usage: nmap <targets> [-p ports]  (opens the Nmap GUI)', 'warn')];
  if (/[^\w.:\[\],-]/.test(targets)) return [L(`nmap: bad target '${targets}'`, 'err')];
  if (ports && /[^\d,\s-]/.test(ports)) return [L(`nmap: bad ports '${ports}'`, 'err')];
  const w = launch('nmap', { targets, ports: ports || '22,80,443' });
  if (!w) return [L('nmap: Nmap app unavailable', 'err')];
  return [L(`nmap ${targets}` + (ports ? ` -p ${ports}` : ''), 'dim')];
}

function browserCommand(args, sh) {
  const url = (args[1] || '').trim();
  if (!url) return [L('usage: browser <http(s) url>', 'warn')];
  if (!/^https?:\/\//i.test(url)) return [L(`browser: unsupported scheme in '${url}' (only http/https through the host)`, 'err')];
  if (typeof SvlBrowser === 'undefined') return [L('browser: svl_browser.js failed to load', 'err')];
  sh.printLine(`browser ${url}`, 'dim');
  sh.printLine('  via host proxy (host runs JS; SVL parses the DOM)', 'dim');
  const done = browserRun(url, sh);
  return { __llmAsync: true, done };
}

async function browserRun(url, sh) {
  const t0 = performance.now();
  let r;
  try {
    r = await SvlBrowser.runFetch(url);
  } catch (err) {
    sh.printLine(`browser: ${err && err.message ? err.message : err}`, 'err');
    return;
  }
  const out = String(r.output || '');
  const ms = Math.round(performance.now() - t0);
  if (r.rc !== 0) {
    sh.printLine(out.trim() || `browser failed (rc ${r.rc})`, 'err');
    return;
  }
  for (const ln of out.split('\n')) {
    if (!ln) continue;
    if (ln.startsWith('STATUS ')) sh.printLine(ln.replace(/^STATUS /, 'status '), 'cyan');
    else if (ln.startsWith('TITLE ')) sh.printLine('title: ' + ln.slice(6), 'ok');
    else if (ln.startsWith('TEXT ')) sh.printLine(ln.slice(5), 'out');
    else if (ln.startsWith('LINK ')) sh.printLine(ln, 'hl');
    else if (ln.startsWith('LINKEXT ')) sh.printLine('  ' + ln.slice(8), 'dim');
    else if (ln === 'END') sh.printLine(`— ${ms} ms`, 'dim');
  }
}

function qsimBranchRows(rec, list) {
  const out = [L('  q    p_qsim   thr     bit  cum%   process', 'dim')];
  for (let q = 0; q < rec.bp; q++) {
    const p = list[q];
    out.push(L(`  ${String(q).padEnd(2)}  ${(rec.p[q] * 100).toFixed(2).padStart(6)}%  ${String(rec.thrs[q]).padStart(5)}  ${rec.bits[q]}    ${(rec.cum[q] * 100).toFixed(1).padStart(5)}%   ${p ? esc(p.name) : '—'}`, q === rec.sel ? 'hl' : 'out'));
  }
  return out;
}

function qsimMultiReport() {
  const m = OS.lastMulti;
  if (!m) return null;
  const out = [
    L(`qsim multi: 2 banks · ${m.passes} passes · ${m.dispatches} dispatches · ${m.selectedPids.length} selected · ${m.coveredPids.length}/${runnableProcesses().length} candidates`, 'ok'),
  ];
  for (const pl of m.passLists) {
    const a = pl.aRec ? `${pl.aRec.selected} (pid ${pl.aRec.selectedPid}) bp ${pl.aRec.bp}` : '—';
    const b = pl.bRec ? `${pl.bRec.selected} (pid ${pl.bRec.selectedPid}) bp ${pl.bRec.bp}` : '—';
    out.push(L(`  pass ${pl.pass + 1}/${m.passes}  A ${a}  B ${b}`, 'out'));
  }
  const last = m.passLists[m.passLists.length - 1];
  if (last.aRec) out.push(...qsimBranchRows(last.aRec, last.a));
  if (last.bRec) out.push(...qsimBranchRows(last.bRec, last.b));
  out.push(L('  `qsim multi on/off/toggle` sets the 2-bank multi-pass mode.', 'dim'));
  return out;
}

Object.assign(OS.commands, {
  help: () => [
    L('QMinSky OS commands', 'ok'),
    L('──────────────────────────────────────────────────────────────', 'dim'),
    ...Object.entries(HELP).map(([k, v]) => L(`  ${k.padEnd(12)} ${v}`)),
    L('──────────────────────────────────────────────────────────────', 'dim'),
    L('qgrep uses the compiled Grover kernel; qsim shows the live scheduler.', 'dim'),
  ],
  man: (tokens) => {
    const cmd = tokens[1];
    if (!cmd) return [L('usage: man <command>', 'warn')];
    if (!HELP[cmd]) return [L(`no manual entry for ${cmd}`, 'err')];
    return [L(cmd, 'cyan'), L(HELP[cmd])];
  },
  ls: (tokens, sh) => {
    const long = tokens.includes('-l') || tokens.includes('-la');
    const pathToken = tokens.slice(1).find((t) => !t.startsWith('-')) || sh.cwd;
    const p = normalizePath(pathToken, sh.cwd);
    const exists = !!OS.fs.files[p] || OS.fs.dirs.includes(p);
    if (!exists) return [L(`qminsky: ls: cannot access '${p}': no such file or directory`, 'err')];
    if (OS.fs.files[p]) {
      const meta = OS.fs.files[p];
      const name = p.split('/').pop();
      if (!long) return [L(name)];
      return [L('TYPE  SIZE  MODIFIED  NAME'),
        L(`-      ${fmtBytes(String(meta.content || '').length).padEnd(8)} ${(meta.updated ? new Date(meta.updated).toLocaleString() : '').padEnd(24)} ${name}`)];
    }
    const entries = listDir(p);
    if (!entries.length) return [L(`${p} (empty)`, 'dim')];
    const out = [];
    if (long) {
      out.push(L('TYPE  SIZE  MODIFIED  NAME'));
      for (const e of entries) {
        const size = e.type === 'dir' ? '<dir>' : fmtBytes(e.size);
        const date = e.updated ? new Date(e.updated).toLocaleString() : '';
        out.push(L(`${e.type === 'dir' ? 'd' : '-'}      ${size.padEnd(8)} ${date.padEnd(24)} ${e.name}`));
      }
    } else {
      if (sh && sh.__piped) out.push(...entries.map((e) => L(e.name)));
      else out.push(L(entries.map((e) => e.name).join('  ')));
    }
    return out;
  },
  cd: (tokens, sh) => {
    if (!tokens[1]) return [L(`qminsky: cd: missing path`, 'err')];
    const p = normalizePath(tokens[1], sh.cwd);
    if (OS.fs.files[p]) return [L(`qminsky: cd: ${p}: not a directory`, 'err')];
    if (!listDir(p).length && !OS.fs.files[p] && !OS.fs.dirs.includes(p)) {
      // allow cd into a path that will be created by a later write? no
      if (!OS.fs.dirs.includes(p) && !OS.fs.files[p]) return [L(`qminsky: cd: ${p}: no such file or directory`, 'err')];
    }
    sh.cwd = p;
    if (sh.promptEl) sh.promptEl.textContent = sh.prompt();
    return [];
  },
  pwd: (tokens, sh) => [L(sh.cwd)],
  cat: (tokens, sh) => {
    const p = normalizePath(tokens[1] || sh.cwd, sh.cwd);
    const meta = OS.fs.files[p];
    if (!meta) return [L(`qminsky: cat: ${p}: no such file`, 'err')];
    const text = String(meta.content || '');
    if (!text) return sh && sh.__piped ? [] : [L(`(${p} is empty)`)];
    const lines = text.replace(/\n$/, '').split('\n');
    return lines.map((l) => L(l));
  },
  echo: (tokens) => [L(tokens.slice(1).join(' '))],
  mkdir: (tokens, sh) => {
    if (!tokens[1]) return [L('qminsky: mkdir: missing path', 'err')];
    const p = normalizePath(tokens[1], sh.cwd);
    if (mkdir(p)) return [L(`mkdir: ${p}`, 'ok')];
    return [L(`qminsky: mkdir: ${p}: cannot create`, 'err')];
  },
  touch: (tokens, sh) => {
    if (!tokens[1]) return [L('qminsky: touch: missing path', 'err')];
    const p = normalizePath(tokens[1], sh.cwd);
    const meta = OS.fs.files[p];
    if (meta) {
      const oldUpdated = meta.updated;
      meta.updated = Date.now();
      if (!saveFS()) {
        meta.updated = oldUpdated;
        return [L('touch: filesystem save failed: quota exceeded or storage unavailable', 'err')];
      }
      notifyFSListeners();
      return [L(`touch: ${p}`, 'ok')];
    }
    writeFile(p, '');
    return [L(`touch: ${p}`, 'ok')];
  },
  rm: (tokens, sh) => {
    if (!tokens[1]) return [L('qminsky: rm: missing path', 'err')];
    const p = normalizePath(tokens[1], sh.cwd);
    if (p === '/') return [L('qminsky: rm: refusing to remove /', 'err')];
    if (removePath(p)) return [L(`removed ${p}`, 'ok')];
    return [L(`qminsky: rm: ${p}: no such file or directory`, 'err')];
  },
  cp: (tokens, sh) => {
    if (tokens.length < 3) return [L('usage: cp <src> <dst>', 'err')];
    const s = normalizePath(tokens[1], sh.cwd);
    const d = normalizePath(tokens[2], sh.cwd);
    if (copyPath(s, d)) return [L(`copied ${s} -> ${d}`, 'ok')];
    return [L(`qminsky: cp: cannot copy ${s}`, 'err')];
  },
  mv: (tokens, sh) => {
    if (tokens.length < 3) return [L('usage: mv <src> <dst>', 'err')];
    const s = normalizePath(tokens[1], sh.cwd);
    const d = normalizePath(tokens[2], sh.cwd);
    if (movePath(s, d)) return [L(`moved ${s} -> ${d}`, 'ok')];
    return [L(`qminsky: mv: cannot move ${s}`, 'err')];
  },
  find: (tokens, sh) => {
    const q = (tokens[1] || '').toLowerCase();
    const out = [];
    for (const d of OS.fs.dirs) if (d.toLowerCase().includes(q)) out.push(L(d));
    for (const f of Object.keys(OS.fs.files)) if (f.toLowerCase().includes(q)) out.push(L(f));
    if (!out.length) out.push(L('no matches', 'dim'));
    return out;
  },
  qfind: (tokens) => {
    if (!tokens[1]) return [L('usage: qfind <name>', 'err')];
    const r = qfindSearch(tokens[1]);
    if (!r.candidate) return [L(`qfind: no candidate for ${tokens[1]}`, 'err')];
    const out = [
      L(`qfind ${r.query || tokens[1]}`, 'ok'),
      L(`  real: ${r.realEntries}   table: ${r.entries.length}   target: ${shortHex(r.target)}   iters: ${r.iters}   qsim: ${fmtMs(r.dt)}`, 'dim'),
      L(`  candidate: ${r.index}  ${r.candidate.kind}  ${r.candidate.path}`, r.verified ? 'ok' : 'warn'),
      L(`  verified: ${r.verified ? 'yes (exact filename match)' : 'NO — falling back to classical scan'}`, r.verified ? 'ok' : 'err'),
      L(`  p_target: ${r.pTarget.toFixed(6)}`, 'dim'),
    ];
    if (!r.verified) {
      const hit = r.entries.find((e) => e.name.toLowerCase().includes(tokens[1].toLowerCase()));
      if (hit) out.push(L(`  classical hit: ${hit.path}`, 'amber'));
    }
    return out;
  },
  qgrep: (tokens) => {
    if (!tokens[1]) return [L('usage: qgrep <word>', 'err')];
    const r = qgrepSearch(tokens[1]);
    if (r.error) return [L(`qgrep: ${r.error}`, 'err')];
    const out = [
      L(`qgrep ${r.query}`, 'ok'),
      L(`  index: ${r.count} unique words   target: ${shortHex(r.target)}   iters: ${r.iters}   qsim: ${fmtMs(r.dt)}`, 'dim'),
      L(`  candidate: ${r.index}  ${r.candidate ? r.candidate.file : '—'}`, r.verified ? 'ok' : 'warn'),
      L(`  verified: ${r.verified ? 'yes (index word matches query)' : 'NO — falling back to classical scan'}`, r.verified ? 'ok' : 'err'),
      L(`  p_target: ${r.pTarget.toFixed(6)}`, 'dim'),
    ];
    if (r.verified) {
      out.push(L(`  file: ${r.file}`, 'cyan'));
      if (r.snippet) out.push(L(`  > ${r.snippet}`, 'out'));
    } else {
      const hit = Object.entries(OS.fs.files).find(([p, m]) => wordsOf(m.content || '').includes(r.query));
      if (hit) out.push(L(`  classical hit: ${hit[0]}`, 'amber'));
      else out.push(L('  not found in the indexed words', 'warn'));
    }
    return out;
  },
  fetch: (tokens, sh) => fetchCommand(tokens, sh),
  git: (tokens, sh) => {
    if (typeof GitSVL === 'undefined') return [L('git: git_core.js failed to load', 'err')];
    const done = GitSVL.run(tokens, sh);
    return { __gitAsync: true, done };
  },
  browser: (tokens, sh) => browserCommand(tokens, sh),
  gui: (tokens, sh) => guiCommand(tokens, sh),
  ssh: (tokens, sh) => sshCommand(tokens, sh),
  nmap: (tokens, sh) => nmapCommand(tokens, sh),
  qsim: (tokens, sh) => {
    const sub = (tokens[1] || '').toLowerCase();
    if (sub === 'many' || sub === 'field' || sub === 'pin' || sub === 'verify' || sub === 'snap' || sub === 'restore' || sub === 'fork') {
      if (!window.QMany) return [L('qsim many: qm_many.js failed to load', 'err')];
      if (!QMany.ready()) return [L('qsim many: kernel not loaded (check qminsky_qmany.wasm)', 'err')];
      if (sub === 'many') {
        const arg = (tokens[2] || 'toggle').toLowerCase();
        if (arg === 'encoded') {
          OS.schedEncoded = (tokens[3] || 'on').toLowerCase() !== 'off';
          schedulerTick(++OS.tickId, true);
          return [L(`encoded decision qubit ${OS.schedEncoded ? 'on' : 'off'} · noise p ${OS.schedNoise}`, 'ok'),
            L(OS.schedEncoded ? '  dispatch bit 0 now comes from the 5-qubit repetition code' : '  dispatch bit 0 is the raw register measurement', 'dim')];
        }
        if (arg === 'channel') {
          const ps = [0.01, 0.05, 0.2];
          const rows = ps.map((p) => QGates.qecChannel(p));
          return [L('logical channel vs bit-flip 3p²−2p³ (density matrix)', 'dim'),
            ...rows.map((r, i) => L(`  p ${ps[i].toFixed(2)}  max |M − analytic| ${r.maxd.toExponential(1)}  p_L ${r.pL.toFixed(6)}`, r.maxd < 1e-12 ? 'ok' : 'err'))];
        }
        if (arg === 'noise') {
          OS.schedNoise = Math.max(0, Math.min(0.5, parseFloat(tokens[3] || '0.05')));
          return [L(`encoded noise p ${OS.schedNoise}`, 'ok')];
        }
        if (arg === 'fault') {
          OS.schedFault = Math.max(0, Math.min(0.5, parseFloat(tokens[3] || '0.05') || 0));
          OS.ftTicks = 0; OS.ftNaive = 0; OS.ftEnc = 0; OS.ftNaiveSet = 0; OS.ftEncSet = 0;
          return [L(`decision fault rate ${OS.schedFault} · stats reset`, 'ok')];
        }
        if (arg === 'viol') {
          const log = OS.schedViolLog || [];
          const g = OS.schedGuarded || 0;
          if (!log.length) {
            return [L(`no infeasible dispatches in the last ${OS.schedTicks || 0} ticks · guard fired ${g}× · mask failures ${OS.schedMaskFails || 0} · pid collisions ${OS.pidCollisions || 0}`,
            (g || OS.schedMaskFails || OS.pidCollisions) ? 'warn' : 'ok')];
          }
          return [L(`infeasible dispatches · ${OS.schedViolations} total, last ${log.length}:`, 'warn'),
            ...log.slice(-4).map((v) => L(`  t${v.tick} ${v.sampler} cpu ${v.cpu}/${v.budget}${v.clash ? ' clash' : ''} ${v.names.join(' + ')}`, 'err'))];
        }
        if (arg === 'angles') {
          const m = (tokens[3] || '').toLowerCase();
          if (m !== 'priority' && m !== 'phase') return [L('usage: qsim many angles priority|phase', 'warn')];
          if (QMany.setAngleMode) QMany.setAngleMode(m);
          return [L(`angle map ${m}${m === 'priority' ? ' · priority drives the marginal' : ' · pid drives the phase'}`, 'ok')];
        }
        if (arg === 'score') {
          const a = parseFloat(tokens[3] == null ? '2' : tokens[3]);
          const g = parseFloat(tokens[4] == null ? '1' : tokens[4]);
          if (!(a >= 0) || !(g >= 0)) return [L('usage: qsim many score <alpha> <age>', 'warn')];
          if (QMany.setScore) QMany.setScore(a, g);
          OS.schedMode = 'qmany';
          OS.schedSampler = 'score';
          return [L(`sampler score · alpha ${QMany.score().alpha} · age ${QMany.score().age}`, 'ok')];
        }
        if (arg === 'temp') {
          const t = parseFloat(tokens[3] || '1');
          if (!(t > 0)) return [L('usage: qsim many temp <T>  (1 = Born rule, larger = flatter)', 'warn')];
          if (QMany.setTemp) QMany.setTemp(t);
          return [L(`joint temperature T ${t}${t === 1 ? ' · plain Born sampling' : ''}`, 'ok')];
        }
        if (arg === 'dither') {
          const on = (tokens[3] || 'on').toLowerCase() !== 'off';
          if (QMany.setDither) QMany.setDither(on);
          return [L(`phase dither ${on ? 'on' : 'off'}${on ? ' · bias rotates per tick' : ''}`, 'ok')];
        }
        if (arg === 'sampler') {
          const m = (tokens[3] || '').toLowerCase();
          if (['joint','product','priority','score'].indexOf(m) < 0) return [L('usage: qsim many sampler joint|product|priority|score', 'warn')];
          OS.schedMode = 'qmany';
          OS.schedSampler = m;
          return [L(`sampler ${m === 'product' ? 'mean-field product (feasibility-projected)' : (m === 'priority' ? 'priority-weighted product (angle probabilities)' : 'entangled joint')}`, 'ok')];
        }
        if (arg === 'encmode') {
          const m = (tokens[3] || '').toLowerCase();
          if (m !== 'set' && m !== 'bit') return [L('usage: qsim many encmode set|bit', 'warn')];
          OS.schedMode = 'qmany';
          OS.schedEncMode = m;
          OS.ftTicks = 0; OS.ftNaiveSet = 0; OS.ftEncSet = 0;
          return [L(`encoded coverage: ${m === 'set' ? 'whole dispatch set (3 shots per bit)' : 'one decision bit'}`, 'ok')];
        }
        if (arg === 'ft') {
          const t = OS.ftTicks || 0;
          const pct = (n) => (t ? (n / t * 100).toFixed(3) + '%' : '—');
          const setMode = (OS.schedEncMode || 'bit') === 'set';
          const head = `ft dispatch · ticks ${t} · p ${OS.schedFault} · encoded ${OS.schedEncoded ? 'on' : 'off'} · coverage ${setMode ? 'set' : 'bit'}`;
          if (setMode) {
            return [L(head, 'dim'),
              L(`  per decision (any of ${OS.lastRec && OS.lastRec.ft && OS.lastRec.ft.mode === 'set' ? OS.lastRec.ft.bp : '—'} bits wrong) · naive ${pct(OS.ftNaiveSet)} · encoded ${pct(OS.ftEncSet)}`, 'dim')];
          }
          return [L(head, 'dim'),
            L(`  per decision (one bit) · naive flips ${pct(OS.ftNaive)} · encoded flips ${pct(OS.ftEnc)}`, 'dim')];
        }
        if (arg === 'project') {
          OS.schedProject = (tokens[3] || 'on').toLowerCase() !== 'off';
          return [L(`constraint projection ${OS.schedProject ? 'on' : 'off'} · budget ${OS.cpuBudget}`, 'ok')];
        }
        if (arg === 'on' || arg === 'off') OS.schedMode = arg === 'on' ? 'qmany' : 'legacy';
        else OS.schedMode = OS.schedMode === 'qmany' ? 'legacy' : 'qmany';
        const rec = schedulerTick(++OS.tickId, true);
        if (!rec) return [L(`qsim many: ${OS.schedMode}`, 'ok'), L('no runnable processes', 'warn')];
        if (OS.schedMode === 'qmany') return [L('many-body register engaged', 'ok'), ...QMany.report()];
        return [L('legacy dual-bank scheduler restored', 'ok'), ...qsimMultiReport()];
      }
      if (sub === 'snap') {
        const r = QMany.snapshotTo(tokens[2]);
        if (r.error) return [L('qsim snap: ' + r.error, 'err')];
        return [L('snapshot ' + r.path, 'ok'),
          L(`  state ${r.hash}`, 'dim'),
          L(`  tick ${r.tick} · epoch step ${r.step}/${QMany.EPOCH} · restore with: qsim restore ${r.path}`, 'dim')];
      }
      if (sub === 'restore') {
        const r = QMany.restoreFrom(tokens[2] || 'last');
        if (r.error) return [L('qsim restore: ' + r.error, 'err')];
        return [L(`restored · state ${r.hash}`, 'ok'),
          L(`  tick ${r.tick} · bp ${r.bp} · epoch step ${r.step}/${QMany.EPOCH} · next tick continues here`, 'dim')];
      }
      if (sub === 'fork') {
        const r = QMany.forkFrom(tokens[2] || 'last', tokens[3] ? parseFloat(tokens[3]) : 0.15);
        if (r.error) return [L('qsim fork: ' + r.error, 'err')];
        return [L(`forked · state ${r.hash}`, 'ok'),
          L(`  policy prio ${r.policy.prio.toFixed(2)} · mem ${r.policy.mem.toFixed(2)} · wait ${r.policy.wait.toFixed(2)}`, 'dim'),
          L('  next tick measures a different branch; qsim pin to receipt it', 'dim')];
      }
      if (!QMany.last()) schedulerTick(++OS.tickId, true);
      if (sub === 'field') return QMany.field();
      if (sub === 'pin') return QMany.pinLines();
      const seq = tokens[2] ? parseInt(tokens[2].replace('#', ''), 10) : null;
      return QMany.verifyLines(Number.isFinite(seq) ? seq : null);
    }
    if (tokens[1] === 'multi' || tokens[1] === 'dual') {
      const arg = (tokens[2] || 'toggle').toLowerCase();
      if (arg === 'on') OS.dual = true;
      else if (arg === 'off') OS.dual = false;
      else OS.dual = !OS.dual;
      const rec = schedulerTick(++OS.tickId, true);
      if (!rec) return [L(`qsim ${OS.dual ? 'multi' : 'single'}: ${OS.dual ? 'on' : 'off'}`, 'ok'), L('no runnable processes', 'warn')];
      if (OS.dual) return qsimMultiReport();
      return [
        L(`qsim single: ${rec.selected} (pid ${rec.selectedPid}) · bp ${rec.bp} · ${fmtMs(rec.dt)}`, 'ok'),
        ...qsimBranchRows(rec, runnableProcesses()),
        L('  `qsim multi on/off/toggle` sets the 2-bank multi-pass mode.', 'dim'),
      ];
    }
    const rec = schedulerTick(++OS.tickId, true);
    if (!rec) return [L('no runnable processes', 'warn')];
    if (OS.schedMode === 'qmany' && window.QMany && QMany.ready()) return QMany.report();
    if (OS.dual && OS.lastMulti) return qsimMultiReport();
    return [
      L(`qsim tick ${rec.step}  pc ${rec.pc}  reg ${rec.reg}  ctr ${rec.ctr}  ctl ${rec.ctl}`, 'cyan'),
      L(`  bp ${rec.bp}  ones ${rec.ones}  draw ${rec.draw}  dt ${fmtMs(rec.dt)}  calls ${rec.calls}`, 'dim'),
      ...qsimBranchRows(rec, runnableProcesses()),
      L(`  selected: ${rec.selected} (pid ${rec.selectedPid})`, 'ok'),
    ];
  },
  learn: (tokens, sh) => {
    if (typeof QLearn === 'undefined' || typeof QBench === 'undefined') {
      return [L('learn: qm_learn.js/qm_bench.js failed to load', 'err')];
    }
    const done = (async () => {
      await new Promise((r) => setTimeout(r, 30));
      const o = QLearn.run();
      const r = o.result;
      sh.printLine(`policy learning · ${o.ms} ms · train ${r.seeds[0]}-${r.seeds[r.seeds.length - 1]} · ${r.ledger.length} accepted`, 'dim');
      sh.printLine(`  theta ${JSON.stringify(o.theta)}`, 'out');
      sh.printLine(`  train objective ${r.base.objective} → ${r.best.objective}`, 'dim');
      sh.printLine(`  held-out ${o.hold.seeds.length} seeds · ${o.hold.before.mean} → ${o.hold.after.mean} · gain ${o.hold.gain}% · ${o.hold.wins}/${o.hold.seeds.length} faster`, o.keep ? 'ok' : 'warn');
      sh.printLine(`  blind ${o.blind.seeds.length} seeds · ${o.blind.before.mean} → ${o.blind.after.mean} · gain ${o.blind.gain}% · ${o.blind.wins}/${o.blind.seeds.length} faster`, o.blind.gain > 0 ? 'ok' : 'warn');
      sh.printLine(`  replay ${o.replay.ok ? 'MATCH' : 'MISMATCH'} · ${o.keep ? 'policy kept' : 'reverted to fixed weights'}`,
        o.replay.ok && o.keep ? 'ok' : 'warn');
    })();
    return { __tpAsync: true, done };
  },
  policy: () => {
    if (typeof QMany === 'undefined') return [L('policy: qmany module missing', 'err')];
    return [L(`policy ${JSON.stringify(QMany.policy())}`, 'dim')];
  },
  train: (tokens) => {
    if (typeof QNNCore === 'undefined') return [L('train: QNNCore not loaded', 'err')];
    if ((tokens[1] || '').toLowerCase() === 'report') {
      const p = OS.processes.find((x) => x && x.train);
      if (!p) return [L('train report: no trainer · train [steps] [layers]', 'dim')];
      const st = p.train;
      const first = st.history.length ? st.history[0] : 0;
      const min = st.history.length ? Math.min(...st.history) : 0;
      return [
        L(`trainer · ${st.step}/${st.budget} steps · ${st.ticks} dispatched ticks · ${st.layers} layers`, 'cyan'),
        L(`  loss ${first.toFixed(4)} → ${(st.loss == null ? 0 : st.loss).toFixed(4)} (min ${min.toFixed(4)}) · acc ${((st.acc || 0) * 100).toFixed(1)}%`, 'out'),
        L(`  target ${st.target} ${st.hit ? 'hit at step ' + st.hit : 'not reached'} · work ${p.work ? p.work.done + '/' + p.work.units : '—'} units`, st.hit ? 'ok' : 'warn'),
      ];
    }
    const budget = Math.max(10, Math.min(2000, parseInt(tokens[1] || '160', 10) || 160));
    const layers = Math.max(1, Math.min(6, parseInt(tokens[2] || '3', 10) || 3));
    // one trainer at a time: close old trainer windows so their processes do
    // not share pids with the new one (that made the mask count one process
    // while the dispatch carried several, which is what "cpu 8/4" was).
    for (const w of [...OS.windows]) {
      if (w.app && w.app.name === 'trainer') closeWindow(w);
    }
    for (const q of OS.processes) {
      if (q && (q.train || q.name === 'train' || q.name === 'Trainer')) { q.state = 'terminated'; q.train = null; q.work = null; }
    }
    const win = launch('trainer', { force: true, persist: false });
    if (!win) return [L('train: could not launch the trainer', 'err')];
    const p = win.app.proc;
    p.name = 'train';
    const split = QNNCore.makeSplit('moons', 120, 40, 11);
    const tr = QNNCore.createTrainer(split.train, 2, layers, 0.12, 3);
    const perTick = 2;
    const units = Math.ceil(budget / perTick);
    p.train = { tr, layers, step: 0, budget, perTick, history: [], target: 0.02,
      ticks: 0, hit: 0, loss: null, acc: null };
    p.work = { units, left: units, done: 0, cpu: 2, claim: 'gpu',
      deadline: (OS.tickId || 0) + 140, missed: false };
    return [
      L(`trainer started · ${budget} real gradient steps · ${layers} layers · ${perTick} steps per dispatched tick`, 'ok'),
      L(`  ${units} work units · cpu 2 · gpu claim · deadline ${p.work.deadline} · the scheduler advances it`, 'dim'),
      L('  train report for the loss curve', 'dim'),
    ];
  },
  spawn: (tokens) => {
    const specs = [
      { cpu: 1, claim: null }, { cpu: 2, claim: 'gpu' }, { cpu: 1, claim: 'net' }, { cpu: 1, claim: null },
      { cpu: 2, claim: 'gpu' }, { cpu: 1, claim: 'net' }, { cpu: 2, claim: null }, { cpu: 1, claim: null },
    ];
    const n = Math.max(1, Math.min(10, parseInt(tokens[1] || '8', 10) || 8));
    const units = Math.max(1, Math.min(999, parseInt(tokens[2] || '20', 10) || 20));
    for (const w of [...OS.windows]) {
      if (w.app && w.app.name === 'job') closeWindow(w);
    }
    for (const p of [...OS.processes]) {
      if (p.work) { p.state = 'terminated'; p.work = null; }
    }
    OS.schedViolations = 0;
    OS.schedMisses = 0;
    OS.schedShare = {};
    OS.schedTicks = 0;
    OS.schedHist = [];
    OS.schedViolLog = [];
    const base = OS.tickId;
    let made = 0;
    for (let i = 0; i < n; i++) {
      const spec = { ...specs[i % specs.length], units, deadline: base + 80 + i * 10 };
      const win = launch('job', { spec, force: true, persist: false });
      if (!win) continue;
      const p = win.app.proc;
      p.name = 'job' + (i + 1);
      p.work = { units, left: units, done: 0, cpu: spec.cpu, claim: spec.claim,
        deadline: spec.deadline, missed: false };
      made++;
    }
    return [L(`spawned ${made} jobs · ${units} units · cpu budget ${OS.cpuBudget}`, 'ok')];
  },
  work: () => {
    const list = OS.processes.filter((p) => p.work);
    if (!list.length) return [L('no jobs · spawn 8', 'dim')];
    const out = [L('JOB      DONE/UNITS  LEFT  CPU  CLAIM  DEADLINE  STATE', 'cyan')];
    for (const p of list) {
      const w = p.work;
      const state = w.finished ? `done@${w.finished}` : (w.missed ? 'MISSED' : 'running');
      out.push(L(`${p.name.padEnd(8)} ${String(w.done + '/' + w.units).padEnd(10)} ${String(w.left).padEnd(5)} ${String(w.cpu).padEnd(4)} ${String(w.claim || '-').padEnd(6)} ${String(w.deadline).padEnd(9)} ${state}`,
        w.missed ? 'err' : (w.finished ? 'ok' : 'out')));
    }
    out.push(L(`violations ${OS.schedViolations} · misses ${OS.schedMisses} · budget ${OS.cpuBudget} · mode ${OS.schedMode}`, 'dim'));
    return out;
  },
  budget: (tokens) => {
    OS.cpuBudget = Math.max(1, Math.min(12, parseInt(tokens[1] || '4', 10) || 4));
    return [L(`cpu budget ${OS.cpuBudget} slots`, 'ok')];
  },
  bench: (tokens, sh) => {
    if (typeof QBench === 'undefined') return [L('bench: qm_bench.js failed to load', 'err')];
    if ((tokens[1] || '').toLowerCase() === 'temp') {
      const n = Math.max(6, Math.min(12, parseInt(tokens[2] || '11', 10) || 11));
      const seeds = Math.max(1, Math.min(6, parseInt(tokens[3] || '3', 10) || 3));
      const seedArr = Array.from({ length: seeds }, (_, i) => 1 + i * 17);
      const rows = QBench.tempSweep(n, 120, seedArr);
      const out = [L(`temperature sweep · ${n} processes · ${seeds} seeds × 120 ticks · budget ${OS.cpuBudget}`, 'cyan'),
        L('  T     min    max    cv     pass', 'dim')];
      let firstPass = null;
      for (const r of rows) {
        const ok = r.starved === 0 && r.min >= 0.05 && r.cv <= 0.5;
        if (ok && firstPass == null) firstPass = r.temp;
        out.push(L(`  ${String(r.temp).padEnd(5)} ${(r.min * 100).toFixed(0).padStart(3)}%  ${(r.max * 100).toFixed(0).padStart(3)}%  ${r.cv.toFixed(2).padStart(5)}  ${ok ? 'yes' : 'no'}`,
          ok ? 'ok' : 'out'));
      }
      out.push(L(firstPass
        ? `  first passing T = ${firstPass}${firstPass >= 10 ? ' (near-uniform: the joint structure is gone)' : ''}`
        : '  no T passes the bar — the concentration is structural', firstPass ? 'ok' : 'warn'));
      return out;
    }
    if ((tokens[1] || '').toLowerCase() === 'fair') {
      const n = Math.max(6, Math.min(12, parseInt(tokens[2] || '11', 10) || 11));
      const seeds = Math.max(1, Math.min(6, parseInt(tokens[3] || '3', 10) || 3));
      const seedArr = Array.from({ length: seeds }, (_, i) => 1 + i * 17);
      const r = QBench.fairAll(n, 120, seedArr);
      const fmt = (x) => `${(x * 100).toFixed(0)}%`.padStart(4);
      const line = (name, f) => {
        const ok = f.starved === 0 && f.min >= 0.05 && f.cv <= 0.5;
        return L(`  ${name.padEnd(8)} min ${fmt(f.min)}  max ${fmt(f.max)}  cv ${f.cv.toFixed(2)}  starved ${f.starved}/${f.n}` +
          (name === 'product' ? `  ${ok ? 'PASS' : 'FAIL'}` : ''), name === 'product' ? (ok ? 'ok' : 'err') : 'out');
      };
      return [
        L(`fairness · ${n} processes · ${seeds} seeds × 120 ticks · budget ${OS.cpuBudget}`, 'cyan'),
        line('joint', r.joint),
        line('score', r.score),
        line('dithered', r.dithered),
        line('product', r.product),
        L('  pass rule: no starved process, every share ≥5%, cv ≤ 0.5', 'dim'),
      ];
    }
    if (typeof QMany === 'undefined' || !QMany.ready()) {
      return [L('bench: many-body kernel not loaded', 'err')];
    }
    const seeds = Math.max(1, Math.min(10, parseInt(tokens[1] || '3', 10) || 3));
    const r = QBench.compare(seeds, 400, OS.schedSampler || 'score');
    const f = (x) => x.toFixed(2);
    const out = [
      L(`scheduler benchmark · 8 jobs · CPU budget 3 · ${seeds} seeds`, 'cyan'),
      L('  mode      collisions  misses  mean-tick  max-tick  ticks', 'dim'),
      L(`  marginal  ${f(r.marginal.collisions).padStart(10)}  ${f(r.marginal.misses).padStart(6)}  ${f(r.marginal.mean).padStart(9)}  ${f(r.marginal.max).padStart(8)}  ${f(r.marginal.ticks).padStart(5)}`, 'out'),
      L(`  ${(r.sampler || 'joint').padEnd(9)} ${f(r.joint.collisions).padStart(10)}  ${f(r.joint.misses).padStart(6)}  ${f(r.joint.mean).padStart(9)}  ${f(r.joint.max).padStart(8)}  ${f(r.joint.ticks).padStart(5)}`, 'ok'),
    ];
    if (r.joint.collisions === 0 && r.joint.misses <= r.marginal.misses) {
      out.push(L('  mask projection: 0 infeasible dispatches; deadline misses not worse', 'ok'));
    } else {
      out.push(L('  WARNING: joint mode did not beat the marginal baseline', 'warn'));
    }
    return out;
  },
  qec: (tokens, sh) => {
    if (typeof QGates === 'undefined') return [L('qec: qm_gates.js failed to load', 'err')];
    const sub = (tokens[1] || '').toLowerCase();
    const done = (async () => {
      if (sub === 'space') {
        const shots = Math.max(100, Math.min(4000, parseInt(tokens[2] || '1200', 10) || 1200));
        sh.printLine(`space-time Viterbi decoder · ${shots} shots · final syndrome noiseless`, 'dim');
        sh.printLine('  p      d=3      d=5', 'dim');
        const rows = [];
        for (const p of [0.01, 0.03, 0.10, 0.20]) {
          const a = QGates.qecSpacePoint(p, p, 3, 3, shots, (Date.now() ^ (p * 1e6)) | 0);
          const b = QGates.qecSpacePoint(p, p, 5, 5, Math.max(100, shots >> 1), (Date.now() ^ (p * 2e6)) | 0);
          rows.push({ p, a: a.rate, b: b.rate });
          sh.printLine(`  ${p.toFixed(2)}   ${(a.rate * 100).toFixed(3)}%   ${(b.rate * 100).toFixed(3)}%`,
            b.rate < a.rate ? 'ok' : 'warn');
          await new Promise((r) => setTimeout(r, 16));
        }
        const low = rows[0], high = rows[rows.length - 1];
        sh.printLine(`  d=5 wins at p=${low.p.toFixed(2)} and loses at p=${high.p.toFixed(2)}: the crossing is between 0.10 and 0.20`, 'dim');
        sh.printLine('  decoder = Viterbi over 2^d error states (space-time matching); reference in examples/qec_space_harness.py', 'dim');
        return;
      }
      if (sub === 'noisy') {
        const shots = Math.max(100, Math.min(20000, parseInt(tokens[2] || '6000', 10) || 6000));
        sh.printLine(`repeated noisy syndrome · ${shots} shots · majority vote over rounds`, 'dim');
        const exact = { 0.01: [1.9800, 0.0882, 0.0317], 0.1: [18.0000, 7.2173, 4.1637] };
        for (const p of [0.01, 0.1]) {
          sh.printLine(`  p=q=${p.toFixed(2)}`, 'dim');
          let i = 0;
          for (const R of [1, 3, 5]) {
            const r = QGates.qecNoisyPoint(p, p, R, shots, (Date.now() ^ (p * 1e7) ^ (R * 31)) | 0);
            const want = exact[p][i++] / 100;
            const z = Math.abs(r.rate - want) / Math.max(r.sigma, Math.sqrt(want * (1 - want) / shots));
            sh.printLine(`    R=${R}  logical ${(r.rate * 100).toFixed(3)}%  exact ${(want * 100).toFixed(3)}%  σ ${(r.sigma * 100).toFixed(3)}%  |z| ${z.toFixed(1)}`,
              z < 4 ? 'ok' : 'warn');
            await new Promise((r2) => setTimeout(r2, 16));
          }
          const floor = 3 * p * p - 2 * p * p * p;
          sh.printLine(`    floor 3p²−2p³ = ${(floor * 100).toFixed(3)}%`, 'dim');
        }
        sh.printLine('  more rounds suppress the measurement part but not the data floor', 'dim');
        return;
      }
      if (sub === 'shor' || sub === 'phase') {
        const shots = Math.max(100, Math.min(20000, parseInt(tokens[2] || '4000', 10) || 4000));
        if (sub === 'shor') {
          sh.printLine(`Shor [[9,1,3]] · Pauli-frame Monte Carlo · ${shots} shots per point`, 'dim');
          const exact = { 0.001: 0.000031, 0.01: 0.002963, 0.05: 0.061844 };
          for (const p of [0.001, 0.01, 0.05]) {
            const r = QGates.qecShorPoint(p, shots, (Date.now() ^ (p * 1e7)) | 0);
            const want = exact[p];
            const z = Math.abs(r.rate - want) / Math.max(r.sigma, Math.sqrt(want * (1 - want) / shots));
            sh.printLine(`  p ${p.toFixed(3)}  logical ${(r.rate * 100).toFixed(4)}%  exact ${(want * 100).toFixed(4)}%  σ ${(r.sigma * 100).toFixed(4)}%  |z| ${z.toFixed(1)}`,
              z < 4 ? 'ok' : 'warn');
            await new Promise((r2) => setTimeout(r2, 16));
          }
          sh.printLine('  exact = enumeration over all 4^9 Pauli patterns (examples/qec_shor_harness.py)', 'dim');
        } else {
          sh.printLine(`repetition code under Z noise · ${shots} shots per point (negative control)`, 'dim');
          for (const p of [0.01, 0.05, 0.10]) {
            const r = QGates.qecPhasePoint(p, shots, (Date.now() ^ (p * 1e8)) | 0);
            const want = 3 * p * (1 - p) * (1 - p) + p * p * p;
            sh.printLine(`  p ${p.toFixed(2)}  logical ${(r.rate * 100).toFixed(3)}%  theory ${(want * 100).toFixed(3)}%`,
              Math.abs(r.rate - want) < 4 * Math.sqrt(want * (1 - want) / shots) ? 'ok' : 'warn');
          }
          sh.printLine('  phase errors are invisible to the bit-flip code: this is why the Shor code exists', 'dim');
        }
        return;
      }
      if (sub === 'fault') {
        const r = QGates.qecFault((Date.now() ^ 0x2545f491) | 0);
        const f = (x) => `syndrome ${x.syn.toString(2).padStart(2, '0')} · correction ${x.corr >= 0 ? 'q' + x.corr : 'none'} · logical ${x.out ? 'ERROR' : 'ok'}`;
        sh.printLine(`qec fault · single error on q1 → ${f(r.one)}`, r.one.out ? 'err' : 'ok');
        sh.printLine(`qec fault · errors on q0 and q2 → ${f(r.two)} (expected failure)`, 'warn');
        return;
      }
      const shots = Math.max(100, Math.min(50000, parseInt(tokens[1] || '4000', 10) || 4000));
      sh.printLine(`qec · 3-qubit repetition · ${shots} shots per point · ideal syndrome`, 'dim');
      const bits = [];
      const rows = [];
      for (const p of [0.01, 0.05, 0.10]) {
        const row = QGates.qecPoint(p, shots, (Date.now() ^ 0x9e3779b9) | 0, bits);
        rows.push(row);
        sh.printLine(`  p ${row.p.toFixed(2)}  bare ${(row.bare * 100).toFixed(2)}%  encoded ${(row.encoded * 100).toFixed(3)}%  theory ${(row.theory * 100).toFixed(3)}%  σ ${(row.sigma * 100).toFixed(3)}%  |z| ${row.z.toFixed(1)}`,
          row.z < 4 ? 'ok' : 'warn');
        await new Promise((r) => setTimeout(r, 16));
      }
      const digest = QGates.hashOf(Uint8Array.from(bits));
      sh.printLine(`  digest ${digest}`, 'dim');
      try {
        if (typeof QMSAudit !== 'undefined' && QMSAudit.append) {
          QMSAudit.append('qec.run', { kind: 'qminsky.qec', shots,
            points: rows.map((r) => ({ p: r.p, encoded: r.encoded, theory: r.theory })) },
            [], [{ stream: 'outcomes', sha256: digest, bytes: bits.length }]);
        }
      } catch (e) { /* audit optional */ }
    })();
    return { __tpAsync: true, done };
  },
  teleport: (tokens, sh) => {
    if (typeof QGates === 'undefined') return [L('teleport: qm_gates.js failed to load', 'err')];
    const share = (tokens[1] || '').toLowerCase() === 'share';
    const done = (async () => {
      if (window.QMany && QMany.ready() && !QMany.last()) {
        try { schedulerTick(++OS.tickId, true); } catch (e) { /* no runnable */ }
      }
      const r = share ? await QGates.shareDemo(5000) : await QGates.localDemo();
      if (r.error) { sh.printLine('teleport: ' + r.error, 'err'); return; }
      if (share) {
        sh.printLine(`teleport ${r.ok ? 'OK' : 'MISMATCH'} · k ${r.k} · ${2 * r.k} bits · ${r.dt.toFixed(1)} ms`, r.ok ? 'ok' : 'err');
        sh.printLine(`  digest   ${r.digest}`, 'dim');
        sh.printLine(`  bits     ${r.bits.map(([m, a]) => `${m}${a}`).join(' ')} · fidelity ${r.fidelity.toFixed(6)}`, 'dim');
        sh.printLine(`  window ${r.follower} acknowledged and logged the record${r.verified ? '' : ' (digest disagreement)'}`, r.verified ? 'ok' : 'warn');
      } else {
        sh.printLine(`teleport ${r.ok ? 'OK' : 'MISMATCH'} · k ${r.k} · ${r.dt.toFixed(1)} ms · ${2 * r.k} bits`, r.ok ? 'ok' : 'err');
        sh.printLine(`  payload  ${r.payloadHash}`, 'dim');
        sh.printLine(`  receiver ${r.receiverHash}`, r.ok ? 'ok' : 'err');
        sh.printLine(`  fidelity ${r.fidelity.toFixed(6)} · bits ${r.bits.map(([m, a]) => `${m}${a}`).join(' ')}`, 'dim');
      }
    })();
    return { __tpAsync: true, done };
  },
  qmany: (tokens, sh) => {
    if (typeof QMany === 'undefined') return [L('qmany: qm_many.js failed to load', 'err')];
    launch('qmany');
    return [L('opened many-body control plane — press Engage to switch the scheduler', 'dim')];
  },
  top: (tokens, sh) => {
    const out = [L('PID  STATE   PRIO  MEM(KB) CPU TICK  NAME', 'cyan'), ...psLines().map((l) => L(l))];
    const hist = Array.isArray(OS.schedHist) ? OS.schedHist : [];
    const win = hist.length;
    const alive = OS.processes.filter((p) => p.state !== 'terminated');
    if (win > 0 && alive.length) {
      const counts = new Map();
      for (const pids of hist) for (const pid of pids) counts.set(pid, (counts.get(pid) || 0) + 1);
      const rows = alive.map((p) => ({ name: p.name, pid: p.pid, n: counts.get(p.pid) || 0 }))
        .sort((a, b) => b.n - a.n);
      const shares = rows.map((r) => r.n / win);
      const mean = shares.reduce((a, b) => a + b, 0) / shares.length;
      const sd = Math.sqrt(shares.reduce((a, b) => a + (b - mean) * (b - mean), 0) / shares.length);
      out.push(L(`dispatch share · last ${win} ticks (lifetime ${OS.schedTicks || 0}) · sampler ${OS.schedSampler || 'joint'} · cv ${(mean > 0 ? sd / mean : 0).toFixed(2)}`, 'cyan'));
      for (const r of rows.slice(0, 12)) {
        out.push(L(`  ${r.name.padEnd(10)} ${String(r.n).padStart(3)}/${String(win).padEnd(3)} ${(r.n / win * 100).toFixed(1).padStart(5)}%`, r.n === 0 ? 'warn' : 'out'));
      }
    }
    out.push(L('──────────────────────────────────────────────────────────────', 'dim'));
    for (let i = 0; i < 3; i++) {
      const rec = schedulerTick(++OS.tickId, true);
      if (!rec) break;
      const m = OS.lastMulti;
      out.push(L(`tick ${rec.step}  selected ${rec.selected}  pc ${rec.pc}  reg ${rec.reg}  ones ${rec.ones}  dt ${fmtMs(rec.dt)}`, i === 0 ? 'hl' : 'out'));
      if (m) {
        out.push(L(`  ${m.passes} passes · ${m.dispatches} dispatches · ${m.selectedPids.length} selected · ${m.coveredPids.length}/${runnableProcesses().length} candidates`, 'dim'));
        const last = m.passLists[m.passLists.length - 1];
        if (last && last.bRec) out.push(L(`  last pass B: ${last.bRec.selected} (pid ${last.bRec.selectedPid}) · bp ${last.bRec.bp} · ${fmtMs(last.bRec.dt)}`, 'dim'));
      } else if (OS.dual && OS.lastRec2) {
        out.push(L(`  B tick ${OS.lastRec2.step}  selected ${OS.lastRec2.selected}  bp ${OS.lastRec2.bp}  dt ${fmtMs(OS.lastRec2.dt)}`, 'dim'));
      }
    }
    return out;
  },
  ps: (tokens, sh) => [L('PID  STATE   PRIO  MEM(KB) CPU TICK  NAME', 'cyan'), ...psLines().map((l) => L(l))],
  kill: (tokens, sh) => {
    if (!tokens[1]) return [L('usage: kill <pid|name|%job>', 'err')];
    if (tokens[1].startsWith('%')) {
      const id = parseInt(tokens[1].slice(1), 10);
      const job = sh && sh.jobs ? sh.jobs.find((j) => j.id === id) : null;
      if (!job) return [L(`kill: no such job: ${tokens[1]}`, 'err')];
      job.status = 'cancelled';
      return [L(`[${id}] cancelled  ${job.cmd}`, 'ok')];
    }
    let pid = Number(tokens[1]);
    let target;
    if (Number.isFinite(pid) && pid > 0) target = OS.processes.find((p) => p.pid === pid && p.state !== 'terminated');
    if (!target) target = OS.processes.find((p) => p.name.toLowerCase() === tokens[1].toLowerCase() && p.state !== 'terminated');
    if (!target) return [L(`kill: no such process: ${tokens[1]}`, 'err')];
    if (target.pid <= 2) return [L(`kill: refusing to kill ${target.name} (pid ${target.pid})`, 'err')];
    if (terminateProcess(target.pid, { quiet: true })) return [L(`killed ${target.name} (pid ${target.pid})`, 'ok')];
    return [L(`kill: could not terminate ${target.name}`, 'err')];
  },
  mem: (tokens, sh) => {
    const used = processMemUsed();
    const qsimVM = (QSIM_PAGES + G_PAGES) * 64 * 1024;
    return [
      L(`OS RAM: ${fmtBytes(used)} / ${fmtBytes(OS_MEM)}  (${Math.round((used / OS_MEM) * 100)}%)`, 'ok'),
      ...OS.processes.filter((p) => p.state !== 'terminated').map((p) => L(`  ${p.name.padEnd(14)} ${fmtBytes(p.mem)}`)),
      L(`qsim VM: ${fmtBytes(qsimVM)} (${QSIM_PAGES} qsim pages + ${G_PAGES} grover pages)`, 'dim'),
      L(`free OS RAM: ${fmtBytes(OS_MEM - used)}`, 'dim'),
    ];
  },
  free: (tokens, sh) => OS.commands.mem(tokens, sh),
  '3d': (tokens) => {
    const D = window.QMS3D;
    const sub = (tokens[1] || 'toggle').toLowerCase();
    if (!D) return [L('3d: layer not loaded (desktop3d.js)', 'err')];
    if (sub === 'on' || sub === 'off') D.setEnabled(sub === 'on');
    else if (sub === 'toggle') D.toggle();
    else if (sub !== 'status') return [L('usage: 3d on|off|toggle|status', 'dim')];
    const st = D.status();
    return [
      L(`3d: ${st.enabled ? 'on' : 'off'} · ${st.windows} windows · camera yaw ${st.yaw}° pitch ${st.pitch}°`, 'ok'),
      L('drag the desktop to orbit · Esc or double-click to reset · click a window to bring it forward', 'dim'),
    ];
  },
  retro: (tokens) => {
    if (!window.makeRetroApp) return [L('retro: app not loaded (retro_app.js)', 'err')];
    const sub = (tokens[1] || '').toLowerCase();
    if (sub === 'solve' && tokens[2]) {
      const smiles = tokens.slice(2).join(' ');
      launch('retro');
      return [L(`retro: opened · solve ${smiles} (use the Solve button in the window)`, 'ok')];
    }
    launch('retro');
    return [L('retro: cluster console opened', 'ok')];
  },
  nebula: () => {
    if (!window.makeNebulaApp) return [L('nebula: renderer not loaded (nebula_app.js)', 'err')];
    launch('nebula');
    return [L('nebula: live 3D state field opened', 'ok')];
  },
  field: (tokens) => {
    const F = window.QMSField;
    const sub = (tokens[1] || 'status').toLowerCase();
    if (!F) return [L('field: renderer not loaded (field_core.js)', 'err')];
    if (sub === 'on' || sub === 'off') {
      // The 2D field and the Aurora background share the wallpaper slot.
      setDesktopBackground(sub === 'on' ? 'field' : 'aurora');
      const s = F.stats();
      return [
        L(`desktop background: ${sub === 'on' ? 'field' : 'aurora'} · field renderer ${s.enabled ? 'on' : 'off'}`, 'ok'),
        L('live qsim amplitudes drive the current wallpaper', 'dim'),
      ];
    }
    if (sub === 'status' || sub === 'stats') {
      const s = F.stats();
      return [
        L(`desktop: ${currentBackground()} · field renderer ${s.enabled ? 'on' : 'off'} · webgl2 ${s.webgl2 ? 'yes' : 'no'} · ${s.fps} fps · ${s.canvas || '—'}`, 'ok'),
        L(`live amps per tick: ${s.amps || 'none'} · shader errors: ${s.errors.length ? s.errors[0] : 'none'}`, 'dim'),
      ];
    }
    return [L('usage: field on|off|status', 'dim')];
  },
  bg: (tokens) => {
    const sub = (tokens[1] || 'status').toLowerCase();
    if (sub === 'status') return [L(`desktop background: ${currentBackground()}`, 'ok')];
    if (sub !== 'aurora' && sub !== 'field' && sub !== 'nebula') return [L('usage: bg aurora|field|status', 'dim')];
    const m = setDesktopBackground(sub === 'nebula' ? 'aurora' : sub);
    return [L(`desktop background: ${m}`, 'ok')];
  },
  df: (tokens, sh) => {
    const used = fsUsage();
    const total = 1024 * 1024;
    return [
      L(`Filesystem      Size  Used  Available  Use%  Mounted on`, 'cyan'),
      L(`/                ${fmtBytes(total)}  ${fmtBytes(used)}  ${fmtBytes(total - used)}  ${Math.round((used / total) * 100)}%  /`, 'out'),
      L(`entries: ${Object.keys(OS.fs.files).length} files, ${OS.fs.dirs.length} directories`, 'dim'),
    ];
  },
  sync: (tokens, sh) => {
    const ok = saveFS();
    return [L(ok ? 'filesystem synced to localStorage' : 'sync failed: localStorage quota', ok ? 'ok' : 'err')];
  },
  backup: (tokens, sh) => {
    const ok = exportFS('qminsky_backup.json');
    return [L(ok ? 'backup downloaded: qminsky_backup.json' : 'backup export failed', ok ? 'ok' : 'err')];
  },
  restore: (tokens, sh) => {
    pickBackupFile().then((file) => {
      if (!file) {
        sh.printLine('restore cancelled', 'warn');
        return;
      }
      file.text().then((text) => {
        try {
          importFSObject(JSON.parse(text));
          sh.printLine('restore complete', 'ok');
        } catch (err) {
          sh.printLine('restore failed: ' + (err && err.message ? err.message : err), 'err');
        }
      }).catch((err) => sh.printLine('restore failed: ' + (err && err.message ? err.message : err), 'err'));
    });
    return [L('choose a qminsky_backup.json file…', 'dim')];
  },
  trash: (tokens, sh) => {
    const entries = Object.keys(OS.fs.files).filter((p) => p.startsWith('/.trash/')).sort();
    if (!entries.length) return [L('trash is empty', 'dim')];
    return [
      L(`trash (${entries.length} items)`, 'cyan'),
      ...entries.map((p) => {
        const meta = OS.fs.files[p];
        return L(`  ${p}  ${fmtBytes(new TextEncoder().encode(meta.content || '').length)}  ->  ${meta.orig || '(directory)'}`, 'out');
      }),
    ];
  },
  restoretrash: (tokens, sh) => {
    const key = normalizePath(tokens[1] || '', '/');
    const entry = OS.fs.files[key];
    if (!entry || !entry.orig) return [L('restoretrash: not a trashed file (try trash)', 'err')];
    if (OS.fs.files[entry.orig]) return [L(`restoretrash: target already exists: ${entry.orig}`, 'err')];
    writeFile(entry.orig, entry.content);
    purgePath(key);
    return [L(`restored ${entry.orig}`, 'ok')];
  },
  versions: (tokens, sh) => {
    const entries = Object.keys(OS.fs.files).filter((p) => p.startsWith('/.versions/')).sort();
    if (!entries.length) return [L('no filesystem versions yet', 'dim')];
    return [
      L(`versions (${entries.length})`, 'cyan'),
      ...entries.map((p) => {
        const meta = OS.fs.files[p];
        return L(`  ${p}  ${fmtBytes(new TextEncoder().encode(meta.content || '').length)} bytes`, 'out');
      }),
    ];
  },
  restoreversion: (tokens, sh) => {
    const src = normalizePath(tokens[1] || '', '/');
    const dst = normalizePath(tokens[2] || '', '/');
    const meta = OS.fs.files[src];
    if (!meta || !src.startsWith('/.versions/')) return [L('restoreversion: unknown version', 'err')];
    if (!dst) return [L('restoreversion: missing target path', 'err')];
    writeFile(dst, meta.content);
    return [L(`restored ${dst} from ${src}`, 'ok')];
  },
  reboot: (tokens, sh) => {
    if (!saveFS()) return [L('reboot: filesystem save failed: quota exceeded or storage unavailable', 'err')];
    setTimeout(() => location.reload(), 500);
    return [L('rebooting QMinSky OS…', 'warn')];
  },
  shutdown: (tokens, sh) => {
    OS.running = false;
    if (schedulerTimer) clearInterval(schedulerTimer);
    setBoot(1, 'QMinSky OS powered off', 'the qsim and qminsky control plane are idle');
    if (bootEl) {
      bootEl.classList.remove('gone');
      bootEl.inert = false;
      bootEl.removeAttribute('aria-hidden');
    }
    return [L('shutdown complete', 'ok')];
  },
  resetfs: (tokens, sh) => {
    try { localStorage.removeItem(FS_KEY); } catch (e) { /* ignore */ }
    setTimeout(() => location.reload(), 400);
    return [L('filesystem reset — reloading…', 'warn')];
  },
  whoami: () => [L('root')],
  date: () => [L(new Date().toString())],
  uptime: (tokens, sh) => [L(`up ${Math.floor((Date.now() - OS.startedAt) / 1000)} seconds`)],
  calc: (tokens, sh) => {
    launch('calculator');
    return [L('opened calculator', 'ok')];
  },
  editor: (tokens, sh) => {
    const p = normalizePath(tokens[1] || '/untitled.txt', sh.cwd);
    launch('editor', { path: p });
    return [L(`opened editor: ${p}`, 'ok')];
  },
  snake: (tokens, sh) => {
    launch('snake');
    return [L('opened snake', 'ok')];
  },
  files: (tokens, sh) => {
    launch('filemanager');
    return [L('opened file manager', 'ok')];
  },
  tasks: (tokens, sh) => {
    launch('sysinfo');
    return [L('opened task manager', 'ok')];
  },
  qminsky: (tokens, sh) => {
    launch('qminsky');
    return [L('opened QMinSky panel', 'ok')];
  },
  terminal: (tokens, sh) => {
    const s = new Shell({ cwd: '/' });
    const proc = makeProcess({ name: 'shell', kind: 'shell', app: s, priority: 0, mem: 900 });
    s.proc = proc;
    s.pid = proc.pid;
    OS.shells.push(s);
    const win = new Window(s, { width: 780, height: 520, top: 90, left: 160 }).open({ width: 780, height: 520, top: 90, left: 160 });
    proc.windowId = win.id;
    s.win = win;
    win.onFocus = () => s.input && s.input.focus();
    return [L('opened a new shell', 'ok')];
  },
  exit: () => [L('the qminsky shell is your session; use shutdown to power off', 'dim')],
  clear: () => [L('terminal cleared', 'dim')],
});


/* ------------------------------------------------------------- qnn shell command */
function qnnUsage() {
  return [
    L('qnn — train a quantum neural net from the shell', 'ok'),
    L('  qnn train [dataset] [layers] [samples] [lr] [restarts N]', 'dim'),
    L('  datasets: checker | circles | moons    (default checker)', 'dim'),
    L('  layers: 2-4 (default 3)   samples: 60/100/160 (default 100)   lr: 0.03/0.08/0.15 (default 0.08)', 'dim'),
    L('  restarts: fixed count (e.g. 10); omit for the staged 6→10→16 pool', 'dim'),
    L('  qnn open [dataset] [layers] [samples]   open the QNN Lab with settings', 'dim'),
    L('  qnn train moons 3 100 0.08 > /qnn_report.txt   redirect the report', 'dim'),
    L('  qnn text [file] [ctx] [qubits] [layers] [steps] [restarts]', 'ok'),
    L('  character-level next-character model; omit file for the built-in 4-character demo', 'dim'),
    L('  ctx 1-8 (default 2)   qubits auto=ceil(log2(vocab)) (min 2)   layers 2-6 (default 3)', 'dim'),
    L('  steps 10-5000 (default 500 demo / 400 file)   restarts 1-32 (default 6 demo / 4 file)', 'dim'),
    L('  qnn text > /text_report.txt   redirect the report', 'dim'),
  ];
}

function qnnTextAsync(sh, cfg, redirectPath, append) {
  const lines = [];
  const emit = (text, cls) => {
    lines.push({ text: String(text), cls: cls || 'out' });
    sh.printLine(text, cls || 'out');
  };
  const started = performance.now();
  let finished = false;

  const trainOne = (index) => new Promise((resolve) => {
    const tr = QNNText.createTextTrainer({
      data: cfg.split.train, q: cfg.q, layers: cfg.layers, lr: cfg.lr,
      seed: 1 + index * 104729,
    });
    let step = 0;
    const chunk = () => {
      const t0 = performance.now();
      while (step < cfg.steps && performance.now() - t0 < 100) {
        tr.step();
        step++;
      }
      if (step < cfg.steps) { setTimeout(chunk, 0); return; }
      resolve({
        params: Float64Array.from(tr.params()),
        train: QNNText.evaluateText(tr.params(), cfg.split.train, cfg.q, cfg.layers),
        val: QNNText.evaluateText(tr.params(), cfg.split.val, cfg.q, cfg.layers),
        test: QNNText.evaluateText(tr.params(), cfg.split.test, cfg.q, cfg.layers),
        restart: index + 1,
      });
    };
    chunk();
  });

  let idx = 0;
  const pool = [];
  const next = async () => {
    if (finished) return;
    if (idx >= cfg.restarts) {
      let best = pool[0];
      for (const e of pool) {
        if (e.val.loss < best.val.loss || (e.val.loss === best.val.loss && e.val.acc > best.val.acc)) best = e;
      }
      const base = QNNText.baselines(cfg.split.train, cfg.split.val, cfg.split.test, cfg.ctx);
      const dt = Math.round(performance.now() - started);
      emit(`best restart: ${best.restart} (val loss ${best.val.loss.toFixed(3)}, val acc ${(best.val.acc * 100).toFixed(1)}%)`, 'dim');
      emit(`train ${(best.train.acc * 100).toFixed(1)}% / val ${(best.val.acc * 100).toFixed(1)}% / test ${(best.test.acc * 100).toFixed(1)}% · val loss ${best.val.loss.toFixed(3)} · test ppl ${best.test.ppl.toFixed(2)}`, 'ok');
      emit(`baselines: majority val ${(base.majority.valAcc * 100).toFixed(1)}% / test ${(base.majority.testAcc * 100).toFixed(1)}% · n-gram val ${(base.ngram.valAcc * 100).toFixed(1)}% / test ${(base.ngram.testAcc * 100).toFixed(1)}%`, 'dim');
      emit(`params ${cfg.q * cfg.layers * 2} · time ${dt} ms`, 'dim');
      emit('per restart:', 'dim');
      for (const e of pool) {
        emit(`  ${String(e.restart).padStart(2)}  train ${(e.train.acc * 100).toFixed(1).padStart(5)}%  val ${(e.val.acc * 100).toFixed(1).padStart(5)}%  test ${(e.test.acc * 100).toFixed(1).padStart(5)}%  loss ${e.train.loss.toFixed(3)}`, 'out');
      }
      if (redirectPath) {
        writeFile(redirectPath, lines.map((l) => l.text).join('\n') + '\n', append);
        sh.printLine(`[wrote ${redirectPath}]`, 'ok');
      }
      finished = true;
      return;
    }
    const e = await trainOne(idx);
    pool.push(e);
    emit(`  ${String(e.restart).padStart(2)}  train ${(e.train.acc * 100).toFixed(1).padStart(5)}%  val ${(e.val.acc * 100).toFixed(1).padStart(5)}%  test ${(e.test.acc * 100).toFixed(1).padStart(5)}%  loss ${e.train.loss.toFixed(3)}`, 'out');
    idx++;
    setTimeout(next, 0);
  };

  next().catch((err) => {
    emit(`qnn text: ${err && err.message ? err.message : err}`, 'err');
    finished = true;
  });
}

function qnnTextCommand(tokens, sh, redirectPath, append) {
  const args = tokens.slice(1);
  if (args[0] === 'help') {
    return [
      L('qnn text — train a character-level next-character quantum model', 'ok'),
      L('  qnn text [file] [ctx] [qubits] [layers] [steps] [restarts]', 'dim'),
      L('  omit the file for the built-in 4-character cycle demo', 'dim'),
      L('  ctx 1-8 (default 2)   qubits auto=ceil(log2(vocab)) (min 2)   layers 2-6 (default 3)', 'dim'),
      L('  steps 10-5000 (default 500 demo / 400 file)   restarts 1-32 (default 6 demo / 4 file)', 'dim'),
      L('  qnn text > /text_report.txt   redirect the report', 'dim'),
    ];
  }
  let path = null;
  let start = 0;
  if (args.length && args[0] === 'demo') {
    start = 1;
  } else if (args.length && !/^-?\d+$/.test(args[0])) {
    path = args[0];
    start = 1;
  }
  const spec = [
    ['ctx', 2, 1, 8],
    ['qubits', 0, 0, 16],
    ['layers', 3, 2, 6],
    ['steps', 0, 10, 5000],
    ['restarts', 0, 1, 32],
  ];
  const vals = { ctx: 2, qubits: 0, layers: 3, steps: 0, restarts: 0 };
  let ni = start;
  for (const [name, _def, min, max] of spec) {
    if (ni >= args.length) break;
    const v = Number(args[ni]);
    if (!Number.isInteger(v) || v < min || v > max) {
      return [L(`qnn text: unexpected argument '${args[ni]}' (try qnn text help)`, 'err')];
    }
    vals[name] = v;
    ni++;
  }
  if (ni !== args.length) {
    return [L(`qnn text: unexpected argument '${args[ni]}' (try qnn text help)`, 'err')];
  }
  let corpus;
  let isDemo = false;
  if (path) {
    try {
      corpus = readFile(path);
    } catch (err) {
      return [L(`qnn text: cannot read ${path}`, 'err')];
    }
    if (corpus === null) return [L(`qnn text: no such file: ${path}`, 'err')];
  } else {
    corpus = QNNText.demoCorpus();
    isDemo = true;
  }
  let tokenizer;
  try {
    tokenizer = QNNText.charTokenizer(corpus);
  } catch (err) {
    return [L(`qnn text: ${err.message}`, 'err')];
  }
  if (tokenizer.size < 2) return [L('qnn text: vocab must have at least 2 characters', 'err')];
  const q = vals.qubits > 0 ? vals.qubits : QNNText.planQubits(tokenizer.size);
  if (vals.qubits > 0 && (1 << vals.qubits) < tokenizer.size) {
    return [L(`qnn text: vocab ${tokenizer.size} needs at least ${QNNText.planQubits(tokenizer.size)} qubits`, 'err')];
  }
  const steps = vals.steps || (isDemo ? 500 : 400);
  const restarts = vals.restarts || (isDemo ? 6 : 4);
  let data, split;
  try {
    data = QNNText.makeWindows(corpus, vals.ctx, tokenizer);
    split = QNNText.splitWindows(data, 0.7, 0.15);
  } catch (err) {
    return [L(`qnn text: ${err.message}`, 'err')];
  }
  qnnTextAsync(sh, {
    corpus, path: path || 'demo', isDemo, ctx: vals.ctx, q,
    layers: vals.layers, steps, restarts, lr: 0.1, data, split, vocabSize: tokenizer.size,
  }, redirectPath, append);
  return { __qnnAsync: true };
}

function qnnTrainAsync(sh, cfg, redirectPath, append) {
  const lines = [];
  const emit = (text, cls) => {
    lines.push({ text: String(text), cls: cls || 'out' });
    sh.printLine(text, cls || 'out');
  };
  const nTest = Math.max(9, Math.round(cfg.samples * 0.15));
  const nVal = Math.max(9, Math.round(cfg.samples * 0.15));
  const split = QNNCore.makeSplit3(cfg.dataset, cfg.samples - nTest - nVal, nVal, nTest, 11);
  const steps = 240;
  const pool = [];
  let idx = 0;
  let target = cfg.fixed || 6;
  let bestVal = -1;
  let finished = false;
  const started = performance.now();

  emit(`QNN train · ${cfg.dataset} · q=2 · layers=${cfg.layers} · samples=${cfg.samples} · lr=${cfg.lr} · steps=${steps}`, 'ok');
  emit(`split: train ${split.train.n} / val ${split.val.n} / test ${split.test.n} (seed 11)`, 'dim');
  emit(`restarts: ${target}${cfg.fixed ? ' (fixed)' : ' (staged 6→10→16)'}`, 'dim');
  emit('training…', 'dim');

  const trainOne = (index) => new Promise((resolve) => {
    const tr = QNNCore.createTrainer(split.train, 2, cfg.layers, cfg.lr, 1 + index * 104729);
    let step = 0;
    const chunk = () => {
      const t0 = performance.now();
      while (step < steps && performance.now() - t0 < 100) {
        tr.step();
        step++;
      }
      if (step < steps) {
        setTimeout(chunk, 0);
        return;
      }
      const vp = QNNCore.evaluate(tr.params(), 2, cfg.layers, split.val);
      const tp = QNNCore.evaluate(tr.params(), 2, cfg.layers, split.test);
      const trp = QNNCore.evaluate(tr.params(), 2, cfg.layers, split.train);
      resolve({
        params: Float64Array.from(tr.params()),
        valAcc: vp.acc, valLoss: vp.loss,
        testAcc: tp.acc,
        trainAcc: trp.acc, trainLoss: trp.loss,
        restart: index + 1,
      });
    };
    chunk();
  });

  const next = async () => {
    if (finished) return;
    if (idx >= target) {
      const sel = QNNCore.selectEnsemble(pool, split.val, 2, cfg.layers, 5);
      const ensTrain = QNNCore.evaluateEnsemble(sel.ensemble, 2, cfg.layers, split.train);
      const ensTest = QNNCore.evaluateEnsemble(sel.ensemble, 2, cfg.layers, split.test);
      const ranked = pool.slice().sort((a, b) => (b.valAcc - a.valAcc) || (a.valLoss - b.valLoss));
      const best = ranked[0];
      const dt = Math.round(performance.now() - started);
      emit(`best restart: ${best.restart} (val ${(best.valAcc * 100).toFixed(1)}%, val loss ${best.valLoss.toFixed(3)})`, 'dim');
      emit(`ensemble: k=${sel.k}${sel.k > 1 ? ' (top-k by val)' : ' (best by val)'}`, 'dim');
      emit(`train ${(ensTrain.acc * 100).toFixed(1)}% · val ${(sel.valAcc * 100).toFixed(1)}% · test ${(ensTest.acc * 100).toFixed(1)}% · loss ${ensTrain.loss.toFixed(3)}`, 'ok');
      emit(`params ${sel.k > 1 ? sel.k + 'x' : ''}${pool[0].params.length} · time ${dt} ms`, 'dim');
      emit('per restart:', 'dim');
      for (const e of pool) {
        emit(`  ${String(e.restart).padStart(2)}  train ${(e.trainAcc * 100).toFixed(1).padStart(5)}%  val ${(e.valAcc * 100).toFixed(1).padStart(5)}%  test ${(e.testAcc * 100).toFixed(1).padStart(5)}%  loss ${e.trainLoss.toFixed(3)}`, 'out');
      }
      if (redirectPath) {
        writeFile(redirectPath, lines.map((l) => l.text).join('\n') + '\n', append);
        sh.printLine(`[wrote ${redirectPath}]`, 'ok');
      }
      finished = true;
      return;
    }
    const e = await trainOne(idx);
    pool.push(e);
    bestVal = Math.max(bestVal, e.valAcc);
    emit(`  ${String(e.restart).padStart(2)}  train ${(e.trainAcc * 100).toFixed(1).padStart(5)}%  val ${(e.valAcc * 100).toFixed(1).padStart(5)}%  test ${(e.testAcc * 100).toFixed(1).padStart(5)}%  loss ${e.trainLoss.toFixed(3)}`, 'out');
    if (idx === 5 && !cfg.fixed) {
      target = bestVal < 0.7 ? 16 : bestVal < 0.8 ? 10 : 6;
      emit(`stage: best val ${(bestVal * 100).toFixed(1)}% → ${target} restarts`, 'dim');
    }
    idx++;
    setTimeout(next, 0);
  };
  next();
}

function qnnCommand(tokens, sh, redirectPath, append) {
  const args = tokens.slice(1);
  if (!args.length || args[0] === 'help') return qnnUsage();
  if (args[0] === 'text') return qnnTextCommand(args, sh, redirectPath, append);
  if (args[0] === 'open') {
    const rest = args.slice(1);
    const opts = {};
    if (rest[0] && ['checker', 'circles', 'moons'].includes(rest[0])) opts.dataset = rest[0];
    const layers = parseInt(rest[1] || '0', 10);
    if (layers >= 2 && layers <= 4) opts.layers = layers;
    const samples = parseInt(rest[2] || '0', 10);
    if (samples >= 60 && samples <= 160) opts.samples = samples;
    launch('qnn', opts);
    return [L('QNN Lab opened', 'ok'), L('adjust the controls if needed, then press Train', 'dim')];
  }
  if (args[0] !== 'train') return [L(`qnn: unknown '${args[0]}' (try qnn help)`, 'err')];
  const rest = args.slice(1);
  const dataset = rest[0] || 'checker';
  if (!['checker', 'circles', 'moons'].includes(dataset)) return [L(`qnn: unknown dataset '${dataset}' (checker|circles|moons)`, 'err')];
  const layers = parseInt(rest[1] || '3', 10);
  const samples = parseInt(rest[2] || '100', 10);
  const lr = parseFloat(rest[3] || '0.08');
  if (![2, 3, 4].includes(layers)) return [L('qnn: layers must be 2, 3 or 4', 'err')];
  if (![60, 100, 160].includes(samples)) return [L('qnn: samples must be 60, 100 or 160', 'err')];
  if (!(lr > 0 && lr <= 1)) return [L('qnn: lr must be in (0, 1]', 'err')];
  let fixed = null;
  for (let i = 4; i < rest.length; i++) {
    if (rest[i] === 'restarts') {
      fixed = parseInt(rest[++i], 10);
      if (!fixed || fixed < 1 || fixed > 32) return [L('qnn: restarts must be 1..32', 'err')];
    } else {
      return [L(`qnn: unknown argument '${rest[i]}' (try qnn help)`, 'err')];
    }
  }
  qnnTrainAsync(sh, { dataset, layers, samples, lr, fixed }, redirectPath, append);
  return { __qnnAsync: true };
}

function llmUsage() {
  return [
    L('llm — train/sample a tiny GPT from the shell', 'ok'),
    L('  llm train [file] [steps] [dModel] [layers]', 'dim'),
    L('  omit the file for the built-in demo corpus, or use tanakh (WLC, 2.66M chars)', 'dim'),
    L('  steps 10-2000 (default 300); the Tanakh usually needs 1000+', 'dim'),
    L('  dModel 16-128 (default 64)   layers 1-6 (default 4)   block 32   heads 8', 'dim'),
    L('  optional 5th argument: lr 0.001-1 (default 0.01; tanakh defaults to 0.1)', 'dim'),
    L('  llm sample [prompt] [n] [temperature]   generate from the last trained model', 'dim'),
    L('  llm train > /llm_report.txt   redirect the report', 'dim'),
  ];
}

function hybridUsage() {
  return [
    L('hybrid — train/sample the tiny GPT with a quantum or classical token embedding', 'ok'),
    L('  hybrid train [file] [steps] [dModel] [layers] [quantum|quantum-train|classical]', 'dim'),
    L('  omit the file for the built-in demo corpus, or use tanakh (WLC, 2.66M chars)', 'dim'),
    L('  steps 10-2000 (default 300); dModel 16-128 (default 64); layers 1-6 (default 4)', 'dim'),
    L('  embedding defaults to quantum (fixed 3-qubit feature map); quantum-train also trains the 12 circuit angles', 'dim'),
    L('  classical is the matched control; hybrid compare runs all three at one budget', 'dim'),
    L('  options: lr=0.003 overrides the learning rate; flat disables cosine decay', 'dim'),
    L('  default: linear warmup + cosine decay, best-on-validation checkpoint restored before sampling', 'dim'),
    L('  hybrid compare [file] [steps] [dModel] [layers]', 'dim'),
    L('  hybrid sample [prompt] [n] [temperature]   generate from the last hybrid model', 'dim'),
    L('  hybrid train > /hybrid_report.txt   redirect the report', 'dim'),
  ];
}

function llmTrainAsync(args, sh, redirectPath, append) {
  let start = 0;
  let path = null;
  if (args[0] === 'demo') { start = 1; path = null; }
  else if (args[0] === 'tanakh') { start = 1; path = 'tanakh'; }
  else if (args.length && !/^\d+$/.test(args[0])) {
    path = args[0]; start = 1;
    let exists = true;
    try { exists = readFile(path) !== null; } catch (err) { exists = false; }
    if (!exists) return [L(`llm: no such file: ${path}`, 'err')];
  }
  const spec = [['steps', 300, 10, 2000], ['dModel', 64, 16, 128], ['layers', 4, 1, 6]];
  const vals = { steps: 300, dModel: 64, layers: 4 };
  let ni = start;
  for (const [name, _def, min, max] of spec) {
    if (ni >= args.length) break;
    const v = Number(args[ni]);
    if (!Number.isInteger(v) || v < min || v > max) return [L(`llm train: unexpected argument '${args[ni]}' (try llm help)`, 'err')];
    vals[name] = v; ni++;
  }
  let lr = 0.01;
  let lrGiven = false;
  if (ni < args.length) {
    lr = Number(args[ni]);
    if (!Number.isFinite(lr) || lr <= 0 || lr > 1) return [L(`llm train: lr must be 0.001-1, got '${args[ni]}' (try llm help)`, 'err')];
    lrGiven = true;
    ni++;
  }
  if (ni !== args.length) return [L(`llm train: unexpected argument '${args[ni]}' (try llm help)`, 'err')];
  if (path === 'tanakh' && !lrGiven) lr = 0.1;
  let corpus;
  if (path === 'tanakh') {
    if (!OS.llmTanakh) return [L('llm train tanakh: corpus still loading, retry in a moment', 'err')];
    corpus = OS.llmTanakh;
  }
  else if (path) { try { corpus = readFile(path); } catch (err) { return [L(`llm: cannot read ${path}`, 'err')]; } }
  else corpus = LLMCore.demoCorpus();
  const maxBlock = 32;
  let prepared;
  try { prepared = LLMCore.prepareAdaptive(corpus, maxBlock, 0.9); }
  catch (err) { return [L(`llm train: ${err.message}`, 'err')]; }
  if (prepared.block !== maxBlock) sh.printLine(`note: corpus too short, using block ${prepared.block}`, 'dim');
  if (prepared.val.tokens.length > 40000) {
    // Cap the eval set so a large corpus doesn't make every validation
    // pass minutes long; the training set stays full.
    prepared.val = Object.assign({}, prepared.val, { tokens: prepared.val.tokens.slice(0, 40000) });
  }
  const cfg = { vocab: prepared.vocabSize, block: prepared.block, dModel: vals.dModel, heads: 8, layers: vals.layers };
  if (cfg.dModel % cfg.heads !== 0) return [L(`llm train: dModel ${vals.dModel} not divisible by 8 heads`, 'err')];
  const trainer = LLMCore.createTrainer(prepared, cfg, { lr, batch: 8, seed: 1 });
  OS.llmTrainer = trainer;
  OS.llmPrepared = prepared;
  const lines = [];
  const emit = (text, cls) => { lines.push({ text: String(text), cls: cls || 'out' }); sh.printLine(text, cls || 'out'); };
  const started = performance.now();
  const before = trainer.evaluate(prepared.val);
  emit(`llm train: vocab ${prepared.vocabSize} block ${prepared.block} dModel ${vals.dModel} heads 8 layers ${vals.layers} params ${LLMCore.countParams(cfg)}`, 'dim');
  emit(`val loss before ${before.loss.toFixed(4)}`, 'dim');
  let step = 0;
  let paused = false;
  let lastLoss = NaN;
  let nextReport = 100;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    paused = true;
    emit('note: this tab is hidden, so browser timer throttling would stall training; it starts when the tab is visible', 'dim');
  }
  const chunk = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      if (!paused) { paused = true; emit('paused: tab hidden — training resumes when this tab is visible', 'dim'); }
      setTimeout(chunk, 1000);
      return;
    }
    if (paused) { paused = false; emit('resumed', 'dim'); }
    const t0 = performance.now();
    while (step < vals.steps && performance.now() - t0 < 100) { lastLoss = trainer.step(); step++; }
    if (step < vals.steps) {
      while (nextReport <= step && nextReport < vals.steps) {
        const bestNow = trainer.best;
        emit(`step ${nextReport}/${vals.steps} · loss ${lastLoss.toFixed(4)} · lr ${trainer.lr.toFixed(5)}${bestNow ? ` · best ${bestNow.loss.toFixed(4)}` : ''} · ${Math.round(performance.now() - started)} ms`, 'dim');
        nextReport += 100;
      }
      setTimeout(chunk, 0);
      return;
    }
    const after = trainer.evaluate(prepared.val);
    const gen = hybridGenerateWithFallback(trainer, 'QMin', 40, { temperature: 0.8, topK: 10, seed: 1 }, OS.llmPrepared);
    emit(`val loss after ${after.loss.toFixed(4)} (ppl ${after.ppl.toFixed(2)})`, 'ok');
    emit(`trained ${step} steps in ${Math.round(performance.now() - started)} ms`, 'dim');
    emit(`sample: ${JSON.stringify(gen.text)}`, 'out');
    if (redirectPath) {
      writeFile(redirectPath, lines.map((l) => l.text).join('\n') + '\n', append);
      emit(`[wrote ${redirectPath}]`, 'ok');
    }
  };
  chunk();
  return { __llmAsync: true };
}

function hybridTrainAsync(args, sh, redirectPath, append) {
  let start = 0;
  let path = null;
  if (args[0] === 'demo') { start = 1; path = null; }
  else if (args[0] === 'tanakh') { start = 1; path = 'tanakh'; }
  else if (args.length && !/^\d+$/.test(args[0])) {
    path = args[0]; start = 1;
    let exists = true;
    try { exists = readFile(path) !== null; } catch (err) { exists = false; }
    if (!exists) return [L(`hybrid: no such file: ${path}`, 'err')];
  }
  const spec = [['steps', 300, 10, 2000], ['dModel', 64, 16, 128], ['layers', 4, 1, 6]];
  const vals = { steps: 300, dModel: 64, layers: 4 };
  let ni = start;
  for (const [name, _def, min, max] of spec) {
    if (ni >= args.length) break;
    const v = Number(args[ni]);
    if (!Number.isInteger(v) || v < min || v > max) return [L(`hybrid train: unexpected argument '${args[ni]}' (try hybrid help)`, 'err')];
    vals[name] = v; ni++;
  }
  let mode = 'quantum';
  let trainable = false;
  if (ni < args.length) {
    const m = args[ni].toLowerCase();
    if (m === 'quantum-train' || m === 'qtrain' || m === 'trained') { mode = 'quantum'; trainable = true; }
    else if (m !== 'quantum' && m !== 'classical') return [L(`hybrid train: embedding must be 'quantum', 'quantum-train' or 'classical', got '${args[ni]}' (try hybrid help)`, 'err')];
    else mode = m;
    ni++;
  }
  let lrOverride = null;
  let useCosine = true;
  while (ni < args.length) {
    const tok = args[ni];
    const lm = /^lr=([0-9.]+)$/.exec(tok);
    if (lm) {
      const v = Number(lm[1]);
      if (!(v > 0 && v <= 1)) return [L(`hybrid train: lr must be in (0, 1], got '${tok}'`, 'err')];
      lrOverride = v; ni++; continue;
    }
    if (tok === 'flat') { useCosine = false; ni++; continue; }
    return [L(`hybrid train: unexpected argument '${tok}' (try hybrid help)`, 'err')];
  }
  let lr = lrOverride == null ? 0.01 : lrOverride;
  let corpus;
  if (path === 'tanakh') {
    if (!OS.llmTanakh) return [L('hybrid train tanakh: corpus still loading, retry in a moment', 'err')];
    corpus = OS.llmTanakh;
  }
  else if (path) { try { corpus = readFile(path); } catch (err) { return [L(`hybrid: cannot read ${path}`, 'err')]; } }
  else corpus = LLMCore.demoCorpus();
  const maxBlock = 32;
  let prepared;
  try { prepared = LLMCore.prepareAdaptive(corpus, maxBlock, 0.9); }
  catch (err) { return [L(`hybrid train: ${err.message}`, 'err')]; }
  if (prepared.block !== maxBlock) sh.printLine(`note: corpus too short, using block ${prepared.block}`, 'dim');
  if (prepared.val.tokens.length > 40000) {
    prepared.val = Object.assign({}, prepared.val, { tokens: prepared.val.tokens.slice(0, 40000) });
  }
  const cfg = { vocab: prepared.vocabSize, block: prepared.block, dModel: vals.dModel, heads: 8, layers: vals.layers, embedMode: mode, qDim: 3, quantumTrainable: trainable };
  if (cfg.dModel % cfg.heads !== 0) return [L(`hybrid train: dModel ${vals.dModel} not divisible by 8 heads`, 'err')];
  const warmup = Math.min(20, Math.max(1, Math.floor(vals.steps * 0.05)));
  const evalEvery = Math.max(25, Math.floor(vals.steps / 8));
  const trainer = LLMCore.createTrainer(prepared, cfg, {
    lr, batch: 8, seed: 1, totalSteps: vals.steps, warmup,
    minLr: lr * 0.1, evalEvery, cosine: useCosine,
  });
  OS.hybridTrainer = trainer;
  OS.hybridPrepared = prepared;
  const lines = [];
  const emit = (text, cls) => { lines.push({ text: String(text), cls: cls || 'out' }); sh.printLine(text, cls || 'out'); };
  const started = performance.now();
  const before = trainer.evaluate(prepared.val);
  emit(`hybrid train: vocab ${prepared.vocabSize} block ${prepared.block} dModel ${vals.dModel} heads 8 layers ${vals.layers} embedding ${mode}${trainable ? ' (trainable circuit)' : ''} params ${LLMCore.countParams(cfg)}`, 'dim');
  emit(`val loss before ${before.loss.toFixed(4)}`, 'dim');
  emit(`schedule: ${useCosine ? 'cosine' : 'flat'} lr ${lr}${useCosine ? ' → ' + (lr * 0.1).toFixed(4) : ''} · warmup ${warmup} · eval every ${evalEvery} · best-on-val checkpoint`, 'dim');
  if (LLMCore.countParams(cfg) > prepared.train.tokens.length) {
    emit(`note: ${LLMCore.countParams(cfg)} params for ${prepared.train.tokens.length} training tokens — on a corpus this small validation can turn up after a few hundred steps; the best checkpoint is restored before sampling`, 'dim');
  }
  let step = 0;
  let paused = false;
  let lastLoss = NaN;
  let nextReport = 100;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    paused = true;
    emit('note: this tab is hidden, so browser timer throttling would stall training; it starts when the tab is visible', 'dim');
  }
  const chunk = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      if (!paused) { paused = true; emit('paused: tab hidden — training resumes when this tab is visible', 'dim'); }
      setTimeout(chunk, 1000);
      return;
    }
    if (paused) { paused = false; emit('resumed', 'dim'); }
    const t0 = performance.now();
    while (step < vals.steps && performance.now() - t0 < 100) { lastLoss = trainer.step(); step++; }
    if (step < vals.steps) {
      while (nextReport <= step && nextReport < vals.steps) {
        const bestNow = trainer.best;
        emit(`step ${nextReport}/${vals.steps} · loss ${lastLoss.toFixed(4)} · lr ${trainer.lr.toFixed(5)}${bestNow ? ` · best ${bestNow.loss.toFixed(4)}` : ''} · ${Math.round(performance.now() - started)} ms`, 'dim');
        nextReport += 100;
      }
      setTimeout(chunk, 0);
      return;
    }
    let after = trainer.evaluate(prepared.val);
    const best = trainer.best;
    let restored = false;
    if (best && best.loss < after.loss) { trainer.restoreBest(); after = trainer.evaluate(prepared.val); restored = true; }
    const sample = hybridGenerateWithFallback(trainer, 'QMin', 40, { temperature: 0.8, topK: 10, seed: 1 });
    emit(`val loss after ${after.loss.toFixed(4)} (ppl ${after.ppl.toFixed(2)})`, 'ok');
    if (best) emit(`best val ${best.loss.toFixed(4)} @ step ${best.step}${restored ? ' — restored' : ' (final state kept)'}`, 'dim');
    emit(`trained ${step} steps in ${Math.round(performance.now() - started)} ms`, 'dim');
    emit(`sample: ${JSON.stringify(sample.text)}`, 'out');
    if (redirectPath) {
      writeFile(redirectPath, lines.map((l) => l.text).join('\n') + '\n', append);
      emit(`[wrote ${redirectPath}]`, 'ok');
    }
  };
  chunk();
  return { __hybridAsync: true };
}

function hybridCompareAsync(args, sh, redirectPath, append) {
  let start = 0;
  let path = null;
  if (args[0] === 'demo') start = 1;
  else if (args[0] === 'tanakh') { start = 1; path = 'tanakh'; }
  else if (args.length && !/^\d+$/.test(args[0])) {
    path = args[0]; start = 1;
    let exists = true;
    try { exists = readFile(path) !== null; } catch (err) { exists = false; }
    if (!exists) return [L(`hybrid compare: no such file: ${path}`, 'err')];
  }
  const vals = { steps: 40, dModel: 32, layers: 1 };
  const bounds = [['steps', 10, 200], ['dModel', 16, 64], ['layers', 1, 3]];
  let ni = start;
  for (const [name, min, max] of bounds) {
    if (ni >= args.length) break;
    const v = Number(args[ni]);
    if (!Number.isInteger(v) || v < min || v > max) return [L(`hybrid compare: unexpected argument '${args[ni]}' (try hybrid help)`, 'err')];
    vals[name] = v; ni++;
  }
  if (ni !== args.length) return [L(`hybrid compare: unexpected argument '${args[ni]}' (try hybrid help)`, 'err')];
  let corpus;
  if (path === 'tanakh') {
    if (!OS.llmTanakh) return [L('hybrid compare tanakh: corpus still loading, retry in a moment', 'err')];
    corpus = OS.llmTanakh;
  } else if (path) {
    try { corpus = readFile(path); } catch (err) { return [L(`hybrid compare: cannot read ${path}`, 'err')]; }
  } else corpus = LLMCore.demoCorpus();
  let prepared;
  try { prepared = LLMCore.prepareAdaptive(corpus, 24, 0.9); }
  catch (err) { return [L(`hybrid compare: ${err.message}`, 'err')]; }
  if (prepared.val.tokens.length > 20000) prepared.val = Object.assign({}, prepared.val, { tokens: prepared.val.tokens.slice(0, 20000) });
  const modes = [['classical', false], ['quantum', false], ['quantum-train', true]];
  const lines = [];
  const emit = (text, cls) => { lines.push({ text: String(text), cls: cls || 'out' }); sh.printLine(text, cls || 'out'); };
  const rows = [];
  let mi = -1, step = 0, trainer = null, before = null, t0 = 0, busy = 0, cfg = null;
  const started = performance.now();
  emit(`hybrid compare: vocab ${prepared.vocabSize} block ${prepared.block} dModel ${vals.dModel} heads 8 layers ${vals.layers} · ${vals.steps} steps · batch 8 · lr 0.01 · seed 1`, 'dim');
  function beginNext() {
    mi++;
    if (mi >= modes.length) {
      const ranked = rows.slice().sort((a, b) => a.after - b.after);
      emit('val loss ranking (lower is better; one corpus, one seed, one budget):', 'ok');
      for (const r of ranked) emit(`  ${r.name}: ${r.after.toFixed(4)} (ppl ${r.ppl.toFixed(2)}) · ${r.params} params · ${r.msPer.toFixed(1)} ms/step`, 'out');
      emit(`compare finished in ${Math.round(performance.now() - started)} ms`, 'dim');
      emit('note: three short runs at one budget; not a claim of a general quantum advantage.', 'dim');
      if (redirectPath) {
        writeFile(redirectPath, lines.map((l) => l.text).join('\n') + '\n', append);
        emit(`[wrote ${redirectPath}]`, 'ok');
      }
      return false;
    }
    const name = modes[mi][0], trainable = modes[mi][1];
    cfg = { vocab: prepared.vocabSize, block: prepared.block, dModel: vals.dModel, heads: 8, layers: vals.layers,
      embedMode: name === 'classical' ? 'classical' : 'quantum', qDim: 3, quantumTrainable: trainable };
    const warm = Math.min(10, Math.max(1, Math.floor(vals.steps * 0.1)));
    trainer = LLMCore.createTrainer(prepared, cfg, {
      lr: 0.01, batch: 8, seed: 1, totalSteps: vals.steps, warmup: warm,
      minLr: 0.001, evalEvery: Math.max(5, Math.floor(vals.steps / 2)),
    });
    before = trainer.evaluate(prepared.val);
    step = 0; t0 = performance.now(); busy = 0;
    emit(`  ${name}: ${LLMCore.countParams(cfg)} params · val ${before.loss.toFixed(4)}`, 'dim');
    return true;
  }
  if (!beginNext()) return { __hybridAsync: true };
  let notedHidden = false;
  const chunk = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && !notedHidden) {
      notedHidden = true;
      emit('note: this tab is hidden, so timers are throttled; the comparison continues in slow ticks', 'dim');
    }
    const spent0 = performance.now();
    while (step < vals.steps && performance.now() - spent0 < 80) { trainer.step(); step++; }
    busy += performance.now() - spent0;
    if (step < vals.steps) { setTimeout(chunk, 0); return; }
    const afterRaw = trainer.evaluate(prepared.val);
    const ms = performance.now() - t0;
    const msPer = busy / vals.steps;
    const best = trainer.best;
    if (best && best.loss < afterRaw.loss) trainer.restoreBest();
    const after = best && best.loss < afterRaw.loss ? trainer.evaluate(prepared.val) : afterRaw;
    rows.push({ name: modes[mi][0], params: LLMCore.countParams(cfg), before: before.loss, after: after.loss, ppl: after.ppl, msPer });
    emit(`  ${modes[mi][0]}: val ${before.loss.toFixed(4)} -> ${after.loss.toFixed(4)} · ppl ${after.ppl.toFixed(2)} · ${msPer.toFixed(1)} ms/step compute (${Math.round(ms)} ms wall)${best ? ` · best ${best.loss.toFixed(4)} @ ${best.step}` : ''}`, 'ok');
    if (modes[mi][1]) { OS.hybridTrainer = trainer; OS.hybridPrepared = prepared; }
    trainer = null;
    if (beginNext()) setTimeout(chunk, 0);
  };
  chunk();
  return { __hybridAsync: true };
}

function hybridGenerateWithFallback(trainer, prompt, n, opts, prepared) {
  try { return { text: trainer.generate(prompt, n, opts), used: prompt }; }
  catch (err) {
    const fallbacks = ['the'];
    const prep = prepared || OS.hybridPrepared;
    if (prep && prep.train && prep.train.tokens.length) {
      try { fallbacks.push(prep.tokenizer.decode([prep.train.tokens[0]])); } catch (e) {}
    }
    let last = err;
    for (const p of fallbacks) {
      if (!p) continue;
      try { return { text: trainer.generate(p, n, opts), used: p }; }
      catch (e) { last = e; }
    }
    throw last;
  }
}

function hybridSampleCommand(args, sh, redirectPath, append) {
  if (!OS.hybridTrainer) return [L('hybrid: no model yet — run "hybrid train" first', 'err')];
  const prompt = args[0] || 'QMin';
  const n = parseInt(args[1] || '40', 10);
  const temperature = parseFloat(args[2] || '0.8');
  if (!Number.isFinite(n) || n < 1 || n > 500) return [L('hybrid sample: n must be 1-500', 'err')];
  if (!(temperature >= 0 && temperature <= 2)) return [L('hybrid sample: temperature must be 0-2', 'err')];
  let result;
  try { result = hybridGenerateWithFallback(OS.hybridTrainer, prompt, n, { temperature, topK: 10, seed: 1 }); }
  catch (err) { return [L(`hybrid sample: ${err.message}`, 'err')]; }
  if (result.used !== prompt) sh.printLine(`note: prompt not in vocabulary, using "${result.used}"`, 'dim');
  const lines = [L(`${result.used} -> ${JSON.stringify(result.text)}`, 'out')];
  if (redirectPath) { writeFile(redirectPath, result.text + '\n', append); return [{ text: `[wrote ${redirectPath}]`, cls: 'ok' }]; }
  return lines;
}

function hybridCommand(tokens, sh, redirectPath, append) {
  const args = tokens.slice(1);
  if (!args.length || args[0] === 'help') return hybridUsage();
  if (args[0] === 'train') return hybridTrainAsync(args.slice(1), sh, redirectPath, append);
  if (args[0] === 'compare') return hybridCompareAsync(args.slice(1), sh, redirectPath, append);
  if (args[0] === 'sample') return hybridSampleCommand(args.slice(1), sh, redirectPath, append);
  return [L(`hybrid: unknown '${args[0]}' (try hybrid help)`, 'err')];
}

function llmSampleCommand(args, sh, redirectPath, append) {
  if (!OS.llmTrainer) return [L('llm: no model yet — run "llm train" first', 'err')];
  const prompt = args[0] || 'QMin';
  const n = parseInt(args[1] || '40', 10);
  const temperature = parseFloat(args[2] || '0.8');
  if (!Number.isFinite(n) || n < 1 || n > 500) return [L('llm sample: n must be 1-500', 'err')];
  if (!(temperature >= 0 && temperature <= 2)) return [L('llm sample: temperature must be 0-2', 'err')];
  let result;
  try { result = hybridGenerateWithFallback(OS.llmTrainer, prompt, n, { temperature, topK: 10, seed: 1 }, OS.llmPrepared); }
  catch (err) { return [L(`llm sample: ${err.message}`, 'err')]; }
  if (result.used !== prompt) sh.printLine(`note: prompt not in vocabulary, using "${result.used}"`, 'dim');
  const lines = [L(`${result.used} -> ${JSON.stringify(result.text)}`, 'out')];
  if (redirectPath) { writeFile(redirectPath, result.text + '\n', append); return [{ text: `[wrote ${redirectPath}]`, cls: 'ok' }]; }
  return lines;
}

function llmCommand(tokens, sh, redirectPath, append) {
  const args = tokens.slice(1);
  if (!args.length || args[0] === 'help') return llmUsage();
  if (args[0] === 'train') return llmTrainAsync(args.slice(1), sh, redirectPath, append);
  if (args[0] === 'sample') return llmSampleCommand(args.slice(1), sh, redirectPath, append);
  return [L(`llm: unknown '${args[0]}' (try llm help)`, 'err')];
}

/* ------------------------------------------------------------- python / pip (Pyodide) */
const PYODIDE_CDN = 'https://cdn.jsdelivr.net/pyodide/v0.28.1/full/';
const PY_STATE = { py: null, ready: null, script: null };

const PY_STORAGE_KEY = 'qminsky_py_site_packages_v1';

const PY_SNAPSHOT = `
import os, json, base64, sysconfig
sp = sysconfig.get_paths()['purelib']
files = []
for dirpath, dirnames, filenames in os.walk(sp):
    dirnames.sort()
    filenames.sort()
    for d in dirnames:
        files.append({'path': os.path.relpath(os.path.join(dirpath, d), sp), 'dir': True})
    for f in filenames:
        p = os.path.join(dirpath, f)
        with open(p, 'rb') as fh:
            files.append({'path': os.path.relpath(p, sp), 'data': base64.b64encode(fh.read()).decode('ascii')})
json.dumps(files)
`;

const PY_RESTORE_FROM_STORAGE = `
import os, json, base64, shutil, sysconfig
sp = sysconfig.get_paths()['purelib']
files = json.load(open('/qms_backup.json'))
if os.path.isdir(sp):
    shutil.rmtree(sp)
os.makedirs(sp, exist_ok=True)
for f in files:
    p = os.path.join(sp, f['path'])
    if f.get('dir'):
        os.makedirs(p, exist_ok=True)
    else:
        os.makedirs(os.path.dirname(p) or sp, exist_ok=True)
        with open(p, 'wb') as fh:
            fh.write(base64.b64decode(f['data']))
'ok'
`;

function loadPyodideScript() {
  if (window.loadPyodide) return Promise.resolve();
  if (PY_STATE.script) return PY_STATE.script;
  PY_STATE.script = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = PYODIDE_CDN + 'pyodide.js';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('could not load Pyodide from jsdelivr (network/CDN blocked?)'));
    document.head.appendChild(s);
  });
  return PY_STATE.script;
}

function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('qminsky_py', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readonly');
    const req = tx.objectStore('kv').get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  });
}

async function idbSet(key, value) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => reject(tx.error);
  });
}

async function ensurePython() {
  if (PY_STATE.py) return PY_STATE.py;
  if (PY_STATE.ready) return PY_STATE.ready;
  PY_STATE.ready = (async () => {
    await loadPyodideScript();
    const py = await window.loadPyodide();
    await py.loadPackage('micropip');
    // Persist the installed package tree in IndexedDB across page reloads.
    // Best-effort: a blocked/quota-ed origin store must not break Python.
    try {
      const saved = await idbGet(PY_STORAGE_KEY);
      if (saved) {
        py.FS.writeFile('/qms_backup.json', saved);
        await py.runPythonAsync(PY_RESTORE_FROM_STORAGE);
      }
    } catch (err) {
      console.warn('QMinSky Python restore unavailable:', err);
    }
    PY_STATE.py = py;
    return py;
  })();
  PY_STATE.ready.catch(() => { PY_STATE.ready = null; });
  return PY_STATE.ready;
}

async function persistPython(py) {
  try {
    const manifest = await py.runPythonAsync(PY_SNAPSHOT);
    await idbSet(PY_STORAGE_KEY, manifest);
  } catch (err) {
    console.warn('QMinSky Python persistence save failed:', err);
  }
}

async function pyRun(py, code) {
  // Capture at the Python level: Pyodide's batched stdout callback can drop
  // newlines, while a sys.stdout buffer preserves them exactly.
  const setup = `
import sys
class _QMinSkyBuffer:
    def __init__(self):
        self.chunks = []
    def write(self, s):
        self.chunks.append(s)
        return len(s)
    def flush(self):
        pass
    def isatty(self):
        return False
    def writable(self):
        return True
_qms_out = _QMinSkyBuffer()
_qms_err = _QMinSkyBuffer()
_qms_old_out = sys.stdout
_qms_old_err = sys.stderr
sys.stdout = _qms_out
sys.stderr = _qms_err
'ok'
`;
  await py.runPythonAsync(setup);
  let error = null;
  try {
    await py.runPythonAsync(code);
  } catch (e) {
    error = e && e.message ? e.message : String(e);
  }
  const result = await py.runPythonAsync(`
import sys
sys.stdout = _qms_old_out
sys.stderr = _qms_old_err
{'out': ''.join(_qms_out.chunks), 'err': ''.join(_qms_err.chunks)}
`);
  return { out: result.out || '', err: result.err || '', result, error };
}

/* ------------------------------------------------------------- Python <-> OS FS bridge */
// Pyodide's FS is an in-memory MEMFS. The bridge mirrors the QMinSky OS
// filesystem at /mnt/qminsky so scripts can read and write real OS files.
// The OS remains authoritative for files that Python did not touch; changes
// made under /mnt/qminsky are written back after the run, and files deleted
// in Python are removed from the OS.
const PY_BRIDGE_ROOT = '/mnt/qminsky';

function pyWalkFiles(py, dir, out = []) {
  let entries;
  try { entries = py.FS.readdir(dir); } catch (e) { return out; }
  for (const name of entries) {
    if (name === '.' || name === '..') continue;
    const p = dir + '/' + name;
    let st;
    try { st = py.FS.stat(p); } catch (e) { continue; }
    if (py.FS.isDir(st.mode)) pyWalkFiles(py, p, out);
    else out.push(p);
  }
  return out;
}

function osPathToPy(p) {
  return PY_BRIDGE_ROOT + (p === '/' ? '' : p);
}

function pyPathToOS(p) {
  return '/' + p.slice(PY_BRIDGE_ROOT.length).replace(/^\/+/, '');
}

async function syncOSToPython(py) {
  try { py.FS.mkdirTree(PY_BRIDGE_ROOT); } catch (e) { /* exists */ }
  for (const d of OS.fs.dirs) {
    if (d === '/') continue;
    try { py.FS.mkdirTree(osPathToPy(d)); } catch (e) { /* exists */ }
  }
  for (const [p, meta] of Object.entries(OS.fs.files)) {
    try {
      py.FS.writeFile(osPathToPy(p), meta.content || '');
    } catch (e) {
      throw new Error(`bridge: cannot mirror ${p} to Python: ${e.message || e}`);
    }
  }
}

function pythonBaseline(py) {
  const baseline = {};
  for (const p of pyWalkFiles(py, PY_BRIDGE_ROOT)) {
    try { baseline[p] = py.FS.readFile(p, { encoding: 'utf8' }); } catch (e) { /* skip unreadable */ }
  }
  return baseline;
}

function isBinaryBytes(bytes) {
  if (!bytes || bytes.length === 0) return false;
  if (bytes.includes(0)) return true;
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); return false; }
  catch (e) { return true; }
}

async function syncPythonToOS(py, baseline, refusals) {
  const seen = new Set();
  for (const p of pyWalkFiles(py, PY_BRIDGE_ROOT)) {
    seen.add(p);
    let bytes;
    try { bytes = py.FS.readFile(p); }
    catch (e) { throw new Error(`bridge: cannot read ${p}: ${e.message || e}`); }
    if (typeof bytes === 'string') bytes = new TextEncoder().encode(bytes);
    if (isBinaryBytes(bytes)) {
      const osPath = pyPathToOS(p);
      // The OS VFS is a text store. Writing a binary file through the utf8
      // path silently truncated it to 0 bytes, so refuse before touching it.
      // Drop the in-memory copy so it cannot block later text syncs, but
      // still report it and keep syncing the rest of the tree.
      try { py.FS.unlink(p); } catch (e) { /* already gone */ }
      refusals.push(`bridge: refusing to ${OS.fs.files[osPath] ? 'update' : 'create'} binary file ${osPath}: the OS filesystem is text-backed; no write performed`);
      continue;
    }
    const content = new TextDecoder('utf-8').decode(bytes);
    const osPath = pyPathToOS(p);
    if (baseline[p] !== content) {
      try { writeFile(osPath, content); }
      catch (e) { throw new Error(`bridge: cannot write ${osPath} back to the OS: ${e.message || e}`); }
    }
  }
  for (const p of Object.keys(baseline)) {
    if (seen.has(p)) continue;
    const osPath = pyPathToOS(p);
    if (OS.fs.files[osPath] || OS.fs.dirs.includes(osPath)) {
      try { purgePath(osPath); }
      catch (e) { throw new Error(`bridge: cannot remove ${osPath}: ${e.message || e}`); }
    }
  }
}

async function pyRunBridged(py, code) {
  await syncOSToPython(py);
  const baseline = pythonBaseline(py);
  const result = await pyRun(py, code);
  const refusals = [];
  await syncPythonToOS(py, baseline, refusals);
  if (refusals.length) result.refusals = refusals;
  return result;
}

function emitLines(emit, text, cls) {
  const clean = String(text).replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  if (!clean) return;
  clean.split('\n').forEach((line) => emit(line, cls));
}

function emitPythonResult(emit, r) {
  if (r.out) emitLines(emit, r.out, 'out');
  if (r.err) emitLines(emit, r.err, 'err');
  if (r.error) emitLines(emit, r.error, 'err');
  if (r.refusals && r.refusals.length) r.refusals.forEach((m) => emitLines(emit, m, 'err'));
  if ((!r.out || !r.out.trim()) && (!r.err || !r.err.trim()) && !r.error) emit('[no output]', 'dim');
}

function pyAsync(sh, work, redirectPath, append) {
  const lines = [];
  const emit = (text, cls = 'out') => {
    const line = { text: String(text), cls: cls || 'out' };
    lines.push(line);
    // With redirection the command's stdout belongs in the file; a real
    // shell does not echo it back. The [wrote ...] notice is printed below.
    if (!redirectPath) sh.printLine(line.text, line.cls);
  };
  Promise.resolve()
    .then(() => work(emit))
    .catch((err) => emit(`python/pip: ${err && err.message ? err.message : err}`, 'err'))
    .then(() => {
      if (redirectPath) {
        writeFile(redirectPath, lines.map((l) => l.text).join('\n') + (lines.length ? '\n' : ''), append);
        sh.printLine(`[wrote ${redirectPath}]`, 'ok');
      }
    });
  return { __pyAsync: true };
}

function pythonCommand(tokens, sh, redirectPath, append) {
  const args = tokens.slice(1);
  if (!args.length || args[0] === 'help' || args[0] === '--help') {
    return [
      L('python — run Python 3.13 in the browser (Pyodide)', 'ok'),
      L('  python -c "<code>"        run a Python expression/statement', 'dim'),
      L('  python <file.py>          run a script from the QMinSky filesystem', 'dim'),
      L('  /mnt/qminsky             the OS filesystem, visible to Python (read/write)', 'dim'),
      L('  pip install <pkg> ...     install packages with pip/micropip', 'dim'),
      L('  first use downloads Pyodide (~10 MB) from jsdelivr; needs network', 'dim'),
    ];
  }
  if (args[0] === '-c') {
    const code = args.slice(1).join(' ');
    if (!code.trim()) return [L('python -c: missing code', 'err')];
    return pyAsync(sh, async (emit) => {
      if (!PY_STATE.py) emit('loading Pyodide (first run downloads ~10 MB)…', 'dim');
      const py = await ensurePython();
      emit('Python 3.13 ready.', 'ok');
      emitPythonResult(emit, await pyRunBridged(py, code));
    }, redirectPath, append);
  }
  if (args[0] === '-') return [L('python: stdin scripts are not supported; use a file or -c', 'err')];
  const path = args[0];
  if (args.length > 1) return [L(`python: unexpected argument '${args[1]}' (try python help)`, 'err')];
  let src;
  try { src = readFile(path); }
  catch (err) { return [L(`python: cannot read ${path}`, 'err')]; }
  if (src === null || src === undefined) return [L(`python: no such file: ${path}`, 'err')];
  return pyAsync(sh, async (emit) => {
    if (!PY_STATE.py) emit('loading Pyodide (first run downloads ~10 MB)…', 'dim');
    const py = await ensurePython();
    emit(`running ${path}…`, 'dim');
    emitPythonResult(emit, await pyRunBridged(py, src));
  }, redirectPath, append);
}

/* --------------------------------------------- pip console-script commands */
// Read every installed distribution's console_scripts entry points. The
// result is printed with a marker and parsed here so the command registry
// can be updated without changing pyRun's return shape.
async function qmsRefreshConsoleScripts(py) {
  const code = `
import json, importlib.metadata as md
rows = []
for dist in md.distributions():
    for ep in dist.entry_points:
        if ep.group == "console_scripts":
            rows.append({"name": ep.name, "value": ep.value})
print("@@QMS_EPS@@" + json.dumps(rows))
`;
  const res = await pyRun(py, code);
  const line = (res.out || '').split('\n').filter((l) => l.indexOf('@@QMS_EPS@@') === 0).pop();
  if (!line) return [];
  try { return JSON.parse(line.slice('@@QMS_EPS@@'.length)); } catch (e) { return []; }
}

// Build a terminal handler for one console script: set sys.argv the way a
// generated launcher would, call the entry point, and capture its output.
// SystemExit from the entry point is treated as normal termination.
function qmsMakeConsoleHandler(ep) {
  return (tokens, sh, redirectPath, append) => {
    const payload = JSON.stringify({ name: ep.name, value: ep.value, args: tokens.slice(1) });
    return pyAsync(sh, async (emit) => {
      if (!PY_STATE.py) emit('loading Pyodide…', 'dim');
      const py = await ensurePython();
      emitPythonResult(emit, await pyRun(py, `
import json, sys, importlib, importlib.metadata as md
payload = ${payload}
name, value, args = payload["name"], payload["value"], payload["args"]
eps = [ep for ep in md.entry_points(group="console_scripts") if ep.name == name]
if not eps:
    print(f"qminsky: {name}: console script not found", file=sys.stderr)
else:
    sys.argv = [name] + args
    mod, sep, attr = value.partition(":")
    if not sep:
        mod, sep, attr = value.partition(".")
    if not sep:
        print(f"qminsky: {name}: bad entry point {value}", file=sys.stderr)
    else:
        fn = getattr(importlib.import_module(mod), attr)
        try:
            fn()
        except SystemExit:
            pass
`));
    }, redirectPath, append);
  };
}

// Reconcile OS.commands with the installed console scripts. Built-in names
// are never overwritten; removed scripts lose their command.
async function qmsSyncConsoleScripts(py) {
  const eps = await qmsRefreshConsoleScripts(py);
  const next = {};
  const skipped = [];
  for (const ep of eps) {
    if (OS.commands[ep.name] && !QMS_consoleOwned[ep.name]) { skipped.push(ep.name); continue; }
    next[ep.name] = ep;
  }
  const prev = QMS_consoleScripts;
  const added = Object.keys(next).filter((n) => !prev[n]);
  const removed = Object.keys(prev).filter((n) => !next[n]);
  QMS_consoleScripts = next;
  qmsWriteConsoleRegistry();
  for (const name of Object.keys(next)) {
    OS.commands[name] = qmsMakeConsoleHandler(next[name]);
    QMS_consoleOwned[name] = true;
  }
  for (const name of removed) {
    if (QMS_consoleOwned[name]) { delete OS.commands[name]; delete QMS_consoleOwned[name]; }
  }
  return { added, removed, skipped };
}

function pipCommand(tokens, sh, redirectPath, append) {
  const sub = tokens[1] || 'help';
  if (sub === 'help' || sub === '--help') {
    return [
      L('pip — package installer for the in-browser Python (Pyodide/micropip)', 'ok'),
      L('  pip install <package> [...]        install from PyPI', 'dim'),
      L('  console scripts become terminal commands (pip install cowsay → cowsay)', 'dim'),
      L('  pip install -r <requirements.txt>  install from a requirements file', 'dim'),
      L('  pip list                           installed distributions', 'dim'),
      L('  pip show <package>                 metadata', 'dim'),
      L('  pip uninstall <package> [...]      remove installed packages', 'dim'),
      L('  pip freeze                         name==version lines', 'dim'),
      L('  pip --version                      interpreter/package-manager versions', 'dim'),
      L('  Note: pip is backed by micropip; pure-Python/Pyodide wheels only.', 'dim'),
    ];
  }
  if (sub === '--version' || sub === '-V') {
    return [L('pip (micropip 0.10.1) / Python 3.13.2 / Pyodide 0.28.1', 'ok')];
  }
  if (sub === 'install') {
    const specs = [];
    const reqs = [];
    const collect = (list) => {
      for (let i = 0; i < list.length; i++) {
        const t = list[i];
        if (t === '-r' || t === '--requirement') {
          const p = list[++i];
          if (!p) return [...reqs, L('pip install: -r requires a file', 'err')];
          let text;
          try { text = readFile(p); }
          catch (err) { return [...reqs, L(`pip install: cannot read ${p}`, 'err')]; }
          if (text === null || text === undefined) return [...reqs, L(`pip install: no such file: ${p}`, 'err')];
          text.split(/\r?\n/).forEach((line) => {
            const s = line.trim();
            if (!s || s.startsWith('#')) return;
            reqs.push(s);
          });
        } else if (!t.startsWith('-')) {
          specs.push(t);
        }
      }
      return null;
    };
    const bad = collect(tokens.slice(2));
    if (bad) return bad;
    const all = [...reqs, ...specs];
    if (!all.length) return [L('pip install: missing package name (try pip help)', 'err')];
    return pyAsync(sh, async (emit) => {
      if (!PY_STATE.py) emit('loading Pyodide (first run downloads ~10 MB)…', 'dim');
      const py = await ensurePython();
      emit(`Installing ${all.length} package(s)…`, 'dim');
      const pySpecs = JSON.stringify(all);
      const code = `import micropip, json, re
specs = json.loads(${JSON.stringify(pySpecs)})
def spec_name(s):
    return re.split(r'[<>=!~;\[]', s, maxsplit=1)[0].strip()
async def main():
    failed = False
    for spec in specs:
        print(f"Collecting {spec} ...", flush=True)
        try:
            await micropip.install(spec)
            print(f"Successfully installed {spec_name(spec)}")
        except Exception as e:
            print(f"ERROR: {spec}: {e}")
            failed = True
    return 1 if failed else 0
await main()`;
      emitPythonResult(emit, await pyRun(py, code));
      await persistPython(py);
      const sync = await qmsSyncConsoleScripts(py);
      if (sync.added.length) emit(`registered command(s): ${sync.added.join(', ')}`, 'ok');
      if (sync.removed.length) emit(`removed command(s): ${sync.removed.join(', ')}`, 'dim');
      if (sync.skipped.length) emit(`skipped built-in command(s): ${sync.skipped.join(', ')}`, 'dim');
    }, redirectPath, append);
  }
  if (sub === 'list' || sub === 'ls') {
    return pyAsync(sh, async (emit) => {
      const py = await ensurePython();
      emitPythonResult(emit, await pyRun(py, 'import micropip; print(micropip.list())'));
    }, redirectPath, append);
  }
  if (sub === 'show') {
    const pkg = tokens[2];
    if (!pkg) return [L('pip show: missing package name (try pip help)', 'err')];
    return pyAsync(sh, async (emit) => {
      const py = await ensurePython();
      const code = `import importlib.metadata as md
try:
    d = md.distribution(${JSON.stringify(pkg)})
    print(f"Name: {d.metadata['Name']}")
    print(f"Version: {d.version}")
    print(f"Summary: {d.metadata.get('Summary', '')}")
    print(f"Home-page: {d.metadata.get('Home-page', '')}")
except Exception:
    print(f"WARNING: Package '${pkg}' not found!")
`;
      emitPythonResult(emit, await pyRun(py, code));
    }, redirectPath, append);
  }
  if (sub === 'uninstall') {
    const pkgs = tokens.slice(2);
    if (!pkgs.length) return [L('pip uninstall: missing package name (try pip help)', 'err')];
    return pyAsync(sh, async (emit) => {
      if (!PY_STATE.py) emit('loading Pyodide…', 'dim');
      const py = await ensurePython();
      const pyPkgs = JSON.stringify(pkgs);
      const code = `import micropip, inspect
pkgs = ${pyPkgs}
for p in pkgs:
    try:
        res = micropip.uninstall(p)
        if inspect.isawaitable(res):
            await res
        print(f"Successfully uninstalled {p}")
    except Exception as e:
        print(f"ERROR: {p}: {e}")
`;
      emitPythonResult(emit, await pyRun(py, code));
      await persistPython(py);
      const sync = await qmsSyncConsoleScripts(py);
      if (sync.added.length) emit(`registered command(s): ${sync.added.join(', ')}`, 'ok');
      if (sync.removed.length) emit(`removed command(s): ${sync.removed.join(', ')}`, 'dim');
      if (sync.skipped.length) emit(`skipped built-in command(s): ${sync.skipped.join(', ')}`, 'dim');
    }, redirectPath, append);
  }
  if (sub === 'freeze') {
    return pyAsync(sh, async (emit) => {
      const py = await ensurePython();
      const code = `import importlib.metadata as md
for d in sorted(md.distributions(), key=lambda d: (d.metadata['Name'] or '').lower()):
    print(f"{d.metadata['Name']}=={d.version}")
`;
      emitPythonResult(emit, await pyRun(py, code));
    }, redirectPath, append);
  }
  return [L(`pip: unknown '${sub}' (try pip help)`, 'err')];
}

function qmsAuditLines(v, pinned) {
  const out = [L(`audit: ${v.count} receipt(s)` + (v.totalCount && v.totalCount !== v.count ? ` (pinned prefix; ${v.totalCount} total)` : ''), v.ok ? 'ok' : 'err')];
  out.push(L(`  chain ${v.chainOk ? 'ok' : 'BROKEN'} · files ${v.fileOk ? 'ok' : 'PROBLEMS'} · errors ${v.errorCount}`, v.ok ? 'dim' : 'err'));
  if (v.firstError) {
    out.push(`  first: ${v.firstError.error}` + (v.firstError.seq != null ? ` at seq ${v.firstError.seq}` : '') + (v.firstError.path ? ` (${v.firstError.path})` : ''));
  }
  if (pinned) out.push('  anchor: pinned head/count', 'dim');
  if (v.last) out.push(`  head: ${v.last.hash.slice(0, 24)}… · seq ${v.last.seq}`, 'dim');
  return out;
}

function qmsAuditPin() {
  const A = window.QMSAudit;
  if (!A) return { ok: false, error: 'audit core not loaded' };
  const v = A.verify(undefined, false);
  if (!v.ok || !v.last) return { ok: false, error: 'chain not intact: ' + (v.firstError && v.firstError.error) };
  const pin = { count: v.count, head: v.last.hash, ts: new Date().toISOString(), key: A.key };
  try {
    writeFile('/tmp/audit_head.json', JSON.stringify(pin, null, 2));
  } catch (e) {
    return { ok: false, error: e.message };
  }
  const r = A.append('audit.head-pin', {
    actor: 'terminal', process: 'audit', count: v.count, head: v.last.hash
  }, [{ path: '/tmp/audit_head.json' }], [A.fileBinding('/tmp/audit_head.json')]);
  if (!r.ok) return { ok: false, error: 'pin written but receipt failed: ' + r.error };
  return { ok: true, pin: pin, count: v.count };
}

function qmsAuditCommand(tokens, sh) {
  const A = window.QMSAudit;
  if (!A) return [L('qminsky: audit core not loaded (reload the OS)', 'err')];
  const sub = tokens[1] || 'status';

  if (sub === 'verify' || sub === 'verify-pinned') {
    const pinned = sub === 'verify-pinned';
    let pin = null;
    if (pinned) {
      const raw = readFile('/tmp/audit_head.json');
      if (!raw) return [L('audit: no pin at /tmp/audit_head.json (run: audit pin)', 'warn')];
      try { pin = JSON.parse(raw); } catch (e) { return [L('audit: pin file is not valid JSON', 'err')]; }
    }
    const v = A.verify(undefined, true, pin || undefined, pinned ? pin.count : undefined);
    const summary = { pinned: pinned, count: v.count, totalCount: v.totalCount, ok: v.ok, chainOk: v.chainOk, fileOk: v.fileOk, errorCount: v.errorCount, firstError: v.firstError };
    A.append('audit.verify' + (pinned ? '-pinned' : ''), {
      actor: 'terminal', process: 'audit', pinned: pinned, count: v.count, totalCount: v.totalCount, ok: v.ok, errorCount: v.errorCount
    }, [], [{ stream: 'summary', sha256: A.hashText(JSON.stringify(summary)), bytes: JSON.stringify(summary).length }]);
    return qmsAuditLines(v, pinned);
  }

  if (sub === 'pin') {
    const r = qmsAuditPin();
    if (!r.ok) return [L(`audit pin failed: ${r.error}`, 'err')];
    return [
      L(`audit: pinned count ${r.count} head ${r.pin.head.slice(0, 24)}…`, 'ok'),
      L('  wrote /tmp/audit_head.json and bound it with audit.head-pin', 'dim')
    ];
  }

  if (sub === 'drill') {
    const kind = tokens[2] || 'edit-output';
    const d = A.drill(kind);
    if (d && d.error) return [L(`audit drill ${kind} failed: ${d.error}`, 'err')];
    const summary = { kind: kind, detected: !!(d && d.detected), breakAt: d && d.breakAt, detail: d && d.detail };
    A.append('audit.drill', {
      actor: 'terminal', process: 'audit', kind: kind,
      detected: !!(d && d.detected), breakError: d && d.breakAt && d.breakAt.error,
      breakSeq: d && d.breakAt && d.breakAt.seq
    }, [], [{ stream: 'summary', sha256: A.hashText(JSON.stringify(summary)), bytes: JSON.stringify(summary).length }]);
    return [
      L(`audit drill ${kind}: ${d && d.detected ? 'DETECTED' : 'NOT DETECTED'}`, d && d.detected ? 'ok' : 'err'),
      L(`  ${d && d.detail || ''}`, 'dim'),
      d && d.breakAt ? L(`  break: seq ${d.breakAt.seq} · ${d.breakAt.error}`, 'warn') : null
    ].filter(Boolean);
  }

  if (sub === 'bind') {
    const arg = tokens[2];
    if (!arg) return [L('usage: audit bind <path>', 'warn')];
    const p = normalizePath(arg, sh ? sh.cwd : '/');
    const binding = A.fileBinding(p);
    if (binding.missing) return [L(`audit bind: ${p}: no such file`, 'err')];
    const r = A.append('terminal.bind', {
      actor: 'terminal', process: 'audit', path: p, sha256: binding.sha256, bytes: binding.bytes,
    }, [{ path: p }], [binding]);
    if (!r.ok) return [L(`audit bind failed: ${r.error}`, 'err')];
    return [
      L(`audit: bound ${p}`, 'ok'),
      L(`  sha256 ${binding.sha256}  ·  seq ${r.receipt ? r.receipt.seq : '?'}`, 'dim'),
    ];
  }

  if (sub === 'export') {
    const json = A.exportJson();
    if (!json) return [L('audit export failed: log is corrupt', 'err')];
    try { writeFile('/tmp/audit_export.json', json); }
    catch (e) { return [L(`audit export failed: ${e.message}`, 'err')]; }
    return [L(`audit: exported ${A.status().count} receipts to /tmp/audit_export.json`, 'ok')];
  }

  if (sub === 'clear') {
    if (!tokens.includes('confirm')) return [L('audit clear: erases all receipts. run: audit clear confirm', 'warn')];
    A.clear();
    A.append('audit.clear', { actor: 'terminal', process: 'audit', note: 'log cleared by operator' }, [], []);
    return [L('audit: receipt log cleared (a fresh audit.clear receipt starts the new log)', 'ok')];
  }

  const v = A.verify(undefined, true);
  return qmsAuditLines(v, false);
}

function qmsAuditExec(raw, sh, redirectPath, append, text, t0, wrote) {
  if (!window.QMSAudit) return;
  try {
    const inputs = [{ command: raw, cwd: sh.cwd }];
    const outputs = (redirectPath && wrote)
      ? [window.QMSAudit.fileBinding(redirectPath)]
      : [{ stream: 'stdout', sha256: window.QMSAudit.hashText(text), bytes: new TextEncoder().encode(text).length }];
    window.QMSAudit.append('terminal.exec', {
      command: raw, cwd: sh.cwd, redirect: redirectPath, append: !!append,
      ms: Math.round(performance.now() - t0)
    }, inputs, outputs);
  } catch (e) { /* the shell must not fail because the ledger is unavailable */ }
}

function qmsAuditAsync(raw, sh, redirectPath, t0) {
  if (!window.QMSAudit) return;
  try {
    window.QMSAudit.append('terminal.async', {
      command: raw, cwd: sh.cwd, redirect: redirectPath, async: true,
      ms: Math.round(performance.now() - t0),
      note: 'output emitted asynchronously; not hashed here'
    }, [{ command: raw, cwd: sh.cwd }], []);
  } catch (e) { /* ignore */ }
}

Object.assign(OS.commands, {
  qnn: (tokens, sh, redirectPath, append) => qnnCommand(tokens, sh, redirectPath, append),
  llm: (tokens, sh, redirectPath, append) => llmCommand(tokens, sh, redirectPath, append),
  python: (tokens, sh, redirectPath, append) => pythonCommand(tokens, sh, redirectPath, append),
  pip: (tokens, sh, redirectPath, append) => pipCommand(tokens, sh, redirectPath, append),
  hybrid: (tokens, sh, redirectPath, append) => hybridCommand(tokens, sh, redirectPath, append),
  vnc: (tokens, sh, redirectPath, append) => {
    const host = tokens[1] || '127.0.0.1';
    const port = tokens[2] || '5900';
    launch('vnc', { host, port });
    return [];
  },
  vault: (tokens) => {
    launch('vault', { demo: tokens.includes('demo') });
    return [];
  },
  audit: (tokens, sh) => qmsAuditCommand(tokens, sh),
  attest: (tokens, sh) => {
    if (typeof window.QMSAttest === 'undefined') return [L('attest: attest_core.js failed to load (reload the OS)', 'err')];
    const done = window.QMSAttest.run(sh).catch((e) => {
      sh.printLine(`attest: ${e && e.message ? e.message : e}`, 'err');
    });
    return { __attestAsync: true, done };
  },
  circuit: (tokens) => qmsCircuitCommand(tokens),
  mission: (tokens) => {
    launch('mission', { clean: !tokens.includes('keep') });
    return [];
  },
  chaos: () => { launch('chaos'); return []; },
  vc: () => { launch('vault-cluster'); return []; },
  qkd: () => { launch('qkd'); return []; },
  qkdlink: () => { launch('qkdlink'); return []; },
  groverlab: () => { launch('grover'); return []; },
  snapshot: () => { launch('snapshot'); return []; },
  sched: () => { launch('scheduler'); return []; },
  selfheal: () => { launch('selfheal'); return []; },
  sandbox: () => { launch('sandbox'); return []; },
  collab: () => { launch('collab'); return []; },
});

function qmsCircuitCommand(tokens) {
  const C = window.QMSCircuit;
  if (!C) return [L('circuit: core not loaded (reload the OS)', 'err')];
  const sub = tokens[1] || 'grover';
  if (sub !== 'grover') return [L('circuit: use circuit grover [n] [target] [shots] (or open Circuit Studio)', 'dim')];
  const n = Math.max(2, Math.min(8, parseInt(tokens[2] || '4', 10)));
  const target = tokens[3] || '5';
  const shots = Math.max(0, Math.min(100000, parseInt(tokens[4] || '1024', 10)));
  const spec = C.groverSpec(n, target);
  const t0 = Date.now();
  const r = C.run(spec, shots, 1234);
  const ms = Date.now() - t0;
  const st = C.simulate(spec);
  const bloch = [];
  for (let q = 0; q < spec.n; q++) bloch.push(C.bloch(st, spec.n, q));
  let rc = null;
  if (window.QMSAudit && window.QMSAudit.append) {
    try {
      rc = window.QMSAudit.append('circuit.run', {
        actor: 'terminal', process: 'circuit',
        n: spec.n, gateCount: spec.gates.length, shots: r.shots, seed: r.seed,
        target: r.target, targetCount: r.targetCount, targetProb: r.targetProb,
        iterations: spec.meta && spec.meta.iterations, grover: !!(spec.meta && spec.meta.grover),
        top: r.top.slice(0, 8), counts: r.counts, bloch, ms,
        circuit: spec.gates
      }, [], []);
    } catch (e) { rc = { error: e.message }; }
  }
  const receipt = rc && rc.ok ? rc.receipt : null;
  const receiptError = rc && !rc.ok ? rc.error : null;
  const out = [
    L(`grover ${spec.n} target ${spec.meta.target} · ${spec.meta.iterations} iterations · ${spec.gates.length} gates`, 'ok'),
    L(`  target ${r.target}: ${r.targetCount}/${r.shots} (${r.targetProb ? (r.targetProb * 100).toFixed(2) + '%' : '—'})`, 'dim'),
    L(`  top: ${r.top.slice(0, 4).map(e => e.bits + ' ' + e.count).join('  ')}`, 'dim'),
    L(`  simulated in ${ms} ms · seed ${r.seed}`, 'dim')
  ];
  if (receipt && receipt.hash) out.push(L(`  receipt seq ${receipt.seq} · ${receipt.hash.slice(0, 24)}…`, 'dim'));
  else if (receiptError) out.push(L('  receipt failed: ' + receiptError, 'warn'));
  else out.push(L('  no receipt (audit core unavailable)', 'warn'));
  return out;
}

/* ============================================================= scheduler */
function runnableProcesses() {
  return OS.processes
    .filter((p) => (p.state === 'ready' || p.state === 'running') && p.app)
    .slice()
    .sort((a, b) => a.priority - b.priority || a.pid - b.pid);
}

function liveWork(p) {
  return p.work || { cpu: 0, claim: null };
}

function liveAllowed(runnable) {
  return (idx) => {
    if (idx === 0) return false;
    let cpu = 0;
    const claims = new Set();
    for (let q = 0; q < runnable.length; q++) {
      if (!((idx >> q) & 1)) continue;
      const w = liveWork(runnable[q]);
      cpu += Number(w.cpu) || 1;
      if (w.claim) {
        if (claims.has(w.claim)) return false;
        claims.add(w.claim);
      }
    }
    return cpu <= (Number(OS.cpuBudget) || 4);
  };
}

function liveSetCost(runnable, selected) {
  let cpu = 0;
  let clash = false;
  const claims = new Set();
  for (const p of runnable) {
    if (!selected.has(p.pid)) continue;
    const w = liveWork(p);
    cpu += Number(w.cpu) || 1;
    if (w.claim) {
      if (claims.has(w.claim)) clash = true;
      claims.add(w.claim);
    }
  }
  return { cpu, clash };
}

function schedulerTick(tickId, force = false) {
  if (!OS.running || !OS.qsimEx) {
    OS.lastRec = null;
    OS.lastRec2 = null;
    OS.lastDual = null;
    OS.lastMulti = null;
    return null;
  }
  const runnable = runnableProcesses();
  if (!runnable.length) {
    OS.lastRec = null;
    OS.lastRec2 = null;
    OS.lastDual = null;
    OS.lastMulti = null;
    return null;
  }
  let recs;
  try {
    if (OS.schedMode === 'qmany' && window.QMany && QMany.ready()) {
      const sharing = QMany.shareState && QMany.shareState().on;
      if (!sharing && runnable.length <= QMany.MAXQ) {
        const project = OS.schedProject !== false;
        let ftIndex = -1;
        let bestPrio = -1;
        for (let i = 0; i < runnable.length; i++) {
          if (!runnable[i].work) continue;
          if (runnable[i].priority > bestPrio) { bestPrio = runnable[i].priority; ftIndex = i; }
        }
        const tickList = runnable.map((p, i) => ({ pid: p.pid, name: p.name, priority: p.priority,
          mem: p.mem, lastTick: p.lastTick, work: p.work, ft: i === ftIndex }));
        const rec = QMany.tickMasked(tickList, tickId, project ? liveAllowed(tickList) : null,
          (tickId * 2654435761) | 0, !project, !!OS.schedEncoded, Number(OS.schedFault) || 0,
          OS.schedEncMode || 'bit', OS.schedSampler || 'joint');
        recs = rec ? [rec] : [];
        OS.lastMulti = rec ? {
          tickId, passes: 1, recs, passLists: [], mode: 'qmany',
          selectedPids: rec.dispatch.map((d) => d.pid),
          coveredPids: runnable.map((p) => p.pid),
          dispatches: rec.dispatch.length,
        } : null;
        OS.lastDual = null;
        OS.lastRec2 = null;
      } else {
        const multi = QMany.sharedTick(runnable, tickId);
        recs = multi.recs;
        OS.lastMulti = multi;
        OS.lastDual = null;
        OS.lastRec2 = null;
      }
    } else if (OS.dual) {
      qminskyMultiPassTick(runnable, tickId);
      recs = OS.lastMulti ? OS.lastMulti.recs : [];
    } else {
      const rec = qminskyTick(runnable, tickId, QMIN);
      OS.lastMulti = null;
      OS.lastDual = null;
      OS.lastRec2 = null;
      recs = rec ? [rec] : [];
    }
  } catch (e) {
    console.error('qminskyTick failed', e);
    toast(`qsim error: ${e.message}`, 'error');
    OS.lastRec2 = null;
    OS.lastMulti = null;
    return null;
  }
  if (!recs.length) {
    OS.lastRec = null;
    OS.lastRec2 = null;
    OS.lastMulti = null;
    return null;
  }
  OS.lastRec = recs[0];
  OS.lastRec2 = recs[1] || null;
  if (recs[0] && recs[0].ft) {
    OS.ftTicks = (OS.ftTicks || 0) + 1;
    const f = recs[0].ft;
    if (f.mode === 'set') {
      if (f.naiveErr > 0) OS.ftNaiveSet = (OS.ftNaiveSet || 0) + 1;
      if (f.encErr > 0) OS.ftEncSet = (OS.ftEncSet || 0) + 1;
    } else {
      if (f.naive !== f.ideal) OS.ftNaive = (OS.ftNaive || 0) + 1;
      if (f.enc !== f.ideal) OS.ftEnc = (OS.ftEnc || 0) + 1;
    }
  }
  const selected = new Map();
  for (const r of recs) {
    if (!r) continue;
    if (Array.isArray(r.dispatch) && r.dispatch.length) {
      for (const d of r.dispatch) if (!selected.has(d.pid)) selected.set(d.pid, { rec: r, d });
    } else if (r.selectedPid && !selected.has(r.selectedPid)) {
      selected.set(r.selectedPid, { rec: r, d: { pid: r.selectedPid, q: r.sel, p: r.p[r.sel] } });
    }
  }
  OS.schedTicks = (OS.schedTicks || 0) + 1;
  for (const pid of selected.keys()) OS.schedShare[pid] = (OS.schedShare[pid] || 0) + 1;
  if (!Array.isArray(OS.schedHist)) OS.schedHist = [];
  OS.schedHist.push(Array.from(selected.keys()));
  if (OS.schedHist.length > 64) OS.schedHist.shift();
  const srcRec = recs.find((r) => r && r.maskFail);
  if (srcRec) {
    OS.schedMaskFails = (OS.schedMaskFails || 0) + 1;
    OS.schedViolLog.push({ tick: tickId, mode: OS.schedMode, sampler: srcRec.sampler,
      names: [], cpu: 0, clash: false, budget: Number(OS.cpuBudget) || 4,
      maskFail: { idx: srcRec.maskFail.idx, bits: srcRec.maskFail.bits.join(''), fellBack: srcRec.maskFail.fellBack } });
    if (OS.schedViolLog.length > 8) OS.schedViolLog.shift();
  }
  let cost = liveSetCost(runnable, selected);
  let overcommit = cost.clash || cost.cpu > (Number(OS.cpuBudget) || 4);
  if (overcommit) {
    // The measured set failed the constraint predicate.  Rather than apply it
    // (or merely count it), fall back to the highest-priority feasible single
    // process and record the guard firing: the dispatcher is the last line of
    // defence, whatever produced the bits.
    const rank = runnable.slice().sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0));
    const pick = rank.find((p) => {
      const w = liveWork(p);
      return (Number(w.cpu) || 1) <= (Number(OS.cpuBudget) || 4);
    });
    if (pick) {
      const badNames = [...selected.keys()].map((pid) => {
        const q = runnable.find((x) => x.pid === pid);
        return q ? q.name : String(pid);
      });
      OS.schedGuardLog = OS.schedGuardLog || [];
      OS.schedGuardLog.push({ tick: tickId, names: badNames, cpu: cost.cpu, clash: cost.clash,
        budget: Number(OS.cpuBudget) || 4, sampler: OS.schedSampler || 'joint', picked: pick.name,
        recs: recs.length });
      if (OS.schedGuardLog.length > 8) OS.schedGuardLog.shift();
      selected.clear();
      selected.set(pick.pid, { rec: null, d: { pid: pick.pid, q: -1, p: 1 } });
      cost = liveSetCost(runnable, selected);
      overcommit = false;
      OS.schedGuarded = (OS.schedGuarded || 0) + 1;
    } else {
      OS.schedViolations++;
    }
  }
  if (overcommit) {
    const names = [...selected.keys()].map((pid) => {
      const q = runnable.find((x) => x.pid === pid);
      return q ? q.name : String(pid);
    });
    OS.schedViolLog.push({ tick: tickId, mode: OS.schedMode, sampler: OS.schedSampler || 'joint',
      names, cpu: cost.cpu, clash: cost.clash, budget: Number(OS.cpuBudget) || 4 });
    if (OS.schedViolLog.length > 8) OS.schedViolLog.shift();
  }
  for (const p of runnable) {
    if (p.work && p.work.left > 0 && tickId > p.work.deadline && !p.work.missed) {
      p.work.missed = true;
      OS.schedMisses++;
    }
  }
  for (const p of runnable) {
    const hit = selected.get(p.pid);
    if (hit) {
      p.state = 'running';
      p.ticks++;
      p.cpu = Math.round((Number(hit.d && hit.d.p) || 0) * 100);
      p.lastTick = tickId;
      if (p.work && p.work.left > 0 && !overcommit) {
        p.work.left -= 1;
        p.work.done = (p.work.done || 0) + 1;
        if (p.work.left === 0) p.work.finished = tickId;
      }
      if (p.app && typeof p.app.onTick === 'function') {
        try {
          const keep = p.app.onTick(p, hit.rec);
          if (keep === false) p.state = 'terminated';
        } catch (e) {
          console.warn('onTick failed for', p.name, e);
        }
      }
    } else {
      p.state = 'ready';
      p.cpu = 0;
    }
  }
  updateTaskMetrics();
  return recs[0];
}

/* ============================================================== apps */
function makeCalculator() {
  const app = {
    label: 'Calculator', icon: '▤', defaultWidth: 330, defaultHeight: 460, baseMem: 512,
    mount(body) {
      body.innerHTML = `
        <div class="calc-app">
          <div class="calc-display">
            <div class="calc-expr" data-expr></div>
            <div class="calc-result" data-result></div>
          </div>
          <div class="calc-keys" data-keys></div>
        </div>`;
      let expr = '';
      const exprEl = body.querySelector('[data-expr]');
      const resultEl = body.querySelector('[data-result]');
      const keys = body.querySelector('[data-keys]');
      const safeExpr = () => expr.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
      const live = () => {
        exprEl.textContent = expr || '0';
        let shown = '0';
        const e = safeExpr();
        if (e) {
          if (/^[0-9+\-*/%.()\s]+$/.test(e)) {
            try {
              const v = Function('"use strict"; return (' + e + ');')();
              if (Number.isFinite(v)) shown = String(v);
            } catch (err) { shown = '…'; }
          } else shown = '…';
        }
        resultEl.textContent = shown;
      };
      const press = (k) => {
        if (k === 'C') expr = '';
        else if (k === '⌫') expr = expr.slice(0, -1);
        else if (k === '=') {
          const e = safeExpr();
          if (e && /^[0-9+\-*/%.()\s]+$/.test(e)) {
            try {
              const v = Function('"use strict"; return (' + e + ');')();
              if (Number.isFinite(v)) { expr = String(v); }
            } catch (err) { /* keep expression */ }
          }
        } else expr += k;
        live();
      };
      keys.innerHTML = `
        <button class="calc-key" data-k="C">C</button>
        <button class="calc-key" data-k="(">(</button>
        <button class="calc-key" data-k=")">)</button>
        <button class="calc-key op" data-k="÷">÷</button>
        <button class="calc-key" data-k="7">7</button>
        <button class="calc-key" data-k="8">8</button>
        <button class="calc-key" data-k="9">9</button>
        <button class="calc-key op" data-k="×">×</button>
        <button class="calc-key" data-k="4">4</button>
        <button class="calc-key" data-k="5">5</button>
        <button class="calc-key" data-k="6">6</button>
        <button class="calc-key op" data-k="−">−</button>
        <button class="calc-key" data-k="1">1</button>
        <button class="calc-key" data-k="2">2</button>
        <button class="calc-key" data-k="3">3</button>
        <button class="calc-key op" data-k="+">+</button>
        <button class="calc-key zero" data-k="0">0</button>
        <button class="calc-key" data-k=".">.</button>
        <button class="calc-key eq" data-k="⌫">⌫</button>
        <button class="calc-key eq" data-k="=">=</button>
      `;
      keys.addEventListener('click', (e) => {
        const b = e.target.closest('[data-k]');
        if (b) press(b.dataset.k);
      });
      live();
    },
  };
  return app;
}

// Normalize what the user typed in either browser app. A bare token is a
// host (example.com); anything path-like or ambiguous is resolved against the
// OS document base, so "/testpage.html" and "sub/page.html" work instead of
// becoming "http:///testpage.html". The old "prefix http://" logic mangled
// every relative path and produced a silent navigation failure.
function normalizeBrowserUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return {error: 'empty URL'};
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) {
    if (!/^https?:\/\//i.test(s)) return {error: `unsupported scheme (http/https only): ${s}`};
    return {url: s};
  }
  // Host, optional port and optional path. The TLD guard keeps a local
  // file name such as "testpage.html" from being read as a host.
  const HOST_TLD = /(?:\.(?:com|org|net|edu|gov|io|dev|app|co|ai|info|biz|xyz|me|tv|cc|us|uk|de|eu|cn|ru|br|in|jp|au|ca|nl|se|no|fi|pl|tr|sg|hk|local))$/i;
  if (/^(?:localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:\/.*)?$/i.test(s) ||
      (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(s) && HOST_TLD.test(s))) {
    return {url: /^https?:\/\//i.test(s) ? s : 'http://' + s};
  }
  // Path-like: leading slash, ./, ../, or a slash after the first segment.
  if (/^\/(?!\/)/.test(s) || /^\.{1,2}\//.test(s) || /^[^/]*\//.test(s)) {
    try { return {url: new URL(s, location.href).href}; } catch (e) { return {error: 'bad URL'}; }
  }
  // Fallback: treat anything else as relative to the current document.
  try { return {url: new URL(s, location.href).href}; } catch (e) { return {error: 'bad URL'}; }
}

function makeBrowserApp(opts = {}) {
  let initial = opts.url || '';
  let history = [];
  let hindex = -1;
  let token = 0;
  let current = '';
  let lastTitle = '';
  let urlEl = null;
  let statusEl = null;
  let bodyEl = null;
  let goEl = null;
  let backEl = null;
  let reloadEl = null;
  let jsEl = null;
  let forwardEl = null;
  let refreshTimer = null;
  let zoom = 1;
  let keyHandler = null;
  let jsMode = 'auto'; // 'auto' | 'on' | 'off'

  const resolve = (u, base) => {
    try { return new URL(u, base).href; } catch (e) { return null; }
  };

  const parseTranscript = (out) => {
    const st = { status: '', title: '', text: '', links: [] };
    const anchors = new Map();
    for (const ln of String(out || '').split('\n')) {
      if (ln.startsWith('STATUS ')) st.status = ln.slice(7);
      else if (ln.startsWith('TITLE ')) st.title = ln.slice(6);
      else if (ln.startsWith('TEXT ')) st.text = ln.slice(5);
      else if (ln.startsWith('LINKEXT ')) {
        const p = ln.split(' ');
        anchors.set(Number(p[1]), p.slice(2).join(' '));
      } else if (ln.startsWith('LINK ')) {
        const p = ln.split(' ');
        st.links.push({ idx: Number(p[1]), url: p.slice(2).join(' ') });
      }
    }
    for (const l of st.links) l.anchor = anchors.get(l.idx) || l.url;
    return st;
  };

  // The wasm DOM transcript is a flat preorder stream of NODE/ATTR/TEXT
  // lines.  The number on NODE and ATTR is the element depth (0 = root), and
  // the number on TEXT is depth + 1, i.e. the parent element.  Build the tree
  // with a depth-indexed stack so sibling elements (which reuse their depth)
  // stay distinct.
  const parseDom = (dom) => {
    const images = [];
    const forms = [];
    let currentForm = null;
    let currentSelect = null;
    const stack = []; // stack[depth] = node
    const nodes = [];
    for (const line of String(dom || '').split('\n')) {
      if (line.startsWith('NODE ')) {
        const p = line.split(' ');
        const depth = Number(p[1]);
        const tag = String(p[2] || '').toLowerCase();
        // The stack is depth-indexed: pop any levels deeper than this node,
        // then attach to stack[depth - 1] (the parent at the previous depth).
        while (stack.length > depth) stack.pop();
        const parent = depth > 0 ? stack[depth - 1] : null;
        const node = { id: nodes.length, tag, attrs: {}, text: '', options: [], children: [], parent: parent || null };
        nodes.push(node);
        if (parent) parent.children.push(node);
        stack[depth] = node;
        if (tag === 'form') {
          currentForm = { attrs: node.attrs, controls: [], labels: [], node };
          forms.push(currentForm);
        } else if (tag === 'input' || tag === 'select' || tag === 'textarea' || tag === 'button') {
          if (currentForm) currentForm.controls.push(node);
          currentSelect = tag === 'select' ? node : null;
        } else if (tag === 'option') {
          if (currentSelect) currentSelect.options.push(node);
        } else if (tag === 'optgroup') {
          // options inside an optgroup still belong to the enclosing select
        } else {
          currentSelect = null;
        }
        if (tag === 'label' && currentForm) currentForm.labels.push(node);
        if (tag === 'img') images.push({ attrs: node.attrs, alt: node.attrs.alt || '', src: node.attrs.src || '' });
      } else if (line.startsWith('ATTR ')) {
        const p = line.split(' ');
        const node = stack[Number(p[1])];
        if (node) node.attrs[p[2]] = p.slice(3).join(' ');
      } else if (line.startsWith('TEXT ')) {
        const p = line.split(' ');
        const node = stack[Number(p[1]) - 1];
        if (node) node.text += (node.text ? ' ' : '') + p.slice(2).join(' ');
      }
    }
    // Image entries are created at NODE time, before ATTR lines populate
    // the node; fill alt/src after the stream is complete.
    for (const im of images) {
      im.alt = im.attrs.alt || '';
      im.src = im.attrs.src || '';
    }
    // Attach the control list back to the form node in the tree; the renderer
    // walks the tree, not the flat form list.
    for (const f of forms) if (f.node) f.node.controls = f.controls;
    const controlTag = (t) => t === 'input' || t === 'select' || t === 'textarea' || t === 'button';
    const labelTextFor = (c) => {
      const id = c.attrs.id;
      if (id) {
        for (const n of nodes) {
          if (n.tag === 'label' && n.attrs.for === id) return (n.text || '').trim();
        }
      }
      let a = c.parent;
      while (a) {
        if (a.tag === 'label') return (a.text || '').trim();
        a = a.parent;
      }
      return c.attrs['aria-label'] || c.attrs.name || String(c.attrs.type || c.tag);
    };
    for (const n of nodes) if (controlTag(n.tag)) n.labelText = labelTextFor(n);
    return { root: nodes[0] || null, images, forms };
  };

  const renderControl = (c, form) => {
    const a = c.attrs;
    const id = a.id || '';
    const labelText = c.labelText || String(a.type || c.tag || 'control');
    const label = () => {
      const l = document.createElement('label');
      l.textContent = labelText;
      if (id) l.htmlFor = id;
      return l;
    };
    const wrap = (control) => {
      if (id) control.id = id;
      const row = document.createElement('div');
      row.style.margin = '8px 0';
      row.appendChild(label());
      row.appendChild(control);
      return row;
    };
    if (c.tag === 'input') {
      const type = String(a.type || 'text').toLowerCase();
      if (type === 'hidden') {
        const inp = document.createElement('input');
        inp.type = 'hidden';
        if (a.name) inp.name = a.name;
        if (a.value !== undefined) inp.value = a.value;
        if (id) inp.id = id;
        return inp;
      }
      if (type === 'file') {
        form.__hasFile = true;
        const inp = document.createElement('input');
        inp.type = 'file';
        if (a.name) inp.name = a.name;
        if (id) inp.id = id;
        const row = document.createElement('div');
        row.style.margin = '8px 0';
        row.appendChild(label());
        row.appendChild(inp);
        const note = document.createElement('span');
        note.className = 'dim';
        note.style.fontSize = '12px';
        note.textContent = ' (file uploads are not supported by this app)';
        row.appendChild(note);
        return row;
      }
      if (type === 'checkbox' || type === 'radio') {
        const inp = document.createElement('input');
        inp.type = type;
        if (a.name) inp.name = a.name;
        inp.value = a.value !== undefined ? a.value : 'on';
        if (a.checked !== undefined) inp.checked = true;
        if (a.disabled !== undefined) inp.disabled = true;
        if (id) inp.id = id;
        const l = document.createElement('label');
        l.textContent = labelText;
        if (id) l.htmlFor = id;
        const row = document.createElement('div');
        row.style.margin = '4px 0';
        row.appendChild(inp);
        row.appendChild(l);
        return row;
      }
      const inp = document.createElement('input');
      const isButton = type === 'submit' || type === 'button' || type === 'reset';
      inp.type = isButton ? type : 'text';
      if (a.name) inp.name = a.name;
      if (isButton) {
        inp.value = a.value !== undefined ? a.value : labelText;
        if (a.disabled !== undefined) inp.disabled = true;
        for (const k of ['formaction', 'formmethod', 'formenctype']) {
          if (a[k] !== undefined) inp.setAttribute(k, a[k]);
        }
        return inp;
      }
      if (a.value !== undefined) inp.value = a.value;
      if (a.placeholder !== undefined) inp.placeholder = a.placeholder;
      if (a.disabled !== undefined) inp.disabled = true;
      if (a.readonly !== undefined) inp.readOnly = true;
      return wrap(inp);
    }
    if (c.tag === 'textarea') {
      const ta = document.createElement('textarea');
      if (a.name) ta.name = a.name;
      ta.value = c.text || '';
      if (a.disabled !== undefined) ta.disabled = true;
      if (a.readonly !== undefined) ta.readOnly = true;
      return wrap(ta);
    }
    if (c.tag === 'select') {
      const sel = document.createElement('select');
      if (a.name) sel.name = a.name;
      if (id) sel.id = id;
      if (a.multiple !== undefined) sel.multiple = true;
      const opts = c.options && c.options.length ? c.options : [];
      if (!opts.length) {
        const o = document.createElement('option');
        o.textContent = labelText;
        sel.appendChild(o);
      }
      for (const o of opts) {
        const op = document.createElement('option');
        op.value = o.attrs.value !== undefined ? o.attrs.value : (o.text || '');
        op.textContent = o.text || op.value;
        if (o.attrs.selected !== undefined) op.selected = true;
        sel.appendChild(op);
      }
      if (a.disabled !== undefined) sel.disabled = true;
      return wrap(sel);
    }
    if (c.tag === 'button') {
      const b = document.createElement('button');
      const type = String(a.type || 'submit').toLowerCase();
      b.type = type === 'submit' || type === 'reset' || type === 'button' ? type : 'submit';
      if (a.name) b.name = a.name;
      if (a.value !== undefined) b.value = a.value;
      b.textContent = c.text || a.value || labelText;
      if (a.disabled !== undefined) b.disabled = true;
      for (const k of ['formaction', 'formmethod', 'formenctype']) {
        if (a[k] !== undefined) b.setAttribute(k, a[k]);
      }
      return b;
    }
    return null;
  };

  const renderImages = (images, url) => {
    if (!images.length) return;
    const h2 = document.createElement('h2');
    h2.style.fontSize = '14px';
    h2.style.margin = '18px 0 8px';
    h2.textContent = `Images (${images.length})`;
    bodyEl.appendChild(h2);
    for (const im of images) {
      const fig = document.createElement('figure');
      fig.style.margin = '12px 0';
      const img = document.createElement('img');
      img.alt = im.alt || 'image';
      img.style.maxWidth = '100%';
      img.style.height = 'auto';
      let abs = im.src;
      if (/^data:/i.test(abs) || /^blob:/i.test(abs)) {
        img.src = abs;
      } else {
        abs = resolve(abs, url) || abs;
        img.src = /^https?:/i.test(abs) ? '/img?url=' + encodeURIComponent(abs) : abs;
      }
      img.addEventListener('error', () => {
        const ph = document.createElement('div');
        ph.className = 'dim';
        ph.style.padding = '12px';
        ph.style.border = '1px dashed var(--line)';
        ph.textContent = `Image unavailable: ${abs}`;
        img.replaceWith(ph);
      });
      fig.appendChild(img);
      const cap = document.createElement('figcaption');
      cap.className = 'dim';
      cap.style.fontSize = '12px';
      cap.textContent = im.alt ? `${im.alt} — ${abs}` : abs;
      fig.appendChild(cap);
      bodyEl.appendChild(fig);
    }
  };

  const submitForm = async (form, f, method, enctype, actionOverride, submitter) => {
    const mine = token;
    if (form.__hasFile || enctype === 'multipart/form-data') {
      statusEl.textContent = 'browser: file/multipart uploads are not supported by this app';
      return;
    }
    let fd;
    try {
      fd = submitter ? new FormData(form, submitter) : new FormData(form);
    } catch (e) {
      fd = new FormData(form);
      if (submitter && submitter.name) fd.append(submitter.name, submitter.value);
    }
    const qs = new URLSearchParams();
    for (const [k, v] of fd.entries()) {
      if (typeof v === 'string') qs.append(k, v);
    }
    const action = svlsResolve(actionOverride || f.attrs.action || current, current) || current;
    const t0 = performance.now();
    statusEl.textContent = `${method === 'post' ? 'POST' : 'GET'} ${action} …`;
    if (method === 'post') {
      try {
        const res = await SvlBrowser.runFetch(action, {
          method: 'POST',
          body: qs.toString(),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        });
        if (mine !== token) return;
        const ms = Math.round(performance.now() - t0);
        const st = parseTranscript(res.output);
        if (res.rc !== 0) {
          statusEl.textContent = `browser: engine failed (rc ${res.rc})`;
          return;
        }
        commitResponse(res, action, ms, `POST ${st.status} · ${ms} ms`, true);
      } catch (err) {
        if (mine !== token) return;
        statusEl.textContent = 'browser: request failed';
        bodyEl.innerHTML = '';
        const p = document.createElement('p');
        p.className = 'dim';
        p.textContent = `browser: ${err && err.message ? err.message : err}`;
        bodyEl.appendChild(p);
      }
    } else {
      const qsStr = qs.toString();
      const target = qsStr ? action + (action.includes('?') ? '&' : '?') + qsStr : action;
      navigate(target, true);
    }
  };

  const renderForms = (forms, url) => {
    if (!forms.length) return;
    const h2 = document.createElement('h2');
    h2.style.fontSize = '14px';
    h2.style.margin = '18px 0 8px';
    h2.textContent = `Forms (${forms.length})`;
    bodyEl.appendChild(h2);
    for (const f of forms) {
      const fs = document.createElement('fieldset');
      fs.style.margin = '14px 0';
      fs.style.padding = '10px 12px';
      const legend = document.createElement('legend');
      legend.textContent = `${f.attrs.name || 'Form'} · ${String(f.attrs.method || 'get').toUpperCase()} ${f.attrs.action || ''}`;
      fs.appendChild(legend);
      const method = String(f.attrs.method || 'get').toLowerCase();
      const enctype = String(f.attrs.enctype || 'application/x-www-form-urlencoded').toLowerCase();
      const form = document.createElement('form');
      form.action = resolve(f.attrs.action || '', url) || url;
      form.method = method === 'post' ? 'post' : 'get';
      form.enctype = enctype;
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const sub = e.submitter || null;
        let m = method;
        let enc = enctype;
        let act = f.attrs.action || '';
        if (sub) {
          const fa = sub.getAttribute('formaction');
          if (fa) act = fa;
          const fm = sub.getAttribute('formmethod');
          if (fm) m = String(fm).toLowerCase();
          const fe = sub.getAttribute('formenctype');
          if (fe) enc = String(fe).toLowerCase();
        }
        submitForm(form, f, m, enc, act, sub);
      });
      for (const c of f.controls) {
        const el = renderControl(c, form);
        if (el) form.appendChild(el);
      }
      fs.appendChild(form);
      bodyEl.appendChild(fs);
    }
  };

  // SVL DOM tree renderer. browser.wasm's dom_parse emits the full preorder
  // NODE/ATTR/TEXT stream; this builds a small semantic tree and renders it
  // with DOM APIs/textContent (no innerHTML), plus a minimal CSS layer. The
  // SVL engine owns HTTP framing/HTML parsing; JS owns layout/rendering.
  const SVL_SKIP_TAGS = new Set([
    'head', 'title', 'script', 'style', 'link', 'meta', 'base', 'noscript',
    'template', 'iframe', 'frame', 'frameset', 'object', 'embed', 'canvas',
    'video', 'audio', 'source', 'track', 'svg', 'path', 'circle', 'rect',
    'line', 'polyline', 'polygon', 'ellipse', 'g', 'defs', 'linearGradient',
    'radialGradient', 'stop', 'use', 'image', 'math', 'mrow', 'msqrt', 'mi',
    'mn', 'mo',
  ]);
  const SVL_FORM_CONTROLS = new Set(['input', 'select', 'textarea', 'button']);

  const svlsResolve = (u, base) => {
    try { return new URL(u, base).href; } catch (e) { return null; }
  };

  const svlsMakeImage = (node, baseUrl) => {
    const img = document.createElement('img');
    img.alt = node.attrs.alt || '';
    const src = node.attrs.src || '';
    if (/^(data|blob):/i.test(src)) {
      img.src = src;
    } else {
      const abs = svlsResolve(src, baseUrl);
      img.src = /^https?:/i.test(abs || '')
        ? '/img?url=' + encodeURIComponent(abs)
        : (abs || src);
    }
    img.style.maxWidth = '100%';
    img.style.height = 'auto';
    img.addEventListener('error', () => {
      const ph = document.createElement('div');
      ph.className = 'dim';
      ph.style.padding = '12px';
      ph.style.border = '1px dashed var(--line)';
      ph.textContent = `Image unavailable: ${img.getAttribute('src') || ''}`;
      img.replaceWith(ph);
    });
    return img;
  };

  const svlsTreeHasContent = (root) => {
    if (!root) return false;
    const body = root.tag === 'html'
      ? (root.children || []).find((c) => c.tag === 'body')
      : root;
    if (!body) return false;
    if ((body.text || '').trim()) return true;
    return (body.children || []).some((c) => !SVL_SKIP_TAGS.has(c.tag));
  };

  const SVL_MAX_CSS_BYTES = 4 * 1024 * 1024;

  const svlsAbsUrl = (u, base) => {
    try { return new URL(u, base).href; } catch (e) { return null; }
  };

  const svlsRewriteCssUrls = (css, baseUrl) => css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, q, raw) => {
    const abs = svlsAbsUrl(raw.trim(), baseUrl);
    if (!abs) return m;
    const safe = abs.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `url("${safe}")`;
  });

  const svlsCleanCss = (css) => {
    const sep = css.search(/\r?\n\r?\n/);
    if (sep !== -1) {
      const head = css.slice(0, sep);
      if (/^HTTP\//.test(head.trim()) || /Content-(Length|Type|Encoding|Location|Transfer-Encoding):/i.test(head)) {
        return css.slice(sep + 2);
      }
    }
    return css;
  };

  const svlsFetchCss = async (url, depth, seen) => {
    if (depth > 2 || seen.has(url)) return '';
    seen.add(url);
    try {
      const doFetch = (window.QMSAUTH && window.QMSAUTH.fetch) ? window.QMSAUTH.fetch : fetch;
      const res = await doFetch('/proxy?url=' + encodeURIComponent(url), { credentials: 'same-origin' });
      if (!res.ok) return '';
      const css = await res.text();
      if (!css || css.length > SVL_MAX_CSS_BYTES) return '';
      return svlsRewriteCssUrls(svlsCleanCss(css), url);
    } catch (e) { return ''; }
  };

  const svlsCollectCss = (root, baseUrl, links, styles, depth) => {
    if (!root || depth > 12) return;
    if (root.tag === 'link') {
      const rel = String(root.attrs.rel || '').toLowerCase();
      if (rel.indexOf('stylesheet') !== -1 && root.attrs.href) {
        const abs = svlsAbsUrl(root.attrs.href, baseUrl);
        if (abs) links.push(abs);
      }
    } else if (root.tag === 'style' && root.text) {
      styles.push(root.text);
    }
    for (const c of root.children || []) svlsCollectCss(c, baseUrl, links, styles, depth + 1);
  };

  const svlsLoadPageCss = (root, baseUrl, styleEl) => {
    const links = [], styles = [];
    svlsCollectCss(root, baseUrl, links, styles, 0);
    if (!links.length && !styles.length) return;
    const parts = styles.slice();
    const seen = new Set();
    Promise.all(links.slice(0, 12).map((u) => svlsFetchCss(u, 0, seen)))
      .then((csses) => {
        for (const c of csses) if (c) parts.push(c);
        if (parts.length) styleEl.textContent += '\n' + parts.join('\n');
      })
      .catch(() => {});
  };

  const svlsCopyAttrs = (el, node) => {
    const attrs = node.attrs || {};
    if (attrs.id) el.id = attrs.id;
    if (attrs.class) el.className = attrs.class;
    if (attrs.title) el.title = attrs.title;
    if (attrs.dir) el.dir = attrs.dir;
    if (attrs.lang) el.lang = attrs.lang;
    if (attrs.role) el.setAttribute('role', attrs.role);
    for (const k of Object.keys(attrs)) {
      if (k.indexOf('aria-') === 0) el.setAttribute(k, attrs[k]);
    }
    return el;
  };

  const svlsRenderTree = (root, url, st, ms, media, banner) => {
    if (!root) return false;
    const body = root.tag === 'html'
      ? (root.children || []).find((c) => c.tag === 'body')
      : root;
    if (!body || !svlsTreeHasContent(root)) return false;

    let baseUrl = url;
    const findBase = (n) => {
      if (!n) return;
      if (n.tag === 'base' && n.attrs.href) {
        const b = svlsResolve(n.attrs.href, url);
        if (b) baseUrl = b;
      }
      for (const c of n.children || []) findBase(c);
    };
    findBase(root);

    const style = document.createElement('style');
    style.textContent = `
      .svl-page { font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; color: #111; }
      .svl-page h1 { font-size: 22px; line-height: 1.2; margin: 18px 0 8px; }
      .svl-page h2 { font-size: 18px; margin: 16px 0 6px; }
      .svl-page h3 { font-size: 16px; margin: 14px 0 6px; }
      .svl-page h4, .svl-page h5, .svl-page h6 { font-size: 14px; margin: 12px 0 4px; }
      .svl-page p { margin: 8px 0; }
      .svl-page a { color: #0b5fff; text-decoration: underline; }
      .svl-page a:hover { text-decoration: none; }
      .svl-page img { max-width: 100%; height: auto; }
      .svl-page figure { margin: 12px 0; }
      .svl-page figcaption { font-size: 12px; color: #555; }
      .svl-page ul, .svl-page ol { margin: 8px 0 8px 22px; padding: 0; }
      .svl-page li { margin: 2px 0; }
      .svl-page table { border-collapse: collapse; margin: 10px 0; }
      .svl-page th, .svl-page td { border: 1px solid #bbb; padding: 4px 7px; text-align: left; vertical-align: top; }
      .svl-page th { background: #f2f4f7; }
      .svl-page pre { font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; background: #f6f8fa; border: 1px solid #d0d7de; border-radius: 4px; padding: 8px; overflow: auto; white-space: pre-wrap; }
      .svl-page code { font: 12px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; background: #f6f8fa; border-radius: 3px; padding: 1px 3px; }
      .svl-page pre code { background: none; padding: 0; }
      .svl-page blockquote { margin: 10px 0 10px 18px; padding-left: 10px; border-left: 3px solid #ccc; color: #333; }
      .svl-page hr { border: 0; border-top: 1px solid #ccc; margin: 14px 0; }
      .svl-page form { margin: 10px 0; padding: 10px; border: 1px solid #d0d7de; border-radius: 6px; background: #fafbfc; }
      .svl-page fieldset { margin: 10px 0; padding: 8px 10px; border: 1px solid #d0d7de; border-radius: 6px; }
      .svl-page label { display: block; margin: 6px 0 2px; font-size: 13px; }
      .svl-page input, .svl-page select, .svl-page textarea { font: inherit; padding: 5px 7px; border: 1px solid #aaa; border-radius: 4px; box-sizing: border-box; }
      .svl-page textarea { min-height: 60px; width: 100%; }
      .svl-page button { font: inherit; padding: 5px 10px; border: 1px solid #888; border-radius: 4px; background: #eee; cursor: pointer; }
      .svl-page button:hover { background: #e2e6ea; }
      .svl-page [data-svl-block] { display: block; }
      .svl-page [data-svl-inline] { display: inline; }
    `;
    bodyEl.appendChild(style);
    svlsLoadPageCss(root, baseUrl, style);

    const wrap = document.createElement('div');
    wrap.className = 'svl-page';
    wrap.style.maxWidth = '980px';
    wrap.style.margin = '0 auto';
    bodyEl.appendChild(wrap);

    const meta = document.createElement('div');
    meta.className = 'dim';
    meta.style.fontSize = '12px';
    meta.style.margin = '0 0 12px';
    meta.textContent = `HTTP ${st.status} · ${ms} ms · ${media.images.length} image(s) · ${media.forms.length} form(s) · ${st.links.length} link${st.links.length === 1 ? '' : 's'} · ${st.title || url}`;
    wrap.appendChild(meta);

    if (banner) {
      const b = document.createElement('div');
      b.className = 'dim';
      b.style.margin = '0 0 10px';
      b.style.padding = '6px 8px';
      b.style.border = '1px solid var(--line)';
      b.textContent = banner;
      wrap.appendChild(b);
    }

    const renderNode = (node, container) => {
      if (!node) return;
      const tag = node.tag;
      if (SVL_SKIP_TAGS.has(tag)) return;

      if (tag === 'form') {
        const form = document.createElement('form');
        const method = String(node.attrs.method || 'get').toLowerCase();
        const enctype = String(node.attrs.enctype || 'application/x-www-form-urlencoded').toLowerCase();
        form.action = svlsResolve(node.attrs.action || '', baseUrl) || baseUrl;
        form.method = method === 'post' ? 'post' : 'get';
        form.enctype = enctype;
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          const sub = e.submitter || null;
          let m = method;
          let enc = enctype;
          let act = node.attrs.action || '';
          if (sub) {
            const fa = sub.getAttribute('formaction');
            if (fa) act = fa;
            const fm = sub.getAttribute('formmethod');
            if (fm) m = String(fm).toLowerCase();
            const fe = sub.getAttribute('formenctype');
            if (fe) enc = String(fe).toLowerCase();
          }
          submitForm(form, node, m, enc, act, sub);
        });
        container.appendChild(form);
        for (const c of node.controls || []) {
          const el = renderControl(c, form);
          if (el) form.appendChild(el);
        }
        return;
      }

      if (tag === 'img') {
        container.appendChild(svlsMakeImage(node, baseUrl));
        return;
      }

      if (tag === 'a') {
        const href = node.attrs.href || '';
        if (href.startsWith('#')) {
          const frag = href.slice(1);
          const a = document.createElement('a');
          svlsCopyAttrs(a, node);
          a.href = '#' + frag;
          if (node.text) a.appendChild(document.createTextNode(node.text));
          for (const child of node.children || []) renderNode(child, a);
          a.addEventListener('click', (e) => {
            e.preventDefault();
            const el = frag ? document.getElementById(frag) : null;
            if (el) el.scrollIntoView({ block: 'start' });
            else statusEl.textContent = 'browser: fragment not found: #' + frag;
          });
          container.appendChild(a);
          return;
        }
        const abs = /^https?:/i.test(href) ? href : svlsResolve(href, baseUrl);
        if (!abs || !/^https?:/i.test(abs)) {
          if (/^(mailto|tel):/i.test(href)) {
            const a = document.createElement('a');
            svlsCopyAttrs(a, node);
            a.href = href;
            a.textContent = node.text || href;
            for (const child of node.children || []) renderNode(child, a);
            a.addEventListener('click', (e) => {
              e.preventDefault();
              try {
                window.location.href = href;
                statusEl.textContent = 'browser: opening ' + href;
              } catch (err) {
                statusEl.textContent = 'browser: cannot open ' + href;
              }
            });
            container.appendChild(a);
            return;
          }
          const span = document.createElement('span');
          if (node.text) span.appendChild(document.createTextNode(node.text));
          for (const child of node.children || []) renderNode(child, span);
          container.appendChild(span);
          return;
        }
        const a = document.createElement('a');
        svlsCopyAttrs(a, node);
        a.href = abs;
        if (node.text) a.appendChild(document.createTextNode(node.text));
        for (const child of node.children || []) renderNode(child, a);
        a.addEventListener('click', (e) => {
          e.preventDefault();
          navigate(abs, true);
        });
        container.appendChild(a);
        return;
      }

      if (tag === 'br') { container.appendChild(document.createElement('br')); return; }
      if (tag === 'hr') { container.appendChild(document.createElement('hr')); return; }

      if (SVL_FORM_CONTROLS.has(tag)) {
        // Standalone control (not inside a form): render a labeled row.
        const row = document.createElement('div');
        row.style.margin = '8px 0';
        const label = document.createElement('label');
        label.textContent = node.labelText || node.attrs.name || tag;
        row.appendChild(label);
        const ctrl = renderControl(node, { __hasFile: false });
        if (ctrl) row.appendChild(ctrl);
        container.appendChild(row);
        return;
      }

      let el;
      if (/^[a-z][a-z0-9-]*$/.test(tag)) {
        el = document.createElement(tag);
      } else {
        el = document.createElement('div');
        el.dataset.svlTag = tag;
      }
      svlsCopyAttrs(el, node);
      if (node.text) el.appendChild(document.createTextNode(node.text));
      for (const child of node.children || []) renderNode(child, el);
      container.appendChild(el);
    };

    for (const child of body.children || []) renderNode(child, wrap);
    if (body.text) wrap.appendChild(document.createTextNode(body.text));
    return true;
  };

  const showStart = () => {
    bodyEl.innerHTML = '';
    const h = document.createElement('h1');
    h.textContent = 'SVL Browser';
    bodyEl.appendChild(h);
    const p = document.createElement('p');
    p.className = 'dim';
    p.textContent = 'Type an http(s) URL above and press Go. Pages are fetched through the host proxy and parsed by browser.wasm, which is written in SVL. With TinyBrowser available, JS is executed and the final DOM is parsed.';
    bodyEl.appendChild(p);
    const row = document.createElement('p');
    const mk = (label, href) => {
      const a = document.createElement('a');
      a.href = '#';
      a.textContent = label;
      a.addEventListener('click', (e) => { e.preventDefault(); navigate(href, true); });
      row.appendChild(a);
      row.appendChild(document.createTextNode('   ·   '));
    };
    mk('example.com', 'https://example.com/');
    mk('example.org', 'https://example.org/');
    bodyEl.appendChild(row);
  };

  const HIST_KEY = 'qminsky_browser_history_v1';
  const saveHistory = () => {
    try { localStorage.setItem(historyStorageKey(), JSON.stringify(history.slice(-200))); } catch (e) {}
  };
  const loadHistory = () => {
    try {
      const raw = localStorage.getItem(historyStorageKey());
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        history = arr.filter((u) => typeof u === 'string' && /^https?:/i.test(u));
        hindex = history.length - 1;
      }
    } catch (e) {}
  };
  const updateNavButtons = () => {
    if (backEl) backEl.disabled = hindex <= 0;
    if (forwardEl) forwardEl.disabled = hindex < 0 || hindex >= history.length - 1;
  };

  const alignScrolls = () => {
    while (scrolls.length < history.length) scrolls.push({ x: 0, y: 0 });
    if (scrolls.length > history.length) scrolls.length = history.length;
  };
  const scheduleMetaRefresh = (root, pageUrl, atToken) => {
    if (!root) return;
    let meta = null;
    const find = (n) => {
      if (!n || meta) return;
      if (n.tag === 'meta' && (n.attrs['http-equiv'] || '').toLowerCase() === 'refresh') meta = n;
      for (const c of n.children || []) find(c);
    };
    find(root);
    if (!meta) return;
    const m = String(meta.attrs.content || '').match(/^\s*(\d+)\s*;\s*url=(.*)$/i);
    if (!m) return;
    const delay = Number(m[1]);
    if (!isFinite(delay) || delay < 0 || delay > 3600) return;
    const target = svlsResolve(m[2].trim(), pageUrl) || pageUrl;
    if (!/^https?:/i.test(target)) return;
    if (target === pageUrl && delay < 3) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      if (atToken === token) navigate(target, true);
    }, delay * 1000);
  };

  const commitResponse = (res, url, ms, banner, add, shot) => {
    if (res.rc !== 0) {
      statusEl.textContent = `browser: engine failed (rc ${res.rc})`;
      bodyEl.innerHTML = '';
      const p = document.createElement('p');
      p.className = 'dim';
      p.textContent = `browser: engine returned rc ${res.rc}`;
      bodyEl.appendChild(p);
      return false;
    }
    const st = parseTranscript(res.output);
    const media = parseDom(res.dom || '');
    lastTitle = st.title || '';
    window.__lastMedia = { domLen: (res.dom || '').length, images: media.images.length, forms: media.forms.length };
    window.__lastDebug = { rc: res.rc, rcDom: res.rcDom, output: res.output, dom: res.dom };
    if (add) {
      if (hindex >= 0 && history[hindex] === url) history[hindex] = url;
      else { history = history.slice(0, hindex + 1); history.push(url); hindex = history.length - 1; }
    }
    current = url;
    if (urlEl) urlEl.value = url;
    render(st, url, ms, media, banner, shot);
    if (add) saveHistory();
    updateNavButtons();
    try { bcPut(url, { output: res.output, dom: res.dom, ts: Date.now(), status: st.status }); } catch (e) {}
    scheduleMetaRefresh(media && media.root, url, token);
    if (url.indexOf('#') >= 0) {
      const frag = decodeURIComponent(url.slice(url.indexOf('#') + 1));
      setTimeout(() => {
        const el = document.getElementById(frag);
        if (el) el.scrollIntoView({ block: 'start' });
      }, 0);
    }
    const mode = res.mode === 'js' ? 'HTML + JS (TinyBrowser)' : 'static HTML (page JS/CSS not executed)';
    statusEl.textContent = `HTTP ${st.status} · ${ms} ms · ${media.images.length} image(s) · ${media.forms.length} form(s) · ${st.links.length} link${st.links.length === 1 ? '' : 's'} · ${url} · ${mode}`;
    return true;
  };

  const render = (st, url, ms, media, banner, shot) => {
    media = media || { images: [], forms: [] };
    bodyEl.innerHTML = '';
    const tree = media && media.root;
    if (tree && svlsRenderTree(tree, url, st, ms, media, banner)) return;
    if (shot) {
      const fig = document.createElement('figure');
      fig.style.margin = '0 0 14px';
      const img = document.createElement('img');
      img.src = shot;
      img.alt = 'Rendered page';
      img.style.maxWidth = '100%';
      img.style.height = 'auto';
      img.style.border = '1px solid var(--line)';
      fig.appendChild(img);
      const cap = document.createElement('figcaption');
      cap.className = 'dim';
      cap.style.fontSize = '12px';
      cap.textContent = 'tinybrowser render (CSS/JS); SVL extracted the text/links/forms below.';
      fig.appendChild(cap);
      bodyEl.appendChild(fig);
    }
    if (banner) {
      const b = document.createElement('div');
      b.className = 'dim';
      b.style.margin = '0 0 10px';
      b.style.padding = '6px 8px';
      b.style.border = '1px solid var(--line)';
      b.textContent = banner;
      bodyEl.appendChild(b);
    }
    if (st.title) {
      const h = document.createElement('h1');
      h.style.fontSize = '20px';
      h.style.margin = '0 0 4px';
      h.textContent = st.title;
      bodyEl.appendChild(h);
    }
    const meta = document.createElement('div');
    meta.className = 'dim';
    meta.style.fontSize = '12px';
    meta.style.margin = '0 0 12px';
    meta.textContent = `HTTP ${st.status} · ${ms} ms · ${media.images.length} image(s) · ${media.forms.length} form(s) · ${st.links.length} link${st.links.length === 1 ? '' : 's'} · ${url}`;
    bodyEl.appendChild(meta);
    if (st.text) {
      const p = document.createElement('p');
      p.style.whiteSpace = 'pre-wrap';
      p.style.lineHeight = '1.5';
      p.textContent = st.text;
      bodyEl.appendChild(p);
    }
    renderImages(media.images, url);
    renderForms(media.forms, url);
    if (st.links.length) {
      const h2 = document.createElement('h2');
      h2.style.fontSize = '14px';
      h2.style.margin = '18px 0 8px';
      h2.textContent = 'Links';
      bodyEl.appendChild(h2);
      for (const l of st.links) {
        const row = document.createElement('div');
        row.style.margin = '4px 0';
        const a = document.createElement('a');
        const abs = resolve(l.url, url) || l.url;
        a.href = abs;
        a.textContent = l.anchor || l.url;
        a.addEventListener('click', (e) => { e.preventDefault(); navigate(abs, true); });
        const u = document.createElement('span');
        u.className = 'dim';
        u.style.fontSize = '11px';
        u.style.marginLeft = '8px';
        u.textContent = abs;
        row.appendChild(a);
        row.appendChild(u);
        bodyEl.appendChild(row);
      }
    }
  };

  const fetchPage = async (url) => {
    if (jsMode === 'on' && typeof SvlBrowser.runFetchJs === 'function') {
      try {
        const res = await SvlBrowser.runFetchJs(url, {});
        if (res && res.rc === 0) return { res, finalUrl: res.finalUrl || url };
      } catch (e) {
        // Fall through to the auto/static adapter; a TinyBrowser failure
        // should not hide a working static path.
      }
    }
    // runFetch is the single-fetch adapter: it uses the static parser for
    // script-free HTML and hydrates through TinyBrowser only when the response
    // contains a <script>. Forcing runFetchJs here would initialize the 14 MB
    // TinyBrowser wasm for every page, including plain static pages.
    const opts = jsMode === 'off' ? { js: false } : {};
    const res = await SvlBrowser.runFetch(url, opts);
    return { res, finalUrl: url };
  };

  const navigate = async (raw, add = true) => {
    const parsed = normalizeBrowserUrl(raw);
    if (parsed.error) { statusEl.textContent = parsed.error; return; }
    const url = parsed.url;
    if (typeof SvlBrowser === 'undefined') { statusEl.textContent = 'svl_browser.js not loaded'; return; }
    urlEl.value = url;
    const mine = ++token;
    statusEl.textContent = `loading ${url} …`;
    if (goEl) { goEl.disabled = true; backEl.disabled = true; reloadEl.disabled = true; }
    const t0 = performance.now();
    try {
      const loaded = await fetchPage(url);
      if (mine !== token) return;
      const res = loaded.res;
      const finalUrl = loaded.finalUrl || url;
      const ms = Math.round(performance.now() - t0);
      commitResponse(res, finalUrl, ms, null, true, null);
    } catch (err) {
      if (mine !== token) return;
      const cached = await bcGet(url).catch(() => null);
      if (cached) {
        const st = parseTranscript(cached.output);
        const media = parseDom(cached.dom || '');
        render(st, cached.url || url, 0, media, cacheLabel(cached), null);
        statusEl.textContent = `offline · showing cached copy from ${new Date(cached.ts || 0).toLocaleString()}` +
          (cached.status ? ` · HTTP ${cached.status}` : '');
        return;
      }
      statusEl.textContent = 'browser: request failed';
      bodyEl.innerHTML = '';
      const p = document.createElement('p');
      p.className = 'dim';
      p.textContent = `browser: ${err && err.message ? err.message : err}`;
      bodyEl.appendChild(p);
    } finally {
      if (mine === token) { goEl.disabled = false; backEl.disabled = false; reloadEl.disabled = false; }
    }
  };

  const setZoom = (z) => {
    zoom = Math.max(0.5, Math.min(3, Math.round(z * 100) / 100));
    if (bodyEl) bodyEl.style.zoom = String(zoom);
    if (statusEl) statusEl.textContent = 'zoom ' + Math.round(zoom * 100) + '%';
  };
  const onKey = (e) => {
    const mod = e.ctrlKey || e.metaKey;
    const k = (e.key || '').toLowerCase();
    if (mod && k === 'l') { e.preventDefault(); if (urlEl) { urlEl.focus(); urlEl.select(); } return; }
    if (mod && k === 'r') { e.preventDefault(); if (current) navigate(current, false); return; }
    if (mod && (k === '+' || k === '=')) { e.preventDefault(); setZoom(zoom * 1.1); return; }
    if (mod && k === '-') { e.preventDefault(); setZoom(zoom / 1.1); return; }
    if (mod && k === '0') { e.preventDefault(); setZoom(1); return; }
    if (e.altKey && e.key === 'ArrowLeft') {
      e.preventDefault();
      if (hindex > 0) { hindex -= 1; navigate(history[hindex], false); }
    } else if (e.altKey && e.key === 'ArrowRight') {
      e.preventDefault();
      if (hindex >= 0 && hindex < history.length - 1) { hindex += 1; navigate(history[hindex], false); }
    }
  };

  const app = {
    label: 'Browser',
    icon: '◧',
    defaultWidth: 980,
    defaultHeight: 640,
    baseMem: 4096,
    mount(body, win) {
      body.innerHTML = `<div style="height:100%;display:flex;flex-direction:column;min-height:0;background:var(--bg-2)">
        <div style="display:flex;gap:6px;align-items:center;padding:8px;border-bottom:1px solid var(--line);flex:0 0 auto">
          <button class="btn ghost" data-back title="Back">←</button>
          <button class="btn ghost" data-forward title="Forward">→</button>
          <input class="input grow" data-url placeholder="https://example.com" spellcheck="false" aria-label="URL" />
          <button class="btn primary" data-go>Go</button>
          <button class="btn ghost" data-reload title="Reload">⟳</button>
          <button class="btn ghost" data-install title="Install this site as an app">⤓ Install</button>
          <button class="btn ghost" data-js title="Choose JavaScript execution mode (auto/on/off)">JS: auto</button>
          <span class="dim" style="font-size:11px" title="SVL/WASM browser engine">SVL</span>
        </div>
        <div class="dim" data-status style="padding:6px 10px;border-bottom:1px solid var(--line);font-size:12px;flex:0 0 auto">…</div>
        <div data-body style="flex:1;min-height:0;overflow:auto;padding:14px 16px"></div>
      </div>`;
      urlEl = body.querySelector('[data-url]');
      statusEl = body.querySelector('[data-status]');
      bodyEl = body.querySelector('[data-body]');
      goEl = body.querySelector('[data-go]');
      backEl = body.querySelector('[data-back]');
      forwardEl = body.querySelector('[data-forward]');
      reloadEl = body.querySelector('[data-reload]');
      jsEl = body.querySelector('[data-js]');
      const installBtn = body.querySelector('[data-install]');
      if (jsEl) {
        const paintJs = () => {
          jsEl.textContent = jsMode === 'auto' ? 'JS: auto' : jsMode === 'on' ? 'JS: on' : 'JS: off';
          jsEl.title = jsMode === 'auto'
            ? 'Auto: static HTML for script-free pages; TinyBrowser only when a page has <script>'
            : jsMode === 'on'
              ? 'Force TinyBrowser/JS execution for the next page'
              : 'Force static HTML only (page JS/CSS not executed)';
        };
        paintJs();
        jsEl.addEventListener('click', () => {
          const order = ['auto', 'on', 'off'];
          jsMode = order[(order.indexOf(jsMode) + 1) % order.length];
          paintJs();
          statusEl.textContent = jsMode === 'auto'
            ? 'JavaScript auto: static unless the page contains a script'
            : jsMode === 'on'
              ? 'JavaScript forced on (TinyBrowser) for the next page'
              : 'JavaScript forced off (static HTML only)';
        });
      }
      if (installBtn) installBtn.addEventListener('click', () => {
        const info = (win.app && typeof win.app.getCurrent === 'function')
          ? win.app.getCurrent()
          : { url: current, title: lastTitle };
        openSiteInstall(info, win.app, win);
      });
      goEl.addEventListener('click', () => navigate(urlEl.value, true));
      reloadEl.addEventListener('click', () => navigate(current || urlEl.value, false));
      backEl.addEventListener('click', () => {
        if (hindex > 0) { hindex -= 1; navigate(history[hindex], false); }
        else statusEl.textContent = 'no earlier page';
      });
      if (forwardEl) forwardEl.addEventListener('click', () => {
        if (hindex >= 0 && hindex < history.length - 1) { hindex += 1; navigate(history[hindex], false); }
        else statusEl.textContent = 'no later page';
      });
      urlEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') navigate(urlEl.value, true); });
      loadHistory();
      updateNavButtons();
      keyHandler = onKey;
      window.addEventListener('keydown', keyHandler);
      if (initial) navigate(initial, true);
      else showStart();
    },
    load(url) { if (urlEl) navigate(url, true); },
    getCurrent() { return { url: current, title: lastTitle || '' }; },
    destroy() {
      token += 1;
      if (keyHandler) { window.removeEventListener('keydown', keyHandler); keyHandler = null; }
      if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
      urlEl = null; statusEl = null; bodyEl = null; goEl = null; backEl = null; forwardEl = null; reloadEl = null; jsEl = null;
    },
  };
  return app;
}

const BC_DB = 'qminsky_browser_cache_v1';
const BC_STORE = 'pages';

function bcOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(BC_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(BC_STORE)) db.createObjectStore(BC_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function bcGet(url) {
  const db = await bcOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BC_STORE, 'readonly');
    const rq = tx.objectStore(BC_STORE).get(url);
    rq.onsuccess = () => resolve(rq.result || null);
    rq.onerror = () => reject(rq.error);
    tx.oncomplete = () => db.close();
  });
}

async function bcPut(url, rec) {
  const db = await bcOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BC_STORE, 'readwrite');
    tx.objectStore(BC_STORE).put(rec, url);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => reject(tx.error);
  });
}

function cacheLabel(rec) {
  return `${navigator.onLine ? 'Recovered from' : 'Offline ·'} cached copy from ${new Date(rec.ts || Date.now()).toLocaleString()}`;
}

function makeRealBrowserApp(opts = {}) {
  // A browser-shaped shell over the same tinybrowser engine: the viewport is a
  // real rendered page screenshot, and clicks/typing/scroll/history are sent
  // into the engine's Playwright page.  The SVL transcript stays available in
  // a drawer (SVL button), never as the main view.
  let initial = opts.url || '';
  let session = null;
  let history = [];
  let hindex = -1;
  let scrolls = [];
  const alignScrolls = () => {
    while (scrolls.length < history.length) scrolls.push({ x: 0, y: 0 });
    if (scrolls.length > history.length) scrolls.length = history.length;
  };
  let historyRestore = false;
  let historyKey = opts.historyKey || null;
  let scrollX = 0;
  let scrollY = 0;
  let pendingScroll = null;
  let scrollTimer = 0;
  let token = 0;
  let current = '';
  let pageW = 0;
  let pageH = 0;
  let lastSt = null;
  let lastStUrl = '';
  let adblockOn = true;
  let adBlocked = 0;
  let adHidden = 0;
  let adRouteInstalled = false;
  let adblockBtn = null;
  let lastMedia = null;
  let lastHtml = '';
  let lastUrl = '';
  let lastTitle = '';
  let currentShot = '';
  let svlOpen = false;
  // Tabs (one engine page per tab in the window context). The closure
  // navigation functions capture activeTabId and drop their UI updates when
  // the active tab changes mid-flight.
  let tabs = [];
  let activeTabId = null;
  // App-scope accessor used by the navigation/input handlers (outside mount).
  const activeTab = () => tabs.find((t) => t.id === activeTabId) || null;
  let tabSeq = 0;
  let tabGen = 0;
  let lastActiveTabId = null;
  const MAX_TABS = 8;
  const markTabStale = (id) => { const t = tabs.find((x) => x.id === id); if (t) t.stale = true; };
  let navOps = 0;
  const setNavBusy = (busy) => {
    navOps += busy ? 1 : -1;
    const b = navOps > 0;
    if (goEl) goEl.disabled = b;
    if (reloadEl) reloadEl.disabled = b;
  };
  let refreshStar = () => {};
  let metaTimer = 0;
  let metaGen = 0;
  let metaBusy = false;
  let metaDirty = false;
  let metaRefreshTimer = 0;
  let metaRefreshToken = 0;
  let zoom = 1;
  let zoomLabelEl = null;
  let zoomInEl = null;
  let zoomOutEl = null;
  let urlEl = null, statusEl = null, viewportEl = null, imgEl = null, loadingEl = null;
  let newEl = null, findEl = null, findGoEl = null, installBtn = null;
  let tabstripEl = null;
  let refreshTabLabels = () => {};
  let svlPanelEl = null, svlBtn = null, backEl = null, forwardEl = null, reloadEl = null, goEl = null, startEl = null;
  let resizeObserver = null;
  let resizeTimer = null;
  const historyStorageKey = () => 'qminsky_browser_history_real_' + (historyKey || 'legacy') + '_v1';
  const debugLog = [];
  const dbg = (m) => {
    debugLog.push(m + ' @' + Math.round(performance.now()));
    if (debugLog.length > 80) debugLog.shift();
  };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);

  const resolve = (u, base) => {
    try { return new URL(u, base).href; } catch (e) { return null; }
  };

  const parseTranscript = (out) => {
    const st = { status: '', title: '', text: '', links: [] };
    const anchors = new Map();
    for (const ln of String(out || '').split('\n')) {
      if (ln.startsWith('STATUS ')) st.status = ln.slice(7);
      else if (ln.startsWith('TITLE ')) st.title = ln.slice(6);
      else if (ln.startsWith('TEXT ')) st.text = ln.slice(5);
      else if (ln.startsWith('LINKEXT ')) {
        const p = ln.split(' ');
        anchors.set(Number(p[1]), p.slice(2).join(' '));
      } else if (ln.startsWith('LINK ')) {
        const p = ln.split(' ');
        st.links.push({ idx: Number(p[1]), url: p.slice(2).join(' ') });
      }
    }
    for (const l of st.links) l.anchor = anchors.get(l.idx) || l.url;
    return st;
  };

  // Flat NODE/ATTR/TEXT preorder stream from the wasm DOM transcript.
  const parseDom = (dom) => {
    const images = [];
    const forms = [];
    let currentForm = null;
    let currentSelect = null;
    const stack = [];
    const nodes = [];
    for (const line of String(dom || '').split('\n')) {
      if (line.startsWith('NODE ')) {
        const p = line.split(' ');
        const depth = Number(p[1]);
        const tag = String(p[2] || '').toLowerCase();
        while (stack.length > depth) stack.pop();
        const node = { id: nodes.length, tag, attrs: {}, text: '', options: [], children: [] };
        nodes.push(node);
        if (depth > 0 && stack[depth - 1]) stack[depth - 1].children.push(node);
        stack[depth] = node;
        if (tag === 'form') {
          currentForm = { attrs: node.attrs, controls: [], labels: [] };
          forms.push(currentForm);
        } else if (tag === 'input' || tag === 'select' || tag === 'textarea' || tag === 'button') {
          if (currentForm) currentForm.controls.push(node);
          currentSelect = tag === 'select' ? node : null;
        } else if (tag === 'option') {
          if (currentSelect) currentSelect.options.push(node);
        } else {
          currentSelect = null;
        }
        if (tag === 'label' && currentForm) currentForm.labels.push(node);
        if (tag === 'img') images.push({ attrs: node.attrs, alt: node.attrs.alt || '', src: node.attrs.src || '' });
      } else if (line.startsWith('ATTR ')) {
        const p = line.split(' ');
        const node = stack[Number(p[1])];
        if (node) node.attrs[p[2]] = p.slice(3).join(' ');
      } else if (line.startsWith('TEXT ')) {
        const p = line.split(' ');
        const node = stack[Number(p[1]) - 1];
        if (node) node.text += (node.text ? ' ' : '') + p.slice(2).join(' ');
      }
    }
    for (const im of images) {
      im.alt = im.attrs.alt || '';
      im.src = im.attrs.src || '';
    }
    for (const f of forms) {
      for (const c of f.controls) {
        c.labelText = '';
        const id = c.attrs.id;
        if (id) {
          const lab = f.labels.find((l) => l.attrs.for === id);
          if (lab) c.labelText = (lab.text || '').trim();
        }
        if (!c.labelText) c.labelText = c.attrs['aria-label'] || c.attrs.name || String(c.attrs.type || c.tag);
      }
    }
    return { images, forms };
  };

  const runSVL = async (html, url) => {
    if (typeof SvlBrowser === 'undefined') return null;
    try {
      const htmlBytes = new TextEncoder().encode(html);
      const head = new TextEncoder().encode(
        'HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n' +
        `Content-Length: ${htmlBytes.length}\r\n\r\n`
      );
      const raw = new Uint8Array(head.length + htmlBytes.length);
      raw.set(head, 0);
      raw.set(htmlBytes, head.length);
      const res = await SvlBrowser.runResponse(raw);
      if (res.rc !== 0) return null;
      return { st: parseTranscript(res.output), media: parseDom(res.dom || '') };
    } catch (e) {
      return null;
    }
  };

  const AD_HOSTS = new Set([
    'doubleclick.net', 'googlesyndication.com', 'googleadservices.com',
    'google-analytics.com', 'googletagmanager.com', 'scorecardresearch.com',
    'criteo.com', 'criteo.net', 'taboola.com', 'outbrain.com', 'facebook.net',
    'amazon-adsystem.com', 'adnxs.com', 'adsrvr.org', 'quantserve.com',
    'moatads.com', 'adsafeprotected.com', 'neonadvertising.com', 'yieldmo.com',
    'pubmatic.com', 'openx.net', 'adtech.com', 'adblade.com', 'adform.net',
    'addthis.com', 'appsflyer.com', 'adjust.com', 'branch.io', 'kochava.com',
    'ironsource.com', 'applovin.com', 'vungle.com', 'admob.com', 'tapad.com',
    '2mdn.net', 'bat.bing.com', 'batced.com', 'adsystem.com',
    'adservice.google.com', 'pagead2.googlesyndication.com',
    'googleads.g.doubleclick.net', 'analytics.google.com', 'segment.com',
    'mixpanel.com', 'hotjar.com', 'fullstory.com', 'newrelic.com',
  ]);
  const AD_SELECTORS = `
    div[id^="div-gpt-ad"], div[id^="ad-"], div[id^="ad_"], div[id^="ad-container"],
    iframe[src*="doubleclick"], iframe[src*="googlesyndication"], iframe[src*="taboola"],
    iframe[src*="outbrain"], iframe[src*="amazon-adsystem"], iframe[src*="adnxs"],
    iframe[src*="adsrvr"], iframe[src*="quantserve"],
    img[src*="doubleclick"], img[src*="googleadservices"], img[src*="taboola"],
    img[src*="outbrain"], img[src*="amazon-adsystem"], img[src*="adnxs"],
    .advertisement, .ad-container, .ad-container-inner, .ad-slot, .ad-unit,
    .ad-banner, .ad-leaderboard, .ad-vertical, .ad-square, .side-ad, .sponsor,
    .sponsored-content, [data-ad-slot], [data-advertisement], [data-google-ad-slot],
    [class*="ad-container"], [id*="ad-container"], [class*="advertisement"],
    [id*="advertisement"]
  `;
  const AD_CSS = AD_SELECTORS + ' { display: none !important; }';
  const adPage = (s) => (s && s.page ? s.page : null);
  const isAdUrl = (raw) => {
    try {
      const u = new URL(raw);
      const h = u.hostname.toLowerCase();
      if (h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h === '[::1]') return false;
      if (AD_HOSTS.has(h)) return true;
      for (const d of AD_HOSTS) if (h.endsWith('.' + d)) return true;
      return false;
    } catch (e) { return false; }
  };
  const updateAdblockUi = () => {
    if (!adblockBtn) return;
    adblockBtn.textContent = adblockOn
      ? (adRouteInstalled && adBlocked
        ? 'Ad block: on · ' + adBlocked + ' blocked'
        : (adHidden ? 'Ad block: on · ' + adHidden + ' hidden' : 'Ad block: on'))
      : 'Ad block: off';
    adblockBtn.title = adblockOn
      ? 'Block ad/tracker requests and hide ad containers (Ctrl+Shift+A)'
      : 'Enable ad blocking (Ctrl+Shift+A)';
  };
  const onAdRoute = async (route, request) => {
    if (!adblockOn || !isAdUrl(request.url())) {
      try { await route.continue(); } catch (e) {}
      return;
    }
    adBlocked += 1;
    updateAdblockUi();
    try { await route.abort(); } catch (e) {}
  };
  const installAdBlock = (s) => {
    if (!s || adRouteInstalled) return;
    const p = adPage(s);
    const ctx = p && typeof p.context === 'function' ? p.context() : null;
    const routeFn = (ctx && typeof ctx.route === 'function')
      ? (pattern, handler) => ctx.route(pattern, handler)
      : typeof s.route === 'function'
        ? (pattern, handler) => s.route(pattern, handler)
        : (p && typeof p.route === 'function')
          ? (pattern, handler) => p.route(pattern, handler)
          : null;
    if (!routeFn) return;
    try {
      routeFn('**/*', onAdRoute);
      adRouteInstalled = true;
      updateAdblockUi();
    } catch (e) {
      adRouteInstalled = false;
    }
  };
  const injectAdBlockCss = async (s) => {
    const p = adPage(s);
    if (!p || typeof p.evaluate !== 'function') return;
    try {
      await p.evaluate((css) => {
        let el = document.getElementById('qms-adblock-css');
        if (!el) {
          el = document.createElement('style');
          el.id = 'qms-adblock-css';
          (document.head || document.documentElement).appendChild(el);
        }
        el.textContent = css;
      }, AD_CSS);
    } catch (e) {}
  };
  const applyAdBlock = async (s, st) => {
    if (!adblockOn || !s || !st || !st.html) return;
    const p = adPage(s);
    await injectAdBlockCss(s);
    if (p && typeof p.evaluate === 'function') {
      try {
        adHidden = await p.evaluate((sel) => document.querySelectorAll(sel).length, AD_SELECTORS);
      } catch (e) { adHidden = 0; }
      updateAdblockUi();
    }
    try {
      const shot = await s.screenshot();
      if (shot && imgEl) imgEl.src = shot;
    } catch (e) {}
  };
  const toggleAdBlock = () => {
    adblockOn = !adblockOn;
    if (adblockOn) {
      installAdBlock(session);
      applyAdBlock(session, { html: lastHtml });
    } else {
      const p = adPage(session);
      const ctx = p && typeof p.context === 'function' ? p.context() : null;
      const unrouteFn = (ctx && typeof ctx.unroute === 'function')
        ? (pattern, handler) => ctx.unroute(pattern, handler)
        : typeof session.unroute === 'function'
          ? (pattern, handler) => session.unroute(pattern, handler)
          : (p && typeof p.unroute === 'function')
            ? (pattern, handler) => p.unroute(pattern, handler)
            : null;
      if (unrouteFn) {
        try { unrouteFn('**/*', onAdRoute); } catch (e) {}
      }
      adRouteInstalled = false;
      adHidden = 0;
      if (p && typeof p.evaluate === 'function') {
        p.evaluate(() => {
          const el = document.getElementById('qms-adblock-css');
          if (el) el.remove();
        }).catch(() => {});
      }
      applyAdBlock(session, { html: lastHtml });
    }
    updateAdblockUi();
  };

  const ensure = async () => {
    if (!window.TinyBrowserApp) throw new Error('tinybrowser client not loaded');
    const openSession = window.TinyBrowserApp.openSession || window.TinyBrowserApp.open;
    if (!session) session = await openSession();
    if (!session) throw new Error('tinybrowser unavailable');
    window.__tinyBrowserSession = session;
    installAdBlock(session);
    return session;
  };

  const syncViewport = async (s) => {
    if (!viewportEl) return s;
    let w = Math.max(1, Math.floor(viewportEl.clientWidth));
    let h = Math.max(1, Math.floor(viewportEl.clientHeight));
    dbg('sync start ' + w + 'x' + h);
    // The OS can hand us a not-yet-laid-out window; wait for a real size.
    for (let i = 0; i < 60 && (w < 2 || h < 2); i++) {
      await new Promise((r) => setTimeout(r, 50));
      w = Math.max(1, Math.floor(viewportEl.clientWidth));
      h = Math.max(1, Math.floor(viewportEl.clientHeight));
    }
    dbg('sync loop ' + w + 'x' + h);
    if (w < 2 || h < 2) return s;
    if (pageW === w && pageH === h) return s;
    pageW = w;
    pageH = h;
    dbg('sync set ' + w + 'x' + h);
    await s.setViewport(w, h);
    dbg('sync done');
    return s;
  };

  // Per-tab engine session. Defined at the app scope (not inside mount) so
  // the top-level navigation/input handlers can use the active tab's session.
  // The first tab reuses the shared warm session; later tabs get a page in the
  // same browser context, matching the tab strip's cookie/storage model.
  const ensureTabSession = async (t) => {
    if (!t) return null;
    if (t.sess) return t.sess;
    if (!window.TinyBrowserApp.openPage) throw new Error('tinybrowser page API unavailable');
    let donor = tabs.find((x) => x.sess);
    if (!donor) {
      await ensure();
      donor = tabs.find((x) => x.id === activeTabId) || tabs[0];
      if (donor && !donor.sess) donor.sess = session;
    }
    const pg0 = donor && donor.sess && donor.sess.page;
    const ctx = pg0 && typeof pg0.context === 'function' ? pg0.context() : null;
    if (!ctx) throw new Error('no browser context for a new tab');
    const pg = await ctx.newPage();
    const s = await window.TinyBrowserApp.openPage(ctx, pg);
    if (pageW > 1 && pageH > 1) await s.setViewport(pageW, pageH);
    t.sess = s;
    return s;
  };

  const updateStatus = () => {
    if (!statusEl) return;
    const bits = [];
    if (lastSt && lastSt.status) bits.push('HTTP ' + lastSt.status);
    if (lastSt && lastSt.title) bits.push(lastSt.title);
    else if (lastTitle) bits.push(lastTitle);
    if (lastMedia) {
      bits.push(`${lastMedia.images.length} image(s) · ${lastMedia.forms.length} form(s) · ${lastSt ? lastSt.links.length : 0} link(s)`);
    }
    if (adblockOn && adBlocked) bits.push(adBlocked + ' ad(s) blocked');
    bits.push(current || 'about:blank');
    statusEl.textContent = bits.join(' · ');
  };

  // Background extraction for the closed drawer: updates only the status line,
  // never the transcript. The drawer-open path stays with refreshSVL() so the
  // page appears immediately when the user asks for it.
  const extractMeta = async () => {
    if (metaBusy || svlOpen || !lastHtml) return;
    metaBusy = true;
    try {
      const gen = metaGen;
      const url = lastUrl;
      if (!url || url !== current) return;
      const r = await runSVL(lastHtml, url);
      if (gen !== metaGen || svlOpen || current !== lastUrl || url !== lastUrl) return;
      lastSt = r ? r.st : null;
      lastMedia = r ? r.media : null;
      lastStUrl = lastUrl;
      updateStatus();
    } finally {
      metaBusy = false;
      if (metaDirty && !svlOpen && lastHtml) {
        metaDirty = false;
        if (metaTimer) clearTimeout(metaTimer);
        metaTimer = setTimeout(() => { metaTimer = 0; extractMeta(); }, 120);
      }
    }
  };

  const scheduleMeta = () => {
    if (svlOpen) return;
    metaDirty = true;
    if (metaTimer) clearTimeout(metaTimer);
    metaTimer = setTimeout(() => {
      metaTimer = 0;
      if (!svlOpen && lastHtml) extractMeta();
    }, 120);
  };

  const update = (s, banner) => {
    if (!s) return;
    if (s.screenshot) currentShot = s.screenshot;
    current = s.url || current;
    refreshStar();
    lastTitle = s.title || '';
    // Keep the active tab record in step so the strip label reflects the
    // page without waiting for the next switch/save.
    const activeRec = tabs.find((t) => t.id === activeTabId);
    if (activeRec) {
      activeRec.lastTitle = lastTitle;
      activeRec.lastUrl = lastUrl;
      activeRec.screenshot = currentShot;
    }
    refreshTabLabels();
    lastHtml = s.html || '';
    lastUrl = s.url || current;
    // Any new page invalidates the transcript/media snapshot: the status line
    // must never keep showing the previous page's title, link count or media
    // counts while the SVL drawer is closed. refreshSVL() re-extracts when the
    // drawer is open (or when the user opens it), and updateStatus() falls
    // back to the fresh title in the meantime.
    lastStUrl = '';
    lastSt = null;
    lastMedia = null;
    metaGen++;
    metaDirty = true;
    if (metaTimer) { clearTimeout(metaTimer); metaTimer = 0; }
    if (urlEl) urlEl.value = current;
    if (imgEl && s.screenshot) imgEl.src = s.screenshot;
    if (startEl) startEl.style.display = 'none';
    if (loadingEl) loadingEl.style.display = 'none';
    if (banner) statusEl.textContent = banner;
    else updateStatus();
    // SVL extraction runs on the UI thread. Don't do it on every navigation
    // when the drawer is closed; that work delayed the next page load. Do it
    // when the panel is open, or lazily the first time the user asks for it.
    if (svlOpen) refreshSVL();
    else scheduleMeta();
  };

  const refreshSVL = async () => {
    if (!svlOpen) return;
    // lastSt is only reusable for the URL it was extracted from. Without this
    // check a navigation while the drawer was open kept re-rendering the old
    // transcript.
    if (lastSt && lastStUrl === lastUrl) { renderSVL(); return; }
    if (!lastHtml) { renderSVL(); return; }
    const r = await runSVL(lastHtml, lastUrl);
    if (current !== lastUrl) return;
    lastSt = r ? r.st : null;
    lastMedia = r ? r.media : null;
    lastStUrl = lastUrl;
    renderSVL();
    updateStatus();
  };

  const renderSVL = () => {
    if (!svlPanelEl) return;
    if (!svlOpen) { svlPanelEl.style.display = 'none'; return; }
    svlPanelEl.style.display = 'block';
    if (!lastSt) {
      svlPanelEl.innerHTML = '<div class="dim">No SVL transcript yet.</div>';
      return;
    }
    const st = lastSt;
    const media = lastMedia || { images: [], forms: [] };
    let html = '<div style="font:600 14px/1.3 inherit;margin:0 0 6px">SVL transcript</div>';
    if (st.title) html += `<div class="dim" style="font-size:12px;margin-bottom:8px">${esc(st.title)}</div>`;
    if (st.text) html += `<pre style="white-space:pre-wrap;word-break:break-word;font-size:12px;max-height:38vh;overflow:auto;margin:0 0 10px">${esc(st.text)}</pre>`;
    html += `<div class="dim" style="font-size:11.5px;margin-bottom:8px">${media.images.length} image(s) · ${media.forms.length} form(s) · ${st.links.length} link(s)</div>`;
    if (st.links.length) {
      html += '<div style="font-size:12px;font-weight:600;margin:8px 0 4px">Links</div>';
      for (const l of st.links.slice(0, 200)) {
        const abs = resolve(l.url, current) || l.url;
        html += `<div style="margin:3px 0;word-break:break-all"><a href="${esc(abs)}" target="_blank" rel="noreferrer">${esc(l.anchor || l.url)}</a> <span class="dim" style="font-size:10px">${esc(abs)}</span></div>`;
      }
    }
    if (media.forms.length) {
      html += '<div style="font-size:12px;font-weight:600;margin:10px 0 4px">Forms</div>';
      for (const f of media.forms.slice(0, 50)) {
        html += `<div style="margin:4px 0;font-size:12px">&lt;form${f.attrs.action ? ' action=' + esc(f.attrs.action) : ''}&gt; · ${f.controls.length} control(s)</div>`;
      }
    }
    svlPanelEl.innerHTML = html;
  };

  const toggleSVL = () => {
    svlOpen = !svlOpen;
    if (svlBtn) svlBtn.textContent = svlOpen ? 'Page' : 'SVL';
    if (svlOpen) refreshSVL();
    else { renderSVL(); scheduleMeta(); }
  };

  // Meta refresh: the engine navigates links and submits forms, but a
  // <meta http-equiv="refresh"> page is still a shell-level navigation. Find
  // the first valid refresh directive and schedule it against the current
  // navigation token so a newer page load cancels it.
  const metaRefreshTarget = (html, pageUrl) => {
    if (!html) return null;
    const tagRe = /<meta\b[^>]*>/gi;
    let m;
    while ((m = tagRe.exec(html))) {
      const tag = m[0];
      if (!/http-equiv\s*=\s*(?:"refresh"|'refresh'|refresh)(?=\s|>)/i.test(tag)) continue;
      const content = /content\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
      if (!content) continue;
      const value = content[1] ?? content[2] ?? content[3] ?? '';
      const mm = /^\s*(\d+)\s*;\s*url=(.*)$/i.exec(value);
      if (!mm) continue;
      const delay = Number(mm[1]);
      if (!isFinite(delay) || delay < 0 || delay > 3600) continue;
      let target = mm[2].trim();
      if ((target.startsWith('"') && target.endsWith('"')) || (target.startsWith("'") && target.endsWith("'"))) {
        target = target.slice(1, -1);
      }
      target = resolve(target, pageUrl) || pageUrl;
      if (!/^https?:/i.test(target)) continue;
      if (target === pageUrl && delay < 3) continue;
      return { delay, target };
    }
    return null;
  };

  const scheduleMetaRefresh = (html, pageUrl, token) => {
    if (metaRefreshTimer) { clearTimeout(metaRefreshTimer); metaRefreshTimer = 0; }
    metaRefreshToken = token;
    const mr = metaRefreshTarget(html, pageUrl);
    if (!mr) return;
    metaRefreshTimer = setTimeout(() => {
      metaRefreshTimer = 0;
      if (token === metaRefreshToken) go(mr.target, true);
    }, mr.delay * 1000);
  };

  const loadHistory = () => {
    try {
      const raw = localStorage.getItem(HIST_KEY);
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        history = arr.filter((u) => typeof u === 'string' && /^https?:/i.test(u)).slice(-200);
        hindex = history.length - 1;
      }
    } catch (e) {}
  };

  const saveHistory = () => {
    try { localStorage.setItem(HIST_KEY, JSON.stringify(history.slice(-200))); } catch (e) {}
  };

  const updateNavButtons = () => {
    if (backEl) backEl.disabled = hindex <= 0;
    if (forwardEl) forwardEl.disabled = hindex < 0 || hindex >= history.length - 1;
  };

  const setZoom = (z) => {
    zoom = Math.max(0.5, Math.min(3, Math.round(z * 100) / 100));
    if (imgEl) imgEl.style.zoom = String(zoom);
    if (zoomLabelEl) zoomLabelEl.textContent = Math.round(zoom * 100) + '%';
    if (statusEl) statusEl.textContent = 'zoom ' + Math.round(zoom * 100) + '%';
  };

  const applyPendingScroll = (tokenId) => {
    if (!pendingScroll) return;
    const p = pendingScroll;
    const log = (m) => { try { (window.__scrollLog = window.__scrollLog || []).push(m); } catch (e) {} };
    log({ event: 'apply', p, hasSession: !!session, token: tokenId, now: token });
    if (!session) return;
    let done = false;
    const run = (delay) => setTimeout(() => {
      if (done || tokenId !== token || !pendingScroll) return;
      session.page.evaluate(({ x, y }) => {
        window.scrollTo(x, y);
        return { x: window.scrollX, y: window.scrollY };
      }, p).then((res) => {
        log({ event: 'result', delay, res, p });
        if (res && Math.abs(res.y - p.y) < 2 && Math.abs(res.x - p.x) < 2) {
          done = true;
          // Keep the app's own scroll state in sync: the workspace snapshot
          // reads this synchronously, and the 700 ms poll can be throttled
          // while a restored window is backgrounded.
          scrollX = res.x;
          scrollY = res.y;
          if (historyRestore && hindex >= 0 && hindex < scrolls.length) {
            scrolls[hindex] = { x: res.x, y: res.y };
          }
          historyRestore = false;
          if (updateStatus) updateStatus();
          pendingScroll = null;
        }
      }).catch((err) => log({ event: 'error', delay, msg: String(err && err.message ? err.message : err) }));
    }, delay);
    [0, 250, 750, 1500, 3000].forEach((d) => run(d));
  };

  const startScrollPoll = () => {
    if (scrollTimer) return;
    scrollTimer = setInterval(async () => {
      if (!session) return;
      try {
        const st = await session.page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
        if (st && Number.isFinite(st.x) && Number.isFinite(st.y)) {
          scrollX = st.x;
          scrollY = st.y;
          // Keep the current history entry's scroll live, but not while a
          // back/forward restore is in flight (the page may still be at 0).
          if (!historyRestore && hindex >= 0 && hindex < scrolls.length) {
            scrolls[hindex] = { x: scrollX, y: scrollY };
          }
        }
      } catch (e) {}
    }, 700);
  };

  const isYouTubeUrl = (raw) => {
    try {
      const u = new URL(String(raw || '').trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      const host = u.hostname.toLowerCase();
      return host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com' || host === 'www.youtube-nocookie.com' || host === 'youtu.be';
    } catch (e) { return false; }
  };

  const MEDIA_BAR_ID = 'qminsky-media-bar';
  const MEDIA_AUDIO_ID = 'qminsky-media-audio';
  const YT_OVERLAY_ID = 'qminsky-yt-overlay';
  const YT_FRAME_ID = 'qminsky-yt-frame';
  let mediaAudio = null;
  let mediaBar = null;
  let ytOverlay = null;
  let ytFrame = null;

  const mediaFmt = (sec) => {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const s = Math.floor(sec % 60);
    const m = Math.floor((sec / 60) % 60);
    const h = Math.floor(sec / 3600);
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  };

  const mediaTitle = (raw) => {
    try {
      const u = new URL(String(raw || '').trim());
      const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || 'audio');
      return last.replace(/\.(?:mp3|wav|ogg|oga|m4a|aac|flac|opus|weba|wma)$/i, '') || 'Audio';
    } catch (e) { return 'Audio'; }
  };

  const youtubeId = (raw) => {
    try {
      const u = new URL(String(raw || '').trim());
      const host = u.hostname.toLowerCase();
      if (host === 'youtu.be') {
        const id = u.pathname.replace(/^\/+/, '').split('/')[0];
        return id || null;
      }
      if (host === 'youtube.com' || host === 'www.youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com' || host === 'www.youtube-nocookie.com') {
        if (u.pathname === '/watch' || u.pathname === '/watch/') {
          return u.searchParams.get('v') || u.searchParams.get('V') || u.searchParams.get('id') || u.searchParams.get('video_id');
        }
        const m = u.pathname.match(/^\/(?:embed|shorts|v|live)\/([^/?#]+)/);
        if (m) return m[1];
      }
    } catch (e) {}
    return null;
  };

  const stopMedia = () => {
    if (mediaAudio) {
      try { mediaAudio.pause(); } catch (e) {}
      try { mediaAudio.removeAttribute('src'); mediaAudio.load(); } catch (e) {}
    }
    if (ytFrame) { try { ytFrame.removeAttribute('src'); } catch (e) {} }
    if (ytOverlay) ytOverlay.style.display = 'none';
    if (mediaBar) mediaBar.style.display = 'none';
  };

  const updateMediaBar = () => {
    if (!mediaBar || !mediaAudio) return;
    const play = mediaBar.querySelector('[data-media-play]');
    const seek = mediaBar.querySelector('[data-media-seek]');
    const time = mediaBar.querySelector('[data-media-time]');
    if (play) play.textContent = mediaAudio.paused ? '▶' : '❚❚';
    if (time) time.textContent = `${mediaFmt(mediaAudio.currentTime)} / ${mediaFmt(mediaAudio.duration)}`;
    if (seek && Number.isFinite(mediaAudio.duration) && mediaAudio.duration > 0) {
      seek.value = String((mediaAudio.currentTime / mediaAudio.duration) * 1000);
    }
  };

  const ensureMediaBar = () => {
    if (mediaBar && mediaBar.isConnected) return mediaBar;
    mediaBar = document.createElement('div');
    mediaBar.id = MEDIA_BAR_ID;
    mediaBar.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483646;display:none;align-items:center;gap:10px;padding:10px 12px;background:#111;color:#fff;border:1px solid #444;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.45);font:13px/1.2 system-ui,sans-serif;width:min(680px,calc(100vw - 24px))';
    mediaBar.innerHTML = '<button data-media-play title="Play/Pause" style="min-width:34px">▶</button>' +
      '<input data-media-seek type="range" min="0" max="1000" value="0" style="flex:1;min-width:80px">' +
      '<span data-media-time style="font-variant-numeric:tabular-nums;min-width:96px;text-align:center">0:00 / 0:00</span>' +
      '<span data-media-title style="max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.85">Audio</span>' +
      '<input data-media-volume type="range" min="0" max="1" step="0.01" value="1" style="width:80px">' +
      '<button data-media-mute title="Mute">🔊</button>' +
      '<button data-media-close title="Close">✕</button>';
    document.body.appendChild(mediaBar);
    mediaBar.querySelector('[data-media-play]').addEventListener('click', () => {
      if (!mediaAudio) return;
      if (mediaAudio.paused) {
        let p = null;
        try { p = mediaAudio.play(); } catch (e) { p = null; }
        if (p && typeof p.then === 'function') {
          p.then(() => {
            if (statusEl) statusEl.textContent = 'Audio playing inside QMinSky OS.';
          }).catch(() => {
            if (statusEl) statusEl.textContent = 'Audio: play was blocked. Press Play in the player.';
          });
        } else if (statusEl) {
          statusEl.textContent = 'Audio: could not start playback.';
        }
      } else {
        mediaAudio.pause();
      }
    });
    mediaBar.querySelector('[data-media-seek]').addEventListener('input', (e) => {
      if (!mediaAudio || !Number.isFinite(mediaAudio.duration)) return;
      mediaAudio.currentTime = (Number(e.target.value) / 1000) * mediaAudio.duration;
    });
    mediaBar.querySelector('[data-media-volume]').addEventListener('input', (e) => {
      if (!mediaAudio) return;
      mediaAudio.volume = Number(e.target.value);
      mediaAudio.muted = mediaAudio.volume === 0;
    });
    mediaBar.querySelector('[data-media-mute]').addEventListener('click', () => {
      if (!mediaAudio) return;
      mediaAudio.muted = !mediaAudio.muted;
      mediaBar.querySelector('[data-media-mute]').textContent = mediaAudio.muted ? '🔇' : '🔊';
    });
    mediaBar.querySelector('[data-media-close]').addEventListener('click', stopMedia);
    return mediaBar;
  };

  const ensureMediaAudio = () => {
    if (mediaAudio && mediaAudio.isConnected) return mediaAudio;
    mediaAudio = document.createElement('audio');
    mediaAudio.id = MEDIA_AUDIO_ID;
    mediaAudio.preload = 'auto';
    mediaAudio.style.display = 'none';
    mediaAudio.addEventListener('timeupdate', updateMediaBar);
    mediaAudio.addEventListener('play', updateMediaBar);
    mediaAudio.addEventListener('pause', updateMediaBar);
    mediaAudio.addEventListener('ended', updateMediaBar);
    mediaAudio.addEventListener('error', () => {
      if (statusEl) statusEl.textContent = 'Audio: could not play this file.';
    });
    document.body.appendChild(mediaAudio);
    return mediaAudio;
  };

  const ensureYouTubeOverlay = () => {
    if (ytOverlay && ytOverlay.isConnected) return ytOverlay;
    ytOverlay = document.createElement('div');
    ytOverlay.id = YT_OVERLAY_ID;
    ytOverlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.82);padding:24px';
    const box = document.createElement('div');
    box.style.cssText = 'position:relative;width:min(1100px,96vw);aspect-ratio:16/9;background:#000;border-radius:10px;overflow:hidden;box-shadow:0 20px 80px rgba(0,0,0,.7)';
    ytFrame = document.createElement('iframe');
    ytFrame.id = YT_FRAME_ID;
    ytFrame.style.cssText = 'width:100%;height:100%;border:0;display:block';
    ytFrame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    ytFrame.setAttribute('allowfullscreen', '');
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '✕ Close';
    close.style.cssText = 'position:absolute;top:10px;right:10px;z-index:2;padding:6px 10px;border:0;border-radius:6px;background:rgba(0,0,0,.65);color:#fff;cursor:pointer;font:13px system-ui,sans-serif';
    close.addEventListener('click', () => {
      if (ytFrame) ytFrame.removeAttribute('src');
      if (ytOverlay) ytOverlay.style.display = 'none';
    });
    box.appendChild(ytFrame);
    box.appendChild(close);
    ytOverlay.appendChild(box);
    document.body.appendChild(ytOverlay);
    return ytOverlay;
  };

  const AUDIO_EXT = /\.(?:mp3|wav|ogg|oga|m4a|aac|flac|opus|weba|wma)$/i;
  const isAudioUrl = (raw) => {
    try {
      const u = new URL(String(raw || '').trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      return AUDIO_EXT.test(u.pathname);
    } catch (e) { return false; }
  };

  const playAudioInApp = (raw) => {
    const parsed = normalizeBrowserUrl(raw);
    if (parsed.error) { if (statusEl) statusEl.textContent = parsed.error; return false; }
    if (!isAudioUrl(parsed.url)) { if (statusEl) statusEl.textContent = 'Not an audio file URL.'; return false; }
    stopMedia();
    const a = ensureMediaAudio();
    a.src = parsed.url;
    a.currentTime = 0;
    a.volume = 1;
    a.muted = false;
    const bar = ensureMediaBar();
    bar.style.display = 'flex';
    bar.querySelector('[data-media-title]').textContent = mediaTitle(parsed.url);
    updateMediaBar();
    if (statusEl) statusEl.textContent = 'Starting audio inside QMinSky OS.';
    let p = null;
    try { p = a.play(); } catch (e) { p = null; }
    if (p && typeof p.then === 'function') {
      p.then(() => {
        if (statusEl) statusEl.textContent = 'Audio playing inside QMinSky OS.';
      }).catch(() => {
        if (statusEl) statusEl.textContent = 'Audio: play was blocked. Press Play in the player.';
      });
    } else if (statusEl) {
      statusEl.textContent = 'Audio: could not start playback.';
    }
    return true;
  };

  const playYouTubeInApp = (raw) => {
    const parsed = normalizeBrowserUrl(raw);
    if (parsed.error) { if (statusEl) statusEl.textContent = parsed.error; return false; }
    const id = youtubeId(parsed.url);
    if (!id) { if (statusEl) statusEl.textContent = 'Not a YouTube video URL. Use a /watch?v=, youtu.be/, /shorts/, /live/ or /embed/ link.'; return false; }
    stopMedia();
    const overlay = ensureYouTubeOverlay();
    ytFrame.src = 'https://www.youtube.com/embed/' + encodeURIComponent(id) + '?rel=0&enablejsapi=1&playsinline=1';
    overlay.style.display = 'flex';
    if (statusEl) statusEl.textContent = 'YouTube loaded inside QMinSky OS. Press Play in the embedded player.';
    return true;
  };

  const go = async (raw, add = true, restoreScroll = null) => {
    let input = String(raw || '');
    const trimmed = input.trim();
    // Multi-word input that is not an absolute URL or a local path is a web
    // search, like a browser address bar. Single tokens keep the existing
    // host/path resolution so local pages such as testpage.html still work.
    if (/\s/.test(trimmed) && !/^https?:\/\//i.test(trimmed) && !trimmed.startsWith('/')) {
      input = 'https://duckduckgo.com/?q=' + encodeURIComponent(trimmed);
    }
    const parsed = normalizeBrowserUrl(input);
    if (parsed.error) { if (statusEl) statusEl.textContent = parsed.error; return; }
    let url = parsed.url;
    // YouTube and direct audio files are played by this window's own media
    // pipeline. Do not navigate away or open a separate browser tab: the OS
    // is the only browser surface in the real deployment.
    if (isYouTubeUrl(url)) {
      if (playYouTubeInApp(url)) return;
      return;
    }
    if (isAudioUrl(url)) {
      if (playAudioInApp(url)) return;
      return;
    }
    if (restoreScroll && Number.isFinite(restoreScroll.x) && Number.isFinite(restoreScroll.y)) {
      pendingScroll = { x: restoreScroll.x, y: restoreScroll.y };
      historyRestore = true;
    } else {
      pendingScroll = null;
      historyRestore = false;
    }
    if (urlEl) urlEl.value = url;
    if (!navigator.onLine) {
      const cached = await bcGet(url).catch(() => null);
      if (cached) {
        if (loadingEl) loadingEl.style.display = 'none';
        update(
          {url: cached.url || url, title: cached.title || '', html: cached.html || '', screenshot: cached.screenshot || ''},
          cacheLabel(cached)
        );
        return;
      }
      if (statusEl) statusEl.textContent = `offline · no cached copy for ${url}`;
      if (loadingEl) loadingEl.style.display = 'none';
      return;
    }
    // Make sure the browser gets the full workspace before taking the shot.
    if (viewportEl) {
      const w = viewportEl.closest('.window');
      if (w && !w.classList.contains('maximized')) {
        const m = w.querySelector('.win-dot.max');
        if (m) m.click();
      }
    }
    const mine = ++token;
    const myTabId = activeTabId;
    setNavBusy(true);
    if (loadingEl) loadingEl.style.display = 'flex';
    if (statusEl) statusEl.textContent = `loading ${url} …`;
    try {
      dbg('ensure');
      let s = await ensureTabSession(activeTab());
      if (activeTabId !== myTabId) { markTabStale(myTabId); return; }
      dbg('ensure done');
      s = await syncViewport(s);
      if (activeTabId !== myTabId) { markTabStale(myTabId); return; }
      dbg('sync call done');
      const st = await s.navigate(url);
      dbg('nav done ' + (st && st.url));
      if (activeTabId !== myTabId) { markTabStale(myTabId); return; }
      if (mine !== token) return;
      if (add) { pushHistory(url); saveHistory(); updateNavButtons(); }
      update(st, '');
      applyPendingScroll(mine);
      if (st && st.html) applyAdBlock(s, st);
      if (st && st.html) {
        bcPut(url, {
          url: st.url || url,
          title: st.title || '',
          html: st.html,
          screenshot: st.screenshot || '',
          ts: Date.now(),
        }).catch(() => {});
        scheduleMetaRefresh(st.html, st.url || url, mine);
      }
      if (backEl) backEl.disabled = hindex <= 0;
      if (forwardEl) forwardEl.disabled = hindex >= history.length - 1;
    } catch (err) {
      if (mine !== token) return;
      dbg('catch ' + (err && err.message));
      const cached = await bcGet(url).catch(() => null);
      if (cached) {
        update(
          {url: cached.url || url, title: cached.title || '', html: cached.html || '', screenshot: cached.screenshot || ''},
          cacheLabel(cached)
        );
        return;
      }
      if (statusEl) statusEl.textContent = 'browser: ' + (err && err.message ? err.message : err);
      if (loadingEl) loadingEl.style.display = 'none';
    } finally {
      if (mine === token && activeTabId === myTabId) {
        if (loadingEl) loadingEl.style.display = 'none';
      }
      setNavBusy(false);
    }
  };

  const back = async () => {
    if (hindex <= 0) { if (statusEl) statusEl.textContent = 'no earlier page'; return; }
    hindex -= 1;
    const target = history[hindex];
    const targetScroll = hindex >= 0 && hindex < scrolls.length ? scrolls[hindex] : null;
    try {
      await go(target, false, targetScroll);
      updateNavButtons();
    } catch (err) {
      hindex += 1;
      if (statusEl) statusEl.textContent = 'browser: ' + (err && err.message ? err.message : err);
    }
  };

  const forward = async () => {
    if (hindex < 0 || hindex >= history.length - 1) { if (statusEl) statusEl.textContent = 'no later page'; return; }
    hindex += 1;
    const target = history[hindex];
    const targetScroll = hindex >= 0 && hindex < scrolls.length ? scrolls[hindex] : null;
    try {
      await go(target, false, targetScroll);
      updateNavButtons();
    } catch (err) {
      hindex -= 1;
      if (statusEl) statusEl.textContent = 'browser: ' + (err && err.message ? err.message : err);
    }
  };

  const reload = async () => {
    const s = await ensureTabSession(activeTab());
    const myTabId = activeTabId;
    const mt = ++token;
    try {
      const st = await s.reload();
      if (activeTabId !== myTabId) { markTabStale(myTabId); return; }
      if (st) {
        current = st.url || current;
        if (urlEl) urlEl.value = current;
        if (imgEl && st.screenshot) imgEl.src = st.screenshot;
        saveHistory();
        updateNavButtons();
        if (st && st.html) scheduleMetaRefresh(st.html, st.url || current, mt);
        updateStatus();
        if (st && st.html) applyAdBlock(s, st);
      }
    } catch (err) {
      if (statusEl) statusEl.textContent = 'browser: ' + (err && err.message ? err.message : err);
    }
  };

  const showStart = () => {
    currentShot = '';
    if (startEl) startEl.style.display = 'flex';
    if (imgEl) imgEl.removeAttribute('src');
    if (loadingEl) loadingEl.style.display = 'none';
    if (statusEl) statusEl.textContent = 'New Tab — enter a URL above and press Go';
  };

  const pushHistory = (url) => {
    if (!url) return;
    if (hindex >= 0 && history[hindex] === url) {
      history[hindex] = url;
      if (hindex < scrolls.length) scrolls[hindex] = { x: scrollX, y: scrollY };
      return;
    }
    history = history.slice(0, hindex + 1);
    scrolls = scrolls.slice(0, hindex + 1);
    history.push(url);
    // A fresh navigation starts at the top of the new document; the poll
    // records the loaded scroll position on the next tick.
    scrolls.push({ x: 0, y: 0 });
    hindex = history.length - 1;
    if (backEl) backEl.disabled = hindex <= 0;
    if (forwardEl) forwardEl.disabled = hindex >= history.length - 1;
  };

  const clickAt = async (x, y) => {
    const s = await ensureTabSession(activeTab());
    const myTabId = activeTabId;
    const before = current;
    const mt = ++token;
    const st = await s.click(x, y);
    if (activeTabId !== myTabId) { markTabStale(myTabId); return; }
    if (st && st.url && st.url !== before) { pushHistory(st.url); saveHistory(); updateNavButtons(); }
    if (st && st.html) scheduleMetaRefresh(st.html, st.url || current, mt);
    update(st, '');
    if (st && st.url && st.url !== before) applyAdBlock(s, st);
  };

  const typeAt = async (text) => {
    const s = await ensureTabSession(activeTab());
    const myTabId = activeTabId;
    const before = current;
    const mt = ++token;
    const st = await s.type(text);
    if (activeTabId !== myTabId) { markTabStale(myTabId); return; }
    if (st && st.url && st.url !== before) { pushHistory(st.url); saveHistory(); updateNavButtons(); }
    if (st && st.html) scheduleMetaRefresh(st.html, st.url || current, mt);
    update(st, '');
    if (st && st.url && st.url !== before) applyAdBlock(s, st);
  };

  const pressAt = async (key) => {
    const s = await ensureTabSession(activeTab());
    const myTabId = activeTabId;
    const before = current;
    const mt = ++token;
    const st = await s.press(key);
    if (activeTabId !== myTabId) { markTabStale(myTabId); return; }
    if (st && st.url && st.url !== before) { pushHistory(st.url); saveHistory(); updateNavButtons(); }
    if (st && st.html) scheduleMetaRefresh(st.html, st.url || current, mt);
    update(st, '');
    if (st && st.url && st.url !== before) applyAdBlock(s, st);
  };

  const scrollAt = async (dx, dy) => {
    const s = await ensureTabSession(activeTab());
    const myTabId = activeTabId;
    const st = await s.scroll(dx, dy);
    if (activeTabId !== myTabId) { markTabStale(myTabId); return; }
    // s.scroll() returns the page transcript but not the scroll offset. Read
    // it back so getCurrent()/workspace snapshots are correct immediately,
    // even when the 700 ms poll is throttled while this window is not focused.
    try {
      const p = await s.page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        scrollX = p.x;
        scrollY = p.y;
        if (!historyRestore && hindex >= 0 && hindex < scrolls.length) {
          scrolls[hindex] = { x: p.x, y: p.y };
        }
      }
    } catch (e) { /* page may be navigating; the poll/applyPendingScroll catches up */ }
    update(st, '');
  };

  function mount(body, win) {
    body.classList.add('browser-real-body');
    // Browsers need the full workspace; the OS default window is small.
    const winEl = body.closest('.window');
    if (winEl) {
      const max = winEl.querySelector('.win-dot.max');
      if (max) max.click();
    }
    // The OS may append the window after mount(); keep nudging for a moment.
    let maxTries = 0;
    const tryMax = () => {
      const w = body.closest('.window');
      if (w && !w.classList.contains('maximized')) {
        const m = w.querySelector('.win-dot.max');
        if (m) { m.click(); return; }
      }
      if (++maxTries < 60) setTimeout(tryMax, 500);
    };
    setTimeout(tryMax, 0);
    // ---- tabs -----------------------------------------------------------
    // One engine page per tab inside the window's browser context: cookies,
    // storage and the ad-block route are shared per origin like a real tab
    // strip. The closure variables hold the ACTIVE tab; switching saves and
    // restores them so the existing navigation/find/bookmark code is untouched.
    const activeTab = () => tabs.find((t) => t.id === activeTabId) || null;
    const blankTab = () => ({
      id: 't' + (++tabSeq), sess: null, history: [], hindex: -1, scrolls: [],
      lastSt: null, lastHtml: '', lastUrl: '', lastTitle: '', lastMedia: null,
      screenshot: '', scrollX: 0, scrollY: 0, pendingScroll: null, historyRestore: false,
      token: 0, metaGen: 0, metaDirty: false, metaBusy: false, metaTimer: 0,
      metaRefreshTimer: 0, metaRefreshToken: 0, metaRefreshAt: 0, initialized: false, stale: false,
    });

    const saveTabState = (t) => {
      if (!t) return;
      if (metaTimer) { clearTimeout(metaTimer); metaTimer = 0; }
      if (metaRefreshTimer) { clearTimeout(metaRefreshTimer); metaRefreshTimer = 0; }
      t.sess = session;
      t.history = history.slice();
      t.hindex = hindex;
      t.scrolls = scrolls.map((s) => ({ x: s.x, y: s.y }));
      t.lastSt = lastSt;
      t.lastHtml = lastHtml;
      t.lastUrl = lastUrl;
      t.lastTitle = lastTitle;
      t.lastMedia = lastMedia;
      t.screenshot = currentShot;
      t.scrollX = scrollX;
      t.scrollY = scrollY;
      t.pendingScroll = pendingScroll;
      t.historyRestore = historyRestore;
      t.token = token;
      t.metaGen = metaGen;
      t.metaDirty = metaDirty;
      t.metaBusy = metaBusy;
      t.metaTimer = 0;
      t.metaRefreshTimer = 0;
      t.metaRefreshToken = 0;
      t.metaRefreshAt = 0;
      t.initialized = current !== '';
    };

    const restoreTabState = (t) => {
      session = t.sess;
      history = t.history.slice();
      hindex = t.hindex;
      scrolls = t.scrolls.map((s) => ({ x: s.x, y: s.y }));
      lastSt = t.lastSt;
      lastHtml = t.lastHtml;
      lastUrl = t.lastUrl;
      lastTitle = t.lastTitle;
      lastMedia = t.lastMedia;
      currentShot = t.screenshot || '';
      scrollX = t.scrollX;
      scrollY = t.scrollY;
      pendingScroll = t.pendingScroll;
      historyRestore = t.historyRestore;
      token = t.token;
      metaGen = t.metaGen;
      metaDirty = t.metaDirty;
      metaBusy = t.metaBusy;
      metaTimer = 0;
      metaRefreshTimer = 0;
      metaRefreshToken = 0;
      current = t.initialized ? (t.lastUrl || '') : '';
    };

    const paintActiveTab = (t) => {
      if (!t) return;
      if (urlEl) urlEl.value = current;
      if (t.initialized) {
        if (startEl) startEl.style.display = 'none';
        if (imgEl) {
          if (t.screenshot) imgEl.src = t.screenshot; else imgEl.removeAttribute('src');
        }
        if (loadingEl) loadingEl.style.display = 'none';
        updateStatus();
      } else {
        if (imgEl) imgEl.removeAttribute('src');
        if (loadingEl) loadingEl.style.display = 'none';
        showStart();
      }
      // Panels belong to the window but their content is the active tab's.
      if (svlOpen) renderSVL();
      if (sideOpen) renderSide();
    };

    const renderTabs = () => {
      if (!tabstripEl) return;
      const frag = document.createDocumentFragment();
      for (const t of tabs) {
        const tab = document.createElement('div');
        tab.className = 'qms-tab' + (t.id === activeTabId ? ' active' : '');
        tab.dataset.tabId = t.id;
        tab.title = (t.lastTitle || t.lastUrl || 'New tab') + ' — click to switch';
        const lab = document.createElement('span');
        lab.className = 'qms-tab-label';
        lab.textContent = t.lastTitle || t.lastUrl || 'New tab';
        tab.appendChild(lab);
        if (tabs.length > 1) {
          const x = document.createElement('button');
          x.type = 'button';
          x.className = 'qms-tab-close';
          x.textContent = '×';
          x.title = 'Close tab (Ctrl+W)';
          x.dataset.closeTab = t.id;
          tab.appendChild(x);
        }
        frag.appendChild(tab);
      }
      const plus = document.createElement('button');
      plus.type = 'button';
      plus.className = 'qms-tab-new';
      plus.textContent = '+';
      plus.title = 'New tab (Ctrl+T)';
      plus.dataset.newTab = '1';
      frag.appendChild(plus);
      const winBtn = document.createElement('button');
      winBtn.type = 'button';
      winBtn.className = 'qms-tab-new';
      winBtn.textContent = '⧉';
      winBtn.title = 'New window (Ctrl+Shift+O)';
      winBtn.dataset.newWindow = '1';
      frag.appendChild(winBtn);
      tabstripEl.innerHTML = '';
      tabstripEl.appendChild(frag);
    };
    refreshTabLabels = renderTabs;

    // Reconcile a tab whose navigation was dropped by a tab switch: the
    // engine page already moved, so fold the real URL/title/screenshot back
    // into the tab record instead of showing a stale frame.
    const healTab = async (t) => {
      t.stale = false;
      if (!t.sess) return;
      try {
        const st = await t.sess.state();
        if (!st) return;
        const url = st.url || t.lastUrl;
        const idx = t.history.indexOf(url);
        if (idx === -1) {
          t.history = t.history.slice(0, t.hindex + 1);
          t.scrolls = t.scrolls.slice(0, t.hindex + 1);
          t.history.push(url);
          t.scrolls.push({ x: 0, y: 0 });
          t.hindex = t.history.length - 1;
        } else {
          t.hindex = idx;
        }
        t.lastUrl = url;
        t.lastTitle = st.title || t.lastTitle;
        t.lastHtml = st.html || t.lastHtml;
        t.screenshot = st.screenshot || t.screenshot;
      } catch (e) { t.stale = false; }
    };

    const switchTo = async (t) => {
      if (!t) return;
      if (activeTabId === t.id) { renderTabs(); return; }
      const prev = activeTab();
      if (prev) saveTabState(prev);
      if (prev) lastActiveTabId = prev.id;
      if (t.stale && t.sess) { try { await healTab(t); } catch (e) {} }
      activeTabId = t.id;
      tabGen += 1;
      restoreTabState(t);
      renderTabs();
      paintActiveTab(t);
      if (t.sess && typeof t.sess.setViewport === 'function') {
        t.sess.setViewport(Math.max(1, pageW), Math.max(1, pageH)).catch(() => {});
      }
      if (metaDirty && lastHtml && !svlOpen && !metaBusy) {
        metaDirty = true;
        metaTimer = setTimeout(() => {
          metaTimer = 0;
          if (activeTabId === t.id && lastHtml && !svlOpen) extractMeta();
        }, 120);
      }
    };

    const activateTabById = (id) => {
      const t = tabs.find((x) => x.id === id);
      if (t) switchTo(t);
    };

    const newTab = async (opts = {}) => {
      if (tabs.length >= MAX_TABS) {
        if (statusEl) statusEl.textContent = 'tab limit reached (' + MAX_TABS + ')';
        return null;
      }
      const t = blankTab();
      tabs.push(t);
      try { await ensureTabSession(t); }
      catch (e) { if (statusEl) statusEl.textContent = 'new tab: ' + (e && e.message ? e.message : e); }
      switchTo(t);
      if (opts.url) go(opts.url, true);
      return t;
    };

    const closeTab = async (id) => {
      const i = tabs.findIndex((t) => t.id === id);
      if (i < 0) return null;
      const t = tabs[i];
      if (tabs.length === 1) {
        tabs.splice(i, 1);
        if (t.sess && t.sess.destroy) { try { await t.sess.destroy(); } catch (e) {} }
        session = null;
        const nt = blankTab();
        tabs.push(nt);
        try { await ensureTabSession(nt); } catch (e) {}
        activeTabId = nt.id;
        tabGen += 1;
        restoreTabState(nt);
        renderTabs();
        paintActiveTab(nt);
        if (statusEl) statusEl.textContent = 'New Tab — enter a URL above and press Go';
        return nt;
      }
      const closingActive = activeTabId === id;
      const revive = lastActiveTabId && tabs.some((x) => x.id === lastActiveTabId)
        ? tabs.find((x) => x.id === lastActiveTabId)
        : null;
      tabs.splice(i, 1);
      if (t.sess && t.sess.destroy) { try { await t.sess.destroy(); } catch (e) {} }
      if (!closingActive) { renderTabs(); return t; }
      const next = revive || tabs[Math.min(i - 1, tabs.length - 1)] || tabs[0];
      switchTo(next);
      return next;
    };

    const openNewWindow = () => {
      try { launch('browser-svl', { force: true }); }
      catch (err) { if (statusEl) statusEl.textContent = 'new window: ' + (err && err.message ? err.message : err); }
    };

    const initTabs = () => {
      tabstripEl = body.querySelector('[data-tabstrip]');
      if (!tabstripEl) return;
      tabstripEl.addEventListener('click', (e) => {
        const close = e.target.closest('[data-close-tab]');
        if (close) { closeTab(close.dataset.closeTab); return; }
        if (e.target.closest('[data-new-tab]')) { newTab(); return; }
        if (e.target.closest('[data-new-window]')) { openNewWindow(); return; }
        const tab = e.target.closest('.qms-tab');
        if (tab) activateTabById(tab.dataset.tabId);
      });
      const styleEl = document.createElement('style');
      styleEl.textContent = `
        .qms-tab{display:flex;align-items:center;gap:4px;min-width:0;max-width:190px;padding:0 6px;
          font:600 11.5px system-ui;color:var(--fg-dim);background:transparent;border:1px solid transparent;
          border-bottom:none;cursor:pointer;overflow:hidden}
        .qms-tab.active{background:var(--bg);border-color:var(--line);color:var(--fg)}
        .qms-tab-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .qms-tab-close{border:none;background:transparent;color:inherit;cursor:pointer;
          font:600 13px/1 system-ui;padding:0 2px;border-radius:3px}
        .qms-tab-close:hover{background:rgba(127,153,168,.22)}
        .qms-tab-new{border:1px solid transparent;background:transparent;color:var(--fg-dim);
          cursor:pointer;font:600 14px system-ui;padding:0 6px;border-radius:4px}
        .qms-tab-new:hover{background:rgba(127,153,168,.18);color:var(--fg)}
      `;
      body.appendChild(styleEl);
      // The first tab owns this window's restored/loaded history.
      const first = blankTab();
      first.history = history.slice();
      first.hindex = hindex;
      first.scrolls = scrolls.map((s) => ({ x: s.x, y: s.y }));
      first.initialized = history.length > 0;
      first.lastUrl = history[hindex] || '';
      tabs = [first];
      activeTabId = first.id;
      tabGen += 1;
      restoreTabState(first);
      renderTabs();
      paintActiveTab(first);
      updateNavButtons();
      startScrollPoll();
      ensureTabSession(first).then(() => {
        if (activeTabId !== first.id) return;
        if (first.initialized) go(first.lastUrl, false, opts.scroll || null);
        else go(DEFAULT_URL, true);
      }).catch((e) => {
        if (statusEl) statusEl.textContent = 'browser: ' + (e && e.message ? e.message : e);
      });
    };

    body.innerHTML = `<div style="height:100%;display:flex;flex-direction:column;min-height:0;background:var(--bg-2)">
      <div data-tabstrip style="display:flex;align-items:stretch;gap:2px;height:30px;padding:0 6px;border-bottom:1px solid var(--line);background:var(--bg-2);overflow:hidden;flex:0 0 auto"></div>
      <div style="display:flex;gap:6px;align-items:center;padding:6px 8px;border-bottom:1px solid var(--line);flex:0 0 auto;background:var(--bg-2)">
        <button class="btn ghost" data-back title="Back">←</button>
        <button class="btn ghost" data-forward title="Forward">→</button>
        <input class="input grow" data-url placeholder="Search or enter address" spellcheck="false" aria-label="URL" />
        <button class="btn primary" data-go>Go</button>
        <button class="btn ghost" data-yt-tab title="Play YouTube inside QMinSky OS">YouTube</button>
        <button class="btn ghost" data-sound title="Play audio with sound inside QMinSky OS (YouTube or an audio file)">🔊 Sound</button>
        <button class="btn ghost" data-reload title="Reload">⟳</button>
        <button class="btn ghost" data-zoom-out title="Zoom out">−</button>
        <span class="dim" data-zoom-label title="Click to reset zoom">100%</span>
        <button class="btn ghost" data-zoom-in title="Zoom in">+</button>
        <button class="btn ghost" data-svl title="SVL text/links/forms">SVL</button>
        <button class="btn ghost" data-new title="New tab (Ctrl+T)">+</button>
      </div>
      <div style="display:flex;gap:6px;align-items:center;padding:4px 8px;border-bottom:1px solid var(--line);flex:0 0 auto;background:var(--bg-2);flex-wrap:wrap">
        <button class="btn ghost" data-star title="Bookmark this page (Ctrl+D)">☆</button>
        <button class="btn ghost" data-bookmarks title="Bookmarks">★ Bookmarks</button>
        <button class="btn ghost" data-history-title title="History (Ctrl+H)">🕘 History</button>
        <button class="btn ghost" data-adblock title="Block ad/tracker requests (Ctrl+Shift+A)">Ad block: on</button>
        <button class="btn ghost" data-install title="Install this site as an app">⤓ Install</button>
        <input class="input" data-find placeholder="Find" style="width:130px" aria-label="Find in page" />
        <button class="btn ghost" data-findgo title="Find">Find</button>
        <span class="dim" style="flex:1 1 240px;font-size:11px">Ctrl+T new tab · Ctrl+W close tab · Ctrl+Shift+O new window · Ctrl+D bookmark · Ctrl+H history · Ctrl+F find · Ctrl+Shift+A ads</span>
      </div>
      <div class="dim" data-status style="padding:4px 10px;border-bottom:1px solid var(--line);font-size:11.5px;flex:0 0 auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">New Tab — enter a URL above and press Go</div>
      <div data-viewport style="flex:1;min-height:0;position:relative;overflow:hidden;background:#000;outline:none" tabindex="0" aria-label="Browser viewport">
        <img data-img style="width:100%;height:100%;display:block;background:#fff" alt="Rendered page">
        <div data-loading style="position:absolute;inset:0;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.45);color:#fff;font:600 14px system-ui;pointer-events:none">Loading…</div>
        <div data-svl-panel style="position:absolute;top:0;right:0;bottom:0;width:min(440px,92%);background:var(--bg);border-left:1px solid var(--line);overflow:auto;padding:12px;display:none;font-size:12px;z-index:4"></div>
        <div data-side-panel style="position:absolute;top:0;left:0;bottom:0;width:min(380px,92%);background:var(--bg);border-right:1px solid var(--line);overflow:auto;padding:10px;display:none;font-size:12px;z-index:4"></div>
        <div data-start style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:var(--bg);z-index:3">
          <div style="max-width:520px;padding:24px;text-align:center">
            <div style="font-size:24px;font-weight:700;margin:0 0 6px">◧ New Tab</div>
            <div class="dim" style="font-size:13px;margin:0 0 14px">A real rendered page: links, forms and scrolling run in the tinybrowser engine. Type a URL above and press Go.</div>
            <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
              <button class="btn primary" data-go-url="https://example.com/">example.com</button>
              <button class="btn ghost" data-go-url="https://example.org/">example.org</button>
            </div>
            <div class="dim" style="font-size:11px;margin-top:14px">SVL drawer: the text/link/control transcript from browser.wasm.</div>
          </div>
        </div>
      </div>
    </div>`;
    urlEl = body.querySelector('[data-url]');
    statusEl = body.querySelector('[data-status]');
    viewportEl = body.querySelector('[data-viewport]');
    imgEl = body.querySelector('[data-img]');
    loadingEl = body.querySelector('[data-loading]');
    svlPanelEl = body.querySelector('[data-svl-panel]');
    svlBtn = body.querySelector('[data-svl]');
    backEl = body.querySelector('[data-back]');
    forwardEl = body.querySelector('[data-forward]');
    reloadEl = body.querySelector('[data-reload]');
    zoomOutEl = body.querySelector('[data-zoom-out]');
    zoomLabelEl = body.querySelector('[data-zoom-label]');
    zoomInEl = body.querySelector('[data-zoom-in]');
    goEl = body.querySelector('[data-go]');
    const ytTabEl = body.querySelector('[data-yt-tab]');
    const soundEl = body.querySelector('[data-sound]');
    startEl = body.querySelector('[data-start]');
    newEl = body.querySelector('[data-new]');
    findEl = body.querySelector('[data-find]');
    findGoEl = body.querySelector('[data-findgo]');
    const starEl = body.querySelector('[data-star]');
    const bookmarksBtn = body.querySelector('[data-bookmarks]');
    const historyBtn = body.querySelector('[data-history-title]');
    adblockBtn = body.querySelector('[data-adblock]');
    installBtn = body.querySelector('[data-install]');
    const sidePanelEl = body.querySelector('[data-side-panel]');
    updateAdblockUi();


    const focusFind = () => { if (findEl) { findEl.focus(); findEl.select(); } };
    const doFind = async (raw) => {
      const q = String(raw || '').trim();
      if (!q) { statusEl.textContent = 'Find: enter text'; return; }
      try {
        const s = await ensure();
        const res = await s.page.evaluate((q) => {
          document.querySelectorAll('mark.qms-find').forEach((m) => {
            if (m.parentNode) m.parentNode.replaceChild(document.createTextNode(m.textContent), m);
          });
          document.normalize();
          const needle = q.toLowerCase();
          const count = (document.body ? document.body.innerText : '').toLowerCase().split(needle).length - 1;
          const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
          let node, first = null;
          while ((node = walker.nextNode())) {
            const text = node.nodeValue || '';
            const idx = text.toLowerCase().indexOf(needle);
            if (idx === -1) continue;
            const range = document.createRange();
            range.setStart(node, idx);
            range.setEnd(node, idx + needle.length);
            const mark = document.createElement('mark');
            mark.className = 'qms-find';
            range.surroundContents(mark);
            first = mark;
            break;
          }
          if (first) {
            const style = document.createElement('style');
            style.textContent = 'mark.qms-find{background:#ffe066;color:#111!important}';
            document.head.appendChild(style);
            first.scrollIntoView({block: 'center'});
          }
          return {count: Math.max(0, count), first: !!first};
        }, q);
        const shot = await s.screenshot();
        if (shot && imgEl) imgEl.src = shot;
        statusEl.textContent = res.first ? `Find: ${res.count} match${res.count === 1 ? '' : 'es'} for "${q}"` : `No matches for "${q}"`;
      } catch (err) {
        statusEl.textContent = 'Find failed: ' + (err && err.message ? err.message : err);
      }
    };
    if (newEl) newEl.addEventListener('click', () => newTab());
    if (installBtn) installBtn.addEventListener('click', () => {
      const info = (win.app && typeof win.app.getCurrent === 'function')
        ? win.app.getCurrent()
        : { url: current, title: lastTitle };
      openSiteInstall(info, win.app, win);
    });
    if (findEl && findGoEl) {
      const runFind = () => doFind(findEl.value);
      findGoEl.addEventListener('click', runFind);
      findEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runFind(); } });
    }

    // Bookmarks and history side panels (real browser engine).
    let bookmarks = [];
    let sideOpen = false;
    let sideMode = '';
    const BOOKMARKS_KEY = 'qminsky_browser_bookmarks_real_v1';
    const loadBookmarks = () => {
      try {
        const raw = localStorage.getItem(BOOKMARKS_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        bookmarks = Array.isArray(arr) ? arr.filter((b) => b && typeof b.url === 'string' && /^https?:/i.test(b.url)) : [];
      } catch (e) { bookmarks = []; }
    };
    const saveBookmarks = () => {
      try { localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(bookmarks.slice(0, 200))); } catch (e) {}
    };
    const isBookmarked = (url) => bookmarks.some((b) => b.url === url);
    const refreshStarLocal = () => {
      if (!starEl) return;
      const on = isBookmarked(current);
      starEl.textContent = on ? '★' : '☆';
      starEl.title = (on ? 'Remove bookmark' : 'Bookmark this page') + ' (Ctrl+D)';
    };
    refreshStar = refreshStarLocal;
    const closeSide = () => {
      sideOpen = false;
      if (sidePanelEl) sidePanelEl.style.display = 'none';
      if (bookmarksBtn) bookmarksBtn.classList.remove('active');
      if (historyBtn) historyBtn.classList.remove('active');
    };
    const renderSide = () => {
      if (!sidePanelEl) return;
      if (sideMode === 'bookmarks') {
        if (!bookmarks.length) {
          sidePanelEl.innerHTML = '<div style="font:600 14px/1.3 inherit;margin:0 0 8px">Bookmarks</div><div class="dim">No bookmarks yet. Visit a page and click ☆.</div><button class="btn ghost" data-side-close>Close</button>';
          return;
        }
        let html = '<div style="display:flex;justify-content:space-between;align-items:center;margin:0 0 8px"><b>Bookmarks</b><button class="btn ghost" data-side-close>Close</button></div>';
        html += bookmarks.slice().reverse().map((b) => `<div style="display:flex;gap:6px;align-items:center;padding:5px 0;border-bottom:1px solid rgba(127,153,168,.16)"><a href="#" data-book-url="${esc(b.url)}" style="flex:1;color:var(--link);text-decoration:none">${esc(b.title || b.url)}</a><button class="btn ghost" data-book-remove="${esc(b.url)}" title="Remove">×</button></div>`).join('');
        sidePanelEl.innerHTML = html;
        return;
      }
      const items = history.slice().reverse();
      let html = '<div style="display:flex;justify-content:space-between;align-items:center;margin:0 0 8px"><b>History</b><button class="btn ghost" data-side-close>Close</button></div>';
      if (!items.length) {
        html += '<div class="dim">No history yet.</div>';
      } else {
        html += items.slice(0, 200).map((u) => `<div style="padding:4px 0;border-bottom:1px solid rgba(127,153,168,.16);word-break:break-all"><a href="#" data-history-url="${esc(u)}" style="color:var(--link);text-decoration:none">${esc(u)}</a></div>`).join('');
        html += '<div style="margin-top:8px"><button class="btn ghost" data-clear-history>Clear history</button></div>';
      }
      sidePanelEl.innerHTML = html;
    };
    const openSide = (mode) => {
      if (svlOpen) toggleSVL();
      sideMode = mode;
      sideOpen = true;
      if (sidePanelEl) sidePanelEl.style.display = 'block';
      if (bookmarksBtn) bookmarksBtn.classList.toggle('active', mode === 'bookmarks');
      if (historyBtn) historyBtn.classList.toggle('active', mode === 'history');
      renderSide();
    };
    const bookmarkCurrent = () => {
      if (!current || current === 'about:blank') { statusEl.textContent = 'Bookmark: navigate to a page first'; return; }
      if (isBookmarked(current)) {
        bookmarks = bookmarks.filter((b) => b.url !== current);
        saveBookmarks();
        refreshStarLocal();
        if (sideOpen && sideMode === 'bookmarks') renderSide();
        statusEl.textContent = 'Bookmark removed';
      } else {
        bookmarks.push({url: current, title: lastTitle || current});
        saveBookmarks();
        refreshStarLocal();
        if (sideOpen && sideMode === 'bookmarks') renderSide();
        statusEl.textContent = 'Bookmarked ' + (lastTitle || current);
      }
    };
    loadBookmarks();
    refreshStarLocal();
    if (starEl) starEl.addEventListener('click', bookmarkCurrent);
    if (bookmarksBtn) bookmarksBtn.addEventListener('click', () => {
      if (sideOpen && sideMode === 'bookmarks') closeSide();
      else openSide('bookmarks');
    });
    if (historyBtn) historyBtn.addEventListener('click', () => {
      if (sideOpen && sideMode === 'history') closeSide();
      else openSide('history');
    });
    if (adblockBtn) adblockBtn.addEventListener('click', toggleAdBlock);
    if (sidePanelEl) sidePanelEl.addEventListener('click', (e) => {
      if (e.target.closest('[data-side-close]')) { closeSide(); return; }
      const book = e.target.closest('[data-book-url]');
      if (book) { e.preventDefault(); go(book.getAttribute('data-book-url'), true); closeSide(); return; }
      const rem = e.target.closest('[data-book-remove]');
      if (rem) {
        bookmarks = bookmarks.filter((b) => b.url !== rem.getAttribute('data-book-remove'));
        saveBookmarks();
        refreshStarLocal();
        renderSide();
        return;
      }
      const hist = e.target.closest('[data-history-url]');
      if (hist) { e.preventDefault(); go(hist.getAttribute('data-history-url'), true); closeSide(); return; }
      if (e.target.closest('[data-clear-history]')) {
        history = [];
        hindex = -1;
        saveHistory();
        updateNavButtons();
        renderSide();
        statusEl.textContent = 'History cleared';
      }
    });

    goEl.addEventListener('click', () => go(urlEl.value, true));
    if (ytTabEl) ytTabEl.addEventListener('click', () => playYouTubeInApp(urlEl.value));
    if (soundEl) soundEl.addEventListener('click', () => {
      const raw = (urlEl && urlEl.value) || current;
      if (isYouTubeUrl(raw)) {
        playYouTubeInApp(raw);
        return;
      }
      if (isAudioUrl(raw)) {
        playAudioInApp(raw);
        return;
      }
      if (statusEl) statusEl.textContent = 'Sound: play a YouTube URL or an audio file (.mp3, .wav, .ogg, .m4a, .flac) inside QMinSky OS.';
    });
    reloadEl.addEventListener('click', () => reload());
    if (zoomOutEl) zoomOutEl.addEventListener('click', () => setZoom(zoom / 1.1));
    if (zoomInEl) zoomInEl.addEventListener('click', () => setZoom(zoom * 1.1));
    if (zoomLabelEl) zoomLabelEl.addEventListener('click', () => setZoom(1));
    backEl.addEventListener('click', () => back());
    forwardEl.addEventListener('click', () => forward());
    svlBtn.addEventListener('click', toggleSVL);
    urlEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); go(urlEl.value, true); return; }
      if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); back(); return; }
      if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); forward(); return; }
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (e.shiftKey && k === 'a') { e.preventDefault(); toggleAdBlock(); return; }
        if (k === 't') { e.preventDefault(); newTab(); return; }
        if (k === 'w') { e.preventDefault(); e.stopPropagation(); closeTab(activeTabId); return; }
        if (k === 'o' && e.shiftKey) { e.preventDefault(); openNewWindow(); return; }
        if (k === 'f') { e.preventDefault(); focusFind(); return; }
        if (k === 'l') { e.preventDefault(); urlEl.select(); return; }
        if (k === 'r') { e.preventDefault(); reload(); return; }
        if (k === 'd') { e.preventDefault(); bookmarkCurrent(); return; }
        if (k === 'h') { e.preventDefault(); openSide('history'); return; }
        if (k === '+' || k === '=') { e.preventDefault(); setZoom(zoom * 1.1); return; }
        if (k === '-') { e.preventDefault(); setZoom(zoom / 1.1); return; }
        if (k === '0') { e.preventDefault(); setZoom(1); return; }
      }
    });

    viewportEl.addEventListener('click', (e) => {
      if (e.target.closest('[data-svl-panel]') || e.target.closest('[data-start]') || e.target.closest('[data-side-panel]')) return;
      viewportEl.focus();
      if (svlOpen) toggleSVL();
      if (sideOpen) closeSide();
      // Map through the rendered layout box, not clientWidth: the window can
      // be fractional-scaled, so rect.width and clientWidth differ by a few
      // pixels. Using clientWidth as both the origin size and the click scale
      // put clicks up to ~1px off, which misses link edges.
      const r = viewportEl.getBoundingClientRect();
      const sx = pageW / Math.max(1, r.width);
      const sy = pageH / Math.max(1, r.height);
      const x = Math.max(0, Math.min(pageW - 1, (e.clientX - r.left) * sx));
      const y = Math.max(0, Math.min(pageH - 1, (e.clientY - r.top) * sy));
      clickAt(x, y).catch(() => {});
    });

    viewportEl.addEventListener('wheel', (e) => {
      if (e.target.closest('[data-svl-panel]')) return;
      e.preventDefault();
      scrollAt(0, e.deltaY).catch(() => {});
    }, { passive: false });

    viewportEl.addEventListener('keydown', (e) => {
      if (e.target.closest('[data-svl-panel]') || e.target.closest('[data-start]')) return;
      const s = session;
      if (!s) return;
      e.preventDefault();
      const key = e.key;
      if (e.altKey && key === 'ArrowLeft') { e.preventDefault(); back(); return; }
      if (e.altKey && key === 'ArrowRight') { e.preventDefault(); forward(); return; }
      if (e.ctrlKey || e.metaKey) {
        const k = key.toLowerCase();
        if (e.shiftKey && k === 'a') { e.preventDefault(); toggleAdBlock(); return; }
        if (k === 't') { e.preventDefault(); newTab(); return; }
        if (k === 'w') { e.preventDefault(); e.stopPropagation(); closeTab(activeTabId); return; }
        if (k === 'o' && e.shiftKey) { e.preventDefault(); openNewWindow(); return; }
        if (k === 'f') { e.preventDefault(); focusFind(); return; }
        if (k === 'l') { urlEl.focus(); urlEl.select(); return; }
        if (k === 'r') { reload(); return; }
        if (k === '+' || k === '=') { setZoom(zoom * 1.1); return; }
        if (k === '-') { setZoom(zoom / 1.1); return; }
        if (k === '0') { setZoom(1); return; }
        s.press('Control+' + key).catch(() => {});
        return;
      }
      if (key === 'Enter' || key === 'Backspace' || key === 'Tab' ||
          key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown' ||
          key === 'Home' || key === 'End' || key === 'PageUp' || key === 'PageDown' ||
          key === 'Delete' || key === 'Escape') {
        pressAt(key).catch(() => {});
      } else if (key.length === 1) {
        typeAt(key).catch(() => {});
      } else {
        pressAt(key).catch(() => {});
      }
    });

    const applyViewport = async (w, h) => {
      pageW = w;
      pageH = h;
      // Every tab is a page in the window context; a window resize must reach
      // all of them or a background tab would keep the old layout and return
      // a cropped/stretched frame when it is activated.
      await Promise.all(tabs.map(async (t) => {
        if (t.sess && typeof t.sess.setViewport === 'function') {
          try { await t.sess.setViewport(w, h); } catch (e) {}
        }
      }));
    };
    const onViewportResize = () => {
      if (!session) return;
      const w = Math.max(1, Math.floor(viewportEl.clientWidth));
      const h = Math.max(1, Math.floor(viewportEl.clientHeight));
      if (w < 2 || h < 2) return;
      if (pageW === w && pageH === h) return;
      applyViewport(w, h).then(async () => {
        const t = activeTab();
        if (!t || !t.sess) return;
        try {
          const st = await t.sess.state();
          if (st && st.url === current) {
            // Resizing is a viewport change, not a navigation: re-capture the
            // new viewport so the visible image matches the window instead of
            // being the old frame scaled up.
            if (st.screenshot) { currentShot = st.screenshot; if (imgEl) imgEl.src = st.screenshot; }
            t.lastTitle = st.title || t.lastTitle;
            updateStatus();
          }
        } catch (e) {}
      }).catch(() => {});
    };
    if (window.ResizeObserver) {
      resizeObserver = new ResizeObserver(onViewportResize);
      resizeObserver.observe(viewportEl);
    } else {
      window.addEventListener('resize', onViewportResize);
    }
    // ResizeObserver is not delivered in every embedded/background context.
    // A cheap 2 Hz poll guarantees the viewport and image stay in sync.
    resizeTimer = setInterval(() => {
      if (!session) return;
      const w = Math.max(1, Math.floor(viewportEl.clientWidth));
      const h = Math.max(1, Math.floor(viewportEl.clientHeight));
      if (w < 2 || h < 2) return;
      if (pageW === w && pageH === h) return;
      onViewportResize();
    }, 500);

    body.querySelectorAll('[data-go-url]').forEach((b) => {
      b.addEventListener('click', () => go(b.dataset.goUrl, true));
    });

    // Open a real local page by default when possible; fall back to example.com
    // when the OS is not being served over HTTP (file://, exotic origins).
    const DEFAULT_URL = location.protocol.startsWith('http')
      ? new URL('testpage.html', location.href).href
      : 'https://example.com/';
    // Start at the restored page (or the saved default) when reopening.
    const hasRestoredHistory = Array.isArray(opts.history) && opts.history.length > 0;
    if (hasRestoredHistory) {
      history = opts.history.filter((u) => typeof u === 'string' && /^https?:/i.test(u)).slice(-200);
      hindex = Number.isFinite(opts.historyIndex)
        ? Math.max(0, Math.min(history.length - 1, opts.historyIndex))
        : history.length - 1;
      if (history.length && initial && initial !== history[hindex]) {
        // The workspace URL is authoritative; drop any forward entries past it.
        history = history.slice(0, hindex + 1);
        history.push(initial);
        hindex = history.length - 1;
      }
      if (Array.isArray(opts.historyScrolls)) {
        scrolls = opts.historyScrolls
          .filter((s) => s && Number.isFinite(s.x) && Number.isFinite(s.y))
          .map((s) => ({ x: s.x, y: s.y }))
          .slice(0, history.length);
        while (scrolls.length < history.length) scrolls.push({ x: 0, y: 0 });
      } else {
        scrolls = history.map(() => ({ x: 0, y: 0 }));
      }
      if (opts.scroll && hindex >= 0 && hindex < scrolls.length) {
        scrolls[hindex] = { x: opts.scroll.x, y: opts.scroll.y };
      }
    } else {
      loadHistory();
      scrolls = history.map(() => ({ x: 0, y: 0 }));
    }
    alignScrolls();
    // Each Browser window owns its history stack.  The window element's
    // stable id (or a generated key) namespaces it so a new window cannot
    // inherit another window's back/forward stack.
    if (!historyKey) {
      const stable = winEl && (winEl.dataset.qmsHistoryKey || winEl.dataset.win);
      historyKey = stable ? String(stable) : 'bw-' + Math.random().toString(36).slice(2, 10);
      if (winEl) winEl.dataset.qmsHistoryKey = historyKey;
    }
    if (!history.length && initial) {
      // No restored stack but a starting URL was supplied (deep link/load).
      history = [initial];
      hindex = 0;
      scrolls = [{ x: 0, y: 0 }];
    }
    // Debug/control hook used by the OS console and by automated checks. The
    // active tab's Playwright page is exposed so callers can verify real media
    // playback (video elements, readyState, currentTime) instead of guessing
    // from the screenshot.
    const activeSession = () => {
      const t = tabs.find((x) => x.id === activeTabId);
      return (t && t.sess) || null;
    };
    const videoInfo = (v) => ({
      src: v.currentSrc || v.src || '',
      paused: v.paused,
      readyState: v.readyState,
      networkState: v.networkState,
      duration: Number.isFinite(v.duration) ? v.duration : null,
      currentTime: v.currentTime,
      videoWidth: v.videoWidth,
      videoHeight: v.videoHeight,
      muted: v.muted,
      autoplay: v.autoplay,
    });
    const mediaInfo = (el) => ({
      tag: el && el.tagName ? el.tagName.toLowerCase() : '',
      src: el.currentSrc || el.src || '',
      paused: !!el.paused,
      readyState: el.readyState,
      networkState: el.networkState,
      duration: Number.isFinite(el.duration) ? el.duration : null,
      currentTime: el.currentTime,
      muted: !!el.muted,
      volume: el.volume,
      autoplay: !!el.autoplay,
    });
    const collectMedia = async (page) => {
      const items = [];
      try {
        for (const f of await page.frames()) {
          for (const sel of ['video', 'audio']) {
            let n = 0;
            try { n = await f.locator(sel).count().catch(() => 0); } catch (e) { n = 0; }
            for (let i = 0; i < n; i++) {
              try {
                const st = await f.locator(sel).nth(i).evaluate(mediaInfo).catch(() => null);
                if (st) items.push({frame: f.url(), selector: sel, ...st, audible: !st.muted && st.volume > 0 && !st.paused});
              } catch (e) {}
            }
          }
        }
      } catch (e) {}
      return items;
    };
    const frameVideo = async (frame) => {
      try {
        const n = await frame.locator('video').count();
        if (!n) return null;
        return await frame.locator('video').first().evaluate(videoInfo);
      } catch (e) {
        return {error: String((e && e.message) || e)};
      }
    };
    const inspectPage = async () => {
      const s = activeSession();
      if (!s) return {err: 'no active tab session'};
      const page = s.page;
      const top = await page.evaluate(() => {
        const vid = (v) => ({
          src: v.currentSrc || v.src || '',
          paused: v.paused,
          readyState: v.readyState,
          networkState: v.networkState,
          duration: Number.isFinite(v.duration) ? v.duration : null,
          currentTime: v.currentTime,
          videoWidth: v.videoWidth,
          videoHeight: v.videoHeight,
          muted: v.muted,
          autoplay: v.autoplay,
        });
        return {
          url: location.href,
          title: document.title,
          readyState: document.readyState,
          videos: Array.from(document.querySelectorAll('video')).map(vid),
        };
      }).catch((e) => ({error: String((e && e.message) || e)}));
      let frames = [];
      try {
        frames = await Promise.all((await page.frames()).map(async (f) => {
          const v = await frameVideo(f);
          return v ? {url: f.url(), video: v} : null;
        }));
      } catch (e) {}
      return {top, frames: frames.filter(Boolean)};
    };
    window.__qmsBrowser = {
      get session() { return activeSession(); },
      get url() { return current; },
      get activeTabId() { return activeTabId; },
      get tabs() {
        return tabs.map((t) => ({
          id: t.id,
          lastUrl: t.lastUrl,
          hasSession: !!t.sess,
          pageUrl: t.sess ? (() => { try { return t.sess.page.url(); } catch (e) { return 'err'; } })() : null,
        }));
      },
      inspect: inspectPage,
      openYouTube: (url) => playYouTubeInApp(url),
      playAudio: (url) => playAudioInApp(url),
      async goto(url) { return go(url, true); },
      async shot() {
        const s = activeSession();
        return s ? s.screenshot() : null;
      },
      async capture() {
        const s = activeSession();
        if (!s) return {err: 'no active tab session'};
        const data = await s.screenshot();
        const img = document.createElement('img');
        img.id = 'engine-shot';
        img.src = data;
        img.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;object-fit:contain;background:#000;z-index:2147483647';
        document.body.textContent = '';
        document.body.appendChild(img);
        return {ok: true, bytes: data.length};
      },
      async setViewport(w, h) {
        const s = activeSession();
        if (!s) return {err: 'no active tab session'};
        await s.setViewport(Math.max(1, Math.floor(w)), Math.max(1, Math.floor(h)));
        return {w: Math.floor(w), h: Math.floor(h)};
      },
      audio() {
        const s = activeSession();
        if (!s) return Promise.resolve({err: 'no active tab session'});
        return collectMedia(s.page).then((frames) => ({frames, audible: frames.some((m) => m.audible)}));
      },
      async play(options = {}) {
        const s = activeSession();
        if (!s) return {err: 'no active tab session'};
        const page = s.page;
        const opts = options || {};
        const muted = !!opts.muted;
        const volume = Math.min(1, Math.max(0, Number.isFinite(+opts.volume) ? +opts.volume : 1));
        const played = [];
        try {
          for (const f of await page.frames()) {
            for (const sel of ['video', 'audio']) {
              const n = await f.locator(sel).count().catch(() => 0);
              if (!n) continue;
              try {
                const res = await f.locator(sel).first().evaluate((el) => {
                  try { el.muted = muted; el.volume = volume; } catch (e) {}
                  return el.play().then(() => 'playing', (e) => 'rejected: ' + ((e && e.message) || e));
                });
                played.push({url: f.url(), selector: sel, result: res, muted, volume});
              } catch (e) {
                played.push({url: f.url(), selector: sel, error: String((e && e.message) || e)});
              }
            }
          }
        } catch (e) {
          return {err: String((e && e.message) || e), played};
        }
        await new Promise((r) => setTimeout(r, 2500));
        const frames = await collectMedia(page);
        return {played, frames, audible: frames.some((m) => m.audible), page: await inspectPage()};
      },
    };
    initTabs();
  }

  return {
    label: 'Browser',
    icon: '◧',
    defaultWidth: 1200,
    defaultHeight: 900,
    baseMem: 4096,
    mount,
    load(url) { if (urlEl) go(url, true); },
    getCurrent() {
      return {
        url: current,
        title: lastTitle || '',
        scrollX,
        scrollY,
        history: history.slice(),
        index: hindex,
        historyScrolls: scrolls.map((s) => ({ x: Math.round(s.x), y: Math.round(s.y) })),
        historyKey,
        tabs: tabs.length,
        activeTabId,
      };
    },
    debug() {
      const w = viewportEl && viewportEl.closest('.window');
      return {
        pageW, pageH, current,
        viewport: viewportEl ? [viewportEl.clientWidth, viewportEl.clientHeight] : null,
        maximized: w ? w.classList.contains('maximized') : null,
        log: debugLog.slice(-30),
      };
    },
    destroy() {
      token += 1;
      urlEl = null; statusEl = null; viewportEl = null; imgEl = null; loadingEl = null;
      svlPanelEl = null; svlBtn = null; backEl = null; forwardEl = null; reloadEl = null; goEl = null; startEl = null;
      if (resizeObserver) { resizeObserver.disconnect(); resizeObserver = null; }
      if (resizeTimer) { clearInterval(resizeTimer); resizeTimer = null; }
      if (scrollTimer) { clearInterval(scrollTimer); scrollTimer = null; }
      tabGen += 1;
      for (const t of tabs) {
        if (t.sess && t.sess.destroy) { try { t.sess.destroy(); } catch (e) {} }
      }
      tabs = [];
      activeTabId = null;
      const s = session;
      session = null;
      if (s && s.destroy) s.destroy();
    },
  };
}

function makeSSHApp(opts = {}) {
  let target = opts.target || '';
  let key = opts.key || '';
  let ws = null;
  let connected = false;
  let exitTimer = null;
  let outEl = null, inputEl = null, statusEl = null;

  const stripAnsi = (s) => {
    let t = String(s);
    t = t.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
    t = t.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
    t = t.replace(/\x1b[@-Z\\-_]/g, '');
    return t.replace(/\r\n/g, '\n').replace(/\r/g, '');
  };

  const append = (text) => {
    if (!outEl) return;
    outEl.textContent += stripAnsi(text);
    outEl.scrollTop = outEl.scrollHeight;
  };
  const setStatus = (s) => { if (statusEl) statusEl.textContent = s; };

  const disconnect = (message) => {
    if (exitTimer) { clearTimeout(exitTimer); exitTimer = null; }
    if (ws) {
      try { ws.send(JSON.stringify({ t: 'close' })); } catch (e) {}
      try { ws.close(); } catch (e) {}
      ws = null;
    }
    connected = false;
    if (inputEl) inputEl.disabled = true;
    setStatus(message || 'disconnected');
  };

  const connect = () => {
    if (!target) { setStatus('enter a target like user@host:port'); return; }
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const url = `${proto}://${location.hostname}:8001/ssh?target=${encodeURIComponent(target)}&key=${encodeURIComponent(key)}`;
    setStatus('connecting…');
    if (inputEl) inputEl.disabled = true;
    ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      connected = true;
      if (inputEl) { inputEl.disabled = false; inputEl.focus(); }
      setStatus(`connected: ${target} — type a command`);
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        let obj = null;
        try { obj = JSON.parse(ev.data); } catch (e) { append(ev.data + '\n'); return; }
        if (obj && obj.t === 'error') {
          disconnect(`error: ${obj.msg}`);
        } else if (obj && obj.t === 'exit') {
          if (exitTimer) { clearTimeout(exitTimer); exitTimer = null; }
          connected = false;
          ws = null;
          if (inputEl) inputEl.disabled = true;
          setStatus(`session closed (exit ${obj.code})`);
        }
      } else {
        append(new TextDecoder().decode(ev.data));
      }
    };
    ws.onclose = () => {
      if (exitTimer) { clearTimeout(exitTimer); exitTimer = null; }
      if (connected) { connected = false; if (inputEl) inputEl.disabled = true; setStatus('connection closed'); }
      ws = null;
    };
    ws.onerror = () => disconnect('connection error');
  };

  const submit = (line) => {
    if (!connected || !ws || ws.readyState !== 1) return;
    ws.send(new TextEncoder().encode(line + '\n'));
    inputEl.value = '';
    if (line.trim().toLowerCase() === 'exit') {
      setStatus('exiting…');
      exitTimer = setTimeout(() => {
        exitTimer = null;
        if (ws && ws.readyState === 1) {
          try { ws.send(JSON.stringify({ t: 'close' })); } catch (e) {}
        }
      }, 1200);
    }
  };

  const app = {
    label: 'SSH', icon: '⏣', defaultWidth: 880, defaultHeight: 560, baseMem: 1024,
    mount(body, win) {
      body.innerHTML = `<div style="height:100%;display:flex;flex-direction:column;min-height:0;background:var(--bg-2)">
        <div style="display:flex;gap:6px;align-items:center;padding:8px;border-bottom:1px solid var(--line);flex:0 0 auto;flex-wrap:wrap">
          <span style="font-weight:600">⏣ SSH</span>
          <input class="input" data-target value="${esc(target)}" placeholder="user@host:port" aria-label="SSH target" style="flex:1 1 220px" />
          <input class="input" data-key value="${esc(key)}" placeholder="key file (optional)" aria-label="SSH key" style="flex:0 1 220px" />
          <button class="btn primary" data-connect>Connect</button>
        </div>
        <div class="dim" data-status style="padding:6px 10px;border-bottom:1px solid var(--line);font-size:12px;flex:0 0 auto">not connected</div>
        <pre data-out style="flex:1;min-height:0;overflow:auto;margin:0;padding:10px 12px;font-size:12.5px;line-height:1.45;white-space:pre-wrap;word-break:break-word"></pre>
        <div style="display:flex;gap:6px;padding:8px;border-top:1px solid var(--line);flex:0 0 auto">
          <input class="input grow" data-in placeholder="command or input" disabled aria-label="SSH input" />
          <button class="btn ghost" data-close>Disconnect</button>
        </div>
      </div>`;
      outEl = body.querySelector('[data-out]');
      statusEl = body.querySelector('[data-status]');
      inputEl = body.querySelector('[data-in]');
      const targetEl = body.querySelector('[data-target]');
      const keyEl = body.querySelector('[data-key]');
      const connectEl = body.querySelector('[data-connect]');
      const closeEl = body.querySelector('[data-close]');
      const doConnect = () => {
        target = targetEl.value.trim();
        key = keyEl.value.trim();
        connect();
      };
      connectEl.addEventListener('click', doConnect);
      targetEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') doConnect(); });
      keyEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') doConnect(); });
      inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(inputEl.value); });
      closeEl.addEventListener('click', () => disconnect('disconnected'));
      if (opts.autostart && target) connect();
    },
    destroy() {
      if (exitTimer) { clearTimeout(exitTimer); exitTimer = null; }
      if (ws) { try { ws.close(); } catch (e) {} ws = null; }
      outEl = inputEl = statusEl = null;
    },
  };
  return app;
}

function makeNmapApp(opts = {}) {
  let targets = opts.targets || '';
  let ports = opts.ports || '22,80,443';
  let advFlags = opts.flags || '';
  let targetsEl = null, portsEl = null, pasteEl = null, advFlagsEl = null;
  let modeEl = null, timingEl = null, portsPresetEl = null;
  let flagEls = {};
  let statusEl = null, resultsEl = null;
  let abort = null;

  // category -> [icon, label]; mirrors the SVL core's 25 categories (0-24)
  const CAT = {
    0: ['📡', 'Router / AP'], 1: ['🖨️', 'Printer'], 2: ['📷', 'Camera'], 3: ['🎮', 'Game Console'],
    4: ['📺', 'Media Device'], 5: ['📱', 'Phone'], 6: ['🗄️', 'NAS / Storage'], 7: ['🔀', 'Switch'],
    8: ['🍇', 'Raspberry Pi'], 9: ['🔌', 'IoT Device'], 10: ['🍇', 'Raspberry Pi'], 11: ['🍎', 'Apple Device'],
    12: ['🔌', 'IoT Device'], 13: ['🔊', 'Speaker'], 14: ['🔊', 'Smart Speaker'], 15: ['🏠', 'Google / Nest'],
    16: ['📡', 'Router / AP'], 17: ['📺', 'Media Device'], 18: ['📱', 'Samsung Device'], 19: ['📱', 'Xiaomi Device'],
    20: ['💻', 'Computer'], 21: ['🖥️', 'Server / Host'], 22: ['💻', 'Device'], 23: ['📶', 'Host (ping only)'],
    24: ['❓', 'Unknown'],
  };
  const catInfo = (c) => CAT[c] || CAT[24];
  const setStatus = (s) => { if (statusEl) statusEl.textContent = s; };

  const portRows = (ports) => (ports || []).map((p) =>
    `<tr><td>${esc(p.num)}</td><td>${esc(p.proto)}</td><td>${esc(p.service)}</td><td>${esc(p.version)}</td></tr>`).join('');

  // Renders device cards. Every dynamic field (ip/host/mac/vendor/type/os and each
  // port's num/proto/service/version) is passed through esc() below, so this
  // innerHTML carries only fixed markup plus escaped values — safe from injection.
  const render = (devices) => {
    if (!resultsEl) return;
    if (!devices || !devices.length) { resultsEl.innerHTML = `<div class="app-hint" style="padding:14px">No devices found.</div>`; return; }
    resultsEl.innerHTML = devices.map((d) => {
      const [ico, label] = catInfo(d.category);
      const statusCls = d.status === 'up' ? 'ok' : 'err';
      const ports = d.portlist || [];
      return `<div class="nmap-dev">
        <div class="nmap-dev-head">
          <span class="nmap-ico">${ico}</span>
          <span class="nmap-ip">${esc(d.ip)}</span>
          ${d.host ? `<span class="nmap-host">${esc(d.host)}</span>` : ''}
          <span class="nmap-badge ${statusCls}">${esc(d.status)}</span>
          <span class="nmap-cat">${esc(label)}</span>
        </div>
        <div class="nmap-meta">
          ${d.mac ? `<span>MAC ${esc(d.mac)}</span>` : ''}
          ${d.vendor ? `<span>${esc(d.vendor)}</span>` : ''}
          ${d.type ? `<span>type ${esc(d.type)}</span>` : ''}
          ${d.os ? `<span>OS ${esc(d.os)}</span>` : ''}
          <span>${d.ports || ports.length} port(s)</span>
        </div>
        ${ports.length
          ? `<table class="nmap-ports"><thead><tr><th>Port</th><th>Proto</th><th>Service</th><th>Version</th></tr></thead><tbody>${portRows(ports)}</tbody></table>`
          : `<div class="app-hint" style="padding:8px 12px">no open ports reported</div>`}
      </div>`;
    }).join('');
  };

  const collectFlags = () => {
    const mode = (modeEl && modeEl.value) || '-sT';
    const timing = (timingEl && timingEl.value) || '-T4';
    const parts = [mode, timing];
    if (flagEls.Pn && flagEls.Pn.checked) parts.push('-Pn');
    if (flagEls.sV && flagEls.sV.checked) parts.push('-sV');
    if (flagEls.O && flagEls.O.checked) parts.push('-O');
    if (flagEls.A && flagEls.A.checked) parts.push('-A');
    if (flagEls.F && flagEls.F.checked) parts.push('-F');
    else if (mode !== '-sn' && ports) parts.push('-p', ports);
    if (flagEls.open && flagEls.open.checked) parts.push('--open');
    const adv = ((advFlagsEl && advFlagsEl.value) || advFlags || '').trim();
    if (adv) parts.push(...adv.split(/\s+/));
    return parts.join(' ');
  };

  const scan = async () => {
    targets = ((targetsEl && targetsEl.value) || targets).trim();
    ports = ((portsEl && portsEl.value) || ports).trim();
    if (!targets) { setStatus('enter at least one target (IP or host)'); return; }
    const flags = collectFlags();
    if (abort) abort.abort();
    abort = new AbortController();
    setStatus('scanning…');
    try {
      const url = '/scan?targets=' + encodeURIComponent(targets) + '&ports=' + encodeURIComponent(ports) + '&flags=' + encodeURIComponent(flags);
      const doFetch = (window.QMSAUTH && window.QMSAUTH.fetch) ? window.QMSAUTH.fetch : fetch;
      const r = await doFetch(url, { signal: abort.signal });
      if (!r.ok) {
        const why = (window.QMSAUTH && window.QMSAUTH.describe)
          ? window.QMSAUTH.describe(r, await r.text().catch(() => ''))
          : 'HTTP ' + r.status;
        throw new Error(why);
      }
      const devices = await r.json();
      render(devices);
      const nports = devices.reduce((n, d) => n + ((d.portlist || []).length), 0);
      setStatus(`${devices.length} device(s) · ${nports} open port(s) · ${flags}`);
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      setStatus('scan failed: ' + (e && e.message ? e.message : e));
    }
  };

  const parsePasted = async () => {
    const text = ((pasteEl && pasteEl.value) || '').trim();
    if (!text) { setStatus('paste nmap output first'); return; }
    if (abort) abort.abort();
    abort = new AbortController();
    setStatus('parsing…');
    try {
      const doFetch = (window.QMSAUTH && window.QMSAUTH.fetch) ? window.QMSAUTH.fetch : fetch;
      const r = await doFetch('/scan', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: text, signal: abort.signal });
      if (!r.ok) {
        const why = (window.QMSAUTH && window.QMSAUTH.describe)
          ? window.QMSAUTH.describe(r, await r.text().catch(() => ''))
          : 'HTTP ' + r.status;
        throw new Error(why);
      }
      const devices = await r.json();
      render(devices);
      setStatus(`${devices.length} device(s) parsed from pasted output`);
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      setStatus('parse failed: ' + (e && e.message ? e.message : e));
    }
  };

  const app = {
    label: 'Nmap', icon: '📡', defaultWidth: 1000, defaultHeight: 660, baseMem: 2048,
    mount(body, win) {
      // Dynamic values interpolated below (targets/ports/advFlags) are esc()-escaped;
      // the rest of this markup is static. Safe to use innerHTML here.
      body.innerHTML = `<div style="height:100%;display:flex;flex-direction:column;min-height:0;background:var(--bg-2)">
        <div style="display:flex;gap:6px;align-items:center;padding:8px;border-bottom:1px solid var(--line);flex:0 0 auto;flex-wrap:wrap">
          <span style="font-weight:600">📡 Nmap</span>
          <input class="input" data-targets value="${esc(targets)}" placeholder="targets (e.g. 192.168.1.1,192.168.1.50)" aria-label="Targets" style="flex:1 1 320px" />
          <input class="input" data-ports value="${esc(ports)}" placeholder="ports (22,80,443)" aria-label="Ports" style="flex:0 1 200px" />
          <button class="btn primary" data-scan>Scan</button>
        </div>
        <div style="display:flex;gap:10px;align-items:center;padding:6px 10px;border-bottom:1px solid var(--line);flex:0 0 auto;flex-wrap:wrap;font-size:12px">
          <label class="app-hint" style="margin:0">Scan
            <select class="input" data-mode style="width:auto">
              <option value="-sT" selected>TCP connect (-sT)</option>
              <option value="-sS">SYN scan (-sS)</option>
              <option value="-sU">UDP scan (-sU)</option>
              <option value="-sn">Ping sweep (-sn)</option>
              <option value="-O">OS detection (-O)</option>
              <option value="-sV">Version detect (-sV)</option>
              <option value="-A">Aggressive (-A)</option>
            </select>
          </label>
          <label class="app-hint" style="margin:0">Timing
            <select class="input" data-timing style="width:auto">
              <option value="-T0">-T0 paranoid</option>
              <option value="-T1">-T1 sneaky</option>
              <option value="-T2">-T2 polite</option>
              <option value="-T3">-T3 normal</option>
              <option value="-T4" selected>-T4 aggressive</option>
              <option value="-T5">-T5 insane</option>
            </select>
          </label>
          <label class="app-hint" style="margin:0">Ports preset
            <select class="input" data-portspreset style="width:auto">
              <option value="">Custom (use field)</option>
              <option value="22,80,443">Common 22,80,443</option>
              <option value="1-1024">1-1024</option>
              <option value="1-65535">All 1-65535</option>
            </select>
          </label>
          <label style="display:inline-flex;gap:4px;align-items:center"><input type="checkbox" data-flag="Pn" /> -Pn</label>
          <label style="display:inline-flex;gap:4px;align-items:center"><input type="checkbox" data-flag="sV" /> -sV</label>
          <label style="display:inline-flex;gap:4px;align-items:center"><input type="checkbox" data-flag="O" /> -O</label>
          <label style="display:inline-flex;gap:4px;align-items:center"><input type="checkbox" data-flag="F" /> -F</label>
          <label style="display:inline-flex;gap:4px;align-items:center"><input type="checkbox" data-flag="open" /> --open</label>
          <label style="display:inline-flex;gap:4px;align-items:center"><input type="checkbox" data-flag="A" /> -A</label>
          <input class="input" data-advflags value="${esc(advFlags)}" placeholder="extra flags (e.g. --script http-title)" aria-label="Extra flags" style="flex:1 1 240px" />
        </div>
        <div class="dim" data-status style="padding:6px 10px;border-bottom:1px solid var(--line);font-size:12px;flex:0 0 auto">idle</div>
        <div style="display:flex;gap:6px;padding:6px 10px;border-bottom:1px solid var(--line);flex:0 0 auto;align-items:center">
          <span class="app-hint" style="margin:0">or paste nmap output:</span>
          <textarea class="input textarea" data-paste rows="4" placeholder="paste nmap text here" aria-label="Pasted nmap output" style="flex:1 1 320px"></textarea>
          <button class="btn ghost" data-parse>Parse</button>
        </div>
        <div data-results class="nmap-results"></div>
      </div>`;
      targetsEl = body.querySelector('[data-targets]');
      portsEl = body.querySelector('[data-ports]');
      pasteEl = body.querySelector('[data-paste]');
      advFlagsEl = body.querySelector('[data-advflags]');
      modeEl = body.querySelector('[data-mode]');
      timingEl = body.querySelector('[data-timing]');
      portsPresetEl = body.querySelector('[data-portspreset]');
      flagEls.Pn = body.querySelector('[data-flag="Pn"]');
      flagEls.sV = body.querySelector('[data-flag="sV"]');
      flagEls.O = body.querySelector('[data-flag="O"]');
      flagEls.F = body.querySelector('[data-flag="F"]');
      flagEls.open = body.querySelector('[data-flag="open"]');
      flagEls.A = body.querySelector('[data-flag="A"]');
      statusEl = body.querySelector('[data-status]');
      resultsEl = body.querySelector('[data-results]');
      body.querySelector('[data-scan]').addEventListener('click', scan);
      body.querySelector('[data-parse]').addEventListener('click', parsePasted);
      if (portsPresetEl) portsPresetEl.addEventListener('change', () => {
        const v = portsPresetEl.value;
        if (v && portsEl) portsEl.value = v;
      });
      targetsEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') scan(); });
      portsEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') scan(); });
      if (targets && targets.trim()) scan();
    },
    destroy() {
      if (abort) { try { abort.abort(); } catch (e) {} abort = null; }
      targetsEl = portsEl = pasteEl = advFlagsEl = modeEl = timingEl = portsPresetEl = null;
      flagEls = {};
      statusEl = resultsEl = null;
    },
  };
  return app;
}

function makeVncApp(opts = {}) {
  let host = opts.host || '127.0.0.1';
  let port = opts.port || '5900';
  let ws = null;
  let ex = null;
  let connected = false;
  let out = 0;
  let inb = 0;
  let canvas = null;
  let ctx = null;
  let img = null;
  let img32 = null;
  let fbW = 0;
  let fbH = 0;
  let fbW0 = 0;
  let fbH0 = 0;
  let statusEl = null;
  let bodyHostEl = null;
  let bodyPortEl = null;
  let bodyPassEl = null;
  let password = '';
  let awaitBridgeReady = false;
  let versionBytes = null;
  let wasmLoading = null;
  let mouseDown = 0;
  let serverBuf = new Uint8Array(0);
  let hsInit = false;

  const ensureWasm = () => {
    if (wasmLoading) return wasmLoading;
    wasmLoading = (async () => {
      const bytes = await (await fetch('vnc2.wasm', { cache: 'no-store' })).arrayBuffer();
      const res = await WebAssembly.instantiate(bytes, {});
      ex = res.instance.exports;
      out = ex.vnc_alloc(8192);
      inb = ex.vnc_alloc(1 << 20);
      const v = ex.vnc_vnc_start(out);
      const u32 = new Uint32Array(ex.memory.buffer);
      versionBytes = new Uint8Array(v);
      for (let i = 0; i < v; i++) versionBytes[i] = u32[(out >>> 2) + 1 + i] & 0xff;
      return ex;
    })();
    return wasmLoading;
  };

  const send = (bytes) => { if (ws && ws.readyState === 1) ws.send(bytes); };

  const feedServer = (data) => {
    if (!ex) return new Uint8Array(0);
    const u32 = new Uint32Array(ex.memory.buffer);
    const inBase = inb >>> 2;
    u32[inBase] = data.length;
    for (let i = 0; i < data.length; i++) u32[inBase + 1 + i] = data[i];
    const n = ex.vnc_vnc_feed(inb, data.length);
    const outBase = out >>> 2;
    const reply = new Uint8Array(n);
    for (let i = 0; i < n; i++) reply[i] = u32[outBase + 1 + i] & 0xff;
    return reply;
  };

  const readOut = (n) => {
    const u32 = new Uint32Array(ex.memory.buffer);
    const outBase = out >>> 2;
    const bytes = new Uint8Array(n);
    for (let i = 0; i < n; i++) bytes[i] = u32[outBase + 1 + i] & 0xff;
    return bytes;
  };

  let furSent = false;
  const render = () => {
    if (!ex || !canvas) return;
    const w = ex.vnc_vnc_fb_w();
    const h = ex.vnc_vnc_fb_h();
    if (!w || !h) {
      // The wasm may not publish the ServerInit dimensions until the first
      // framebuffer update; request one using the dimensions from the
      // synthetic handshake so the server sends pixels.
      if (fbW0 && fbH0 && !furSent) {
        furSent = true;
        send(new Uint8Array([3, 0, 0, 0, 0, 0, 0, (fbW0 >> 8) & 255, fbW0 & 255, (fbH0 >> 8) & 255, fbH0 & 255]));
      }
      return;
    }
    if (fbW !== w || fbH !== h) {
      fbW = w;
      fbH = h;
      canvas.width = w;
      canvas.height = h;
      ctx = canvas.getContext('2d');
      img = ctx.createImageData(w, h);
      img32 = new Uint32Array(img.data.buffer);
      if (!furSent) {
        furSent = true;
        // FramebufferUpdateRequest (full frame) so the server sends pixels.
        send(new Uint8Array([3, 0, 0, 0, 0, 0, 0, (w >> 8) & 255, w & 255, (h >> 8) & 255, h & 255]));
      }
    }
    const fb = ex.vnc_vnc_fb_ptr() >>> 2;
    const u32 = new Uint32Array(ex.memory.buffer);
    const base = fb + 1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = u32[base + y * w + x];
        img32[y * w + x] = 0xff000000 | (((p >> 16) & 0xff) << 16) | (((p >> 8) & 0xff) << 8) | (p & 0xff);
      }
    }
    ctx.putImageData(img, 0, 0);
  };

  const sendPointer = (x, y, buttons) => {
    if (!ex) return;
    const n = ex.vnc_vnc_pointer(out, x | 0, y | 0, buttons | 0);
    send(readOut(n));
  };

  const sendKey = (down, keysym) => {
    if (!ex) return;
    const n = ex.vnc_vnc_key(out, down | 0, keysym | 0);
    send(readOut(n));
  };

  const disconnect = (message) => {
    if (ws) {
      try { ws.close(); } catch (e) {}
      ws = null;
    }
    connected = false;
    if (statusEl) statusEl.textContent = message || 'disconnected';
  };

  const connect = async () => {
    host = (bodyHostEl && bodyHostEl.value) || '127.0.0.1';
    port = (bodyPortEl && bodyPortEl.value) || '5900';
    password = (bodyPassEl && bodyPassEl.value) || '';
    hsInit = false;
    serverBuf = new Uint8Array(0);
    awaitBridgeReady = false;
    furSent = false;
    fbW = 0;
    fbH = 0;
    connected = false;
    statusEl.textContent = 'loading client…';
    try {
      await ensureWasm();
    } catch (e) {
      statusEl.textContent = 'wasm load failed: ' + e.message;
      return;
    }
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const url = `${proto}://${location.hostname}:8001/vnc?host=${encodeURIComponent(host)}&port=${encodeURIComponent(port)}`;
    statusEl.textContent = `connecting to ${host}:${port}…`;
    ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      statusEl.textContent = `connecting to ${host}:${port}…`;
      // The bridge accepts an optional JSON auth frame before the RFB
      // version; it uses the VNC type-2 password and presents a no-auth
      // type-1 handshake to this wasm client.
      if (password) send(JSON.stringify({t: 'auth', password}));
      send(versionBytes);
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        let obj = null;
        try { obj = JSON.parse(ev.data); } catch (e) { return; }
        if (obj && obj.t === 'ready') {
          awaitBridgeReady = false;
          connected = true;
          statusEl.textContent = `connected: ${host}:${port}`;
          if (fbW0 && fbH0 && !furSent) {
            furSent = true;
            send(new Uint8Array([3, 0, 0, 0, 0, 0, 0, (fbW0 >> 8) & 255, fbW0 & 255, (fbH0 >> 8) & 255, fbH0 & 255]));
          }
          render();
          return;
        }
        if (obj && obj.t === 'error') disconnect('error: ' + obj.msg);
        else if (obj && obj.t === 'exit') disconnect(`session closed (exit ${obj.code})`);
        return;
      }
      const data = new Uint8Array(ev.data);
      // The wasm consumes a cumulative stream from its own read offset (the
      // conformance harness model).  Its stream is the banner, security
      // types, the client's chosen type, the client's ClientInit, the
      // ServerInit and updates -- the server's 4-byte SecurityResult is NOT
      // part of it (the harness omits it, and including it desyncs the parser).
      const commit = (bytes) => {
        const merged = new Uint8Array(serverBuf.length + bytes.length);
        merged.set(serverBuf, 0);
        merged.set(bytes, serverBuf.length);
        serverBuf = merged;
        return feedServer(serverBuf);
      };
      let reply = 0;
      if (!hsInit) {
        const merged = new Uint8Array(serverBuf.length + data.length);
        merged.set(serverBuf, 0);
        merged.set(data, serverBuf.length);
        serverBuf = merged;
        if (serverBuf.length >= 14) {
          const n = serverBuf[12];
          const siStart = 12 + 1 + n;
          if (serverBuf.length >= siStart + 28 && n === 1 && serverBuf[13] === 1) {
            // The bridge authenticates to the real server (type 2 when a
            // password was supplied) and presents this synthetic type-1
            // handshake.  Build the wasm's cumulative stream as banner/list
            // + ClientInit(0) + ServerInit(28): the harness stream omits
            // both the chosen type and the server's SecurityResult, and
            // including either desyncs the parser.  The bridge consumes the
            // client's chosen/ClientInit and sends "ready" before frames flow.
            const full = new Uint8Array(siStart + 29);
            full.set(serverBuf.slice(0, siStart), 0);   // banner + security list
            full[siStart] = 0;                         // ClientInit (shared desktop)
            full.set(serverBuf.slice(siStart, siStart + 28), siStart + 1);
            fbW0 = (full[siStart + 1] << 8) | full[siStart + 2];
            fbH0 = (full[siStart + 3] << 8) | full[siStart + 4];
            serverBuf = full;
            const reply = feedServer(full);
            send(new Uint8Array([1, 0]));              // chosen 1 + ClientInit 0
            // The wasm's reply to the synthetic stream is not a real client
            // frame; forwarding it would corrupt the RFB stream, so it is
            // dropped here.  The bridge consumes the chosen/ClientInit and
            // the real server sees only genuine framebuffer traffic.
            awaitBridgeReady = true;
            hsInit = true;
            return;
          }
          if (n !== 1 || serverBuf[13] !== 1) {
            disconnect('unsupported VNC security (host bridge expects type 1)');
            return;
          }
        }
        return;
      }
      const sendAll = (r) => {
        // The wasm output is client->server: send it, but do NOT feed it back
        // into the server stream (serverBuf holds server->client data only).
        if (r && r.length) send(r);
      };
      reply = commit(data);
      sendAll(reply);
      render();
    };
    ws.onclose = () => { if (connected) { connected = false; statusEl.textContent = 'connection closed'; } };
    ws.onerror = () => disconnect('connection error');
  };

  const app = {
    label: 'VNC', icon: '🖥', defaultWidth: 900, defaultHeight: 620, baseMem: 2048,
    mount(body, win) {
      body.innerHTML = `<div style="height:100%;display:flex;flex-direction:column;min-height:0;background:var(--bg-2)">
        <div style="display:flex;gap:6px;align-items:center;padding:8px;border-bottom:1px solid var(--line);flex:0 0 auto;flex-wrap:wrap">
          <span style="font-weight:600">🖥 Remote Desktop</span>
          <input class="input" data-host value="${esc(host)}" placeholder="host" aria-label="VNC host" style="flex:0 1 160px" />
          <input class="input" data-port value="${esc(port)}" placeholder="port" aria-label="VNC port" style="flex:0 1 90px" />
          <input class="input" data-password type="password" placeholder="password" aria-label="VNC password" style="flex:0 1 140px" />
          <button class="btn primary" data-connect>Connect</button>
          <span class="dim" data-status style="font-size:12px">loading…</span>
        </div>
        <div style="flex:1;min-height:0;display:flex;align-items:center;justify-content:center;background:#000;padding:8px;overflow:auto">
          <canvas data-canvas style="max-width:100%;max-height:100%"></canvas>
        </div>
        <div style="display:flex;gap:6px;padding:8px;border-top:1px solid var(--line);flex:0 0 auto">
          <button class="btn ghost" data-close>Disconnect</button>
          <span class="app-hint">SVL RFB client (vnc2.wasm) · VNC password auth via the host bridge</span>
        </div>
      </div>`;
      const bodyHost = body.querySelector('[data-host]');
      const bodyPort = body.querySelector('[data-port]');
      const bodyPass = body.querySelector('[data-password]');
      bodyHostEl = bodyHost;
      bodyPortEl = bodyPort;
      bodyPassEl = bodyPass;
      statusEl = body.querySelector('[data-status]');
      canvas = body.querySelector('[data-canvas]');
      ctx = canvas.getContext('2d');
      const connectEl = body.querySelector('[data-connect]');
      const closeEl = body.querySelector('[data-close]');
      const doConnect = () => { connect(); };
      connectEl.addEventListener('click', doConnect);
      bodyHost.addEventListener('keydown', (e) => { if (e.key === 'Enter') doConnect(); });
      bodyPort.addEventListener('keydown', (e) => { if (e.key === 'Enter') doConnect(); });
      closeEl.addEventListener('click', () => disconnect('disconnected'));
      const localPos = (e) => {
        const r = canvas.getBoundingClientRect();
        return [
          Math.round(((e.clientX - r.left) / r.width) * (fbW || 1)),
          Math.round(((e.clientY - r.top) / r.height) * (fbH || 1)),
        ];
      };
      canvas.addEventListener('pointerdown', (e) => {
        mouseDown = 1;
        canvas.setPointerCapture(e.pointerId);
        const [x, y] = localPos(e);
        sendPointer(x, y, 1);
      });
      canvas.addEventListener('pointermove', (e) => {
        if (!mouseDown) return;
        const [x, y] = localPos(e);
        sendPointer(x, y, 1);
      });
      canvas.addEventListener('pointerup', (e) => {
        mouseDown = 0;
        const [x, y] = localPos(e);
        sendPointer(x, y, 0);
      });
      canvas.addEventListener('pointercancel', () => { mouseDown = 0; });
      const keymap = {
        Enter: 0xff0d, Escape: 0xff1b, Backspace: 0xff08, Tab: 0xff09,
        ' ': 0x20, ArrowUp: 0xff52, ArrowDown: 0xff54, ArrowLeft: 0xff50, ArrowRight: 0xff53,
      };
      canvas.addEventListener('keydown', (e) => {
        const ks = keymap[e.key] || e.keyCode || 0;
        if (!ks) return;
        e.preventDefault();
        sendKey(1, ks);
      });
      canvas.addEventListener('keyup', (e) => {
        const ks = keymap[e.key] || e.keyCode || 0;
        if (!ks) return;
        e.preventDefault();
        sendKey(0, ks);
      });
      canvas.tabIndex = 0;
      if (opts.host && opts.port) connect();
    },
    destroy() {
      if (ws) { try { ws.close(); } catch (e) {} ws = null; }
      connected = false;
      canvas = null;
      ctx = null;
      img = null;
      img32 = null;
    },
  };
  return app;
}

function makeEditor(opts = {}) {
  let path = opts.path || '/untitled.txt';
  let dirty = false;
  const app = {
    label: 'Editor', icon: '▧', defaultWidth: 780, defaultHeight: 520, baseMem: 2048,
    setPath(p) {
      path = normalizePath(p, '/');
      if (this.ta) this.load(path);
    },
    mount(body, win) {
      body.innerHTML = `<div class="editor-app">
        <div class="editor-toolbar">
          <input class="input" data-path value="${esc(path)}" aria-label="File path" />
          <button class="btn primary" data-save>Save</button>
          <button class="btn ghost" data-new>New</button>
          <button class="btn ghost" data-open>Open</button>
          <span class="app-hint grow">Ctrl/Cmd+S saves · the file lives in the virtual filesystem</span>
        </div>
        <textarea class="editor-text" data-text spellcheck="false"></textarea>
        <div class="editor-status"><span data-status>…</span><span data-meta>…</span></div>
      </div>`;
      this.bodyEl = body;
      this.ta = body.querySelector('[data-text]');
      this.pathEl = body.querySelector('[data-path]');
      this.statusEl = body.querySelector('[data-status]');
      this.metaEl = body.querySelector('[data-meta]');
      const update = () => {
        this.statusEl.textContent = dirty ? 'modified — unsaved' : 'saved';
        this.metaEl.textContent = `${this.ta.value.split('\n').length} lines · ${new TextEncoder().encode(this.ta.value).length} bytes`;
        this.statusEl.classList.toggle('dirty', dirty);
      };
      const load = (p) => {
        const text = readFile(p);
        if (text === null) { this.statusEl.textContent = 'not found'; this.pathEl.value = p; return false; }
        path = normalizePath(p, '/');
        this.pathEl.value = path;
        this.ta.value = text;
        dirty = false;
        update();
        return true;
      };
      const save = () => {
        const p = normalizePath(this.pathEl.value || path, '/');
        try {
          writeFile(p, this.ta.value);
          path = p;
          this.pathEl.value = p;
          dirty = false;
          update();
          toast(`saved ${p}`, 'ok');
          return true;
        } catch (e) {
          const msg = String((e && e.message) || e);
          // The filesystem layer already says "filesystem save failed: ...";
          // don't stack a second prefix in the status line.
          this.statusEl.textContent = /save failed/i.test(msg) ? msg : `save failed: ${msg}`;
          return false;
        }
      };
      this.load = load;
      this.getState = () => ({ path: this.pathEl.value, text: this.ta.value });
      this.setState = (st) => {
        if (!st) return false;
        const p = normalizePath(st.path || path, '/');
        const text = typeof st.text === 'string' ? st.text : null;
        if (text === null) return this.load(p);
        path = p;
        this.pathEl.value = p;
        this.ta.value = text;
        // Restore unsaved buffers as dirty; restored disk-backed content as clean.
        dirty = readFile(p) !== text;
        update();
        return true;
      };
      this.ta.addEventListener('input', () => { dirty = true; update(); });
      this.pathEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') load(normalizePath(this.pathEl.value, '/')); });
      body.querySelector('[data-save]').addEventListener('click', save);
      body.querySelector('[data-new]').addEventListener('click', () => {
        path = '/untitled.txt';
        this.pathEl.value = path;
        this.ta.value = '';
        dirty = true;
        update();
      });
      body.querySelector('[data-open]').addEventListener('click', () => load(normalizePath(this.pathEl.value || path, '/')));
      this.ta.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
      });
      load(path);
    },
    destroy() { this.bodyEl = null; this.ta = null; },
  };
  return app;
}

function makeFileManager(opts = {}) {
  let path = opts.path || '/';
  const app = {
    label: 'Files', icon: '▤', defaultWidth: 880, defaultHeight: 560, baseMem: 1536,
    mount(body, win) {
      body.innerHTML = `<div class="filemanager" style="height:100%;display:flex;flex-direction:column;min-height:0">
        <div class="row app-pad" style="padding:8px 10px;border-bottom:1px solid var(--line);flex:0 0 auto">
          <button class="btn ghost" data-up>↑ Up</button>
          <input class="input grow" data-path value="${esc(path)}" aria-label="Directory path" />
          <button class="btn ghost" data-mkdir>New folder</button>
          <button class="btn ghost" data-refresh>Refresh</button>
        </div>
        <div class="fm-body" style="flex:1;min-height:0;height:auto">
          <div class="fm-left"><div class="fm-list" data-list></div></div>
          <div class="fm-right"><div class="fm-preview" data-preview></div></div>
        </div>
      </div>`;
      this.bodyEl = body;
      this.pathEl = body.querySelector('[data-path]');
      this.listEl = body.querySelector('[data-list]');
      this.previewEl = body.querySelector('[data-preview]');
      const render = () => {
        this.pathEl.value = path;
        const entries = listDir(path);
        this.listEl.innerHTML = entries.length
          ? entries.map((e) => `<button class="fm-item ${e.type === 'dir' ? 'di-dir' : 'di'}" data-path="${esc(e.path)}">
              <span class="fi-ico">${e.type === 'dir' ? '▸' : (e.path.indexOf('/vault') === 0 ? '🔒' : '·')}</span>
              <span class="grow">${esc(e.name)}</span>
              <span class="fi-size">${e.type === 'dir' ? 'dir' : fmtBytes(e.size)}</span>
            </button>`).join('')
          : '<div class="app-hint" style="padding:14px">empty directory</div>';
        this.renderPreview(entries.find((e) => e.path === this.previewPath) || null);
      };
      this.renderPreview = (entry) => {
        if (!entry) {
          this.previewEl.innerHTML = '<div class="app-hint" style="padding:14px">Select a file to preview it, or a folder to inspect it.</div>';
          return;
        }
        if (entry.path.indexOf('/vault') === 0) {
          if (entry.type === 'dir') {
            this.previewEl.innerHTML = `<div class="row between" style="margin-bottom:8px"><span class="mono" style="color:var(--cyan)">${esc(entry.path)}</span><span class="app-hint">vault directory</span></div>
              <div class="app-hint">Protected shards + manifest. Plaintext and keys are not stored here.</div>
              <div class="row" style="margin-top:8px"><button class="btn primary" data-open-vault>Open in Vault</button></div>`;
            return;
          }
          const text = readFile(entry.path);
          if (text === null) { this.previewEl.innerHTML = '<div class="app-hint">Not a file.</div>'; return; }
          const size = new TextEncoder().encode(text).length;
          const isManifest = /manifest\.json$/.test(entry.path);
          this.previewEl.innerHTML = `<div class="row between" style="margin-bottom:6px;gap:8px">
              <span class="mono" style="color:var(--cyan);font-size:10.5px;word-break:break-all">${esc(entry.path)}</span>
              <span class="app-hint">${fmtBytes(size)} · ${isManifest ? 'manifest' : 'shard'} · 🔒</span>
            </div>
            <div class="app-hint" style="margin-bottom:6px">${isManifest ? 'Vault manifest · name, size, sha256, IV, key fingerprint. No key, no plaintext.' : 'Erasure shard (base64). Not usable without the vault key.'}</div>
            <div style="max-height:calc(100% - 74px);overflow:auto;background:#061015;border:1px solid var(--line);border-radius:8px;padding:10px">
              <pre style="margin:0;white-space:pre-wrap;word-break:break-word">${esc(text.slice(0, 20000))}</pre>
            </div>
            <div class="row" style="margin-top:8px"><button class="btn primary" data-open-vault>Open in Vault</button></div>`;
          return;
        }
        if (entry.type === 'dir') {
          this.previewEl.innerHTML = `<div class="row between" style="margin-bottom:8px"><span class="mono" style="color:var(--cyan)">${esc(entry.path)}</span><span class="app-hint">directory</span></div>
            <div class="app-hint">Use the list to enter this folder.</div>`;
          return;
        }
        const text = readFile(entry.path);
        if (text === null) { this.previewEl.innerHTML = '<div class="app-hint">Not a file.</div>'; return; }
        const size = new TextEncoder().encode(text).length;
        this.previewEl.innerHTML = `<div class="row between" style="margin-bottom:8px;gap:8px">
            <span class="mono" style="color:var(--cyan);font-size:10.5px;word-break:break-all">${esc(entry.path)}</span>
            <span class="app-hint">${fmtBytes(size)}</span>
          </div>
          <div style="max-height:calc(100% - 42px);overflow:auto;background:#061015;border:1px solid var(--line);border-radius:8px;padding:10px">
            <pre style="margin:0;white-space:pre-wrap;word-break:break-word">${esc(text.slice(0, 20000))}</pre>
          </div>
          <div class="row" style="margin-top:8px"><button class="btn primary" data-open-editor>Open in editor</button></div>`;
      };
      this.listEl.addEventListener('click', (e) => {
        const b = e.target.closest('.fm-item');
        if (!b) return;
        const p = b.dataset.path;
        const entry = listDir(path).find((x) => x.path === p);
        if (!entry) return;
        if (entry.type === 'dir') { path = entry.path; this.previewPath = null; render(); }
        else { this.previewPath = entry.path; this.renderPreview(entry); }
      });
      body.querySelector('[data-up]').addEventListener('click', () => {
        const p = normalizePath(path + '/..', '/');
        if (p !== '/') { path = p; this.previewPath = null; render(); }
      });
      body.querySelector('[data-refresh]').addEventListener('click', render);
      const mkBtn = body.querySelector('[data-mkdir]');
      let mkInput = null;
      mkBtn.addEventListener('click', () => {
        if (mkInput) { mkInput.focus(); mkInput.select(); return; }
        mkInput = document.createElement('input');
        mkInput.className = 'input';
        mkInput.placeholder = 'folder name';
        mkInput.setAttribute('aria-label', 'New folder name');
        mkInput.style.cssText = 'width:140px';
        mkBtn.parentNode.insertBefore(mkInput, mkBtn.nextSibling);
        mkInput.focus();
        const commit = (ok) => {
          const name = ok ? (mkInput ? mkInput.value : '').trim() : '';
          if (mkInput && mkInput.parentNode) mkInput.parentNode.removeChild(mkInput);
          mkInput = null;
          if (!name) return;
          const p = normalizePath(path + '/' + name, '/');
          if (mkdir(p)) { this.previewPath = null; render(); notifyFSListeners(); }
          else toast(`could not create ${p}`, 'error');
        };
        mkInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') commit(true);
          else if (e.key === 'Escape') commit(false);
        });
      });
      this.pathEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { path = normalizePath(this.pathEl.value, '/'); this.previewPath = null; render(); }
      });
      this.previewEl.addEventListener('click', (e) => {
        if (e.target.closest('[data-open-vault]')) {
          const entry = listDir(path).find((x) => x.path === this.previewPath);
          if (entry) {
            if (window.vaultOpenPath) window.vaultOpenPath(entry.path);
            else launch('vault', { path: entry.path, force: true });
          }
          return;
        }
        if (!e.target.closest('[data-open-editor]')) return;
        const entry = listDir(path).find((x) => x.path === this.previewPath);
        if (entry) launch('editor', { path: entry.path });
      });
      const onFs = () => { this.previewPath = null; render(); };
      OS.fsListeners.push(onFs);
      this.destroy = () => {
        const i = OS.fsListeners.indexOf(onFs);
        if (i >= 0) OS.fsListeners.splice(i, 1);
      };
      render();
    },
  };
  return app;
}

function makeSysInfo() {
  const app = {
    label: 'Tasks', icon: '▦', defaultWidth: 880, defaultHeight: 580, baseMem: 2048,
    mount(body, win) {
      body.innerHTML = `<div class="sysinfo-app">
        <div class="app-head">
          <div><div class="app-title">Task manager</div><div class="app-sub">processes · scheduler · qminsky registers</div></div>
          <div class="row"><span class="pill-soft ok" data-live>live</span><button class="btn ghost" data-refresh>Refresh</button></div>
        </div>
        <div class="sysinfo-body" data-body></div>
      </div>`;
      this.bodyEl = body.querySelector('[data-body]');
      this.liveEl = body.querySelector('[data-live]');
      this.timer = 0;
      this.render = this.render.bind(this);
      body.addEventListener('click', (e) => {
        const b = e.target.closest('[data-kill]');
        if (b) terminateProcess(Number(b.dataset.kill), { force: true });
        if (e.target.closest('[data-refresh]')) this.render();
      });
      this.timer = setInterval(() => { try { this.render(); } catch (e) { /* panel may be closing */ } }, 500);
      this.render();
    },
    destroy() {
      if (this.timer) clearInterval(this.timer);
      this.timer = 0;
    },
    render() {
      const body = this.bodyEl;
      if (!body) return;
      const used = processMemUsed();
      const procs = OS.processes.filter((p) => p.state !== 'terminated');
      const rec = OS.lastRec;
      const rec2 = OS.lastRec2;
      const selPids = selectedPids();
      const dualNote = OS.dual
        ? `on · A ${QMIN.calls} calls · B ${QMIN2.calls} calls`
        : `off · A ${QMIN.calls} calls · B ${QMIN2.calls} last (idle)`;
      const rows = procs.map((p) => `<tr class="${selPids.has(p.pid) ? 'sel' : ''}">
        <td>${p.pid}</td><td>${p.state}</td><td>${p.priority}</td><td>${(p.mem / 1024).toFixed(0)}</td><td>${p.cpu}</td><td>${p.ticks}</td><td>${esc(p.name)}</td>
        <td>${p.pid <= 2 ? '<span class="dim">init</span>' : `<button class="kill" data-kill="${p.pid}">kill</button>`}</td>
      </tr>`).join('');
      const branch = rec
        ? Array.from({ length: rec.bp }, (_, q) => `<tr><td>${q}</td><td>${(rec.p[q] * 100).toFixed(2)}%</td><td>${rec.thrs[q]}</td><td>${rec.bits[q]}</td><td>${(rec.cum[q] * 100).toFixed(1)}%</td></tr>`).join('')
        : '<tr><td colspan="5">no tick yet</td></tr>';
      body.innerHTML = `<div class="sys-grid">
        <div class="sys-card"><h4>System</h4><dl class="kv">
          <dt>Kernel</dt><dd>QMinSky 1.0 (browser VM)</dd>
          <dt>qsim</dt><dd>${OS.qsimEx ? 'online' : 'offline'} · ${QSIM_PAGES} pages</dd>
          <dt>Grover</dt><dd>${OS.groverEx ? 'online' : 'offline'} · ${G_PAGES} pages</dd>
          <dt>OS RAM</dt><dd>${fmtBytes(used)} / ${fmtBytes(OS_MEM)}</dd>
          <dt>Filesystem</dt><dd>${Object.keys(OS.fs.files).length} files · ${OS.fs.dirs.length} dirs · ${fmtBytes(fsUsage())} used</dd>
          <dt>QMinSky</dt><dd>step A ${QMIN.step} · B ${QMIN2.step} · pc A ${QMIN.pc} · B ${QMIN2.pc} · reg A ${QMIN.reg} · B ${QMIN2.reg}</dd>
          <dt>Dual banks</dt><dd>${dualNote}</dd>
        </dl></div>
        <div class="sys-card"><h4>Processes <span class="dim">(${procs.length})</span></h4>
          <table class="sys-table"><thead><tr><th>pid</th><th>state</th><th>pri</th><th>mem</th><th>cpu</th><th>tick</th><th>name</th><th></th></tr></thead>
          <tbody>${rows || '<tr><td colspan="8">no processes</td></tr>'}</tbody></table>
        </div>
        <div class="sys-card"><h4>Scheduler A <span class="dim">last tick ${rec ? rec.step : '—'}</span></h4>
          <table class="sys-table"><thead><tr><th>q</th><th>p_qsim</th><th>thr</th><th>bit</th><th>cum%</th></tr></thead><tbody>${branch}</tbody></table>
          <div class="app-hint" style="margin-top:8px">selected: A ${rec ? `${esc(rec.selected)} (pid ${rec.selectedPid})` : '—'} · B ${rec2 ? `${esc(rec2.selected)} (pid ${rec2.selectedPid})` : '—'} · ${rec ? fmtMs(rec.dt) : '—'}</div>
          <div class="app-hint">B: bp ${rec2 ? rec2.bp : '—'} · ${rec2 ? fmtMs(rec2.dt) : '—'} · ${rec2 ? esc(rec2.selected) : '—'}</div>
        </div>
      </div>`;
      this.liveEl.textContent = rec ? 'live' : 'awaiting';
      this.liveEl.className = 'pill-soft ' + (rec ? 'ok' : 'warn');
    },
  };
  return app;
}

function makeSnake() {
  const app = {
    label: 'Snake', icon: '▭', defaultWidth: 480, defaultHeight: 560, baseMem: 1024,
    mount(body, win) {
      body.innerHTML = `<div class="snake-app">
        <div class="snake-top"><div class="score">SCORE <b data-score>0</b></div><div class="row"><button class="btn ghost" data-restart>Restart</button><span class="app-hint">Arrows / WASD</span></div></div>
        <div class="snake-canvas-wrap"><canvas class="snake-canvas" width="440" height="440" data-canvas></canvas></div>
        <div class="snake-controls">
          <button data-up>▲</button><button data-left>◀</button><button data-right>▶</button><button data-down>▼</button>
        </div>
      </div>`;
      const canvas = body.querySelector('[data-canvas]');
      const ctx = canvas.getContext('2d');
      const scoreEl = body.querySelector('[data-score]');
      const COLS = 22, ROWS = 22, CELL = 20;
      let snake, dir, nextDir, food, score, alive, tick;
      const draw = () => {
        ctx.fillStyle = '#040b0f'; ctx.fillRect(0, 0, 440, 440);
        ctx.strokeStyle = 'rgba(77,208,225,0.06)';
        ctx.lineWidth = 1;
        for (let i = 1; i < COLS; i++) {
          ctx.beginPath(); ctx.moveTo(i * CELL, 0); ctx.lineTo(i * CELL, 440); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(0, i * CELL); ctx.lineTo(440, i * CELL); ctx.stroke();
        }
        ctx.fillStyle = '#ff6b8a';
        ctx.beginPath(); ctx.arc(food.x * CELL + CELL / 2, food.y * CELL + CELL / 2, CELL * 0.32, 0, Math.PI * 2); ctx.fill();
        snake.forEach((seg, i) => {
          ctx.fillStyle = i === 0 ? '#63e6a2' : 'rgba(77,208,225,0.72)';
          ctx.fillRect(seg.x * CELL + 1, seg.y * CELL + 1, CELL - 2, CELL - 2);
        });
      };
      const reset = () => {
        body.querySelector('.game-over')?.remove();
        snake = [{ x: 11, y: 11 }, { x: 10, y: 11 }, { x: 9, y: 11 }];
        dir = { x: 1, y: 0 }; nextDir = dir;
        score = 0; alive = true; tick = 0;
        food = { x: 18, y: 11 };
        scoreEl.textContent = '0';
        draw();
      };
      const step = () => {
        if (!alive) return;
        dir = nextDir;
        const head = { x: snake[0].x + dir.x, y: snake[0].y + dir.y };
        if (head.x < 0 || head.y < 0 || head.x >= COLS || head.y >= ROWS || snake.some((s) => s.x === head.x && s.y === head.y)) {
          alive = false;
          scoreEl.textContent = String(score);
          const wrap = body.querySelector('.snake-canvas-wrap');
          wrap.style.position = 'relative';
          const ov = document.createElement('div');
          ov.className = 'game-over';
          ov.style.cssText = 'position:absolute;inset:0;display:grid;place-items:center;background:rgba(4,11,15,0.84);color:var(--text);text-align:center;font-family:var(--mono);border-radius:8px';
          ov.innerHTML = `<div><div style="font-size:22px;color:var(--amber)">GAME OVER</div><div style="margin:6px 0">score ${score}</div><button class="btn primary" data-restart2>Restart</button></div>`;
          ov.querySelector('[data-restart2]').addEventListener('click', reset);
          wrap.appendChild(ov);
          return;
        }
        snake.unshift(head);
        if (head.x === food.x && head.y === food.y) {
          score++;
          scoreEl.textContent = String(score);
          do { food = { x: Math.floor(Math.random() * COLS), y: Math.floor(Math.random() * ROWS) }; } while (snake.some((s) => s.x === food.x && s.y === food.y));
        } else {
          snake.pop();
        }
        draw();
      };
      const setDir = (d) => {
        if (d.x === -dir.x && d.y === -dir.y) return;
        nextDir = d;
      };
      const key = (e) => {
        const k = e.key.toLowerCase();
        if (k === 'arrowup' || k === 'w') { e.preventDefault(); setDir({ x: 0, y: -1 }); }
        else if (k === 'arrowdown' || k === 's') { e.preventDefault(); setDir({ x: 0, y: 1 }); }
        else if (k === 'arrowleft' || k === 'a') { e.preventDefault(); setDir({ x: -1, y: 0 }); }
        else if (k === 'arrowright' || k === 'd') { e.preventDefault(); setDir({ x: 1, y: 0 }); }
      };
      window.addEventListener('keydown', key);
      body.querySelector('[data-restart]').addEventListener('click', reset);
      body.querySelectorAll('.snake-controls button').forEach((b) => b.addEventListener('click', () => {
        if (b.dataset.up) setDir({ x: 0, y: -1 });
        if (b.dataset.down) setDir({ x: 0, y: 1 });
        if (b.dataset.left) setDir({ x: -1, y: 0 });
        if (b.dataset.right) setDir({ x: 1, y: 0 });
      }));
      app.step = step;
      app.reset = reset;
      app.bodyEl = body;
      this._key = key;
      this.gameTimer = setInterval(() => { try { if (alive) step(); } catch (e) { /* panel may be closing */ } }, 120);
      reset();
    },
    destroy() {
      if (this.gameTimer) clearInterval(this.gameTimer);
      this.gameTimer = 0;
      if (this._key) window.removeEventListener('keydown', this._key);
    },
  };
  return app;
}


function makeQMinSky() {
  const app = {
    label: 'QMinSky', icon: '◆', defaultWidth: 1000, defaultHeight: 660, baseMem: 4096,
    mount(body, win) {
      body.innerHTML = `<div class="qminsky-app">
        <div class="qm-wrap">
          <div class="qm-left">
            <div class="qm-top">
              <div><div class="qm-title">qsim batched marginals</div><div class="qm-sub">qminsky_qsim_batch.wasm · up to 8 qubits</div></div>
              <span class="pill-soft ok" data-state>live</span>
            </div>
            <div class="qm-canvas-wrap"><canvas width="640" height="360" data-canvas></canvas></div>
            <div class="qm-canvas-foot"><span data-foot>awaiting first tick</span><span>qminsky register machine</span></div>
          </div>
          <div class="qm-right">
            <div class="qm-top">
              <div><div class="qm-title">branch table</div><div class="qm-sub">q · probability · threshold · bit · cumulative</div></div>
              <span class="pill-soft warn" data-branch>bp 0</span>
            </div>
            <div class="qm-table-wrap">
              <table class="qm-table"><thead><tr><th>q</th><th>p_qsim</th><th>thr</th><th>bit</th><th>cum%</th><th>process</th></tr></thead>
              <tbody data-tbody><tr><td colspan="6">awaiting first tick</td></tr></tbody></table>
            </div>
            <div class="qm-mini">
              <div class="mini-card"><div class="mini-k">calls</div><div class="mini-v" data-calls>0</div></div>
              <div class="mini-card"><div class="mini-k">last dt</div><div class="mini-v" data-dt>—</div></div>
              <div class="mini-card"><div class="mini-k">ctr / ctl</div><div class="mini-v" data-ctr>0 / 0</div></div>
              <div class="mini-card"><div class="mini-k">step / pc</div><div class="mini-v" data-step>0 / 0</div></div>
            </div>
            <div class="qm-passes" data-passes></div>
            <div class="qm-trace" data-trace></div>
          </div>
        </div>
      </div>`;
      this.bodyEl = body;
      this.canvas = body.querySelector('[data-canvas]');
      this.ctx = this.canvas.getContext('2d');
      this.tbody = body.querySelector('[data-tbody]');
      this.trace = body.querySelector('[data-trace]');
      this.callsEl = body.querySelector('[data-calls]');
      this.dtEl = body.querySelector('[data-dt]');
      this.ctrEl = body.querySelector('[data-ctr]');
      this.stepEl = body.querySelector('[data-step]');
      this.passesEl = body.querySelector('[data-passes]');
      this.footEl = body.querySelector('[data-foot]');
      this.branchEl = body.querySelector('[data-branch]');
      this.stateEl = body.querySelector('[data-state]');
      this.uiTimer = setInterval(() => { try { this.renderAll(); } catch (e) { /* panel may be closing */ } }, 500);
      this.renderAll();
    },
    destroy() {
      if (this.uiTimer) clearInterval(this.uiTimer);
      this.uiTimer = 0;
    },
    renderAll() {
      const multi = OS.lastMulti;
      const rec = multi ? multi.recs[0] : QMIN.last;
      const rec2 = multi ? (multi.recs[1] || null) : (OS.dual ? QMIN2.last : null);
      const dual = !!(OS.dual && (multi || rec2));
      this.branchEl.textContent = rec ? `bp ${rec.bp}${dual ? ` / B ${rec2 ? rec2.bp : '—'}` : ''}${multi ? ` · ${multi.passes}p` : ''}` : 'bp 0';
      this.stateEl.textContent = OS.qsimEx ? 'live' : 'offline';
      this.stateEl.className = 'pill-soft ' + (OS.qsimEx ? 'ok' : 'warn');
      if (multi) {
        this.callsEl.textContent = `A ${QMIN.calls} · B ${QMIN2.calls}`;
        this.dtEl.textContent = `${fmtMs(rec.dt)} / ${fmtMs(rec2 ? rec2.dt : 0)}`;
        const reg = QMIN.reg;
        const reg2 = QMIN2.reg;
        this.ctrEl.textContent = `A ${QMIN.ctr[reg]} / ${QMIN.ctl[reg]} · B ${QMIN2.ctr[reg2]} / ${QMIN2.ctl[reg2]}`;
        this.stepEl.textContent = `A ${QMIN.step} / ${QMIN.pc} · B ${QMIN2.step} / ${QMIN2.pc}`;
        this.footEl.textContent = `${multi.dispatches} dispatches · ${multi.selectedPids.length} selected · ${multi.coveredPids.length}/${runnableProcesses().length} covered · ${multi.passes} passes`;
        this.passesEl.innerHTML = multi.passLists.map((pl) => {
          const a = pl.aRec ? esc(pl.aRec.selected) : '—';
          const b = pl.bRec ? esc(pl.bRec.selected) : '—';
          return `<div class="qm-pass"><b>pass ${pl.pass + 1}/${multi.passes}</b><span class="a">A ${a}</span><span class="b">B ${b}</span></div>`;
        }).join('');
      } else if (dual) {
        this.callsEl.textContent = `A ${QMIN.calls} · B ${QMIN2.calls}`;
        this.dtEl.textContent = rec ? `${fmtMs(rec.dt)} / ${fmtMs(rec2.dt)}` : '— / —';
        const reg = QMIN.reg;
        const reg2 = QMIN2.reg;
        this.ctrEl.textContent = `A ${QMIN.ctr[reg]} / ${QMIN.ctl[reg]} · B ${QMIN2.ctr[reg2]} / ${QMIN2.ctl[reg2]}`;
        this.stepEl.textContent = `A ${QMIN.step} / ${QMIN.pc} · B ${QMIN2.step} / ${QMIN2.pc}`;
        this.footEl.textContent = rec ? `A tick ${rec.step} · ${rec.selected} · B ${rec2.selected}` : 'awaiting first tick';
        this.passesEl.innerHTML = '';
      } else {
        this.callsEl.textContent = String(QMIN.calls);
        this.dtEl.textContent = rec ? fmtMs(rec.dt) : '—';
        const reg = QMIN.reg;
        this.ctrEl.textContent = `${QMIN.ctr[reg]} / ${QMIN.ctl[reg]}`;
        this.stepEl.textContent = `${QMIN.step} / ${QMIN.pc}`;
        this.footEl.textContent = rec ? `tick ${rec.step} · ${rec.selected} · ${fmtMs(rec.dt)}` : 'awaiting first tick';
        this.passesEl.innerHTML = '';
      }
      if (!rec) {
        this.tbody.innerHTML = '<tr><td colspan="6" style="color:var(--dim)">awaiting first tick</td></tr>';
        this.trace.innerHTML = '';
        if (this.passesEl) this.passesEl.innerHTML = '';
        return;
      }
      const passList = multi ? multi.passLists[rec.pass] || multi.passLists[0] : null;
      const list = passList ? (rec.bank === 'B' ? passList.b : passList.a) : (OS.lastDual ? OS.lastDual.a : runnableProcesses());
      this.tbody.innerHTML = Array.from({ length: rec.bp }, (_, q) => {
        const p = list[q];
        return `<tr class="${q === rec.sel ? 'sel' : ''}"><td>${q}</td><td>${(rec.p[q] * 100).toFixed(2)}%</td><td>${rec.thrs[q]}</td><td>${rec.bits[q]}</td><td>${(rec.cum[q] * 100).toFixed(1)}%</td><td>${p ? esc(p.name) : '—'}</td></tr>`;
      }).join('');
      const ctx = this.ctx;
      const W = this.canvas.width, H = this.canvas.height;
      ctx.fillStyle = '#040b0f'; ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = 'rgba(77,208,225,0.08)';
      ctx.lineWidth = 1;
      for (let x = 0; x < W; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
      for (let y = 0; y < H; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
      const max = Math.max(...rec.p, 0.0001);
      const bw = W / Math.max(1, rec.bp);
      for (let q = 0; q < rec.bp; q++) {
        const h = Math.max(3, (rec.p[q] / max) * (H * 0.7));
        const x = q * bw + bw * 0.08;
        const w = bw * 0.84;
        ctx.fillStyle = q === rec.sel ? 'rgba(255,184,107,0.95)' : 'rgba(77,208,225,0.85)';
        ctx.fillRect(x, H - h, w, h);
        ctx.fillStyle = q === rec.sel ? '#ffd19a' : '#7f99a8';
        ctx.font = '10px ui-monospace, monospace';
        ctx.fillText(`q${q}`, x + 2, H - h - 4);
        ctx.fillText(`${(rec.p[q] * 100).toFixed(1)}%`, x + 2, H - 6);
      }
      ctx.fillStyle = '#4dd0e1';
      ctx.font = 'bold 13px ui-monospace, monospace';
      ctx.fillText(multi ? 'qsim batched marginals · A/B · multi-pass' : (dual ? 'qsim batched marginals · A/B' : 'qsim batched marginals'), 14, 22);
      ctx.fillStyle = '#7f99a8';
      ctx.font = '10px ui-monospace, monospace';
      ctx.fillText(`${multi ? `${multi.passes} passes · ${multi.dispatches} dispatches` : `bp ${rec.bp}`} · ${rec.ones} ones · draw ${rec.draw} · ${fmtMs(rec.dt)}${rec2 ? ` · B bp ${rec2.bp}` : ''}`, 14, 40);
      const hist = [];
      for (let i = 0; i < 6 && i < QMIN.history.length; i++) hist.push(QMIN.history[i]);
      if (dual) {
        for (let i = 0; i < 6 && i < QMIN2.history.length; i++) hist.push(QMIN2.history[i]);
      }
      this.trace.innerHTML = hist.map((r) => `<div class="trace-row ${r.bank === 'A' && r.step === rec.step ? 'sel' : ''}"><span>${r.bank} ${r.step}</span><span>${esc(r.selected)}</span><span>pc ${r.pc} reg ${r.reg}</span><span>ones ${r.ones}</span><span>${fmtMs(r.dt)}</span></div>`).join('');
    },
  };
  return app;
}

/* ============================================================== QNN lab */
function makeQNN(opts = {}) {
  const app = {
    label: 'QNN Lab', icon: '◈', defaultWidth: 1180, defaultHeight: 840, baseMem: 3072,
    mount(body, win) {
      body.innerHTML = `<div class="qnn-app">
        <div class="qnn-head">
          <div><div class="qnn-title">quantum neural net</div><div class="qnn-sub">2-qubit variational classifier · exact parameter-shift gradients · no autodiff</div></div>
          <span class="pill-soft ok" data-status>ready</span>
        </div>
        <div class="qnn-body">
          <div class="qnn-left">
            <div class="qnn-plot-wrap"><canvas width="640" height="410" data-plot></canvas></div>
            <div class="qnn-plot-foot"><span data-foot>click the map to query the circuit</span><span>p(q0 = 0)</span></div>
          </div>
          <div class="qnn-right">
            <div class="qnn-controls">
              <label class="qnn-field">dataset<select class="select" data-dataset>
                <option value="checker">checkerboard / XOR</option>
                <option value="circles">two circles</option>
                <option value="moons">two moons</option>
              </select></label>
              <label class="qnn-field">layers<select class="select" data-layers>
                <option value="2">2</option>
                <option value="3" selected>3</option>
                <option value="4">4</option>
              </select></label>
              <label class="qnn-field">samples<select class="select" data-samples>
                <option value="60">60</option>
                <option value="100" selected>100</option>
                <option value="160">160</option>
              </select></label>
              <label class="qnn-field">learning rate<select class="select" data-lr>
                <option value="0.03">0.03</option>
                <option value="0.08" selected>0.08</option>
                <option value="0.15">0.15</option>
              </select></label>
              <div class="qnn-buttons">
                <button class="btn primary" data-train>Train</button>
                <button class="btn ghost" data-pause disabled>Pause</button>
                <button class="btn ghost" data-reset>Reset</button>
              </div>
            </div>
            <div class="qnn-metrics">
              <div class="mini-card"><div class="mini-k">test accuracy</div><div class="mini-v" data-acc>—</div></div>
              <div class="mini-card"><div class="mini-k">train loss</div><div class="mini-v" data-loss>—</div></div>
              <div class="mini-card"><div class="mini-k">steps</div><div class="mini-v" data-steps>0 / 240</div></div>
              <div class="mini-card"><div class="mini-k">params</div><div class="mini-v" data-params>12</div></div>
            </div>
            <div class="qnn-tabs" role="tablist">
              <button class="qnn-tab active" data-tab="circuit" type="button">Circuit</button>
              <button class="qnn-tab" data-tab="bloch" type="button">Bloch</button>
              <button class="qnn-tab" data-tab="readout" type="button">Readout</button>
            </div>
            <div class="qnn-inspect">
              <div class="qnn-panel qnn-panel-page active" data-page="circuit">
                <div class="panel-k">ansatz · RY / RZ + CNOT ring (q=2 both directions)</div>
                <canvas width="640" height="170" data-circuit></canvas>
              </div>
              <div class="qnn-panel qnn-panel-page" data-page="bloch">
                <div class="panel-k">qubit 0 · Bloch</div>
                <canvas width="240" height="180" data-bloch></canvas>
              </div>
              <div class="qnn-panel qnn-panel-page" data-page="readout">
                <div class="panel-k">query readout</div>
                <div class="qnn-readout" data-readout></div>
              </div>
            </div>
          </div>
        </div>
        <div class="qnn-footer">
          <div class="qnn-panel">
            <div class="panel-k">training curve</div>
            <canvas width="320" height="80" data-curve></canvas>
          </div>
          <div class="qnn-panel">
            <div class="panel-k">recent steps</div>
            <div class="qnn-trace" data-trace></div>
          </div>
        </div>
      </div>`;

      const plot = body.querySelector('[data-plot]');
      const pctx = plot.getContext('2d');
      const circuitCanvas = body.querySelector('[data-circuit]');
      const cctx = circuitCanvas.getContext('2d');
      const blochCanvas = body.querySelector('[data-bloch]');
      const bctx = blochCanvas.getContext('2d');
      const curveCanvas = body.querySelector('[data-curve]');
      const kctx = curveCanvas.getContext('2d');
      const els = {
        status: body.querySelector('[data-status]'),
        acc: body.querySelector('[data-acc]'),
        loss: body.querySelector('[data-loss]'),
        steps: body.querySelector('[data-steps]'),
        params: body.querySelector('[data-params]'),
        readout: body.querySelector('[data-readout]'),
        trace: body.querySelector('[data-trace]'),
        train: body.querySelector('[data-train]'),
        pause: body.querySelector('[data-pause]'),
        reset: body.querySelector('[data-reset]'),
        dataset: body.querySelector('[data-dataset]'),
        layers: body.querySelector('[data-layers]'),
        samples: body.querySelector('[data-samples]'),
        lr: body.querySelector('[data-lr]'),
        circuitTitle: body.querySelector('.qnn-panel[data-page="circuit"] .panel-k'),
      };

      if (opts && opts.dataset && [...els.dataset.options].some((o) => o.value === opts.dataset)) els.dataset.value = opts.dataset;
      if (opts && opts.layers && [...els.layers.options].some((o) => Number(o.value) === Number(opts.layers))) els.layers.value = String(opts.layers);
      if (opts && opts.samples && [...els.samples.options].some((o) => Number(o.value) === Number(opts.samples))) els.samples.value = String(opts.samples);

      const layersNow = () => Number(els.layers.value);
      const lrNow = () => Number(els.lr.value);
      const samplesNow = () => Number(els.samples.value);
      const datasetNow = () => els.dataset.value;
      const splitFor = (kind, total) => {
        const nTest = Math.max(9, Math.round(total * 0.15));
        const nVal = Math.max(9, Math.round(total * 0.15));
        return QNNCore.makeSplit3(kind, total - nTest - nVal, nVal, nTest, 11);
      };
      let split = splitFor(datasetNow(), samplesNow());
      let trainer = QNNCore.createTrainer(split.train, 2, layersNow(), lrNow(), 1);
      let hist = [];
      let running = false, paused = false, finished = false;
      let restartIdx = 0, best = null, maxSteps = 240;
      let runSeed = 1;
      let pool = [];        // {params, valAcc, valLoss, testAcc} per completed restart
      let ensemble = null;  // parameter sets when an ensemble is active
      let ensK = 0;
      const RESTARTS = 6;
      // Keep going while the best validation accuracy is weak: 6 restarts,
      // 10 if val < 0.8, 16 if val < 0.7. Larger pools rescue some basins
      // (e.g. moons split 11 init base 5: 0.53 at 10, 0.80 at 16).
      const totalRestarts = () => {
        if (!best) return RESTARTS;
        if (best.valAcc < 0.7) return RESTARTS + 10;
        if (best.valAcc < 0.8) return RESTARTS + 4;
        return RESTARTS;
      };
      let startTime = 0;
      let query = { x: 0, y: 0 };
      app.qnnTimer = 0;
      app.qnnClick = null;
      app.qnnBody = body;

      const setStatus = (text, kind) => {
        els.status.textContent = text;
        els.status.className = 'pill-soft ' + (kind || 'ok');
      };

      const newRun = (seed, resetRestarts) => {
        clearTimeout(app.qnnTimer);
        app.qnnTimer = 0;
        if (resetRestarts) {
          restartIdx = 0; best = null; pool = []; ensemble = null; ensK = 0;
          runSeed = Math.floor(Math.random() * 100000) + 1;
        }
        trainer = QNNCore.createTrainer(split.train, 2, layersNow(), lrNow(), runSeed);
        hist = [];
        running = false; paused = false; finished = false;
        startTime = performance.now();
        els.pause.textContent = 'Pause';
        renderAll();
      };

      const rebuild = (kind) => {
        split = splitFor(kind, samplesNow());
        newRun(1, true);
        setStatus('ready', 'ok');
      };

      const beginRestart = (k) => {
        restartIdx = k;
        trainer = QNNCore.createTrainer(split.train, 2, layersNow(), lrNow(), runSeed + k * 104729);
        hist = [];
        running = true; paused = false; finished = false;
        startTime = performance.now();
        els.train.disabled = true;
        els.pause.disabled = false;
        els.pause.textContent = 'Pause';
        setStatus(`restart ${k + 1}/${totalRestarts()} · best val ${best ? (best.valAcc * 100).toFixed(1) + '%' : '—'}`, 'ok');
        loop();
      };

      const loop = () => {
        if (!running || paused) return;
        let last = null;
        const deadline = performance.now() + 60;
        while (trainer.stepCount < maxSteps && performance.now() < deadline) {
          last = trainer.step();
        }
        if (!last) return;
        const val = QNNCore.evaluate(trainer.params(), 2, layersNow(), split.val);
        const test = QNNCore.evaluate(trainer.params(), 2, layersNow(), split.test);
        hist.push({ step: last.step, loss: last.loss, acc: last.acc, testAcc: test.acc, valAcc: val.acc, ms: performance.now() - startTime });
        renderAll();
        if (trainer.stepCount >= maxSteps) {
          running = false;
          // Selection uses validation only; the test split is never consulted here.
          const entry = { params: Float64Array.from(trainer.params()), valAcc: val.acc, valLoss: val.loss, testAcc: test.acc };
          pool.push(entry);
          if (!best || val.acc > best.valAcc || (val.acc === best.valAcc && val.loss < best.valLoss)) {
            best = { params: entry.params, valAcc: val.acc, valLoss: val.loss, testAcc: test.acc, restart: restartIdx };
          }
          if (restartIdx < totalRestarts() - 1) {
            setStatus(`restart ${restartIdx + 2}/${totalRestarts()} · best val ${(best.valAcc * 100).toFixed(1)}%`, 'ok');
            beginRestart(restartIdx + 1);
          } else {
            finished = true;
            const sel = QNNCore.selectEnsemble(pool, split.val, 2, layersNow(), 5);
            ensemble = sel ? sel.ensemble : null;
            ensK = sel ? sel.k : 0;
            const ensTrain = ensemble ? QNNCore.evaluateEnsemble(ensemble, 2, layersNow(), split.train) : null;
            const ensVal = ensemble ? QNNCore.evaluateEnsemble(ensemble, 2, layersNow(), split.val) : null;
            const ensTest = ensemble ? QNNCore.evaluateEnsemble(ensemble, 2, layersNow(), split.test) : null;
            const last = hist[hist.length - 1];
            hist = hist.concat([{
              step: maxSteps,
              loss: ensTrain ? ensTrain.loss : last.loss,
              acc: ensTrain ? ensTrain.acc : last.acc,
              testAcc: ensTest ? ensTest.acc : last.testAcc,
              valAcc: ensVal ? ensVal.acc : last.valAcc,
              ensemble: ensK,
            }]);
            els.train.disabled = false;
            els.pause.disabled = true;
            els.pause.textContent = 'Pause';
            renderAll();
            const head = ensK > 1 ? `ensemble of ${ensK} (top ${ensK} by val)` : `best of ${restartIdx + 1} by val (run ${best.restart + 1})`;
            const valPct = ((ensVal ? ensVal.acc : best.valAcc) * 100).toFixed(1);
            const testPct = ((ensTest ? ensTest.acc : best.testAcc) * 100).toFixed(1);
            setStatus(`done · ${head} · val ${valPct}% · test ${testPct}%`, 'ok');
          }
        } else {
          app.qnnTimer = setTimeout(loop, 16);
        }
      };

      const startRun = () => {
        if (running) return;
        if (finished) newRun(1, true);
        beginRestart(0);
      };

      const togglePause = () => {
        if (!running) return;
        paused = !paused;
        els.pause.textContent = paused ? 'Resume' : 'Pause';
        setStatus(paused ? 'paused' : 'training', paused ? 'warn' : 'ok');
        if (!paused) loop();
      };

      const resetAll = () => {
        clearTimeout(app.qnnTimer);
        app.qnnTimer = 0;
        running = false; paused = false; finished = false;
        newRun(Math.floor(Math.random() * 100000), true);
        setStatus('ready', 'ok');
      };

      const activeEnsemble = () => (ensemble && ensemble.length ? ensemble : null);
      const activeP1 = (x0, x1) => {
        const ens = activeEnsemble();
        return ens ? QNNCore.evalEnsembleP1(ens, 2, layersNow(), x0, x1) : QNNCore.evalP1(trainer.params(), 2, layersNow(), x0, x1);
      };

      const renderAll = () => {
        const ens = activeEnsemble();
        const test = ens ? QNNCore.evaluateEnsemble(ens, 2, layersNow(), split.test) : QNNCore.evaluate(trainer.params(), 2, layersNow(), split.test);
        const last = hist.length ? hist[hist.length - 1] : null;
        els.acc.textContent = last ? (last.testAcc * 100).toFixed(1) + '%' : '—';
        els.loss.textContent = last ? last.loss.toFixed(3) : '—';
        els.steps.textContent = `${trainer.stepCount} / ${maxSteps}`;
        els.params.textContent = ens && ens.length > 1 ? `${ens.length}x${trainer.params().length}` : String(trainer.params().length);
        if (els.circuitTitle) els.circuitTitle.textContent = ens && ens.length > 1 ? `ansatz · ensemble of ${ens.length} (avg prob)` : 'ansatz · RY / RZ + CNOT ring (q=2 both directions)';
        renderPlot(activeP1, test);
        renderCurve();
        renderCircuit();
        renderBloch(ens);
        renderReadout(ens);
        renderTrace();
      };

      const renderPlot = (p1Fn, test) => {
        const W = 640, H = 410, pad = 34, pw = W - pad * 2, ph = H - pad * 2;
        pctx.clearRect(0, 0, W, H);
        pctx.fillStyle = '#040b0f';
        pctx.fillRect(0, 0, W, H);
        pctx.strokeStyle = 'rgba(77,208,225,0.10)';
        pctx.lineWidth = 1;
        for (let v = -1; v <= 1.001; v += 0.2) {
          const x = pad + (v + 1) / 2 * pw;
          const y = pad + (1 - v) / 2 * ph;
          pctx.beginPath(); pctx.moveTo(x, pad); pctx.lineTo(x, pad + ph); pctx.stroke();
          pctx.beginPath(); pctx.moveTo(pad, y); pctx.lineTo(pad + pw, y); pctx.stroke();
        }
        const GX = 36, GY = 24;
        for (let gy = 0; gy < GY; gy++) {
          for (let gx = 0; gx < GX; gx++) {
            const x = -1 + 2 * (gx + 0.5) / GX;
            const y = -1 + 2 * (gy + 0.5) / GY;
            const p = p1Fn(x, y);
            const r = Math.round(77 + (255 - 77) * p);
            const g = Math.round(208 + (184 - 208) * p);
            const b = Math.round(225 + (107 - 225) * p);
            pctx.fillStyle = `rgba(${r},${g},${b},0.13)`;
            pctx.fillRect(pad + gx * pw / GX, pad + (GY - 1 - gy) * ph / GY, pw / GX + 1, ph / GY + 1);
          }
        }
        const pts = [];
        for (let i = 0; i < split.train.n; i++) {
          pts.push({ x: split.train.X[i * 2], y: split.train.X[i * 2 + 1], label: split.train.y[i], test: false,
            p: p1Fn(split.train.X[i * 2], split.train.X[i * 2 + 1]) });
        }
        for (let i = 0; i < split.test.n; i++) {
          pts.push({ x: split.test.X[i * 2], y: split.test.X[i * 2 + 1], label: split.test.y[i], test: true,
            p: test.probs[i] });
        }
        for (const pt of pts) {
          const sx = pad + (pt.x + 1) / 2 * pw;
          const sy = pad + (1 - pt.y) / 2 * ph;
          const col = pt.label === 0 ? '77,208,225' : '255,184,107';
          if (pt.test) {
            pctx.strokeStyle = `rgba(${col},0.95)`;
            pctx.lineWidth = 1.5;
            pctx.beginPath(); pctx.arc(sx, sy, 5.2, 0, Math.PI * 2); pctx.stroke();
          } else {
            pctx.fillStyle = `rgba(${col},0.9)`;
            pctx.beginPath(); pctx.arc(sx, sy, 3.8, 0, Math.PI * 2); pctx.fill();
          }
          const ok = (pt.p > 0.5 ? 1 : 0) === pt.label;
          if (!ok) {
            pctx.strokeStyle = 'rgba(255,107,138,0.95)';
            pctx.lineWidth = 1.5;
            pctx.beginPath(); pctx.arc(sx, sy, 8, 0, Math.PI * 2); pctx.stroke();
          }
        }
        const qx = pad + (query.x + 1) / 2 * pw;
        const qy = pad + (1 - query.y) / 2 * ph;
        pctx.strokeStyle = 'rgba(255,255,255,0.9)';
        pctx.lineWidth = 1.5;
        pctx.beginPath(); pctx.arc(qx, qy, 7, 0, Math.PI * 2); pctx.stroke();
        pctx.beginPath(); pctx.moveTo(qx - 12, qy); pctx.lineTo(qx - 4, qy); pctx.moveTo(qx + 4, qy); pctx.lineTo(qx + 12, qy); pctx.stroke();
        pctx.fillStyle = '#7f99a8';
        pctx.font = '10px ui-monospace, monospace';
        pctx.fillText('x1', W - 22, H - 12);
        pctx.fillText('x0', 12, 18);
        pctx.fillStyle = 'rgba(185,202,211,0.75)';
        pctx.fillText('-1', pad - 18, pad + ph + 14);
        pctx.fillText('0', pad + pw / 2 - 6, pad + ph + 14);
        pctx.fillText('1', pad + pw - 12, pad + ph + 14);
      };

      const renderReadout = (ens) => {
        const st = ens ? QNNCore.evalEnsembleState(ens, 2, layersNow(), query.x, query.y) : QNNCore.evalState(trainer.params(), 2, layersNow(), query.x, query.y);
        const pred = st.p0 > 0.5 ? 0 : 1;
        const col = pred === 0 ? 'var(--cyan)' : 'var(--amber)';
        els.readout.innerHTML =
          `<div class="ro-row"><span>query</span><b>(${query.x.toFixed(2)}, ${query.y.toFixed(2)})</b></div>` +
          `<div class="ro-row"><span>p(q0=0)</span><b>${st.p0.toFixed(4)}</b></div>` +
          `<div class="ro-row"><span>prediction</span><b style="color:${col}">${pred === 0 ? 'class 0' : 'class 1'}</b></div>` +
          `<div class="ro-row"><span>P(00) / P(01)</span><b>${st.probs[0].toFixed(3)} / ${st.probs[1].toFixed(3)}</b></div>` +
          `<div class="ro-row"><span>P(10) / P(11)</span><b>${st.probs[2].toFixed(3)} / ${st.probs[3].toFixed(3)}</b></div>` +
          `<div class="ro-row"><span>Bloch x / y / z</span><b>${st.bloch.x.toFixed(2)} / ${st.bloch.y.toFixed(2)} / ${st.bloch.z.toFixed(2)}</b></div>`;
      };

      const renderBloch = (ens) => {
        const W = 240, H = 180, cx = 120, cy = 94, R = 62;
        const st = ens ? QNNCore.evalEnsembleState(ens, 2, layersNow(), query.x, query.y) : QNNCore.evalState(trainer.params(), 2, layersNow(), query.x, query.y);
        bctx.clearRect(0, 0, W, H);
        bctx.fillStyle = '#040b0f';
        bctx.fillRect(0, 0, W, H);
        bctx.strokeStyle = 'rgba(120,180,200,0.35)';
        bctx.lineWidth = 1;
        bctx.beginPath(); bctx.arc(cx, cy, R, 0, Math.PI * 2); bctx.stroke();
        bctx.beginPath(); bctx.ellipse(cx, cy, R, R * 0.34, 0, 0, Math.PI * 2); bctx.stroke();
        bctx.strokeStyle = 'rgba(120,180,200,0.22)';
        bctx.beginPath(); bctx.moveTo(cx - R, cy); bctx.lineTo(cx + R, cy); bctx.stroke();
        bctx.beginPath(); bctx.moveTo(cx, cy - R); bctx.lineTo(cx, cy + R); bctx.stroke();
        const vx = st.bloch.x, vy = st.bloch.y, vz = st.bloch.z;
        const sx = cx + vx * R * 0.9;
        const sy = cy - vz * R * 0.9 - vy * R * 0.34;
        bctx.strokeStyle = '#ffb86b';
        bctx.fillStyle = '#ffb86b';
        bctx.lineWidth = 2;
        bctx.beginPath(); bctx.moveTo(cx, cy); bctx.lineTo(sx, sy); bctx.stroke();
        const ah = 5;
        const a = Math.atan2(sy - cy, sx - cx);
        bctx.beginPath();
        bctx.moveTo(sx, sy);
        bctx.lineTo(sx - ah * Math.cos(a - 0.4), sy - ah * Math.sin(a - 0.4));
        bctx.lineTo(sx - ah * Math.cos(a + 0.4), sy - ah * Math.sin(a + 0.4));
        bctx.closePath(); bctx.fill();
        bctx.fillStyle = '#7f99a8';
        bctx.font = '10px ui-monospace, monospace';
        bctx.fillText('q0 Bloch', 10, 16);
        bctx.fillText(`x ${vx.toFixed(2)}  y ${vy.toFixed(2)}  z ${vz.toFixed(2)}`, 10, H - 10);
      };

      const drawBox = (x, y, w, h, label) => {
        cctx.fillStyle = 'rgba(77,208,225,0.10)';
        cctx.fillRect(x, y, w, h);
        cctx.strokeStyle = 'rgba(77,208,225,0.62)';
        cctx.lineWidth = 1;
        cctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
        cctx.fillStyle = '#9fd8e2';
        cctx.font = '10px ui-monospace, monospace';
        cctx.textAlign = 'center';
        cctx.textBaseline = 'middle';
        cctx.fillText(label, x + w / 2, y + h / 2);
        cctx.textAlign = 'start';
        cctx.textBaseline = 'alphabetic';
      };

      const renderCircuit = () => {
        const W = 640, H = 170, y0 = 52, y1 = 128;
        cctx.clearRect(0, 0, W, H);
        cctx.fillStyle = '#040b0f';
        cctx.fillRect(0, 0, W, H);
        cctx.strokeStyle = 'rgba(140,190,210,0.55)';
        cctx.lineWidth = 1;
        cctx.beginPath(); cctx.moveTo(30, y0); cctx.lineTo(W - 74, y0); cctx.stroke();
        cctx.beginPath(); cctx.moveTo(30, y1); cctx.lineTo(W - 74, y1); cctx.stroke();
        const layers = layersNow();
        const left = 42, right = W - 92, lw = (right - left) / layers;
        for (let l = 0; l < layers; l++) {
          const x = left + l * lw;
          cctx.fillStyle = 'rgba(127,153,168,0.75)';
          cctx.font = '9px ui-monospace, monospace';
          cctx.textAlign = 'center';
          cctx.fillText(String(l + 1), x + lw / 2, 16);
          cctx.textAlign = 'start';
          drawBox(x + 6, y0 - 38, 44, 26, 'RY');
          drawBox(x + 6, y0 + 10, 44, 26, 'RZ');
          drawBox(x + 6, y1 - 38, 44, 26, 'RY');
          drawBox(x + 6, y1 + 10, 44, 26, 'RZ');
          const cxn = x + lw * 0.62;
          cctx.strokeStyle = 'rgba(255,184,107,0.8)';
          cctx.beginPath(); cctx.moveTo(cxn, y0); cctx.lineTo(cxn, y1); cctx.stroke();
          cctx.fillStyle = '#ffb86b';
          cctx.beginPath(); cctx.arc(cxn, y0, 3, 0, Math.PI * 2); cctx.fill();
          cctx.strokeStyle = '#ffb86b';
          cctx.beginPath(); cctx.moveTo(cxn - 5, y1 - 5); cctx.lineTo(cxn + 5, y1 + 5); cctx.moveTo(cxn + 5, y1 - 5); cctx.lineTo(cxn - 5, y1 + 5); cctx.stroke();
          // q == 2: the ring closes in both directions, so the layer has a reverse CNOT too.
          const cxn2 = x + lw * 0.80;
          cctx.strokeStyle = 'rgba(255,184,107,0.45)';
          cctx.beginPath(); cctx.moveTo(cxn2, y0); cctx.lineTo(cxn2, y1); cctx.stroke();
          cctx.fillStyle = 'rgba(255,184,107,0.7)';
          cctx.beginPath(); cctx.arc(cxn2, y0, 2.4, 0, Math.PI * 2); cctx.fill();
          cctx.strokeStyle = 'rgba(255,184,107,0.6)';
          cctx.beginPath(); cctx.moveTo(cxn2 - 4, y1 - 4); cctx.lineTo(cxn2 + 4, y1 + 4); cctx.moveTo(cxn2 + 4, y1 - 4); cctx.lineTo(cxn2 - 4, y1 + 4); cctx.stroke();
        }
        drawBox(W - 84, y0 - 22, 46, 30, 'M');
        cctx.fillStyle = 'rgba(185,202,211,0.7)';
        cctx.font = '9px ui-monospace, monospace';
        cctx.fillText('measure q0', W - 84, H - 12);
      };

      const renderCurve = () => {
        const W = 320, H = 80, pad = 18;
        kctx.clearRect(0, 0, W, H);
        kctx.fillStyle = '#040b0f';
        kctx.fillRect(0, 0, W, H);
        kctx.strokeStyle = 'rgba(120,180,200,0.18)';
        kctx.lineWidth = 1;
        for (let i = 1; i < 4; i++) {
          const y = pad + (H - pad * 2) * i / 4;
          kctx.beginPath(); kctx.moveTo(pad, y); kctx.lineTo(W - 10, y); kctx.stroke();
        }
        if (hist.length < 2) {
          kctx.fillStyle = '#7f99a8';
          kctx.font = '10px ui-monospace, monospace';
          kctx.fillText('awaiting training', pad, H / 2);
          return;
        }
        const maxStep = Math.max(1, maxSteps);
        const maxLoss = Math.max(0.5, ...hist.map((h) => h.loss));
        const pt = (h, key, max) => [
          pad + (h.step / maxStep) * (W - pad - 12),
          H - pad - 8 - (h[key] / max) * (H - pad * 2 - 12),
        ];
        const line = (key, max, color) => {
          kctx.strokeStyle = color;
          kctx.lineWidth = 1.5;
          kctx.beginPath();
          hist.forEach((h, i) => {
            const [x, y] = pt(h, key, max);
            if (i === 0) kctx.moveTo(x, y); else kctx.lineTo(x, y);
          });
          kctx.stroke();
        };
        line('loss', maxLoss, '#4dd0e1');
        line('testAcc', 1, '#ffb86b');
        kctx.fillStyle = '#7f99a8';
        kctx.font = '9px ui-monospace, monospace';
        kctx.fillText('loss', 8, 12);
        kctx.fillText('test acc', 8, 24);
        kctx.fillText(String(maxStep), W - 34, H - 8);
      };

      const renderTrace = () => {
        const rows = hist.slice(-8).reverse();
        els.trace.innerHTML = rows.map((h) =>
          `<div class="trace-row"><span>${h.step}</span><span>${h.loss.toFixed(3)}</span><span>${(h.acc * 100).toFixed(0)}%</span><span>${(h.testAcc * 100).toFixed(0)}%</span></div>`
        ).join('');
      };

      app.qnnClick = (e) => {
        const rect = plot.getBoundingClientRect();
        const px = ((e.clientX - rect.left) / rect.width) * 640;
        const py = ((e.clientY - rect.top) / rect.height) * 410;
        const pad = 34, pw = 640 - pad * 2, ph = 410 - pad * 2;
        query.x = Math.max(-1, Math.min(1, -1 + 2 * (px - pad) / pw));
        query.y = Math.max(-1, Math.min(1, 1 - 2 * (py - pad) / ph));
        renderAll();
      };
      plot.addEventListener('pointerdown', app.qnnClick);

      els.dataset.addEventListener('change', () => rebuild(datasetNow()));
      els.layers.addEventListener('change', () => newRun(1, true));
      els.samples.addEventListener('change', () => rebuild(datasetNow()));
      els.lr.addEventListener('change', () => newRun(1, true));
      els.train.addEventListener('click', startRun);
      els.pause.addEventListener('click', togglePause);
      els.reset.addEventListener('click', resetAll);

      body.querySelectorAll('.qnn-tab').forEach((btn) => {
        btn.addEventListener('click', () => {
          body.querySelectorAll('.qnn-tab').forEach((b) => b.classList.toggle('active', b === btn));
          body.querySelectorAll('.qnn-panel-page').forEach((p) => p.classList.toggle('active', p.dataset.page === btn.dataset.tab));
        });
      });

      newRun(1, true);
      setStatus('ready', 'ok');
    },
    destroy() {
      clearTimeout(this.qnnTimer);
      this.qnnTimer = 0;
      if (this.qnnBody && this.qnnClick) this.qnnBody.querySelector('[data-plot]').removeEventListener('pointerdown', this.qnnClick);
    },
  };
  return app;
}
/* ============================================================ seed core */
function makeSeedApp(opts = {}) {
  let initial = opts.text || '';
  let core = null;
  let corePromise = null;
  let dead = false;
  let deriveSeq = 0;
  let inputEl = null;
  let statusEl = null;
  let resultsEl = null;

  const ensureCore = () => {
    if (core) return Promise.resolve(core);
    if (corePromise) return corePromise;
    corePromise = (async () => {
      const bytes = await (await fetch('qminsky_seed.wasm', { cache: 'no-store' })).arrayBuffer();
      const res = await WebAssembly.instantiate(bytes, {});
      const ex = (res && res.instance ? res.instance.exports : res.exports);
      if (!ex || typeof ex.qminsky_seed_seed !== 'function') throw new Error('seed export missing (stale wasm?)');
      core = ex;
      return ex;
    })();
    corePromise.catch(() => { corePromise = null; });
    return corePromise;
  };

  const render = (rows) => {
    if (!resultsEl || dead) return;
    resultsEl.innerHTML = rows.map((r) => `
      <div style="display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px solid rgba(127,153,168,.16);font-size:13px">
        <span style="flex:0 0 64px;color:var(--dim)">branch ${r.b + 1}</span>
        <span style="flex:1 1 120px">intensity <b>${(r.ix / 1000).toFixed(3)}</b></span>
        <span style="flex:0 0 64px">bit <b>${r.bit}</b></span>
        <span style="flex:1 1 160px">θA <b>${r.ta}°</b> · θB <b>${r.tb}°</b></span>
      </div>`).join('') +
      `<div class="app-hint" style="padding-top:8px">intensity = (b0 % 1000) / 1000 · bit = b1 &amp; 1 · θ = (b * 360) // 256, from SHA-256 of the input in 4-byte blocks.</div>`;
  };

  const derive = async () => {
    if (dead || !inputEl || !statusEl || !resultsEl) return;
    const text = inputEl.value;
    const mySeq = ++deriveSeq;
    statusEl.textContent = 'loading SVL core…';
    try {
      const ex = await ensureCore();
      // A newer Derive click may have started while the core was loading;
      // drop this stale run instead of overwriting the newer result.
      if (dead || mySeq !== deriveSeq) return;
      statusEl.textContent = 'deriving…';
      const bytes = new TextEncoder().encode(text);
      const inH = ex.qminsky_seed_alloc(bytes.length + 16);
      for (let i = 0; i < bytes.length; i++) ex.qminsky_seed_set(inH, i, bytes[i]);
      const outH = ex.qminsky_seed_alloc(16);
      ex.qminsky_seed_seed(inH, bytes.length, outH);
      const rows = [];
      for (let b = 0; b < 4; b++) {
        rows.push({
          b,
          ix: ex.qminsky_seed_get(outH, b * 4 + 0),
          bit: ex.qminsky_seed_get(outH, b * 4 + 1),
          ta: ex.qminsky_seed_get(outH, b * 4 + 2),
          tb: ex.qminsky_seed_get(outH, b * 4 + 3),
        });
      }
      render(rows);
      statusEl.textContent = `4 branches · ${bytes.length} input byte(s) · SVL wasm`;
    } catch (e) {
      statusEl.textContent = 'failed: ' + (e && e.message ? e.message : e);
    }
  };

  const app = {
    label: 'Seed', icon: '✦', defaultWidth: 720, defaultHeight: 460, baseMem: 1024,
    mount(body) {
      body.innerHTML = `
        <div style="height:100%;display:flex;flex-direction:column;min-height:0;background:var(--bg-2)">
          <div style="padding:10px 12px;border-bottom:1px solid var(--line);display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <span style="font-weight:600">✦ Seed</span>
            <span class="app-hint" style="flex:1 1 260px">deterministic four-branch seed derivation in SVL (SHA-256 core).</span>
          </div>
          <div style="padding:10px 12px;display:flex;gap:6px;align-items:center;flex:0 0 auto;flex-wrap:wrap">
            <input class="input" data-seed-input style="flex:1 1 340px;font-family:ui-monospace,monospace" placeholder="pid|starting_values|targets[:4]" aria-label="seed input" />
            <button class="btn primary" data-seed-run type="button">Derive</button>
          </div>
          <div style="padding:2px 12px 6px;flex:0 0 auto"><span data-seed-status class="app-hint">loading SVL core…</span></div>
          <div data-seed-results style="flex:1 1 auto;min-height:0;overflow:auto;padding:0 12px 12px"></div>
        </div>`;
      inputEl = body.querySelector('[data-seed-input]');
      inputEl.value = initial;
      statusEl = body.querySelector('[data-seed-status]');
      resultsEl = body.querySelector('[data-seed-results]');
      const run = body.querySelector('[data-seed-run]');
      run.addEventListener('click', derive);
      inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') derive(); });
      derive();
    },
    destroy() {
      dead = true;
      core = null;
      corePromise = null;
    },
  };
  return app;
}

function makeDefaultBrowserApp(opts = {}) {
  // The default Browser follows the settings: the interactive TinyBrowser SVL
  // shell, or the WASM-only transcript app when "SVL static" is selected.
  if (currentDefaultBrowser === 'static') return makeBrowserApp(opts);
  if (window.TinyBrowserApp) return makeRealBrowserApp(opts);
  return makeBrowserApp(opts);
}

function makeWorkgroupsApp(opts = {}) {
  // Direct same-origin iframe.  The workgroup app is a normal web app on this
  // origin, so embedding it gives the user real login/forms without relying on
  // the optional TinyBrowser engine (whose CDP bridge may be unavailable).
  let frameEl = null;
  let statusEl = null;
  let dead = false;
  const app = {
    label: 'Workgroups', icon: 'W', defaultWidth: 1040, defaultHeight: 720, baseMem: 512,
    mount(body) {
      body.innerHTML = `
        <div style="height:100%;display:flex;flex-direction:column;min-height:0;background:var(--bg-2)">
          <div style="padding:8px 12px;border-bottom:1px solid var(--line);display:flex;gap:8px;align-items:center;flex:0 0 auto;flex-wrap:wrap">
            <span style="font-weight:600">W Workgroups</span>
            <span class="app-hint" style="flex:1 1 340px">Workgroup server on :8765, proxied on :8000.</span>
            <span data-wg-status class="app-hint">loading…</span>
            <button class="btn tiny" data-wg-refresh type="button">Refresh</button>
          </div>
          <iframe data-wg-frame src="/wg.html?v=2" title="Workgroups"
                  style="flex:1 1 auto;width:100%;min-height:0;border:0;background:#fff"></iframe>
        </div>`;
      frameEl = body.querySelector('[data-wg-frame]');
      statusEl = body.querySelector('[data-wg-status]');
      const refresh = body.querySelector('[data-wg-refresh]');
      refresh.addEventListener('click', () => {
        if (!frameEl || dead) return;
        frameEl.src = '/wg.html?v=2&refresh=' + Date.now();
      });
      frameEl.addEventListener('load', () => {
        if (statusEl) statusEl.textContent = 'loaded';
      });
      frameEl.addEventListener('error', () => {
        if (statusEl) statusEl.textContent = 'failed to load /wg.html';
      });
    },
    destroy() {
      dead = true;
      frameEl = null;
      statusEl = null;
    },
  };
  return app;
}

const DESKTOP_APPS = [
  { name: 'terminal', label: 'Terminal', icon: '»' },
  { name: 'browser', label: 'Browser', icon: '◧' },
  { name: 'workgroups', label: 'Workgroups', icon: 'W', desc: 'create/join/manage workgroups' },
  { name: 'filemanager', label: 'Files', icon: '▤' },
  { name: 'sysinfo', label: 'Tasks', icon: '▦' },
  { name: 'qminsky', label: 'QMinSky', icon: '◆' },
  { name: 'nebula', label: 'Nebula', icon: '◍' },
  { name: 'retro', label: 'Retro Cluster', icon: '⚗' },
  { name: 'qnn', label: 'QNN Lab', icon: '◈' },
  { name: 'seed', label: 'Seed', icon: '✦' },
  { name: 'vault', label: 'Vault', icon: '▣' },
  { name: 'audit', label: 'Audit Ledger', icon: '◈' },
  { name: 'circuits', label: 'Circuit Studio', icon: '⌁' },
  { name: 'interference', label: 'Interference', icon: '◈' },
  { name: 'mission', label: 'Mission Runner', icon: '▦' },
  { name: 'chaos', label: 'Chaos Mode', icon: '✹' },
  { name: 'vault-cluster', label: 'Vault Cluster', icon: '⛓' },
  { name: 'qkd', label: 'QKD Chat', icon: '⚔' },
  { name: 'qkdlink', label: 'QKD Link', icon: '⚡' },
  { name: 'grover', label: 'Grover Race', icon: '⊕' },
  { name: 'snapshot', label: 'Snapshot Lab', icon: '☂' },
  { name: 'scheduler', label: 'Scheduler Lab', icon: '▦' },
  { name: 'selfheal', label: 'Self-Healing Console', icon: '🛠' },
  { name: 'collab', label: 'Collaborative Editor', icon: '🤝' },
  { name: 'vnc', label: 'VNC', icon: '🖥' },
  { name: 'nmap', label: 'Nmap', icon: '📡' },
  { name: 'cluster', label: 'Cluster', icon: '⬡' },
  { name: 'raft', label: 'Raft', icon: '⚖' },
];

const DESKTOP_GROUPS = [
  { label: 'System', appIds: ['workgroups', 'terminal', 'browser', 'filemanager', 'sysinfo', 'vnc', 'nmap'] },
  { label: 'Demos', appIds: ['chaos', 'vault-cluster', 'qkd', 'qkdlink', 'grover', 'snapshot', 'scheduler', 'selfheal', 'collab', 'cluster', 'raft'] },
  { label: 'Quantum', appIds: ['nebula', 'retro', 'qminsky', 'qnn', 'seed', 'vault', 'audit', 'circuits', 'interference', 'mission'] },
];

const START_GROUPS = [
  { id: 'demos', label: 'Demos', icon: '✹', appIds: ['chaos', 'vault-cluster', 'qkd', 'qkdlink', 'grover', 'snapshot', 'scheduler', 'selfheal', 'collab', 'cluster', 'raft'] },
  { id: 'quantum', label: 'Quantum', icon: '◈', appIds: ['nebula', 'retro', 'qminsky', 'qnn', 'seed', 'vault', 'audit', 'circuits', 'interference', 'mission'] },
  { id: 'network', label: 'Network', icon: '📡', appIds: ['ssh', 'nmap', 'vnc'] },
  { id: 'system', label: 'System', icon: '▦', appIds: ['terminal', 'calculator', 'browser', 'workgroups', 'browser-svl', 'browser-svl-static', 'editor', 'filemanager', 'sysinfo', 'sandbox', 'snake'] },
  { id: 'all', label: 'Apps', icon: '▤', appIds: [] },
];

/* Launcher curation: higher value floats to the front inside its category.
   This is menu priority, unrelated to process priority; ties keep catalog order. */
const LAUNCHER_VALUE = {
  // Demos: flagship labs first.
  chaos: 10, 'vault-cluster': 10, qkd: 10, 'qkdlink': 9, grover: 9,
  snapshot: 9, scheduler: 8, selfheal: 8, collab: 7, cluster: 4, raft: 4,
  // Quantum: workhorse and core platform first.
  retro: 10, vault: 10, audit: 10, circuits: 10, interference: 7, mission: 9, qminsky: 9,
  nebula: 6, qnn: 6, seed: 3,
  // Network: scanning/remote access ahead of the rest.
  nmap: 8, ssh: 7, vnc: 6,
  // System: daily drivers first.
  browser: 10, workgroups: 9, filemanager: 9, terminal: 8, 'browser-svl': 7, editor: 7,
  calculator: 6, sysinfo: 6, sandbox: 6, 'browser-svl-static': 4, snake: 3,
  // Installed/utilities.
  qmany: 5, job: 3, trainer: 3,
};

const launcherValue = (app) => LAUNCHER_VALUE[app.name] || 0;
const appsByValue = (apps) => apps.slice().sort((a, b) => launcherValue(b) - launcherValue(a));
const appButton = (d) => `<button class="start-app" data-app="${d.name}" type="button">
  <span class="sa-ico">${d.icon}</span>
  <span class="sa-t"><span class="sa-n">${esc(d.label)}</span><span class="sa-d">${esc(d.desc || '')}</span></span>
</button>`;

function desktopGroups() {
  const seen = new Set();
  const groups = DESKTOP_GROUPS.map((g) => {
    const apps = g.appIds.map((n) => DESKTOP_APPS.find((a) => a.name === n)).filter(Boolean);
    g.appIds.forEach((n) => seen.add(n));
    return { label: g.label, apps };
  });
  const extra = DESKTOP_APPS.filter((a) => !seen.has(a.name));
  if (extra.length) groups.push({ label: 'Installed', apps: extra });
  return groups;
}

appRegistry.set('terminal', {
  name: 'terminal', label: 'Terminal', icon: '»', kind: 'shell', priority: 0, baseMem: 900,
  desc: 'shell · qminsky commands',
  create: () => new Shell({ cwd: '/' }),
});
appRegistry.set('calculator', {
  name: 'calculator', label: 'Calculator', icon: '▤', kind: 'app', priority: 1, baseMem: 512,
  desc: 'arithmetic',
  create: makeCalculator,
});
appRegistry.set('browser', {
    name: 'browser', label: 'Browser', icon: '◧', kind: 'app', priority: 1, baseMem: 4096,
    desc: 'default browser · TinyBrowser engine · real clicks/typing/forms · SVL drawer',
    create: (opts) => makeDefaultBrowserApp(opts),
  });
  appRegistry.set('workgroups', {
    name: 'workgroups', label: 'Workgroups', icon: 'W', kind: 'app', priority: 1, baseMem: 2048,
    desc: 'create/join/manage workgroups',
    create: (opts) => makeWorkgroupsApp(opts),
  });
  appRegistry.set('browser-svl', {
    name: 'browser-svl', label: 'Browser (SVL)', icon: '◧', kind: 'app', priority: 2, baseMem: 4096,
    desc: 'SVL transcript drawer · TinyBrowser engine · real clicks/typing/forms · new window',
    create: (opts) => makeRealBrowserApp(opts),
  });
  appRegistry.set('browser-svl-static', {
    name: 'browser-svl-static', label: 'Browser (SVL static)', icon: '◧', kind: 'app', priority: 3, baseMem: 4096,
    desc: 'SVL/WASM transcript only · no TinyBrowser engine',
    create: (opts) => makeBrowserApp(opts),
  });
  appRegistry.set('ssh', {
    name: 'ssh', label: 'SSH', icon: '⏣', kind: 'app', priority: 1, baseMem: 1024,
    desc: 'interactive shell over ssh',
    create: (opts) => makeSSHApp(opts),
  });
  appRegistry.set('nmap', {
    name: 'nmap', label: 'Nmap', icon: '📡', kind: 'app', priority: 1, baseMem: 2048,
    desc: 'network scan via real nmap (host) + SVL core (wasm)',
    create: (opts) => makeNmapApp(opts),
  });
appRegistry.set('vnc', {
    name: 'vnc', label: 'VNC', icon: '🖥', kind: 'app', priority: 1, baseMem: 2048,
    desc: 'view a remote desktop (SVL RFB client)',
    create: (opts) => makeVncApp(opts),
  });
appRegistry.set('editor', {
  name: 'editor', label: 'Editor', icon: '▧', kind: 'app', priority: 1, baseMem: 2048,
  desc: 'text files',
  create: (opts) => makeEditor(opts),
});
appRegistry.set('filemanager', {
  name: 'filemanager', label: 'Files', icon: '▤', kind: 'app', priority: 1, baseMem: 1536,
  desc: 'virtual filesystem',
  create: (opts) => makeFileManager(opts),
});
appRegistry.set('sysinfo', {
  name: 'sysinfo', label: 'Tasks', icon: '▦', kind: 'app', priority: 1, baseMem: 2048,
  desc: 'processes · scheduler',
  create: makeSysInfo,
});
appRegistry.set('snake', {
  name: 'snake', label: 'Snake', icon: '▭', kind: 'app', priority: 1, baseMem: 1024,
  desc: 'arcade',
  create: makeSnake,
});
appRegistry.set('qminsky', {
  name: 'qminsky', label: 'QMinSky', icon: '◆', kind: 'app', priority: 1, baseMem: 4096,
  desc: 'qsim · branch table · registers',
  create: makeQMinSky,
});
appRegistry.set('retro', {
  name: 'retro', label: 'Retro Cluster', icon: '⚗', kind: 'app', priority: 1, baseMem: 4096,
  desc: 'qdozer workhorse · fork pool · routes',
  create: () => (window.makeRetroApp ? window.makeRetroApp() : null),
});
appRegistry.set('nebula', {
  name: 'nebula', label: 'Nebula', icon: '◍', kind: 'app', priority: 1, baseMem: 3072,
  desc: 'live 3D state field · orbit · collapse',
  create: () => (window.makeNebulaApp ? window.makeNebulaApp() : null),
});
appRegistry.set('interference', {
  name: 'interference', label: 'Interference', icon: '◈', kind: 'app', priority: 1, baseMem: 2048,
  desc: 'grating × marker · live statevector',
  create: () => (window.makeInterferenceApp ? window.makeInterferenceApp() : null),
});
function makeJobApp(spec) {
  const app = {
    label: 'Job', icon: '▦', defaultWidth: 340, defaultHeight: 190, baseMem: 512,
    mount(body) {
      body.innerHTML = `<div style="padding:12px;font:11px var(--mono);color:var(--text)">
        <div style="font-weight:600" data-job-name></div>
        <div style="height:8px;background:#12242c;margin:8px 0;border-radius:4px;overflow:hidden">
          <i style="display:block;height:100%;width:0;background:var(--cyan)"></i></div>
        <div data-job-meta></div></div>`;
      const p = app.proc;
      const name = body.querySelector('[data-job-name]');
      const fill = body.querySelector('i');
      const meta = body.querySelector('[data-job-meta]');
      const render = () => {
        const w = p && p.work;
        if (!w) return;
        name.textContent = p.name;
        fill.style.width = Math.round((1 - w.left / w.units) * 100) + '%';
        meta.textContent = `${w.done}/${w.units} units · ${w.cpu} cpu${w.claim ? ' · ' + w.claim : ''} · deadline ${w.deadline}${w.finished ? ' · done @' + w.finished : (w.missed ? ' · MISSED' : '')}`;
      };
      render();
      this.timer = setInterval(render, 250);
    },
    destroy() { if (this.timer) clearInterval(this.timer); },
  };
  return app;
}

appRegistry.set('job', {
  name: 'job', label: 'Job', icon: '▦', kind: 'job', priority: 2, baseMem: 512,
  desc: 'scheduled work unit',
  create: (opts) => makeJobApp(opts && opts.spec),
});
function makeTrainerApp() {
  const app = {
    label: 'Trainer', icon: '∑', defaultWidth: 420, defaultHeight: 240, baseMem: 2048,
    mount(body) {
      body.innerHTML = `<div style="padding:12px;font:11px var(--mono);color:var(--text)">
        <div data-tr-title style="font-weight:600"></div>
        <div data-tr-spark style="color:#6fd3ff;font:12px monospace;letter-spacing:0;line-height:1;margin:8px 0;white-space:pre"></div>
        <div data-tr-meta style="color:var(--dim)"></div></div>`;
      const p = app.proc;
      const titleEl = body.querySelector('[data-tr-title]');
      const sparkEl = body.querySelector('[data-tr-spark]');
      const metaEl = body.querySelector('[data-tr-meta]');
      const draw = () => {
        const st = p && p.train;
        if (!st) return;
        titleEl.textContent = `trainer · ${st.step}/${st.budget} steps · ${st.layers} layers`;
        const h = st.history.slice(-46);
        let line = '';
        if (h.length) {
          const lo = Math.min(...h), hi = Math.max(...h);
          const chars = ' .:-=+*#%@';
          for (const v of h) {
            const u = hi > lo ? (v - lo) / (hi - lo) : 0;
            line += chars[Math.min(chars.length - 1, Math.floor((1 - u) * (chars.length - 1)))];
          }
        }
        sparkEl.textContent = line || '(no dispatched steps yet)';
        metaEl.textContent = `loss ${st.loss == null ? '—' : st.loss.toFixed(4)} · acc ${st.acc == null ? '—' : (st.acc * 100).toFixed(1) + '%'} · ticks ${st.ticks}` +
          (p.work ? ` · ${p.work.done}/${p.work.units} units` : '');
      };
      draw();
      this.timer = setInterval(draw, 200);
    },
    destroy() { if (this.timer) clearInterval(this.timer); },
    onTick(proc, rec) {
      const st = proc.train;
      if (!st) return true;
      st.ticks += 1;
      let last = null;
      for (let i = 0; i < st.perTick && st.step < st.budget; i++) {
        last = st.tr.step();
        st.step += 1;
        if (last) {
          st.loss = last.loss;
          st.history.push(last.loss);
          if (st.loss <= st.target && !st.hit) st.hit = st.step;
        }
      }
      st.acc = st.tr.accuracy();
      if (st.step >= st.budget || st.hit) return false;
      return true;
    },
  };
  return app;
}

appRegistry.set('trainer', {
  name: 'trainer', label: 'Trainer', icon: '∑', kind: 'app', priority: 3, baseMem: 2048,
  desc: 'real gradient steps advanced by the scheduler',
  create: makeTrainerApp,
});
appRegistry.set('qmany', {
  name: 'qmany', label: 'Control Plane', icon: '◈', kind: 'app', priority: 1, baseMem: 6144,
  desc: 'many-body register · entropy · receipts',
  create: () => QMany.makeApp(),
});
appRegistry.set('qnn', {
  name: 'qnn', label: 'QNN Lab', icon: '◈', kind: 'app', priority: 1, baseMem: 3072,
  desc: '2-qubit variational classifier · parameter-shift gradients',
  create: makeQNN,
});
appRegistry.set('seed', {
  name: 'seed', label: 'Seed', icon: '✦', kind: 'app', priority: 1, baseMem: 1024,
  desc: 'deterministic four-branch seed derivation (SVL wasm)',
  create: (opts) => makeSeedApp(opts),
});
appRegistry.set('vault', {
    name: 'vault', label: 'Vault', icon: '▣', kind: 'app', priority: 1, baseMem: 4096,
    desc: 'self-healing erasure-coded storage · h86v2 certificates · BB84/QKD keys',
    create: (opts) => (window.makeVault ? makeVault(opts) : null)
});
appRegistry.set('audit', {
  name: 'audit', label: 'Audit Ledger', icon: '◈', kind: 'app', priority: 1, baseMem: 2048,
  desc: 'hash-chained receipts · independent verifier · tamper drills · file bindings',
  create: (opts) => (window.makeAuditApp ? makeAuditApp(opts) : null)
});
appRegistry.set('sandbox', {
  name: 'sandbox', label: 'App Sandbox', icon: '⬢', kind: 'app', priority: 1, baseMem: 4096,
  desc: 'third-party apps in an iframe jail · manifest capabilities · operator consent · receipted denials',
  create: (opts) => (window.makeSandboxApp ? window.makeSandboxApp(opts) : null)
});
appRegistry.set('circuits', {
  name: 'circuits', label: 'Circuit Studio', icon: '⌁', kind: 'app', priority: 1, baseMem: 3072,
  desc: 'classical statevector · Grover search · Bloch spheres · receipts',
  create: (opts) => (window.makeCircuitApp ? window.makeCircuitApp(opts) : null)
});
appRegistry.set('mission', {
  name: 'mission', label: 'Mission Runner', icon: '▦', kind: 'app', priority: 1, baseMem: 4096,
  desc: 'audit → circuit → vault → independent verification',
  create: (opts) => (window.makeMissionApp ? window.makeMissionApp(opts) : null)
});
appRegistry.set('chaos', {
  name: 'chaos', label: 'Chaos Mode', icon: '✹', kind: 'app', priority: 1, baseMem: 3072,
  desc: 'real vault faults · ledger drills · repair/reconstruct/rotate · independent verify',
  create: (opts) => (window.makeChaosApp ? window.makeChaosApp(opts) : null)
});
appRegistry.set('vault-cluster', {
  name: 'vault-cluster', label: 'Vault Cluster', icon: '⛓', kind: 'app', priority: 1, baseMem: 4096,
  desc: 'four nodes · AES-256-GCM · Reed-Solomon 2+2 · kill/recover · key rotation',
  create: (opts) => (window.makeVaultClusterApp ? window.makeVaultClusterApp(opts) : null)
});
appRegistry.set('qkd', {
  name: 'qkd', label: 'QKD Chat', icon: '⚔', kind: 'app', priority: 1, baseMem: 3072,
  desc: 'simulated BB84 · real AES-256-GCM · Eve toggle · key rotation · old-key rejection',
  create: (opts) => (window.makeQkdApp ? window.makeQkdApp(opts) : null)
});
appRegistry.set('qkdlink', {
  name: 'qkdlink', label: 'QKD Link', icon: '⚡', kind: 'app', priority: 1, baseMem: 3072,
  desc: 'BB84 over windows or the host relay · Eve intercept · locally derived AES-256-GCM key · encrypted messages',
  create: (opts) => (window.makeQkdLinkApp ? window.makeQkdLinkApp(opts) : null)
});
appRegistry.set('grover', {
  name: 'grover', label: 'Grover Race', icon: '⊕', kind: 'app', priority: 1, baseMem: 2048,
  desc: 'exact statevector amplitude amplification · step/run vs linear search',
  create: (opts) => (window.makeGroverLabApp ? window.makeGroverLabApp(opts) : null)
});
appRegistry.set('snapshot', {
  name: 'snapshot', label: 'Snapshot Lab', icon: '☂', kind: 'app', priority: 1, baseMem: 3072,
  desc: 'filesystem + audit export · manifest hash · per-file SHA-256 · isolated restore · install',
  create: (opts) => (window.makeSnapshotApp ? window.makeSnapshotApp(opts) : null)
});
appRegistry.set('scheduler', {
  name: 'scheduler', label: 'Scheduler Lab', icon: '▦', kind: 'app', priority: 1, baseMem: 2048,
  desc: 'FCFS · SJF · priority · round-robin · Gantt · metrics · same-workload comparison',
  create: (opts) => (window.makeSchedulerLabApp ? window.makeSchedulerLabApp(opts) : null)
});
appRegistry.set('selfheal', {
  name: 'selfheal', label: 'Self-Healing Console', icon: '🛠', kind: 'app', priority: 1, baseMem: 3072,
  desc: 'watchdog · protected files · fault injection · baseline restore · independent re-hash · audit receipt',
  create: (opts) => (window.makeSelfHealApp ? window.makeSelfHealApp(opts) : null)
});
appRegistry.set('collab', {
  name: 'collab', label: 'Collaborative Editor', icon: '🤝', kind: 'app', priority: 1, baseMem: 2048,
  desc: 'local tabs + host relay · live presence across sessions · shared text · SHA-256 convergence',
  create: (opts) => (window.makeCollabApp ? window.makeCollabApp(opts) : null)
});

/* ================================================================ boot UI */
const DESKTOP_LAYOUT_KEY = 'qminsky_desktop_icons_v1';
const ICON_W = 96;
const ICON_H = 92;
let desktopLayoutCache = null;
let desktopIconWired = false;
let desktopDrag = null;
let suppressDesktopClick = false;
let desktopMenuEl = null;

function loadDesktopLayout() {
  if (desktopLayoutCache) return desktopLayoutCache;
  let data = null;
  try { data = JSON.parse(localStorage.getItem(DESKTOP_LAYOUT_KEY) || 'null'); } catch (e) { data = null; }
  const layout = { v: 1, positions: {}, hidden: {}, removed: [] };
  const cleanMap = (src) => {
    const out = {};
    if (!src || typeof src !== 'object') return out;
    for (const [k, v] of Object.entries(src)) {
      if (Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && isFinite(n))) out[k] = [v[0], v[1]];
    }
    return out;
  };
  if (data && data.v === 1) {
    Object.assign(layout.positions, cleanMap(data.positions));
    Object.assign(layout.hidden, cleanMap(data.hidden));
    if (Array.isArray(data.removed)) layout.removed = data.removed.filter((k) => typeof k === 'string');
  }
  desktopLayoutCache = layout;
  return layout;
}

function saveDesktopLayout() {
  try { localStorage.setItem(DESKTOP_LAYOUT_KEY, JSON.stringify(loadDesktopLayout())); }
  catch (e) { console.warn('qminsky: desktop layout save failed', e); }
}

function desktopAppList() {
  const out = [];
  for (const g of desktopGroups()) {
    for (const a of g.apps || []) if (a && !out.some((x) => x.name === a.name)) out.push(a);
  }
  return out;
}

function defaultDesktopPositions(apps, w, h) {
  const n = apps.length;
  const margin = 8, top = 56;
  const minCellW = 96, maxCellW = 124;
  const minCellH = 92, maxCellH = 104;
  let best = null;
  const maxCols = Math.max(1, Math.min(8, Math.floor((w - margin * 2) / minCellW)));
  for (let cols = Math.min(maxCols, n); cols >= 1; cols--) {
    const rows = Math.ceil(n / cols);
    const cellW = Math.min(maxCellW, (w - margin * 2) / cols);
    const cellH = Math.min(maxCellH, (h - top - margin) / rows);
    if (cellW < minCellW || cellH < minCellH) continue;
    best = { cols, rows, cellW, cellH };
    break;
  }
  if (!best) best = { cols: 1, rows: n, cellW: Math.min(maxCellW, w - margin * 2), cellH: maxCellH };
  const positions = {};
  apps.forEach((a, i) => {
    const col = i % best.cols;
    const row = Math.floor(i / best.cols);
    positions[a.name] = [Math.round(margin + col * best.cellW), Math.round(top + row * best.cellH)];
  });
  return positions;
}

function clampDesktopPos(pos, w, h, iw, ih) {
  const maxX = Math.max(4, w - iw - 4);
  const maxY = Math.max(4, h - ih - 4);
  const x = Math.max(4, Math.min(maxX, Math.round(pos[0])));
  const y = Math.max(4, Math.min(maxY, Math.round(pos[1])));
  return [x, y];
}

function rectsOverlap(a, b, aw, bw) {
  return !(a[0] + aw <= b[0] || b[0] + aw <= a[0] || a[1] + bw <= b[1] || b[1] + bw <= a[1]);
}

function assignDesktopPositions(apps, layout, w, h) {
  const defaults = defaultDesktopPositions(apps, w, h);
  const placed = new Map();
  const occupied = [];
  for (const a of apps) {
    const p = layout.positions[a.name];
    if (p) {
      const q = clampDesktopPos(p, w, h, ICON_W, ICON_H);
      placed.set(a.name, q);
      occupied.push(q);
    }
  }
  for (const a of apps) {
    if (placed.has(a.name)) continue;
    let slot = defaults[a.name] || [12, 96];
    for (const p of Object.values(defaults)) {
      if (!occupied.some((q) => rectsOverlap(p, q, ICON_W, ICON_H))) { slot = p; break; }
    }
    placed.set(a.name, slot);
    occupied.push(slot);
  }
  return placed;
}

function selectDesktopIcon(icon) {
  const el = $('#desktopIcons');
  if (!el) return;
  for (const other of el.querySelectorAll('.desktop-icon.selected')) if (other !== icon) other.classList.remove('selected');
  icon.classList.add('selected');
}

function clearDesktopSelection() {
  const el = $('#desktopIcons');
  if (!el) return;
  for (const icon of el.querySelectorAll('.desktop-icon.selected')) icon.classList.remove('selected');
}

function removeDesktopIcon(app) {
  const el = $('#desktopIcons');
  const icon = el ? Array.from(el.querySelectorAll('.desktop-icon')).find((i) => i.dataset.app === app) : null;
  const layout = loadDesktopLayout();
  const x = icon ? parseFloat(icon.style.left) || 0 : 0;
  const y = icon ? parseFloat(icon.style.top) || 0 : 0;
  if (!layout.removed.includes(app)) layout.removed.push(app);
  layout.hidden[app] = [x, y];
  layout.positions[app] = [x, y];
  if (icon) icon.remove();
  saveDesktopLayout();
  const def = appRegistry.get(app) || { label: app };
  toast(`Removed ${def.label} from desktop`, 'ok');
}

function restoreDesktopIcons() {
  const layout = loadDesktopLayout();
  if (!layout.removed.length) return;
  for (const app of layout.removed) {
    const p = layout.hidden[app] || layout.positions[app];
    if (p) layout.positions[app] = p;
  }
  layout.hidden = {};
  layout.removed = [];
  saveDesktopLayout();
  buildDesktopIcons();
  toast('Hidden icons restored', 'ok');
}

function resetDesktopLayout() {
  const layout = loadDesktopLayout();
  layout.positions = {};
  layout.hidden = {};
  layout.removed = [];
  saveDesktopLayout();
  buildDesktopIcons();
  toast('Icon layout reset', 'ok');
}

function hideDesktopMenu() {
  if (!desktopMenuEl) return;
  desktopMenuEl.hidden = true;
  desktopMenuEl.remove();
  desktopMenuEl = null;
}

function showDesktopMenu(x, y, items) {
  hideDesktopMenu();
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  for (const it of items) {
    if (it.separator) {
      const d = document.createElement('div');
      d.className = 'sep';
      menu.appendChild(d);
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = it.label;
    if (it.danger) b.classList.add('danger');
    if (it.disabled) b.disabled = true;
    b.addEventListener('click', () => {
      hideDesktopMenu();
      if (it.action) it.action();
    });
    menu.appendChild(b);
  }
  document.body.appendChild(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - r.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - r.height - 8))}px`;
  desktopMenuEl = menu;
}

function desktopMenuItems() {
  const layout = loadDesktopLayout();
  const items = [];
  if (layout.removed.length) {
    items.push({ label: `Restore hidden icons (${layout.removed.length})`, action: restoreDesktopIcons });
    items.push({ separator: true });
  }
  items.push({ label: 'Reset icon layout', action: resetDesktopLayout });
  return items;
}

function wireDesktopIconEvents() {
  if (desktopIconWired) return;
  const el = $('#desktopIcons');
  if (!el) return;
  desktopIconWired = true;

  el.addEventListener('click', (e) => {
    hideAppHelp();
    const removeEl = e.target.closest('[data-remove]');
    if (removeEl) {
      e.stopPropagation();
      removeDesktopIcon(removeEl.dataset.remove);
      return;
    }
    const icon = e.target.closest('.desktop-icon');
    if (!icon) { clearDesktopSelection(); return; }
    if (suppressDesktopClick) { suppressDesktopClick = false; return; }
    selectDesktopIcon(icon);
    launch(icon.dataset.app);
  });

  el.addEventListener('pointerover', (e) => {
    const icon = e.target.closest('.desktop-icon');
    if (!icon) return;
    if (e.relatedTarget && icon.contains(e.relatedTarget)) return;
    const timer = setTimeout(() => {
      if (appHelpAnchor === icon) return;
      showAppHelp(icon.dataset.app, icon);
    }, 600);
    appHelpTimer = timer;
  });

  el.addEventListener('pointerout', (e) => {
    const icon = e.target.closest('.desktop-icon');
    if (!icon) return;
    if (e.relatedTarget && icon.contains(e.relatedTarget)) return;
    clearTimeout(appHelpTimer);
    appHelpTimer = 0;
    if (appHelpAnchor === icon) hideAppHelp();
  });

  el.addEventListener('focusin', (e) => {
    const icon = e.target.closest('.desktop-icon');
    if (!icon) return;
    showAppHelp(icon.dataset.app, icon);
  });

  el.addEventListener('focusout', (e) => {
    const icon = e.target.closest('.desktop-icon');
    if (!icon) return;
    if (e.relatedTarget && icon.contains(e.relatedTarget)) return;
    hideAppHelp();
  });

  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('[data-remove]')) return;
    const icon = e.target.closest('.desktop-icon');
    if (!icon) return;
    hideAppHelp();
    suppressDesktopClick = false;
    desktopDrag = {
      pointerId: e.pointerId,
      icon,
      app: icon.dataset.app,
      startX: e.clientX,
      startY: e.clientY,
      originX: parseFloat(icon.style.left) || 0,
      originY: parseFloat(icon.style.top) || 0,
      moved: false,
      iw: icon.offsetWidth,
      ih: icon.offsetHeight,
    };
    try { icon.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
    icon.classList.add('dragging');
    selectDesktopIcon(icon);
  });

  el.addEventListener('pointermove', (e) => {
    if (!desktopDrag || e.pointerId !== desktopDrag.pointerId) return;
    const dx = e.clientX - desktopDrag.startX;
    const dy = e.clientY - desktopDrag.startY;
    if (!desktopDrag.moved && Math.hypot(dx, dy) > 4) desktopDrag.moved = true;
    if (!desktopDrag.moved) return;
    const x = desktopDrag.originX + dx - el.scrollLeft;
    const y = desktopDrag.originY + dy - el.scrollTop;
    const maxX = Math.max(4, el.clientWidth - desktopDrag.iw - 4);
    const maxY = Math.max(4, Math.min(el.clientHeight, el.scrollHeight) - desktopDrag.ih - 4);
    desktopDrag.icon.style.left = `${Math.max(4, Math.min(maxX, Math.round(x)))}px`;
    desktopDrag.icon.style.top = `${Math.max(4, Math.min(maxY, Math.round(y)))}px`;
  });

  const endDesktopDrag = (e) => {
    if (!desktopDrag || e.pointerId !== desktopDrag.pointerId) return;
    const { icon, moved, app } = desktopDrag;
    desktopDrag = null;
    icon.classList.remove('dragging');
    try { icon.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    if (moved) {
      const layout = loadDesktopLayout();
      layout.positions[app] = [parseFloat(icon.style.left) || 0, parseFloat(icon.style.top) || 0];
      saveDesktopLayout();
      suppressDesktopClick = true;
    }
  };
  el.addEventListener('pointerup', endDesktopDrag);
  el.addEventListener('pointercancel', endDesktopDrag);

  el.addEventListener('contextmenu', (e) => {
    const icon = e.target.closest('.desktop-icon');
    e.preventDefault();
    if (icon) {
      const app = icon.dataset.app;
      const def = appRegistry.get(app) || { label: app };
      showDesktopMenu(e.clientX, e.clientY, [
        { label: `Open ${def.label}`, action: () => launch(app) },
        { separator: true },
        { label: 'Remove from desktop', danger: true, action: () => removeDesktopIcon(app) },
      ]);
    } else {
      showDesktopMenu(e.clientX, e.clientY, desktopMenuItems());
    }
  });

  el.addEventListener('keydown', (e) => {
    const icon = e.target.closest('.desktop-icon');
    if (!icon) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      hideAppHelp();
      launch(icon.dataset.app);
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      hideAppHelp();
      removeDesktopIcon(icon.dataset.app);
    }
  });

  el.addEventListener('scroll', hideDesktopMenu, { passive: true, capture: true });

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const layout = loadDesktopLayout();
      let changed = false;
      for (const icon of el.querySelectorAll('.desktop-icon')) {
        const p = clampDesktopPos(
          [parseFloat(icon.style.left) || 0, parseFloat(icon.style.top) || 0],
          el.scrollWidth, el.scrollHeight, icon.offsetWidth, icon.offsetHeight
        );
        const left = `${p[0]}px`, top = `${p[1]}px`;
        if (icon.style.left !== left) { icon.style.left = left; changed = true; }
        if (icon.style.top !== top) { icon.style.top = top; changed = true; }
        layout.positions[icon.dataset.app] = p;
      }
      if (changed) saveDesktopLayout();
    }, 120);
  });

  document.addEventListener('pointerdown', (e) => {
    if (desktopMenuEl && !desktopMenuEl.contains(e.target)) hideDesktopMenu();
    hideAppHelp();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { hideDesktopMenu(); hideAppHelp(); }
  });
  window.addEventListener('resize', () => { hideAppHelp(); hideDesktopMenu(); });
}

/* Per-app help: one source of truth for the desktop tooltip (what it does,
   what it proves, how to use) and the in-app ? panel, which also appends any
   app-specific sections. Entries are what / proves / how plus optional
   [heading, text] sections. */
const APP_HELP = {
  'terminal': {
    what: "A terminal for QMinSky OS: commands, pipelines, redirection, background jobs, a Pyodide Python runtime, pip, git, fetch, and the qsim/qminsky shell commands.",
    proves: "It proves the OS exposes a real command surface with persistent files and installed programs in the browser, not just a static prompt. It is a browser VM; it does not claim host access or hardware performance.",
    how: "Open Terminal and type a command, then press Enter. Run help for commands, ls to browse, qsim for one scheduler tick, python for Pyodide, and pip install for packages. Use > file to redirect and | to pipe.",
    sections: [
      ["What it is", "The shell/userspace front end for the QMinSky OS: a virtual filesystem, command registry, job control, pipelines, and optional Pyodide Python."],
      ["What it proves", "That commands, redirection, pipes, background jobs, installed console scripts, and a Python runtime all run in the browser against the same VFS and audit surface."],
      ["First commands", "help (command list), ls (browse), cat (read), qsim (one tick and marginals), ps/top (processes), python -c \"print('hello')\", pip install <package>, git init/commit, fetch <url>, and qgrep quantum."],
      ["Persistence and limits", "Files and installed commands persist in this browser profile (localStorage/IndexedDB). Pyodide/pip need network on first use and support Pyodide-compatible packages. It is not a host shell, and it makes no timing/energy claim."],
    ],
  },
  'calculator': {
    what: "A basic arithmetic calculator with an expression history.",
    proves: "It proves the window/input/eval path works in the desktop; it is not a scientific or arbitrary-precision calculator.",
    how: "Click the keys or type an expression and press Enter; the display shows the result and expression history.",
  },
  'browser': {
    what: "The default browser: a TinyBrowser engine with tabs, an address bar, links, forms, and an SVL transcript drawer.",
    proves: "It proves the desktop can run a browser-shaped app with tab isolation and inspectable page/action events. It is not a claim of full Chrome/Firefox compatibility.",
    how: "Type a URL or search and press Enter; click links and fill forms. Use the SVL drawer to inspect page and action transcripts. Ctrl+T/Ctrl+W manage tabs.",
    sections: [
      ["What it is", "A browser app over the TinyBrowser engine: tab strip, navigation, bookmarks, forms, and an SVL event drawer."],
      ["What it proves", "That the desktop can host interactive browsing with per-tab state and a replayable event transcript."],
      ["Use it", "Enter a URL or search, open links, fill forms, and switch tabs with Ctrl+T/Ctrl+W. Open the SVL drawer to inspect page/action events."],
      ["Limits", "It is a small engine, not a full browser; it does not claim compatibility with every site, extension, or browser API."],
    ],
  },
  'workgroups': {
    what: "An SSO-style workgroup app: sign in, create/join a group, approve/revoke members, and open shared files or tasks.",
    proves: "It proves the host workgroup service, roles, join approval, and revocation work from inside the OS via /wg.html. It is not a full enterprise identity provider.",
    how: "Launch Workgroups, sign in with a QMS account, create or join a group, approve requests as owner/admin, and open shared content. See docs/workgroups.md for the full API and limits.",
    sections: [
      ["What it is", "An embedded workgroup dashboard backed by the host SSO/workgroup service and SVL kernel."],
      ["What it proves", "That account login, group creation, join requests, approval/revocation, and member roles work end to end from the OS."],
      ["Use it", "Sign in, create or discover a group, request to join, have an owner/admin approve, then open shared files/tasks."],
      ["Limits", "Sessions are in-memory and sign out on restart; it is a demo service, not a full IdP. It depends on the host workgroup server."],
    ],
  },
  'browser-svl': {
    what: "Same browsing controls as the default browser, with a persistent SVL transcript drawer of page and action events.",
    proves: "It proves the TinyBrowser engine can expose a reproducible event transcript alongside live interaction.",
    how: "Browse as usual, then open the SVL drawer; inspect page/action events and use the transcript for debugging.",
  },
  'browser-svl-static': {
    what: "A static SVL/WASM transcript browser: inspect recorded page and action transcripts without the live TinyBrowser engine.",
    proves: "It proves recorded browser sessions can be inspected as data, independent of a live engine.",
    how: "Load or choose a transcript, then inspect the page/action events. It is a viewer, not a browser.",
  },
  'ssh': {
    what: "An interactive SSH client to a host, bridged by the local SSH server on port 8001.",
    proves: "It proves a remote shell can be bridged into the desktop over a WebSocket with an optional key file. It does not claim a particular SSH server or host credential store.",
    how: "Enter user@host:port and an optional key file, press Connect, then type commands. Disconnect to close. Only connect to systems you administer or are authorized to use.",
    sections: [
      ["What it is", "A WebSocket SSH bridge plus a terminal view inside the OS."],
      ["What it proves", "That a remote interactive session can be carried into the browser and typed back to the host."],
      ["Connect", "Enter the target, optional key, and Connect. The status line shows connected/closed/errors."],
      ["Safety and limits", "Use only authorized hosts. The bridge depends on the local SSH server on port 8001; it does not provide host key verification or a credential vault."],
    ],
  },
  'nmap': {
    what: "A network scanner that runs real nmap on the host and parses results in the SVL core.",
    proves: "It proves a scan workflow from target/ports/flags to device/port results, including service/version detection when selected. It is not a claim that every network is reachable or that every port is scanned.",
    how: "Enter targets and ports, choose mode/timing/flags, run, and read device cards. Scan only systems you are authorized to test. Use -sn for ping-only or -p for specific ports.",
    sections: [
      ["What it is", "A browser UI around the host nmap binary, with an SVL parser for device/port results."],
      ["What it proves", "That scan options can be collected in the UI, sent to the host scanner, and rendered as device cards and port tables."],
      ["Run a scan", "Enter targets/ports, choose mode/timing and optional flags, run, and read the status line plus device cards. Use -sn for ping-only or -p for specific ports."],
      ["Safety and limits", "Scan only systems you are authorized to test. Results depend on the host nmap install, network reachability, and selected flags; not every port/protocol is covered."],
    ],
  },
  'vnc': {
    what: "A VNC/RFB client that connects to a remote desktop and renders its framebuffer in a canvas.",
    proves: "It proves a remote desktop session can be viewed and driven from the browser through an RFB/WASM client. It is not a claim about every VNC server or authentication method.",
    how: "Enter host/port and password, connect, then use the canvas. Disconnect to end. Use only systems you are authorized to access.",
    sections: [
      ["What it is", "An RFB client in WASM with a canvas view and mouse/keyboard input."],
      ["What it proves", "That a remote framebuffer can be received, decoded, and rendered interactively in the browser."],
      ["Connect", "Enter host/port and password, connect, then use the canvas. Disconnect to end the session."],
      ["Safety and limits", "Use only authorized systems. It depends on the VNC server and the bundled RFB/WASM client; it does not claim every authentication or encoding path."],
    ],
  },
  'editor': {
    what: "A minimal text editor for creating and editing files in the virtual filesystem.",
    proves: "It proves the VFS edit/save path and dirty-state handling; it is not a full code IDE.",
    how: "Open or create a file, edit, and save with Ctrl+S or the Save button. Changes persist in the browser profile.",
  },
  'filemanager': {
    what: "A file browser for the virtual filesystem: browse, create folders, rename/open/edit files, and inspect vault shards/manifests.",
    proves: "It proves the virtual filesystem browser and preview paths, including /vault metadata that never contains plaintext or keys.",
    how: "Use the path/list controls, New folder, and Refresh; select a file to preview and Open in editor. Vault entries show a lock and can open in Vault.",
  },
  'sysinfo': {
    what: "Task manager: processes, scheduler decisions, qminsky registers, and resource use.",
    proves: "It proves the live process table and last scheduler/register state are observable from a desktop app.",
    how: "Watch the process table and scheduler cards; Refresh updates; kill only processes you own or are allowed to kill. The branch table shows the last qsim marginals and selection.",
  },
  'snake': {
    what: "The classic arcade snake game.",
    proves: "It proves canvas input/game loop/score behavior in the desktop; it is entertainment, not a benchmark.",
    how: "Use arrow keys/WASD or on-screen buttons; eat food, avoid walls and yourself. Restart after game over.",
  },
  'qminsky': {
    what: "The live qsim/qminsky scheduler panel: batched SVL qsim marginals, a 4xregister machine, branch table, and process dispatch.",
    proves: "It proves the compiled qminsky_qsim_batch.wasm computes marginals and the register machine advances through its program, with measured bits driving dispatch. It is a classical statevector simulation, not hardware, and makes no timing/energy claim.",
    how: "Open QMinSky and watch the field, branch table, and registers tick. Use the shell qsim commands or the panel controls to step/run, inspect the last branch table, and read the register trace.",
    sections: [
      ["What it is", "The live scheduler view: a batched SVL qsim, the qminsky 4xregister machine, a branch table, and process dispatch."],
      ["What it proves", "That the compiled kernel and register machine are real and observable: marginals feed thresholds/bits, the program advances, and the selected process is shown."],
      ["What to watch", "The field/branch table, the register step/PC, call counters, and the last selected pid. Dual-bank mode shows A/B calls, dt, and dispatch."],
      ["Limits", "Classical statevector simulation, not hardware; no timing/energy/hardware claim. The register is a small control plane, not a full CPU."],
    ],
  },
  'retro': {
    what: "Retro Cluster: a UI for retrosynthesis route search on the qdozer cluster, with portfolio, bench, and a live worker constellation.",
    proves: "It proves the cluster route-search workflow and independent second-worker verification when enabled; routes/precursors come from the cluster's qdozer 2.1.0 template library and RDKit coordinates. The browser does not compute retrosynthesis locally.",
    how: "Start the qdozer cluster (make qdozer or python cluster/qdozer_cluster.py), wait for the template/worker count, paste a SMILES or click a molecule, choose a budget, keep verify on, and press Solve. Use Portfolio/Bench/Constellation for batches, scaling, and topology.",
    sections: [
      ["What it is", "A retrosynthesis client for the qdozer cluster: solve one route, run a portfolio, benchmark serial-vs-parallel, and inspect worker/library topology."],
      ["What it proves", "That route search, fork-worker execution, independent second-worker verification, portfolio results, and benchmark scaling work through the cluster. It does not compute retrosynthesis locally."],
      ["Before you start", "Start the qdozer cluster and wait until the header shows the template count and worker processes. If it is down, the app shows cluster unreachable and keeps polling; it will not invent routes."],
      ["Solve a route", "Paste a SMILES (placeholder aspirin: CC(=O)Oc1ccccc1C(=O)O) or click a catalog molecule. Pick 2/8/20 s; keep verify on to re-run on a second worker and compare precursors. Press Solve or Enter."],
      ["Portfolio/Bench/Constellation", "Portfolio runs a batch and shows per-molecule rows; Bench runs serial-vs-parallel scaling; Constellation opens a live worker/library topology with click-through job/route details."],
      ["If something fails", "For cluster unreachable, start/restart the cluster and press Retry now/refresh. A validation error means the SMILES is empty, malformed, or over 512 characters."],
      ["Limits", "Routes come from the cluster qdozer 2.1.0 template library; coordinates/conformers come from RDKit on the cluster. The browser does no retrosynthesis or 3D embedding locally."],
    ],
  },
  'nebula': {
    what: "A 32k-point WebGL2 particle field over the live qsim state: points are pushed outward by the scheduler's basis amplitudes, and receipts fire a collapse wave.",
    proves: "It proves the scheduler's measured basis amplitudes are fed into a live visual field (pushAmps/subscribe), and that audit receipts drive a collapse wave. It is a presentation of the state, not a diffraction measurement or hardware claim.",
    how: "Open Nebula and watch the ring. Drag to orbit, wheel/pinch to zoom, click a point to collapse, and use ⛶ for fullscreen. The field follows the live qsim ticks.",
    sections: [
      ["What it is", "A WebGL2 particle visualization of the live qsim basis amplitudes, with a collapse wave on receipts."],
      ["What it proves", "That scheduler amplitudes can drive a real-time visual field and that audit events can trigger a visible collapse/ripple."],
      ["Controls", "Drag to orbit, wheel/pinch to zoom, click to collapse, ⛶ for fullscreen. The field updates from qsim ticks; low fps drops the bloom pass on software GL."],
      ["Limits", "Presentation only: it is not a measurement, a diffraction integral, or a hardware claim, and it does not change the scheduler state."],
    ],
  },
  'interference': {
    what: "A quantum interference hologram: a 1/2/NxN grating modelled as a real statevector with a path qubit, marker qubit, and grating qubits; path coherence and a quantum eraser control fringe visibility.",
    proves: "It proves the statevector-level coherence/eraser model: recording the path destroys fringes, projecting the marker in X (eraser) restores them, and the hologram is driven by computed coherence/phase. It is a schematic of interference, not a diffraction integral or hardware demo.",
    how: "Choose 1/2/4/8 slits, set wavelength/relative phase, toggle Path recorded, then Quantum eraser and Outcome -1/+1 to select the marker projection, and Rephase/Play/Clear impacts. Watch path coherence and the hologram.",
    sections: [
      ["What it is", "A statevector interferometer: q0 path, q1 marker (when recorded), and q2.. grating qubits. The hologram is a visual function of path coherence and phase."],
      ["What it proves", "That recording the path marks which-path information and reduces fringes, while an eraser measurement (marker in X) can restore interference; the qubit-level model drives the visual."],
      ["Run the eraser demo", "Start with 2 slits and no marker recording. Toggle Path recorded: fringes should wash out. Toggle Quantum eraser and choose Outcome -1 or +1: the corresponding marker projection restores a fringe pattern. Rephase changes the fringe phase."],
      ["What to look at", "Path coherence (0..1), the hologram visibility/phase, and the marker/outcome controls. The eraser is disabled until recording is on."],
      ["Limits", "It is a schematic of interference, not a diffraction integral or hardware measurement; it makes no timing/energy claim."],
    ],
  },
  'job': {
    what: "A scheduled work unit: progress, units, CPU, claim, deadline, and finish/missed state.",
    proves: "It proves the scheduler can represent and advance a work unit with resource claims and a deadline; it is a window into scheduler state, not a workload benchmark.",
    how: "Open a Job window from the scheduler/work list and watch the progress bar and metadata. Finish/missed state is set by the scheduler.",
  },
  'trainer': {
    what: "A training job advanced by the scheduler: a small 2-qubit variational classifier trained with full-batch parameter-shift steps.",
    proves: "It proves dispatch can advance real gradient steps (not a fake animation) and that the Trainer window reports steps/loss/accuracy from the trainer's own state. It is a small model and does not claim throughput or hardware performance.",
    how: "Launch/train from the scheduler or terminal, then watch the Trainer window: step/budget, loss, accuracy, sparkline. It stops at target or budget.",
  },
  'qmany': {
    what: "Control Plane: a many-body register (up to 12 qubits / 4,096 amplitudes) with an Ry+CNOT layer, per-tick measurement, correlated dispatch, receipts, snapshots/forks, teleportation, and fault-tolerant encoded decisions.",
    proves: "It proves a real compiled many-body register can drive a scheduler, with receipts that can be replayed, snapshots restored, forks compared, teleportation verified, and repetition-code/fault-tolerance experiments measured. It is a classical simulation; it does not claim hardware, real-time, or a full fault-tolerant computer.",
    how: "Open Control Plane and step/run the register. Use qsim many commands for sampler modes, encoding, faults, snapshots, forks, and teleport; read receipts and the register/state views.",
    sections: [
      ["What it is", "A many-body control plane: up to 12 qubits, an Ry layer from priority/memory/wait, a CNOT ring, per-tick measurement, and dispatch of the measured set."],
      ["What it proves", "That a compiled register can drive scheduler decisions, and that ticks can be receipted (state hash/angle history/dispatch) and replayed on a fresh kernel."],
      ["Core loop", "Run ticks, inspect the branch/register view, and compare dispatch under independent-marginal vs constraint-projected joint sampling. The receipts record each tick."],
      ["Snapshots/forks/teleport", "qsim snap/restore/fork captures state and policy; teleport runs the Bell-pair/feed-forward protocol on the gate kernel; encoding/fault commands test repetition coding and the decoder."],
      ["Limits", "Classical simulation, not hardware or real-time. The register is a control-plane prototype, not a full fault-tolerant computer; repetition coding on the measured set is not a stronger code for the 12-qubit register."],
    ],
  },
  'qnn': {
    what: "A 2-qubit variational classifier: RY/RZ + CNOT-ring ansatz, exact parameter-shift gradients, restart pool, validation-selected ensemble, and circuit/Bloch/readout views.",
    proves: "It proves a small quantum model can be trained with exact parameter-shift gradients and validation-selected restarts/ensembles in the browser, and that reported test accuracy is held out from selection. It is a tiny classical simulation; it is not an LLM and makes no hardware speed/energy claim.",
    how: "Choose dataset/layers/samples/learning rate, press Train (or Pause/Reset), then inspect Circuit, Bloch, and Readout tabs and the training curve. The shell qnn command runs the same policy.",
    sections: [
      ["What it is", "A 2-qubit variational classifier with an RY/RZ + bidirectional CNOT-ring ansatz, exact parameter-shift gradients, and a restart pool selected on validation."],
      ["What it proves", "That training, validation selection, ensemble averaging, and held-out test reporting work for a tiny quantum model; the reported model is chosen on val, not test."],
      ["Train and inspect", "Set dataset/layers/samples/lr, press Train. Pause/Reset control the run. Use Circuit, Bloch, and Readout tabs; the footer shows the loss curve and recent steps."],
      ["Selection and limits", "The pool expands 6->10->16 while validation accuracy is weak, then averages the top-k models by validation (k<=5). Extra restarts do not always add diversity; it is not an LLM and makes no hardware speed/energy claim."],
    ],
  },
  'seed': {
    what: "Deterministic four-branch seed derivation in SVL/SHA-256: four branches of intensity, bit, and two angles from the input bytes.",
    proves: "It proves the SHA-256/seed kernel is deterministic and reproducible: the same input yields the same four branches, and the wasm exposes only arrays (no host string/array ABI leak). It is a derivation, not a random-number or security claim.",
    how: "Enter text/base value and press Derive or Enter. Rerun the same input to confirm identical branches; the footer explains intensity/bit/angle derivation.",
    sections: [
      ["What it is", "A deterministic four-branch derivation from a SHA-256 core: each branch has an intensity (0..1), a bit, and two angles."],
      ["What it proves", "That the compiled seed kernel is deterministic and reproducible across runs, with the same input producing the same branch values."],
      ["Try it", "Enter text or a base value, press Derive/Enter, then rerun the same input. The footer documents intensity = (b0 % 1000)/1000, bit = b1 & 1, and theta = (b * 360) // 256."],
      ["Limits", "It is a deterministic derivation, not a random-number generator, a KDF, or a security proof. The wasm handles arrays; no host string/array ABI is exposed."],
    ],
  },
  'vault': {
    what: "Self-healing erasure-coded storage: h86v2 RS(186,182)+HMAC-SHA256 block protection, 6+2 block-level shards across 8 nodes, AES-256-GCM with a BB84-derived key, repair certificates, and key rotation.",
    proves: "It proves real h86v2 C codec repair certificates, block erasure reconstruction, node-loss recovery, and QKD-gated encryption/rotation in a browser simulation. The h86v2 codec is the real C library; nodes/network/QKD photons are simulated. It makes no hardware/timing/energy claim.",
    how: "Write a demo file, corrupt 2 bytes, kill 2 nodes, then Read/self-heal; inspect shards/manifest/certificates and rotate the key. Use the QKD exchange first so a key exists.",
    sections: [
      ["What it is", "A two-layer vault: h86v2 block protection (RS(186,182) over GF(256) + HMAC-SHA256 anchor) and a 6-data/2-parity block code across 8 nodes, with AES-256-GCM encryption keyed from a BB84 exchange."],
      ["What it proves", "That the real h86v2 codec can repair corrupted blocks and emit a checkable certificate; that 6+2 erasure reconstruction can recover the file after node loss; and that a high-QBER QKD exchange aborts before a write/rotate."],
      ["Run the fault demo", "Run a QKD exchange, write a demo file, corrupt 2 bytes, kill 2 nodes, then Read/self-heal. Watch the repair certificate, shard reconstruction, and read result. Rotate the key through a new exchange and verify the old key/ciphertext behavior."],
      ["What to look at", "File/shard/manifest state, repair certificates, node status, QKD QBER/key fingerprint, and the audit/receipt log."],
      ["Limits", "The h86v2 codec is real C compiled to wasm; the 8 nodes, network, and QKD photon source are simulated. No hardware/timing/energy claim, and this is not a production storage system."],
    ],
  },
  'audit': {
    what: "The audit ledger: append-only hash-chained receipts, independent verifier, tamper drills, file bindings, head/host pinning, export, and clear.",
    proves: "It proves the ledger is hash-chained and that the independent verifier detects edits/drops/replays and file-binding changes; pinning/export supports a session proof. It is not a trusted timestamp authority or hardware attestation.",
    how: "Refresh/Verify, select a receipt to inspect bindings, run a tamper drill (the log is cloned), Pin head/host, Export, and Clear only when intended.",
    sections: [
      ["What it is", "A viewer/verifier for the append-only audit ledger: receipts, hashes, bindings, tamper drills, pinning, and export."],
      ["What it proves", "That the chain is verifiable and that the independent verifier rejects tampering, dropped entries, replays, and binding changes; pinned/export outputs support a session proof."],
      ["Tamper drills", "Choose edit-output, edit-meta, drop-entry, replay, or another drill. Each clones the log, runs the verifier, and reports detection/chain state without modifying the live log."],
      ["Pinning/export and limits", "Pin the head or host to create a local anchor, export the ledger/proof, and verify it with the standalone verifier. It is not a trusted timestamp authority or hardware attestation; Clear is destructive."],
    ],
  },
  'sandbox': {
    what: "App Sandbox: third-party apps run in an opaque-origin iframe; a broker enforces manifest capabilities, a per-app path jail, operator consent, and writes every allow/deny to the audit ledger.",
    proves: "It proves the capability broker and path jail reject out-of-jail reads/writes, undeclared capabilities, parent DOM/storage access, and network attempts, with receipted denials. Isolation is the browser iframe origin boundary, not a kernel; it is not a claim against a compromised browser.",
    how: "Install/run an app, review its manifest/consent, and observe allow/deny in the ledger. Use the bundled key-thief demo to see denied private-key/parent-DOM/network attempts; policy runs before consent.",
    sections: [
      ["What it is", "An iframe jail plus a capability broker: app manifests declare permissions, the broker enforces a path jail and operator consent, and every decision is receipted."],
      ["What it proves", "That policy runs before consent, that a denial is a receipt, and that the bundled key-thief app is blocked from private keys, parent DOM/storage, and network access."],
      ["Try the key-thief demo", "Install/run key-thief, review its manifest/consent, then run it. It should deny /private/keys/qkd.key, /, /etc/motd, and the cloud metadata URL, and be blocked from parent DOM/localStorage."],
      ["Scope and limits", "Isolation is the browser iframe origin boundary, not a kernel; the broker is the only intended path to the VFS, and denials are local policy, not a claim against a compromised browser. Apps are in-file manifests today; no signing/store/update path."],
    ],
  },
  'circuits': {
    what: "Circuit Studio: a classical 4-qubit statevector editor with gates, Grover 2-8, seeded shots, Bloch vectors, process trace, and an audit receipt.",
    proves: "It proves circuit construction/execution, Grover sampling, Bloch partial traces, and receipting in a classical simulator; the process trace is simulated, not hardware timing. It is not a quantum computer or hardware characterization.",
    how: "Build a circuit or load Bell/Grover-4/GHZ-3, set shots (seeded), press Run, inspect counts/Bloch/trace, then append a receipt. Use Grover Build for 2-8 qubits and a target.",
    sections: [
      ["What it is", "A classical statevector circuit editor: gate palette, wires, Grover builder, seeded shots, counts, Bloch vectors, process trace, and receipts."],
      ["What it proves", "That circuits execute in the simulator, Grover sampling follows the specified target, Bloch vectors are valid partial traces, and a receipt is appended to the audit ledger."],
      ["Run a circuit", "Build or load Bell/Grover-4/GHZ-3, choose shots (seeded), press Run, inspect counts/Bloch/trace, then append a receipt. Grover Build takes 2-8 qubits and a target."],
      ["Limits", "Classical simulation, not hardware; the process trace is simulated, not hardware timing. It is not a quantum computer or hardware characterization."],
    ],
  },
  'mission': {
    what: "Mission Runner: a deterministic end-to-end workflow - audit baseline, Grover 4 target 0101, Vault repair/reconstruction plus QKD key rotation, then independent verification - with a report written to /tmp/mission_report.json.",
    proves: "It proves the four stages feed each other and an independent re-derivation passes: audit chain, Grover target probability/shot counts/determinism/Bloch validity, Vault repair/reconstruction and key rotation, and a final verification. The network, QKD photon source, and filesystem are simulated; the h86v2 codec is real. No timing/energy/hardware claims.",
    how: "Leave Clean ledger checked, press Run mission, watch stages/log/receipts/independent verification, then Write report. Use Clear ledger only when starting a fresh chain.",
    sections: [
      ["What it is", "An end-to-end mission runner: audit baseline -> Grover circuit -> Vault corridor (repair/reconstruction and QKD rotation) -> independent verification, with a JSON report."],
      ["What it proves", "That the stages are wired to real cores and an independent check re-derives the result. It exercises audit chaining, Grover target probability/determinism/Bloch validity, Vault repair/reconstruction, and key rotation."],
      ["Run it", "Keep Clean ledger checked, press Run mission. Watch the four stage cards, log, receipts, and the independent verification pane. Then Write report for /tmp/mission_report.json and a download."],
      ["What the independent check covers", "Audit chain verification; Grover statevector probability sum/target probability/deterministic seeded rerun/Bloch validity; Vault repair/reconstruction and QKD key rotation; and a final pass/fail with receipts."],
      ["Limits", "The node network, QKD photon source, and filesystem are simulated; the h86v2 codec is real. No timing/energy/hardware claims. Clear ledger is destructive."],
    ],
  },
  'chaos': {
    what: "Chaos Mode: non-destructive fault drills on a hidden Vault (corrupt a shard, kill 2 nodes, rotate key) plus ledger drills on clones, each followed by independent verification/repair/reconstruction.",
    proves: "It proves the recovery paths (repair, 2+2 reconstruction, key rotation) and tamper detection under injected faults, with the live audit chain protected during ledger drills. It is a deterministic resilience demo, not a hardware failure-rate or real-time recovery claim.",
    how: "Run full chaos, or use Corrupt/repair, Kill 2/reconstruct, Rotate key, Ledger drills, and Verify all. Watch the fault/recovery log and checks; Reset clean vault to start over.",
    sections: [
      ["What it is", "A fault/recovery lab: a hidden Vault instance plus ledger clone drills, with repair/reconstruction/rotation and independent verification."],
      ["What it proves", "That injected shard corruption, node loss, and key rotation are detected and recovered, and that ledger tampering is detected without destroying the live chain."],
      ["Demo script", "Run full chaos for the combined story, or step through: Corrupt/repair, Kill 2/reconstruct, Rotate key, Ledger drills, Verify all. Reset clean vault to start from a clean state."],
      ["What to look at", "The fault/recovery log, per-check results, repair/reconstruction details, key-rotation status, and verification pass/fail."],
      ["Limits", "Deterministic local simulation, not hardware failure rates or real-time recovery. Ledger drills run on clones so the live audit chain is not destroyed."],
    ],
  },
  'vault-cluster': {
    what: "Vault Cluster: a four-node erasure-coded vault with AES-256-GCM, Reed-Solomon 2+2 for ciphertext and key shards, node kill/recover, and key rotation.",
    proves: "It proves two surviving nodes can reconstruct both ciphertext and key after node loss, and that rotating the key rejects the old ciphertext. The nodes/shards are simulated in IndexedDB; it is not a distributed hardware deployment.",
    how: "Write a file, kill 2 nodes, read/reconstruct, recover a node, then rotate the key and verify the old ciphertext is rejected. Inspect node status/shard/key state.",
    sections: [
      ["What it is", "A four-node vault: each node owns an isolated shard set; file ciphertext and the AES key are RS(2+2)-encoded across nodes."],
      ["What it proves", "That two surviving nodes can reconstruct ciphertext and key after node loss, and that key rotation re-encrypts/redistributes so the old ciphertext is rejected."],
      ["Run the node-loss demo", "Write a file, kill 2 nodes, then read/reconstruct. Recover a node and check status. Rotate the key and verify the old ciphertext no longer opens."],
      ["What to look at", "Node status, shard/key presence, reconstruction progress, read result, and key-rotation state."],
      ["Limits", "Nodes/shards are simulated in IndexedDB, not physical machines; no distributed hardware, network partition, or production deployment claim."],
    ],
  },
  'qkd': {
    what: "QKD Chat: simulated BB84 photons with an Eve toggle, a 11% QBER abort threshold, real AES-256-GCM messages, key rotation, and old-key rejection.",
    proves: "It proves the BB84 sifting/QBER logic aborts when Eve is loud, derives a key locally, encrypts/decrypts with real WebCrypto, rotates keys, and rejects an old key. The photon source/channel and eavesdropping are simulated; it is not hardware QKD.",
    how: "Run ceremony (no Eve) or with Eve, watch basis agreement/QBER/fingerprint, rotate the key, then send/clear messages. With Eve above threshold the exchange should refuse/flag rather than deliver a key.",
    sections: [
      ["What it is", "A BB84 ceremony simulator plus real AES-256-GCM messaging, key rotation, and old-key rejection."],
      ["What it proves", "That sifting/QBER can detect an eavesdropper, that a key can be derived locally, that real WebCrypto protects messages, and that key rotation/old-key rejection works."],
      ["Run with and without Eve", "Run ceremony (no Eve) and watch sifted/QBER/fingerprint. Run with Eve; above the 11% threshold the exchange should abort/flag rather than deliver a key. Then rotate and send/clear."],
      ["What to look at", "Basis agreement, observed QBER vs the 11% threshold, key fingerprint, message status, and key-rotation/old-key behavior."],
      ["Limits", "The photon source, channel, and Eve are simulated. It is not hardware QKD, and it makes no real-world side-channel or detector claim."],
    ],
  },
  'qkdlink': {
    what: "QKD Link: a two-window BB84 link (Alice/Bob) over BroadcastChannel or the host relay, 64 qubits, a 16-bit public sample, 10% threshold, locally derived AES-256-GCM key, and encrypted messages.",
    proves: "It proves two parties can sift qubits, compare a public sample, derive the same key locally without transmitting it, and use it for real AES-GCM messages; Eve intercept/resend should raise the sample error. It is a protocol demo, not photon hardware or a real quantum channel.",
    how: "Open a peer window, run the link (Eve optional), compare key/peer fingerprints, send an encrypted message, and reset. The smaller window id becomes Alice.",
    sections: [
      ["What it is", "A two-window BB84 link with Alice/Bob roles, simulated qubit exchange, sifting, a public sample, local AES-256-GCM key derivation, and encrypted messages."],
      ["What it proves", "That two parties can agree on a key without transmitting it, compare a public sample, detect Eve-induced errors, and use the key for real authenticated encryption."],
      ["Run the two-window link", "Open a peer window, run the link (Eve optional), compare key/peer fingerprints, send an encrypted message, and reset. The smaller window id becomes Alice."],
      ["What to look at", "Qubit table/sift, sample error vs 10%, key/peer fingerprints, key-match, and message status."],
      ["Limits", "Qubits/channel/Eve are simulated; it is not photon hardware or a real quantum channel. Same-profile BroadcastChannel and the host relay are the transport; no hardware timing/energy claim."],
    ],
  },
  'grover': {
    what: "Grover Race: an exact statevector amplitude-amplification simulation for N=64-4096, stepped or run, compared with linear classical search.",
    proves: "It proves the oracle/diffusion mechanics and the quadratic query advantage in this model: Grover uses about sqrt(N) iterations vs up to N/2 average classical guesses, with final target probability and a probability-sum sanity check. It is a software demo, not a hardware timing/energy measurement.",
    how: "Choose N and target, press New target/Reset, then Step or Run all. Inspect the amplitude bars, queries, final target probability, measured index, and classical average/worst.",
    sections: [
      ["What it is", "An exact statevector Grover simulation: oracle phase flip + diffusion inversion, with a linear classical search for comparison."],
      ["What it proves", "That amplitude amplification concentrates probability on the target and that Grover queries scale about sqrt(N), not N, in this model."],
      ["Run it", "Choose N (64/256/1024/4096) and a target, press New target/Reset, then Step or Run all. Inspect the bars, queries, final target probability, measured index, and classical average/worst."],
      ["What to look at", "Target probability growth, iteration/query counts, final measured index, and the probability-sum sanity check."],
      ["Limits", "Software statevector demo, not hardware timing/energy; the quadratic advantage is a query-complexity statement in this model, not a wall-clock speedup claim."],
    ],
  },
  'snapshot': {
    what: "Snapshot Lab: export the virtual filesystem plus audit ledger to one JSON, hash a canonical manifest, verify per-file SHA-256 and the audit chain, restore in isolation, then install with a receipt.",
    proves: "It proves snapshot integrity/restore and that an isolated restore exercises the same checks without touching live state. Installing writes files back and appends a restore receipt. The snapshot is evidence with a SHA-256 manifest, not a signed trust anchor; pin the manifest in the audit ledger for an external reference.",
    how: "Create & download, Verify last, Restore isolated, Install to OS, or Load file... and verify. Inspect manifest/files/checks/log.",
    sections: [
      ["What it is", "A snapshot/restore lab: JSON export of the VFS plus audit ledger, canonical manifest hashing, per-file SHA-256, audit-chain verification, isolated restore, and install with receipt."],
      ["What it proves", "That the snapshot manifest and file bindings verify, that the audit chain verifies, and that an isolated restore exercises the same checks before installing into the live OS."],
      ["Create and verify", "Press Create & download, then Verify last. Inspect manifest SHA-256, file count, audit count, per-file hashes, and check results."],
      ["Isolated restore vs install", "Restore isolated exercises the checks in a sandbox without touching live state. Install to OS writes files back and appends a restore receipt."],
      ["Limits", "The snapshot is evidence with a SHA-256 manifest, not a signed trust anchor; pin the manifest in the audit ledger for an external reference. It is not a backup/HA guarantee."],
    ],
  },
  'scheduler': {
    what: "Scheduler Lab: FCFS, non-preemptive SJF/priority, and round-robin with a tunable quantum, with Gantt, metrics, and same-workload policy comparison.",
    proves: "It proves the scheduling algorithms and metrics on the same workload and lets you compare policies. It is a teaching/simulator, not a claim about the OS real-time scheduler or live job performance.",
    how: "Load interactive/batch/mixed/random, choose a policy and quantum, Run, animate the playhead, then compare policies on the same workload. Read the Gantt and metrics.",
    sections: [
      ["What it is", "A CPU scheduling lab with FCFS, non-preemptive SJF/priority, and round-robin, plus Gantt/metrics and same-workload comparison."],
      ["What it proves", "That each policy produces a valid schedule and metrics, and that you can compare policies on identical processes/arrivals/bursts."],
      ["Run a comparison", "Load a workload, choose a policy/quantum, Run, animate the playhead, then compare policies on the same workload. Read the Gantt and metrics."],
      ["Limits", "A teaching/simulator, not the OS real-time scheduler or a live job benchmark; it models classic CPU scheduling assumptions."],
    ],
  },
  'selfheal': {
    what: "Self-Healing Console: a watchdog watches protected files, injects corruption/deletion/partition, restores the last-known-good baseline, independently re-hashes every file, and appends an audit receipt.",
    proves: "It proves drift detection, baseline restore, independent re-hash, and audit receipting under local faults, and exports a Snapshot Lab v2 snapshot. The faults are simulated/deterministic; it is not a hardware failure-rate or real-time recovery claim.",
    how: "Baseline/reset, inject corruption/deletion/partition, let the watchdog or Restore now act, watch the timeline/file hashes/receipt, then Export snapshot. Restore the baseline to reset.",
    sections: [
      ["What it is", "A watchdog/resilience console for protected files with fault injection, baseline restore, independent re-hash, audit receipts, and Snapshot Lab v2 export."],
      ["What it proves", "That the console can detect drift, restore the last-known-good baseline, independently re-hash every file, and append an audit receipt under local faults."],
      ["Inject and recover", "Baseline/reset, then inject corruption, deletion, or partition. Let the watchdog act or press Restore now. Watch the timeline, file hashes, receipt, and status."],
      ["What to look at", "Protected-file hashes vs baseline, timeline events, watchdog/restore status, audit receipt, and the exported snapshot."],
      ["Limits", "Simulated/deterministic local faults, not hardware failure rates or real-time recovery; export is a Snapshot Lab v2 snapshot, not a signed trust anchor."],
    ],
  },
  'collab': {
    what: "Collaborative Editor: two windows share a document through BroadcastChannel (same profile) and, when available, the /collab relay, with presence, monotonic versions, last-writer-wins snapshots, and SHA-256/line-diff convergence checks.",
    proves: "It proves live same-profile collaboration and host-relay collaboration converge to the same text/SHA-256 in the demo, with presence and a visible diff when they diverge. It is not a claim about network partitions, multi-server coordination, or CRDTs beyond simple LWW snapshots.",
    how: "Open a second Collaborative Editor window and type in either; watch presence, version/SHA, and the diff. For relay use, ensure the host /collab room is available; same-profile tabs work over BroadcastChannel.",
    sections: [
      ["What it is", "A two-window collaborative editor with BroadcastChannel and optional host-relay transport, presence, monotonic versions, LWW snapshots, and convergence checks."],
      ["What it proves", "That two windows can converge to the same text/SHA-256 in the demo, show presence, and reveal a line diff when they diverge."],
      ["Run two windows", "Open a second Collaborative Editor window and type in either. Watch presence, version/SHA, and the diff. For relay use, ensure the host /collab room is available; same-profile tabs use BroadcastChannel."],
      ["What to look at", "Presence names/colors/carets, version/SHA-256, the line diff, and convergence status."],
      ["Limits", "Simple last-writer-wins snapshots, not a CRDT or multi-server coordination proof; network partitions and simultaneous writes are not fully modeled."],
    ],
  },
  'cluster': {
    what: "Cluster: a multi-tab map-reduce lab where OS windows are simulated nodes; a coordinator dispatches word-count shards over BroadcastChannel, workers return partial counts, and a single-node reference verifies PASS/FAIL.",
    proves: "It proves the map/reduce protocol, worker reassignment after stale tabs, coordinator recovery, duplicate/late-result handling, and agreement with a single-node reference. Nodes are simulated in one browser; there is no shared storage or real machine network.",
    how: "Add worker tabs/nodes, submit a map-reduce job, watch map/reduce/progress, then kill/recover a worker or coordinator and submit again. Compare the merged result to the reference.",
    sections: [
      ["What it is", "A multi-tab map-reduce lab: coordinator/workers simulated as OS windows, BroadcastChannel messaging, word-count shards, and a single-node reference."],
      ["What it proves", "That the map/reduce protocol, worker reassignment after stale tabs, coordinator recovery, duplicate/late-result handling, and reference agreement work in the demo."],
      ["Run a job", "Add worker tabs/nodes, submit a map-reduce job, watch map/reduce/progress, then compare the merged result to the reference."],
      ["Fault handling", "Kill/recover a worker or coordinator and submit again; watch reassignment, stale timeouts, and duplicate/late-result handling."],
      ["Limits", "Nodes are simulated in one browser; there is no shared storage or real machine network. It is a protocol lab, not a production distributed system."],
    ],
  },
  'raft': {
    what: "Raft: a multi-tab consensus lab where nodes elect a leader with randomized timeouts, replicate an append-only log, commit on a majority, and apply set/inc commands to a tiny key-value state machine.",
    proves: "It proves election, log replication, majority commit, ordered application, and healing/rebalance after leader/follower failure or partition in the demo. It is a teaching lab, not production Raft: no persistence, snapshots, membership changes beyond 1-3 nodes, or linearized read-index leases across partitions.",
    how: "Elect a leader, run set/inc commands, then kill/partition the leader or a follower and heal. Watch the log, commit index, quorum, and KV state; recover and confirm convergence.",
    sections: [
      ["What it is", "A multi-tab Raft lab: election, log replication, majority commit, ordered application, and a tiny key-value state machine."],
      ["What it proves", "That leader election, log replication, majority commit, ordered application, and healing/rebalance work in the demo after failures/partitions."],
      ["Run a consensus demo", "Elect a leader, run set/inc commands, then kill/partition the leader or a follower and heal. Watch the log, commit index, quorum, and KV state; recover and confirm convergence."],
      ["Fault/partition handling", "Use the fault buttons to kill/partition a leader/follower, then heal. Watch re-election, log catch-up, quorum, and state-machine application."],
      ["Limits", "Teaching lab, not production Raft: no persistence, snapshots, membership changes beyond 1-3 nodes, or linearized read-index leases across partitions."],
    ],
  },
};
/* The boot shell is the same terminal UI under the name 'shell'; alias it so
   its ? panel gets the full Terminal help instead of the generic fallback. */
APP_HELP.shell = APP_HELP.terminal;
let appHelpEl = null;
let appHelpTimer = 0;
let appHelpAnchor = null;

function appHelpContent(name, app) {
  const reg = (typeof appRegistry !== 'undefined' && appRegistry.get(name)) || {};
  /* The window passes its app object; the desktop tooltip passes only the name,
     so fall back to the registry for the label/icon instead of showing the key. */
  const d = (app && typeof app === 'object' && (appRegistry.get(name) || app)) || reg;
  const h = APP_HELP[name] || {};
  return {
    label: d.label || name,
    icon: d.icon || '▤',
    what: h.what || d.desc || `Open ${d.label || name} to use this tool.`,
    proves: h.proves || '',
    how: h.how || 'Launch it and use the on-screen controls; the status line shows the current mode.',
    sections: h.sections || [],
  };
}

function appHelpRows(name, app) {
  const c = appHelpContent(name, app);
  const rows = [['What it does', c.what]];
  if (c.proves) rows.push(['What it proves', c.proves]);
  rows.push(['How to use', c.how]);
  const taken = new Set(['What it does', 'What it is', 'What it proves', 'How to use']);
  for (const [k, v] of (c.sections || [])) {
    /* Sections repeat the top rows for some apps; skip those to avoid
       duplicate panels, and keep the longer demo/limits notes. */
    if (taken.has(k)) continue;
    taken.add(k);
    rows.push([k, v]);
  }
  return rows;
}

function ensureAppHelpEl() {
  if (appHelpEl) return appHelpEl;
  const el = document.createElement('div');
  el.id = 'appHelp';
  el.className = 'app-help';
  el.setAttribute('role', 'tooltip');
  el.hidden = true;
  document.body.appendChild(el);
  appHelpEl = el;
  return el;
}

function showAppHelp(name, anchor) {
  const el = ensureAppHelpEl();
  const c = appHelpContent(name);
  /* Dynamic values (icon, label, description, hint) all pass through esc();
     the markup itself is static, so this innerHTML cannot inject markup. */
  el.innerHTML =
    `<div class="ah-head"><span class="ah-ico" aria-hidden="true">${esc(c.icon)}</span><strong>${esc(c.label)}</strong></div>` +
    `<div class="ah-row"><span class="ah-k">What it does</span><span class="ah-v">${esc(c.what)}</span></div>` +
    (c.proves ? `<div class="ah-row"><span class="ah-k">What it proves</span><span class="ah-v">${esc(c.proves)}</span></div>` : '') +
    `<div class="ah-row"><span class="ah-k">How to use</span><span class="ah-v">${esc(c.how)}</span></div>`;
  el.hidden = false;
  const r = anchor.getBoundingClientRect();
  const pw = el.offsetWidth, ph = el.offsetHeight;
  const vw = window.innerWidth, vh = window.innerHeight;
  let left = Math.round(r.left + r.width / 2 - pw / 2);
  let top = Math.round(r.top - ph - 10);
  if (top < 8) top = Math.round(r.bottom + 10);
  left = Math.max(8, Math.min(vw - pw - 8, left));
  top = Math.max(8, Math.min(vh - ph - 8, top));
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  appHelpAnchor = anchor;
  anchor.setAttribute('aria-describedby', 'appHelp');
}

function hideAppHelp() {
  clearTimeout(appHelpTimer);
  appHelpTimer = 0;
  if (appHelpEl) { appHelpEl.hidden = true; appHelpEl.innerHTML = ''; }
  if (appHelpAnchor) appHelpAnchor.removeAttribute('aria-describedby');
  appHelpAnchor = null;
}

function buildDesktopIcons() {
  const el = $('#desktopIcons');
  if (!el) return;
  wireDesktopIconEvents();
  const layout = loadDesktopLayout();
  const apps = desktopAppList();
  const visible = apps.filter((a) => !layout.removed.includes(a.name));
  const rect = el.getBoundingClientRect();
  const w = Math.max(320, Math.round(rect.width || el.clientWidth || window.innerWidth));
  const h = Math.max(240, Math.round(rect.height || el.clientHeight || window.innerHeight));
  const placed = assignDesktopPositions(visible, layout, w, h);
  const scrollTop = el.scrollTop;

  /* Persist the full layout, not just moved icons, so a reload restores the
     exact arrangement instead of re-packing the default grid. */
  for (const a of visible) layout.positions[a.name] = placed.get(a.name);
  saveDesktopLayout();

  /* App names/labels/icons come from the static registry (and installed site
     metadata); every dynamic string is escaped above, so this markup is safe. */
  el.innerHTML = visible.map((a) => {
    const p = placed.get(a.name) || [12, 96];
    return `<div class="desktop-icon" data-app="${esc(a.name)}" role="button" tabindex="0" aria-label="Open ${esc(a.label)}" style="left:${p[0]}px;top:${p[1]}px">` +
      `<span class="di-x" data-remove="${esc(a.name)}" role="button" tabindex="-1" aria-label="Remove ${esc(a.label)} from desktop">×</span>` +
      `<div class="di-ico">${a.icon}</div><div class="di-label">${esc(a.label)}</div>` +
      `</div>`;
  }).join('');
  el.scrollTop = scrollTop;
}

function buildStartMenu() {
  const groupsEl = $('#startGroups');
  const appsEl = $('#startApps');
  const crumbEl = $('#startCrumb');
  if (!groupsEl || !appsEl) return;
  let activeGroupId = 'demos';
  const categoryGroups = () => START_GROUPS.filter((g) => g.id !== 'all');
  const menuGroups = () => [
    ...categoryGroups(),
    { id: 'installed', label: 'Installed', icon: '▣' },
    START_GROUPS.find((g) => g.id === 'all'),
  ];
  const covered = (name) => categoryGroups().some((g) => g.appIds.includes(name));
  const installedApps = () => Array.from(appRegistry.values()).filter((a) => !covered(a.name));
  const groupById = (id) => menuGroups().find((g) => g.id === id) || menuGroups()[0];
  const appsForGroup = (g) => g.id === 'all'
    ? Array.from(appRegistry.values())
    : g.id === 'installed'
      ? installedApps()
      : g.appIds.map((n) => appRegistry.get(n)).filter(Boolean);

  const renderGroups = () => {
    groupsEl.innerHTML = menuGroups().map((g) =>
      `<button class="start-group${g.id === activeGroupId ? ' active' : ''}" type="button" data-start-group="${g.id}" aria-pressed="${g.id === activeGroupId}">
        <span class="sg-ico">${g.icon}</span><span>${esc(g.label)}</span>
      </button>`
    ).join('');
  };

  const renderApps = () => {
    const g = groupById(activeGroupId);
    if (crumbEl) crumbEl.textContent = g.label;
    if (g.id === 'all') {
      const sections = [...categoryGroups(), { id: 'installed', label: 'Installed', icon: '▣' }];
      appsEl.innerHTML = sections.map((cg) => {
        const apps = appsByValue(appsForGroup(cg));
        if (!apps.length) return '';
        return `<div class="start-cat" data-cat="${cg.id}">
          <div class="start-cat-h"><span class="sc-ico">${cg.icon}</span><span>${esc(cg.label)}</span><span class="sc-count">${apps.length}</span></div>
          <div class="start-cat-apps">${apps.map(appButton).join('')}</div>
        </div>`;
      }).join('');
      return;
    }
    appsEl.innerHTML = appsByValue(appsForGroup(g)).map(appButton).join('');
  };

  groupsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-start-group]');
    if (!b) return;
    activeGroupId = b.dataset.startGroup;
    renderGroups();
    renderApps();
  });
  appsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-app]');
    if (!b) return;
    launch(b.dataset.app);
    const sm = $('#startMenu');
    if (sm) sm.hidden = true;
  });

  renderGroups();
  renderApps();
}

function wirePwaInstall() {
  const btn = $('#pwaInstallBtn');
  if (!btn) return;
  let deferredPrompt = null;
  const hide = () => { btn.hidden = true; deferredPrompt = null; };
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    btn.hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    toast('QMinSky OS installed.', 'ok');
    hide();
  });
  btn.addEventListener('click', async () => {
    if (!deferredPrompt) {
      toast('Install QMinSky OS from your browser’s Install app menu.', 'dim');
      return;
    }
    hide();
    try {
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
    } catch (e) {
      /* The user may dismiss the prompt; the button stays available. */
    }
    deferredPrompt = null;
  });
}

function wireChrome() {
  const startBtn = $('#startBtn');
  const startMenu = $('#startMenu');
  if (startBtn && startMenu) {
    startBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      startMenu.hidden = !startMenu.hidden;
      startBtn.setAttribute('aria-expanded', String(!startMenu.hidden));
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && startMenu && !startMenu.hidden) {
        startMenu.hidden = true;
        startBtn.setAttribute('aria-expanded', 'false');
        startBtn.focus();
      }
    });
    document.addEventListener('pointerdown', (e) => {
      if (startMenu.hidden) return;
      if (startMenu.contains(e.target) || e.target === startBtn) return;
      startMenu.hidden = true;
      startBtn.setAttribute('aria-expanded', 'false');
    });
  }
  const qsimBtn = $('#qsimBtn');
  if (qsimBtn) qsimBtn.addEventListener('click', () => { if (startMenu) startMenu.hidden = true; launch('qminsky'); });
  const bgBtn = $('#auroraBgBtn');
  if (bgBtn) bgBtn.addEventListener('click', () => setDesktopBackground(currentBackground() === 'aurora' ? 'field' : 'aurora'));
  updateBgButton();
  const appsBtn = $('#appsBtn');
  if (appsBtn) {
    // Keep the menu open while the Apps button is pressed; it re-opens and
    // switches to the grouped Apps view on click instead of closing first.
    appsBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    appsBtn.addEventListener('click', () => {
      if (!startMenu || startMenu.hidden) {
        if (startBtn) startBtn.click();
      }
      const allGroup = document.querySelector('[data-start-group="all"]');
      if (allGroup && startMenu && !startMenu.hidden) allGroup.click();
    });
  }
  const taskBtn = $('#taskBtn');
  if (taskBtn) taskBtn.addEventListener('click', () => { if (startMenu) startMenu.hidden = true; launch('sysinfo'); });
  const resetBtn = $('#resetOsBtn');
  if (resetBtn) resetBtn.addEventListener('click', () => {
    try { localStorage.removeItem(FS_KEY); } catch (e) { /* ignore */ }
    location.reload();
  });
  const shutdownBtn = $('#shutdownOsBtn');
  if (shutdownBtn) shutdownBtn.addEventListener('click', () => OS.commands.shutdown([], null));
  const tb = $('#taskbarApps');
  if (tb) {
    tb.addEventListener('click', (e) => {
      const b = e.target.closest('.task-app');
      if (!b) return;
      const win = OS.windows.find((w) => w.id === Number(b.dataset.win));
      if (!win) return;
      if (win.minimized) {
        win.minimized = false;
        win.el.classList.remove('minimized');
        focusWindow(win);
      } else if (focusedWin === win) {
        minimizeWindow(win);
      } else {
        focusWindow(win);
      }
    });
  }
  wirePwaInstall();
}

/* ------------------------------------------------------------- shell hub:
 * search (apps/files/commands), settings (theme/language), notifications.
 * Everything is local to the browser and persisted in localStorage. */
const THEME_KEY = 'qminsky_theme_v1';
const LANG_KEY = 'qminsky_lang_v1';
const BROWSER_KEY = 'qminsky_default_browser_v1';
const NOTIFY_KEY = 'qminsky_notifications_v1';
const I18N = {
  en: {
    'start.title': 'QMinSky OS',
    'start.sub': 'processes · qsim · qminsky',
    'start.shell': 'Shell',
    'shell.title': 'Shell',
    'shell.sub': 'search · settings · notifications',
    'tabs.search': 'Search',
    'tabs.settings': 'Settings',
    'tabs.notifications': 'Notifications',
    'common.close': 'Close',
    'search.placeholder': 'Search apps, files, commands…',
    'search.hint': 'Type to search apps, files, and commands.',
    'search.noResults': 'No matches.',
    'settings.theme': 'Theme',
    'settings.language': 'Language',
    'settings.defaultBrowser': 'Default browser',
    'settings.browserSvl': 'Browser (SVL) · interactive',
    'settings.browserStatic': 'Browser (SVL static) · WASM only',
    'settings.dark': 'Dark',
    'settings.light': 'Light',
    'settings.english': 'English',
    'settings.spanish': 'Spanish',
    'settings.resetWorkspace': 'Reset workspace',
    'settings.hint': 'Theme, language, and the default browser are stored locally in this browser.',
    'notifications.empty': 'No notifications yet.',
    'notifications.clear': 'Clear notifications',
    'taskbar.search': 'Search',
    'taskbar.notifications': 'Notifications',
    'minimize': 'Minimize window',
    'maximize': 'Maximize or restore window',
    'close': 'Close window',
    'resize': 'Resize window',
    'notify.boot': 'QMinSky OS booted',
    'notify.bootBody': 'Scheduler and control plane online.',
    'notify.theme': 'Theme changed',
    'notify.lang': 'Language changed',
    'notify.browser': 'Default browser changed'
  },
  es: {
    'start.title': 'QMinSky OS',
    'start.sub': 'procesos · qsim · qminsky',
    'start.shell': 'Shell',
    'shell.title': 'Shell',
    'shell.sub': 'buscar · ajustes · notificaciones',
    'tabs.search': 'Buscar',
    'tabs.settings': 'Ajustes',
    'tabs.notifications': 'Notificaciones',
    'common.close': 'Cerrar',
    'search.placeholder': 'Buscar apps, archivos, comandos…',
    'search.hint': 'Escribe para buscar apps, archivos y comandos.',
    'search.noResults': 'Sin coincidencias.',
    'settings.theme': 'Tema',
    'settings.language': 'Idioma',
    'settings.defaultBrowser': 'Navegador predeterminado',
    'settings.browserSvl': 'Navegador (SVL) · interactivo',
    'settings.browserStatic': 'Navegador (SVL estático) · solo WASM',
    'settings.dark': 'Oscuro',
    'settings.light': 'Claro',
    'settings.english': 'Inglés',
    'settings.spanish': 'Español',
    'settings.resetWorkspace': 'Restablecer espacio de trabajo',
    'settings.hint': 'El tema, el idioma y el navegador predeterminado se guardan localmente en este navegador.',
    'notifications.empty': 'Aún no hay notificaciones.',
    'notifications.clear': 'Borrar notificaciones',
    'taskbar.search': 'Buscar',
    'taskbar.notifications': 'Notificaciones',
    'minimize': 'Minimizar ventana',
    'maximize': 'Maximizar o restaurar ventana',
    'close': 'Cerrar ventana',
    'resize': 'Redimensionar ventana',
    'notify.boot': 'QMinSky OS iniciado',
    'notify.bootBody': 'Planificador y plano de control en línea.',
    'notify.theme': 'Tema cambiado',
    'notify.lang': 'Idioma cambiado',
    'notify.browser': 'Navegador predeterminado cambiado'
  }
};
let currentTheme = 'dark';
let currentLang = 'en';
let currentDefaultBrowser = 'real';
let notifications = [];
let shellResults = [];
let shellResultIndex = 0;
let lastShellFocus = null;
try {
  currentTheme = localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
  const savedLang = localStorage.getItem(LANG_KEY);
  currentLang = savedLang && I18N[savedLang] ? savedLang : 'en';
  const savedBrowser = localStorage.getItem(BROWSER_KEY);
  currentDefaultBrowser = savedBrowser === 'static' ? 'static' : 'svl';
} catch (e) { /* private mode */ }
document.documentElement.dataset.theme = currentTheme;
document.documentElement.lang = currentLang;

function t(key) {
  const dict = I18N[currentLang] || I18N.en;
  return Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : (I18N.en[key] || key);
}

function applyStaticI18n() {
  document.documentElement.lang = currentLang;
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.getAttribute('data-i18n'));
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.setAttribute('placeholder', t(el.getAttribute('data-i18n-placeholder')));
  });
  document.querySelectorAll('[data-i18n-aria]').forEach((el) => {
    const v = t(el.getAttribute('data-i18n-aria'));
    el.setAttribute('aria-label', v);
    el.setAttribute('title', v);
  });
  renderSettingsControls();
  renderStartMenuLabels();
  updateWindowLabels();
}

function renderSettingsControls() {
  const theme = $('#shellThemeSelect');
  if (theme) {
    theme.value = currentTheme;
    const dark = theme.querySelector('option[value="dark"]');
    const light = theme.querySelector('option[value="light"]');
    if (dark) dark.textContent = t('settings.dark');
    if (light) light.textContent = t('settings.light');
  }
  const lang = $('#shellLangSelect');
  if (lang) {
    lang.value = currentLang;
    const en = lang.querySelector('option[value="en"]');
    const es = lang.querySelector('option[value="es"]');
    if (en) en.textContent = t('settings.english');
    if (es) es.textContent = t('settings.spanish');
  }
  const browser = $('#shellBrowserSelect');
  if (browser) {
    browser.value = currentDefaultBrowser;
    const svl = browser.querySelector('option[value="svl"]');
    const staticOpt = browser.querySelector('option[value="static"]');
    if (svl) svl.textContent = t('settings.browserSvl');
    if (staticOpt) staticOpt.textContent = t('settings.browserStatic');
  }
}

function renderStartMenuLabels() {
  const title = $('#startMenuTitle');
  if (title) title.textContent = t('start.title');
  const sub = $('#startMenuSub');
  if (sub) sub.textContent = t('start.sub');
  const shellBtn = $('#shellOpenBtn');
  if (shellBtn) shellBtn.textContent = t('start.shell');
}

function updateWindowLabels() {
  for (const w of OS.windows || []) {
    if (!w.el) continue;
    const map = { min: 'minimize', max: 'maximize', close: 'close' };
    for (const [cls, key] of Object.entries(map)) {
      const b = w.el.querySelector(`.win-dot.${cls}`);
      if (b) {
        b.setAttribute('aria-label', t(key));
        b.title = t(key);
      }
    }
    const handle = w.el.querySelector('.resize-handle');
    if (handle) {
      handle.setAttribute('aria-label', t('resize'));
      handle.title = t('resize');
    }
  }
}

function applyTheme(theme, opts = {}) {
  currentTheme = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = currentTheme;
  try { localStorage.setItem(THEME_KEY, currentTheme); } catch (e) { /* private mode */ }
  const sel = $('#shellThemeSelect');
  if (sel) sel.value = currentTheme;
  if (opts.notify) notify(t('notify.theme'), currentTheme === 'light' ? t('settings.light') : t('settings.dark'), 'ok');
}

function applyLanguage(lang, opts = {}) {
  if (!I18N[lang]) lang = 'en';
  currentLang = lang;
  try { localStorage.setItem(LANG_KEY, currentLang); } catch (e) { /* private mode */ }
  applyStaticI18n();
  renderNotifications();
  const sel = $('#shellLangSelect');
  if (sel) sel.value = currentLang;
  if (opts.notify) notify(t('notify.lang'), `${t('settings.language')}: ${currentLang === 'es' ? t('settings.spanish') : t('settings.english')}`, 'ok');
}

function applyDefaultBrowser(browser, opts = {}) {
  currentDefaultBrowser = browser === 'static' ? 'static' : 'svl';
  try { localStorage.setItem(BROWSER_KEY, currentDefaultBrowser); } catch (e) { /* private mode */ }
  const sel = $('#shellBrowserSelect');
  if (sel) sel.value = currentDefaultBrowser;
  if (opts.notify) notify(t('notify.browser'), currentDefaultBrowser === 'static' ? t('settings.browserStatic') : t('settings.browserSvl'), 'ok');
}

function loadNotifications() {
  try {
    const raw = JSON.parse(localStorage.getItem(NOTIFY_KEY) || '[]');
    notifications = Array.isArray(raw) ? raw.slice(0, 50) : [];
  } catch (e) {
    notifications = [];
  }
}

function saveNotifications() {
  try { localStorage.setItem(NOTIFY_KEY, JSON.stringify(notifications.slice(0, 50))); } catch (e) { /* private mode */ }
}

function notify(title, body = '', kind = 'info') {
  notifications.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: String(title),
    body: String(body || ''),
    kind: ['ok', 'error', 'warn'].includes(kind) ? kind : 'info',
    time: Date.now()
  });
  notifications = notifications.slice(0, 50);
  saveNotifications();
  renderNotifyBadge();
  renderNotifications();
  toast(title, kind === 'error' ? 'error' : kind === 'ok' ? 'ok' : '');
}

function renderNotifyBadge() {
  const n = notifications.length;
  const badge = $('#notifyBadge');
  if (badge) {
    badge.textContent = n > 9 ? '9+' : String(n);
    badge.hidden = n === 0;
  }
  const count = $('#shellNotifyCount');
  if (count) {
    count.textContent = String(n);
    count.hidden = n === 0;
  }
}

function renderNotifications() {
  const list = $('#shellNotifyList');
  if (!list) return;
  if (!notifications.length) {
    list.innerHTML = `<div class="shell-empty-note">${esc(t('notifications.empty'))}</div>`;
    return;
  }
  list.innerHTML = notifications.map((n) => `<div class="shell-notify ${esc(n.kind)}">
      <div class="nn-top"><span>${esc(new Date(n.time).toLocaleTimeString())}</span></div>
      <div class="nn-title">${esc(n.title)}</div>
      ${n.body ? `<div class="nn-body">${esc(n.body)}</div>` : ''}
    </div>`).join('');
}

function clearNotifications() {
  notifications = [];
  saveNotifications();
  renderNotifyBadge();
  renderNotifications();
  toast(t('notifications.clear'), 'ok');
}

function shellSearch(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const out = [];
  const push = (r) => { if (out.length < 80) out.push(r); };
  for (const d of appRegistry.values()) {
    const hay = `${d.name} ${d.label} ${d.desc || ''}`.toLowerCase();
    if (hay.includes(q)) push({ kind: 'app', name: d.name, label: d.label, desc: d.desc || '', icon: d.icon || '▪' });
  }
  for (const p of Object.keys(OS.fs.files || {})) {
    if (p.toLowerCase().includes(q)) push({ kind: 'file', path: p, label: p.split('/').pop(), desc: p, icon: '·' });
  }
  for (const p of (OS.fs.dirs || [])) {
    if (p.toLowerCase().includes(q)) push({ kind: 'dir', path: p, label: p.split('/').pop() || '/', desc: p, icon: '▸' });
  }
  for (const [cmd, desc] of Object.entries(HELP)) {
    if (`${cmd} ${desc}`.toLowerCase().includes(q)) push({ kind: 'command', cmd, label: cmd, desc, icon: '›' });
  }
  for (const cmd of Object.keys(OS.commands || {})) {
    if (!(cmd in HELP) && cmd.toLowerCase().includes(q)) push({ kind: 'command', cmd, label: cmd, desc: 'qminsky command', icon: '›' });
  }
  return out;
}

function renderShellResults() {
  const input = $('#shellSearchInput');
  const box = $('#shellSearchResults');
  if (!input || !box) return;
  const q = input.value.trim();
  shellResults = q ? shellSearch(q) : [];
  shellResultIndex = 0;
  if (!q) {
    box.innerHTML = `<div class="shell-empty">${esc(t('search.hint'))}</div>`;
    return;
  }
  if (!shellResults.length) {
    box.innerHTML = `<div class="shell-empty">${esc(t('search.noResults'))}</div>`;
    return;
  }
  box.innerHTML = shellResults.map((r, i) => `<div class="shell-result${i === 0 ? ' selected' : ''}" role="option" aria-selected="${i === 0}" data-i="${i}">
      <span class="sr-ico">${esc(r.icon || '▪')}</span>
      <span class="sr-t"><span class="sr-n">${esc(r.label)}</span><br><span class="sr-d">${esc(r.desc || '')}</span></span>
      <span class="sr-k">${esc(r.kind)}</span>
    </div>`).join('');
}

function paintShellSelection() {
  const box = $('#shellSearchResults');
  if (!box) return;
  const results = box.querySelectorAll('.shell-result');
  results.forEach((el, i) => {
    const sel = i === shellResultIndex;
    el.classList.toggle('selected', sel);
    el.setAttribute('aria-selected', String(sel));
  });
  const selected = results[shellResultIndex];
  if (selected && selected.scrollIntoView) selected.scrollIntoView({ block: 'nearest' });
}

function activateShellResult(index) {
  const r = shellResults[index];
  if (!r) return;
  closeShellPanel();
  if (r.kind === 'app') {
    launch(r.name);
    return;
  }
  if (r.kind === 'file' || r.kind === 'dir') {
    for (const w of [...OS.windows]) if (w.app && w.app.name === 'filemanager') closeWindow(w);
    const openPath = r.kind === 'file'
      ? (r.path.lastIndexOf('/') > 0 ? r.path.slice(0, r.path.lastIndexOf('/')) : '/')
      : r.path;
    launch('filemanager', { path: openPath, force: true });
    return;
  }
  if (r.kind === 'command') {
    const sh = OS.shells && OS.shells[0];
    if (sh) {
      if (sh.win) focusWindow(sh.win);
      sh.run(r.cmd);
    } else {
      launch('terminal');
    }
  }
}

function setShellTab(tab) {
  document.querySelectorAll('.shell-tab').forEach((b) => {
    const on = b.dataset.shellTab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.shell-pane').forEach((p) => { p.hidden = p.dataset.pane !== tab; });
  if (tab === 'search') {
    const input = $('#shellSearchInput');
    if (input) { input.value = ''; renderShellResults(); input.focus(); }
  } else if (tab === 'settings') {
    renderSettingsControls();
  } else if (tab === 'notifications') {
    renderNotifications();
  }
}

function openShellPanel(tab = 'search') {
  const panel = $('#shellPanel');
  if (!panel) return;
  lastShellFocus = document.activeElement;
  panel.hidden = false;
  setShellTab(tab);
  const searchBtn = $('#shellSearchBtn');
  if (searchBtn) searchBtn.setAttribute('aria-expanded', 'true');
  const notifyBtn = $('#shellNotifyBtn');
  if (notifyBtn) notifyBtn.setAttribute('aria-expanded', String(tab === 'notifications'));
}

function closeShellPanel() {
  const panel = $('#shellPanel');
  if (!panel || panel.hidden) return;
  panel.hidden = true;
  const searchBtn = $('#shellSearchBtn');
  if (searchBtn) searchBtn.setAttribute('aria-expanded', 'false');
  const notifyBtn = $('#shellNotifyBtn');
  if (notifyBtn) notifyBtn.setAttribute('aria-expanded', 'false');
  if (lastShellFocus && typeof lastShellFocus.focus === 'function') lastShellFocus.focus();
}

/* ---------- quick launch / command palette ---------- */
function qlReadPages() {
  const pages = new Map();
  const add = (url, title, rank) => {
    if (typeof url !== 'string' || !/^https?:/i.test(url)) return;
    if (!pages.has(url) || (title && !pages.get(url).title)) {
      const label = (title && String(title).trim()) || qlPageLabel(url);
      pages.set(url, { url, title: label, rank: rank || 0 });
    }
  };
  try {
    const hist = JSON.parse(localStorage.getItem('qminsky_browser_history_real_v1') || localStorage.getItem('qminsky_browser_history_v1') || '[]');
    if (Array.isArray(hist)) hist.slice(-160).forEach((u, i) => add(u, '', i));
  } catch (e) { /* ignore */ }
  try {
    const bm = JSON.parse(localStorage.getItem('qminsky_browser_bookmarks_real_v1') || '[]');
    if (Array.isArray(bm)) bm.forEach((b, i) => add(b && b.url, b && b.title, 1e6 + i));
  } catch (e) { /* ignore */ }
  return [...pages.values()];
}
function qlPageLabel(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    const seg = u.pathname.split('/').filter(Boolean).slice(-1)[0] || '';
    return seg && seg !== 'index.html' ? `${host} / ${seg}` : host;
  } catch (e) { return url; }
}
function qlPageItems(query) {
  const q = query.trim().toLowerCase();
  const pages = qlReadPages();
  const out = q
    ? pages.filter((p) => `${p.title} ${p.url}`.toLowerCase().includes(q)).slice(0, 40)
    : pages.slice(-10);
  return out.map((p) => ({
    kind: 'page', group: 'Pages', label: p.title, desc: p.url, url: p.url,
    icon: '◎', qlRank: p.rank
  }));
}
function qlActions() {
  return [
    { id: 'new-terminal', label: 'New terminal', desc: 'Open a fresh terminal window', icon: '⌨', keywords: 'terminal shell cmd', action: () => launch('terminal') },
    { id: 'new-browser', label: 'New browser', desc: 'Open a new browser window', icon: '🌐', keywords: 'browser web url', action: () => launch('browser', { force: true }) },
    { id: 'open-files', label: 'Open files', desc: 'Open the filesystem manager', icon: '📁', keywords: 'files folder fs', action: () => launch('filemanager') },
    { id: 'open-shell', label: 'Open shell', desc: 'Open the shell panel', icon: '⌁', keywords: 'shell search panel', action: () => openShellPanel('search') },
    { id: 'install-site', label: 'Install site as app', desc: 'Turn the current browser page into a dedicated app', icon: '⬍', keywords: 'install site app pin add', action: installFocusedSite },
    { id: 'close-focused', label: 'Close focused window', desc: 'Close the current window', icon: '✕', keywords: 'close window quit', action: () => { if (focusedWin) closeWindow(focusedWin); else toast('No window to close'); } },
    { id: 'minimize-focused', label: 'Minimize focused window', desc: 'Minimize the current window', icon: '–', keywords: 'minimize hide reduce', action: () => { if (focusedWin) minimizeWindow(focusedWin); else toast('No window to minimize'); } },
    { id: 'maximize-focused', label: 'Maximize / restore focused window', desc: 'Toggle full screen for the current window', icon: '⛶', keywords: 'maximize fullscreen restore zoom window', action: () => { if (focusedWin && focusedWin.toggleMaximize) focusedWin.toggleMaximize(); else toast('No window to maximize'); } },
    { id: 'tile-left', label: 'Tile focused window left', desc: 'Snap the current window to the left half', icon: '◧', keywords: 'tile snap left half', action: () => { if (focusedWin) tileWindow('left'); else toast('No window to tile'); } },
    { id: 'tile-right', label: 'Tile focused window right', desc: 'Snap the current window to the right half', icon: '◨', keywords: 'tile snap right half', action: () => { if (focusedWin) tileWindow('right'); else toast('No window to tile'); } }
  ];
}
function qlActionItems(query) {
  const q = query.trim().toLowerCase();
  return qlActions()
    .filter((a) => !q || `${a.label} ${a.desc} ${a.keywords}`.toLowerCase().includes(q))
    .map((a) => ({ kind: 'action', group: 'Actions', label: a.label, desc: a.desc, icon: a.icon, keywords: a.keywords, action: a.action, qlRank: 0 }));
}
function qlScore(it, query) {
  const q = query.trim().toLowerCase();
  if (!q) return it.qlRank || 0;
  const label = String(it.label || it.name || it.title || '').toLowerCase();
  const hay = `${label} ${it.desc || ''} ${it.url || ''} ${it.path || ''} ${it.cmd || ''} ${it.keywords || ''}`.toLowerCase();
  let s = 0;
  if (label.startsWith(q)) s += 1000;
  else if (label.includes(q)) s += 800;
  if (hay.includes(q)) s += 300;
  if (hay.split(/[^a-z0-9]+/).filter(Boolean).some((w) => w.startsWith(q))) s += 250;
  if (it.kind === 'app') s += 100;
  else if (it.kind === 'command') s += 40;
  else if (it.kind === 'file' || it.kind === 'dir') s += 10;
  if (it.qlRank) s += Math.min(50, it.qlRank / 100000);
  return s;
}
function qlBuildItems(query) {
  if (!query.trim()) {
    const apps = [...appRegistry.values()].slice(0, 14).map((d) => ({
      kind: 'app', group: 'Apps', name: d.name, label: d.label, desc: d.desc || '', icon: d.icon || '▪'
    }));
    return [...qlPageItems(''), ...qlActionItems(''), ...apps];
  }
  const items = shellSearch(query).map((r) => {
    if (r.kind === 'app') return { kind: 'app', group: 'Apps', name: r.name, label: r.label, desc: r.desc, icon: r.icon || '▪' };
    if (r.kind === 'file' || r.kind === 'dir') return { kind: r.kind, group: r.kind === 'dir' ? 'Folders' : 'Files', path: r.path, label: r.label, desc: r.desc, icon: r.icon || '▪' };
    if (r.kind === 'command') return { kind: 'command', group: 'Commands', cmd: r.cmd, label: r.label, desc: r.desc, icon: r.icon || '›' };
    return r;
  });
  items.push(...qlPageItems(query));
  items.push(...qlActionItems(query));
  items.sort((a, b) => (qlScore(b, query) - qlScore(a, query)) || String(a.group).localeCompare(String(b.group)) || String(a.label || '').localeCompare(String(b.label || '')));
  return items.slice(0, 120);
}
let quickLaunchResults = [];
let quickLaunchIndex = 0;
let lastQuickFocus = null;
function renderQuickLaunch() {
  const input = $('#cmdInput');
  const box = $('#cmdResults');
  if (!input || !box) return;
  quickLaunchResults = qlBuildItems(input.value);
  quickLaunchIndex = 0;
  if (!quickLaunchResults.length) {
    box.innerHTML = `<div class="cmd-empty">No matches${input.value.trim() ? ` for “${esc(input.value.trim())}”` : ''}.</div>`;
    return;
  }
  let html = '';
  let lastGroup = null;
  quickLaunchResults.forEach((it, i) => {
    if (it.group !== lastGroup) {
      html += `<div class="cmd-group">${esc(it.group)}</div>`;
      lastGroup = it.group;
    }
    html += `<div class="cmd-item${i === 0 ? ' selected' : ''}" role="option" aria-selected="${i === 0}" data-i="${i}">
      <span class="cmd-ico">${esc(it.icon || '▪')}</span>
      <span class="cmd-t"><span class="cmd-n">${esc(it.label)}</span>${it.desc ? `<br><span class="cmd-d">${esc(it.desc)}</span>` : ''}</span>
      <span class="cmd-k">${esc(it.group)}</span>
    </div>`;
  });
  box.innerHTML = html;
  const sel = box.querySelector('.cmd-item.selected');
  if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
}
function paintQuickLaunch() {
  const box = $('#cmdResults');
  if (!box) return;
  const items = box.querySelectorAll('.cmd-item');
  items.forEach((el, i) => {
    const sel = i === quickLaunchIndex;
    el.classList.toggle('selected', sel);
    el.setAttribute('aria-selected', String(sel));
  });
  const sel = items[quickLaunchIndex];
  if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
}
function activateQuickLaunch(index) {
  const it = quickLaunchResults[index];
  if (!it) return;
  closeQuickLaunch();
  if (it.kind === 'app') {
    launch(it.name);
    return;
  }
  if (it.kind === 'file' || it.kind === 'dir') {
    for (const w of [...OS.windows]) if (w.app && w.app.name === 'filemanager') closeWindow(w);
    const openPath = it.kind === 'file'
      ? (it.path.lastIndexOf('/') > 0 ? it.path.slice(0, it.path.lastIndexOf('/')) : '/')
      : it.path;
    launch('filemanager', { path: openPath, force: true });
    return;
  }
  if (it.kind === 'command') {
    const sh = OS.shells && OS.shells[0];
    if (sh) {
      if (sh.win) focusWindow(sh.win);
      sh.run(it.cmd);
    } else {
      launch('terminal');
    }
    return;
  }
  if (it.kind === 'page') {
    launch('browser', { url: it.url, force: true });
    return;
  }
  if (it.action) {
    try { it.action(); } catch (e) { console.warn('quick launch action failed', e); toast('Action failed', 'error'); }
  }
}
function quickLaunchOpen() {
  const p = $('#cmdPalette');
  return !!p && !p.hidden;
}
function openQuickLaunch() {
  const palette = $('#cmdPalette');
  if (!palette) return;
  const startMenu = $('#startMenu');
  if (startMenu && !startMenu.hidden) {
    startMenu.hidden = true;
    const startBtn = $('#startBtn');
    if (startBtn) startBtn.setAttribute('aria-expanded', 'false');
  }
  lastQuickFocus = document.activeElement;
  palette.hidden = false;
  const input = $('#cmdInput');
  if (input) { input.value = ''; renderQuickLaunch(); input.focus(); }
  const closeBtn = $('#cmdCloseBtn');
  if (closeBtn) closeBtn.setAttribute('aria-expanded', 'true');
}
function closeQuickLaunch() {
  const palette = $('#cmdPalette');
  if (!palette || palette.hidden) return;
  palette.hidden = true;
  const closeBtn = $('#cmdCloseBtn');
  if (closeBtn) closeBtn.setAttribute('aria-expanded', 'false');
  const target = lastQuickFocus;
  const visible = (el) => !!el && typeof el.getClientRects === 'function' && el.getClientRects().length > 0;
  if (visible(target) && typeof target.focus === 'function') target.focus();
  else {
    const startBtn = $('#startBtn');
    if (visible(startBtn)) startBtn.focus();
  }
}
/* ---------- installed sites as OS apps ---------- */
const SITE_KEY = 'qminsky_installed_sites_v1';
let siteInstallReturnFocus = null;
let siteInstallApp = null;
let siteInstallWin = null;

function loadInstalledSites() {
  try {
    const raw = localStorage.getItem(SITE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) return [];
    return arr.filter((s) => s && typeof s.id === 'string' && typeof s.name === 'string' && s.name.trim() &&
      typeof s.url === 'string' && /^https?:\/\/.+/i.test(s.url));
  } catch (e) { return []; }
}
function saveInstalledSites(sites) {
  try { localStorage.setItem(SITE_KEY, JSON.stringify(sites.slice(0, 100))); } catch (e) { /* ignore */ }
}
function siteIdFor(name) {
  const base = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'site';
  return `${base}-${Math.random().toString(36).slice(2, 8)}`;
}
function registerSiteApp(site) {
  const key = 'site:' + site.id;
  if (appRegistry.has(key)) return;
  appRegistry.set(key, {
    name: key,
    label: site.name,
    icon: site.icon || '🌐',
    kind: 'app',
    priority: 1,
    baseMem: 4096,
    desc: `installed site · ${site.url}`,
    siteUrl: site.url,
    create: (opts) => makeRealBrowserApp({ ...opts, url: (opts && opts.url) || site.url }),
  });
}
function registerInstalledSites() {
  let changed = false;
  for (const s of loadInstalledSites()) {
    const key = 'site:' + s.id;
    if (!appRegistry.has(key)) { registerSiteApp(s); changed = true; }
    if (!DESKTOP_APPS.some((a) => a.name === key)) {
      DESKTOP_APPS.push({ name: key, label: s.name, icon: s.icon || '🌐' });
      changed = true;
    }
  }
  if (changed) buildDesktopIcons();
  return changed;
}
function openSiteInstall(info, app, win) {
  if (!info || !/^https?:\/\/.+/i.test(String(info.url || ''))) {
    toast('Open a web page first', 'warn');
    return;
  }
  siteInstallReturnFocus = document.activeElement;
  siteInstallApp = app || null;
  siteInstallWin = win || null;
  const name = $('#siteInstallName');
  const url = $('#siteInstallUrl');
  const icon = $('#siteInstallIcon');
  const title = String(info.title || qlPageLabel(info.url) || 'Site').trim().slice(0, 120);
  if (name) name.value = title;
  if (url) url.value = info.url;
  if (icon) icon.value = '🌐';
  const err = $('#siteInstallError');
  if (err) { err.hidden = true; err.textContent = ''; }
  const modal = $('#siteInstallModal');
  if (modal) modal.hidden = false;
  if (name) { name.focus(); name.select(); }
}
function closeSiteInstall() {
  const modal = $('#siteInstallModal');
  if (modal) modal.hidden = true;
  const win = siteInstallWin;
  siteInstallWin = null;
  const target = siteInstallReturnFocus;
  const visible = (el) => !!el && typeof el.getClientRects === 'function' && el.getClientRects().length > 0;
  if (win && OS.windows.includes(win) && !win.minimized) {
    focusWindow(win);
  } else if (visible(target) && typeof target.focus === 'function') {
    target.focus();
  }
  siteInstallApp = null;
}
function confirmSiteInstall() {
  const nameEl = $('#siteInstallName');
  const urlEl = $('#siteInstallUrl');
  const iconEl = $('#siteInstallIcon');
  const err = $('#siteInstallError');
  const name = String((nameEl && nameEl.value) || '').trim().slice(0, 80);
  const url = String((urlEl && urlEl.value) || '').trim();
  const icon = String((iconEl && iconEl.value) || '🌐').trim().slice(0, 8) || '🌐';
  const showErr = (msg) => { if (err) { err.textContent = msg; err.hidden = false; } };
  if (!name) { showErr('Enter a name for the app.'); if (nameEl) nameEl.focus(); return; }
  if (!/^https?:\/\/.+/i.test(url)) { showErr('Enter a valid http(s) URL.'); if (urlEl) urlEl.focus(); return; }
  const sites = loadInstalledSites();
  if (sites.some((s) => s.url === url)) { showErr('That site is already installed.'); return; }
  const site = { id: siteIdFor(name), name, url, icon, created: Date.now() };
  sites.push(site);
  saveInstalledSites(sites);
  registerSiteApp(site);
  const key = 'site:' + site.id;
  if (!DESKTOP_APPS.some((a) => a.name === key)) DESKTOP_APPS.push({ name: key, label: site.name, icon: site.icon });
  buildDesktopIcons();
  if (typeof buildStartMenu === 'function') buildStartMenu();
  closeSiteInstall();
  toast(`Installed ${site.name} as an app`, 'ok');
}
function installFocusedSite() {
  const w = focusedWin;
  const app = w && w.app;
  const info = app && typeof app.getCurrent === 'function' ? app.getCurrent() : null;
  if (!info || !/^https?:\/\/.+/i.test(String(info.url || ''))) {
    toast('Open a web page first', 'warn');
    return;
  }
  openSiteInstall(info, app, w);
}
function wireSiteInstall() {
  const modal = $('#siteInstallModal');
  if (!modal) return;
  const closeBtn = $('#siteInstallClose');
  const cancelBtn = $('#siteInstallCancel');
  const confirmBtn = $('#siteInstallConfirm');
  if (closeBtn) closeBtn.addEventListener('click', closeSiteInstall);
  if (cancelBtn) cancelBtn.addEventListener('click', closeSiteInstall);
  if (confirmBtn) confirmBtn.addEventListener('click', confirmSiteInstall);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeSiteInstall(); });
  ['#siteInstallName', '#siteInstallUrl', '#siteInstallIcon'].forEach((sel) => {
    const el = $(sel);
    if (el) el.addEventListener('input', () => { const err = $('#siteInstallError'); if (err) err.hidden = true; });
  });
  document.addEventListener('keydown', (e) => {
    if (modal.hidden) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeSiteInstall();
    } else if (e.key === 'Enter' && e.target !== confirmBtn) {
      e.preventDefault();
      confirmSiteInstall();
    }
  });
}

function wireQuickLaunch() {
  const palette = $('#cmdPalette');
  if (!palette) return;
  const closeBtn = $('#cmdCloseBtn');
  if (closeBtn) closeBtn.addEventListener('click', closeQuickLaunch);
  palette.addEventListener('click', (e) => { if (e.target === palette) closeQuickLaunch(); });
  const input = $('#cmdInput');
  if (input) {
    input.addEventListener('input', renderQuickLaunch);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        quickLaunchIndex = Math.min(quickLaunchResults.length - 1, quickLaunchIndex + 1);
        paintQuickLaunch();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        quickLaunchIndex = Math.max(0, quickLaunchIndex - 1);
        paintQuickLaunch();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        activateQuickLaunch(quickLaunchIndex);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeQuickLaunch();
      }
    });
  }
  const results = $('#cmdResults');
  if (results) {
    results.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (!b) return;
      activateQuickLaunch(Number(b.dataset.i));
    });
  }
  const btn = $('#paletteBtn');
  if (btn) btn.addEventListener('click', openQuickLaunch);
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (quickLaunchOpen()) closeQuickLaunch(); else openQuickLaunch();
      return;
    }
    if (e.key === 'Escape' && quickLaunchOpen()) {
      e.preventDefault();
      closeQuickLaunch();
    }
  });
}

function wireShellPanel() {
  const panel = $('#shellPanel');
  if (!panel) return;
  const openBtn = $('#shellOpenBtn');
  if (openBtn) openBtn.addEventListener('click', () => openShellPanel('search'));
  const searchBtn = $('#shellSearchBtn');
  if (searchBtn) searchBtn.addEventListener('click', () => openShellPanel('search'));
  const notifyBtn = $('#shellNotifyBtn');
  if (notifyBtn) notifyBtn.addEventListener('click', () => openShellPanel('notifications'));
  const closeBtn = $('#shellCloseBtn');
  if (closeBtn) closeBtn.addEventListener('click', closeShellPanel);
  panel.addEventListener('click', (e) => { if (e.target === panel) closeShellPanel(); });
  document.querySelectorAll('.shell-tab').forEach((b) => b.addEventListener('click', () => setShellTab(b.dataset.shellTab)));
  const input = $('#shellSearchInput');
  if (input) {
    input.addEventListener('input', renderShellResults);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        shellResultIndex = Math.min(shellResults.length - 1, shellResultIndex + 1);
        paintShellSelection();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        shellResultIndex = Math.max(0, shellResultIndex - 1);
        paintShellSelection();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        activateShellResult(shellResultIndex);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeShellPanel();
      }
    });
  }
  const results = $('#shellSearchResults');
  if (results) {
    results.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (!b) return;
      activateShellResult(Number(b.dataset.i));
    });
  }
  const themeSel = $('#shellThemeSelect');
  if (themeSel) themeSel.addEventListener('change', () => applyTheme(themeSel.value, { notify: true }));
  const langSel = $('#shellLangSelect');
  if (langSel) langSel.addEventListener('change', () => applyLanguage(langSel.value, { notify: true }));
  const browserSel = $('#shellBrowserSelect');
  if (browserSel) browserSel.addEventListener('change', () => applyDefaultBrowser(browserSel.value, { notify: true }));
  const reset = $('#shellResetWorkspace');
  if (reset) reset.addEventListener('click', () => {
    // Drop the beforeunload saver so removing the key is not immediately
    // repopulated by the page unload, then reload into a clean workspace.
    try { window.removeEventListener('beforeunload', saveWorkspace); } catch (e) { /* ignore */ }
    try { localStorage.removeItem(WORKSPACE_KEY); } catch (e) { /* ignore */ }
    location.reload();
  });
  const clear = $('#shellClearNotify');
  if (clear) clear.addEventListener('click', clearNotifications);
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      // Ctrl+K owns the quick-launch palette; close the shell panel if it is
      // open so the two overlays never stack.
      if (!panel.hidden) closeShellPanel();
      return;
    }
    if (mod && e.shiftKey && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      openShellPanel('notifications');
    }
    if (e.key === 'Escape' && !panel.hidden) {
      e.preventDefault();
      closeShellPanel();
    }
  });
  loadNotifications();
  renderNotifyBadge();
  renderSettingsControls();
}

/* ================================================================ boot */
async function loadIdentityChip() {
  const el = $('#whoamiChip');
  if (!el) return;
  try {
    const r = (window.QMSAUTH && window.QMSAUTH.fetch) ? await window.QMSAUTH.fetch('/whoami', { cache: 'no-store' }) : await fetch('/whoami', { cache: 'no-store' });
    if (!r.ok) return;
    const j = await r.json();
    if (!j || !j.authenticated || !j.account || !j.account.label) return;
    const q = j.account.quotas || {};
    const u = j.usage || {};
    el.textContent = 'signed in: ' + j.account.label;
    el.title = 'signed in as ' + j.account.label +
      ' · ' + (q.requests_per_min || 0) + ' req/min' +
      ' · ' + (q.scans_per_hour || 0) + ' scans/h' +
      ' · ' + (q.anchors_per_hour || 0) + ' anchors/h' +
      ' · ' + (u.requests_last_min || 0) + ' req last min';
    el.hidden = false;
  } catch (e) { /* identity endpoint not served (static dev server) */ }
}

/* ---- host sign-in gate (username/password when the proxy runs accounts) ---- */
let authGateOpen = false;

function loginErrorMessage(status) {
  if (status === 429) return 'Too many sign-in attempts. Wait a moment and try again.';
  if (status === 403) return 'That account is disabled or not allowed.';
  if (status === 401) return 'Invalid username or password.';
  if (status === 400) return 'Sign-in needs a username and password.';
  return 'Sign in failed (HTTP ' + status + ').';
}

function setAuthGate(open) {
  if (authGateOpen === open) return;
  authGateOpen = open;
  const gate = document.getElementById('loginGate');
  const desktop = document.getElementById('desktop');
  if (gate) gate.hidden = !open;
  if (desktop) desktop.inert = open;
  document.body.classList.toggle('gate-open', open);
  if (open) {
    const err = document.getElementById('loginError');
    if (err) { err.hidden = true; err.textContent = ''; }
    const user = document.getElementById('loginUser');
    if (user) setTimeout(() => { try { user.focus(); } catch (e) {} }, 30);
  }
}

async function submitLogin(event) {
  event.preventDefault();
  if (!authGateOpen) return;
  const user = document.getElementById('loginUser');
  const pass = document.getElementById('loginPass');
  const btn = document.getElementById('loginSubmit');
  const err = document.getElementById('loginError');
  if (!user || !pass || !btn) return;
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = 'Signing in…';
  if (err) { err.hidden = true; err.textContent = ''; }
  try {
    const r = await fetch('/login', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: user.value, password: pass.value })
    });
    try { await r.json(); } catch (e) { /* error body may not be JSON */ }
    if (r.ok) {
      setAuthGate(false);
      await loadIdentityChip();
      if (OS.ready && typeof renderTaskbar === 'function') renderTaskbar();
      return;
    }
    if (err) {
      err.textContent = loginErrorMessage(r.status);
      err.hidden = false;
    }
  } catch (e) {
    if (err) { err.textContent = 'Cannot reach the host sign-in service.'; err.hidden = false; }
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

function installLoginGate() {
  const gate = document.getElementById('loginGate');
  if (!gate || gate.dataset.wired === '1') return;
  gate.dataset.wired = '1';
  const form = document.getElementById('loginForm');
  if (form) form.addEventListener('submit', submitLogin);
  document.addEventListener('keydown', (e) => {
    if (!authGateOpen) return;
    const t = e.target;
    if (t && t.closest && t.closest('#loginGate')) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
}

async function checkAuthGate() {
  if (authGateOpen) return;
  let r;
  try {
    r = await fetch('/whoami', { cache: 'no-store', credentials: 'same-origin' });
  } catch (e) {
    return; // static/dev server or no host: leave the desktop open
  }
  if (!r.ok) return;
  let j;
  try { j = await r.json(); } catch (e) { return; }
  if (!j) return;
  if (j.authenticated) return;
  installLoginGate();
  if (j.mode === 'accounts') {
    const foot = document.getElementById('loginFoot');
    if (foot) foot.textContent = 'Host accounts';
    setAuthGate(true);
    return;
  }
  if (j.mode === 'token') {
    const form = document.getElementById('loginForm');
    if (form) form.hidden = true;
    const sub = document.getElementById('loginGateSub');
    if (sub) sub.textContent = 'This desktop requires a host token. Open it once with ?token=… or ask your administrator.';
    const foot = document.getElementById('loginFoot');
    if (foot) foot.textContent = 'Token mode';
    setAuthGate(true);
  }
}

/* Desktop background: a calm aurora haze (CSS). The 2D qsim field is the
   other option. Pure CSS, pointer-transparent, behind the desktop UI; the old
   "nebula" preference maps to Aurora. */
const DESKTOP_BG_KEY = 'qminsky_desktop_bg_v1';

let quantumBg = null;

function auroraBgEl() {
  let el = document.getElementById('desktopBg');
  if (el) return el;
  const desk = document.getElementById('desktop');
  if (!desk) return null;
  el = document.createElement('div');
  el.id = 'desktopBg';
  el.className = 'desktop-bg';
  const canvas = document.createElement('canvas');
  canvas.className = 'aurora-canvas';
  el.appendChild(canvas);
  desk.insertBefore(el, desk.firstChild);
  return el;
}

function ensureAuroraBg() {
  const el = auroraBgEl();
  if (!el) return null;
  el.hidden = false;
  if (!quantumBg) {
    const canvas = el.querySelector('canvas');
    quantumBg = createQuantumBackground(canvas);
  }
  quantumBg.resize();
  quantumBg.start();
  return el;
}

function clearAuroraBg() {
  if (quantumBg) {
    quantumBg.stop();
    quantumBg = null;
  }
  const el = document.getElementById('desktopBg');
  if (el) el.hidden = true;
}

function currentBackground() {
  try {
    const v = localStorage.getItem(DESKTOP_BG_KEY);
    // "nebula" was the previous 3D background; it is now the calm Aurora.
    return v === 'field' ? 'field' : 'aurora';
  } catch (e) { return 'aurora'; }
}

function updateBgButton() {
  const btn = document.getElementById('auroraBgBtn');
  if (!btn) return;
  const on = currentBackground() === 'aurora';
  btn.classList.toggle('on', on);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  btn.textContent = on ? 'Aurora' : 'Field';
  btn.title = on ? 'Desktop background: Aurora — click for Field' : 'Desktop background: Field — click for Aurora';
}

function setDesktopBackground(mode, opts = {}) {
  const m = mode === 'field' ? 'field' : 'aurora';
  if (m === 'aurora') {
    ensureAuroraBg();
    if (window.QMSField) window.QMSField.setEnabled(false);
  } else {
    clearAuroraBg();
    if (window.QMSField) window.QMSField.setEnabled(true);
  }
  let stored = null;
  try { stored = localStorage.getItem(DESKTOP_BG_KEY); } catch (e) { /* private mode */ }
  if (!opts.silent || stored === 'nebula' || stored === null) {
    try { localStorage.setItem(DESKTOP_BG_KEY, m); } catch (e) { /* private mode */ }
  }
  updateBgButton();
  return m;
}

/* Quantum aurora: interference fringes, qubits in superposition (two
   glowing positions, one bright), entangled pairs, and stars. 2D canvas,
   no filters, drawn at 60fps; reduced motion gets one static frame. */
function createQuantumBackground(canvas) {
  const ctx = canvas.getContext('2d');
  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  const CORE = ['120, 240, 255', '255, 190, 120', '190, 150, 255'];
  const glows = [];
  let w = 1, h = 1, dpr = 1, running = false, staticMode = mq.matches;
  let raf = 0, t0 = 0;
  let particles = [], stars = [], pairs = [];
  let pattern = null, pw = 1, ph = 1;

  function makeGlow(rgb) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, `rgba(${rgb}, 1)`);
    grad.addColorStop(0.18, `rgba(${rgb}, .85)`);
    grad.addColorStop(0.45, `rgba(${rgb}, .22)`);
    grad.addColorStop(1, `rgba(${rgb}, 0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    return c;
  }
  for (const rgb of CORE) glows.push(makeGlow(rgb));

  function buildPattern() {
    pw = Math.max(500, Math.round(w * 1.6));
    ph = Math.max(350, Math.round(h * 1.6));
    const c = document.createElement('canvas');
    c.width = pw; c.height = ph;
    const g = c.getContext('2d');
    for (let x = 0; x < pw; x += 2) {
      const s = Math.sin(x * 0.045 + Math.sin(x * 0.008) * 2.2);
      const s2 = Math.sin(x * 0.11 + 1.7);
      const a = 0.045 + 0.075 * (0.5 + 0.5 * s) + 0.030 * (0.5 + 0.5 * s2);
      g.fillStyle = `rgba(120, 230, 255, ${a})`;
      g.fillRect(x, 0, 2, ph);
    }
    pattern = c;
  }

  function makeQubit(x0, y0, pair) {
    const r = Math.random();
    return {
      x0, y0,
      drift: 6 + Math.random() * 18,
      driftSpeed: 0.03 + Math.random() * 0.08,
      ph: Math.random() * Math.PI * 2,
      spread: 12 + Math.random() * 42,
      sway: 0.15 + Math.random() * 0.40,
      speed: 0.35 + Math.random() * 0.90,
      phase: Math.random() * Math.PI * 2,
      core: 1.5 + Math.random() * 1.7,
      glow: 22 + Math.random() * 30,
      ci: r < 0.55 ? 0 : r < 0.80 ? 1 : 2,
      pair
    };
  }

  function buildScene() {
    const area = w * h;
    const count = Math.round(Math.max(90, Math.min(200, area / 2400)));
    const pairN = Math.round(count * 0.26);
    particles = [];
    for (let i = 0; i < pairN; i++) {
      const cx = Math.random() * w;
      const cy = Math.random() * h;
      particles.push(makeQubit(cx + (Math.random() - 0.5) * 70, cy + (Math.random() - 0.5) * 70, i));
      particles.push(makeQubit(cx + (Math.random() - 0.5) * 70, cy + (Math.random() - 0.5) * 70, i));
    }
    for (let i = pairN * 2; i < count; i++) {
      particles.push(makeQubit(Math.random() * w, Math.random() * h, -1));
    }
    pairs = [];
    for (let i = 0; i < pairN; i++) {
      pairs.push({ i: i * 2, j: i * 2 + 1, phase: Math.random() * Math.PI * 2 });
    }

    stars = [];
    const starN = Math.round(Math.max(100, Math.min(240, area / 1800)));
    for (let i = 0; i < starN; i++) {
      stars.push({
        x: Math.random() * w,
        y: Math.random() * h,
        r: 1.0 + Math.random() * 1.1,
        base: 0.40 + Math.random() * 0.60,
        speed: 0.5 + Math.random() * 1.8,
        ph: Math.random() * Math.PI * 2,
        rgb: Math.random() < 0.15 ? '255, 230, 190' : '210, 235, 255'
      });
    }
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    w = Math.max(1, Math.round(rect.width));
    h = Math.max(1, Math.round(rect.height));
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    buildPattern();
    buildScene();
  }

  function positions(p, t) {
    const bx = p.x0 + Math.sin(t * p.driftSpeed + p.ph) * p.drift;
    const by = p.y0 + Math.cos(t * p.driftSpeed * 0.9 + p.ph * 1.3) * p.drift * 0.7;
    const ang = t * p.sway + p.ph * 0.7;
    const rx = Math.cos(ang) * p.spread;
    const ry = Math.sin(ang) * p.spread;
    return { a: { x: bx + rx, y: by + ry }, b: { x: bx - rx, y: by - ry } };
  }

  function wash(x, y, rx, ry, rgb, alpha) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, Math.max(rx, ry));
    g.addColorStop(0, `rgba(${rgb}, ${alpha})`);
    g.addColorStop(1, `rgba(${rgb}, 0)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  function draw(t) {
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';

    const wt = t * 0.05;
    wash(w * 0.28 + Math.sin(wt) * w * 0.05, h * 0.34 + Math.cos(wt * 0.8) * h * 0.05, w * 0.55, h * 0.55, '40, 200, 220', 0.10);
    wash(w * 0.78 + Math.cos(wt * 0.7) * w * 0.06, h * 0.72 + Math.sin(wt * 0.9) * h * 0.05, w * 0.50, h * 0.50, '120, 100, 240', 0.08);

    if (pattern) {
      ctx.save();
      ctx.globalAlpha = 0.8;
      ctx.translate(w / 2, h / 2);
      ctx.rotate(Math.sin(t * 0.06) * 0.10);
      const sc = 1 + 0.03 * Math.sin(t * 0.05);
      ctx.scale(sc, sc);
      const off = (t * 14) % (pw * 0.2);
      ctx.drawImage(pattern, -pw / 2 + off, -ph / 2);
      ctx.restore();
    }

    for (const s of stars) {
      const a = s.base * (0.55 + 0.45 * Math.sin(t * s.speed + s.ph));
      ctx.fillStyle = `rgba(${s.rgb}, ${a.toFixed(3)})`;
      ctx.fillRect(s.x, s.y, s.r, s.r);
    }

    const pos = particles.map((p) => positions(p, t));
    ctx.lineWidth = 1;
    for (const pr of pairs) {
      const p1 = pos[pr.i], p2 = pos[pr.j];
      const a = 0.04 + 0.10 * (0.5 + 0.5 * Math.sin(t * 0.7 + pr.phase));
      ctx.strokeStyle = `rgba(140, 220, 255, ${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(p1.a.x, p1.a.y);
      ctx.lineTo(p2.a.x, p2.a.y);
      ctx.stroke();
    }

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const q = pos[i];
      const s = 0.5 + 0.5 * Math.sin(t * p.speed + p.phase);
      ctx.globalAlpha = 0.26 + 0.44 * (1 - s);
      ctx.drawImage(glows[p.ci], q.a.x - p.glow / 2, q.a.y - p.glow / 2, p.glow, p.glow);
      ctx.globalAlpha = 0.26 + 0.44 * s;
      ctx.drawImage(glows[p.ci], q.b.x - p.glow / 2, q.b.y - p.glow / 2, p.glow, p.glow);
      ctx.globalAlpha = 1;
      ctx.fillStyle = `rgba(${CORE[p.ci]}, ${((1 - s) * 1.0).toFixed(3)})`;
            ctx.fillRect(q.a.x - p.core / 2, q.a.y - p.core / 2, p.core, p.core);
            ctx.fillStyle = `rgba(${CORE[p.ci]}, ${(s * 1.0).toFixed(3)})`;
      ctx.fillRect(q.b.x - p.core / 2, q.b.y - p.core / 2, p.core, p.core);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  function tick(now) {
    if (!running) return;
    if (staticMode) {
      draw(0);
      running = false;
      return;
    }
    draw((now - t0) / 1000);
    raf = requestAnimationFrame(tick);
  }

  function start() {
    if (running) return;
    const rect = canvas.getBoundingClientRect();
    if (Math.round(rect.width) !== w || Math.round(rect.height) !== h) resize();
    if (staticMode) { draw(0); return; }
    running = true;
    t0 = performance.now();
    raf = requestAnimationFrame(tick);
  }

  function stop() {
    running = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  const onMQ = (e) => {
    staticMode = e.matches;
    if (staticMode) { stop(); draw(0); }
    else start();
  };
  if (mq.addEventListener) mq.addEventListener('change', onMQ);
  else if (mq.addListener) mq.addListener(onMQ);

  if (window.ResizeObserver) {
    let scheduled = false;
    const ro = new ResizeObserver(() => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        const rect = canvas.getBoundingClientRect();
        if (Math.round(rect.width) !== w || Math.round(rect.height) !== h) resize();
      });
    });
    ro.observe(canvas);
  }

  return { resize, start, stop };
}

async function boot() {
  const t0 = performance.now();
  window.__bootMarks = [];
  const bootMark = (name) => window.__bootMarks.push([name, Math.round(performance.now() - t0)]);
  if (bootEl) {
    bootEl.inert = false;
    bootEl.removeAttribute('aria-hidden');
  }
  setBoot(0.04, 'reading qminsky control plane…', 'qminsky_qsim_batch.wasm · qminsky_grover256.wasm');
  checkAuthGate();
  bootMark('start');
  // Warm the SVL/WASM browser engine after the desktop is up, not during
  // boot: compiling browser.wasm is synchronous on the main thread and would
  // hold the boot screen. The first Browser window after the warm is fast;
  // open immediately after boot and it pays the same startup once.
  setTimeout(() => {
    if (window.SvlBrowser) {
      SvlBrowser.runFetch(location.origin + '/tinybrowser/ui_test.html', { js: false }).catch(() => {});
    }
  }, 4000);
  await sleep(80);
  bootMark('before-kernels');
  setBoot(0.18, 'loading qsim/grover kernels…', 'qminsky_qsim_batch.wasm · qminsky_grover256.wasm');
  // Start both kernel compiles at once: they are independent and share no
  // state, so sequential loading wastes one kernel's compile time while the
  // other is already loaded.
  const qsimTask = loadQsim().then(() => {
    setBoot(0.30, 'qsim online', `${QSIM_PAGES} pages · ${QSIM_AMPS} amplitudes`);
  }).catch((e) => {
    console.warn('qsim load failed', e);
    setBoot(0.30, 'qsim module not found', 'qsim and qminsky will be offline');
  });
  const groverTask = loadGrover().then(() => {
    setBoot(0.44, 'grover online', `${G_PAGES} pages · ${G_PAGES * 64} hash slots`);
  }).catch((e) => {
    console.warn('grover load failed', e);
    setBoot(0.44, 'grover module not found', 'qgrep will report an offline kernel');
  });
  const qmanyTask = (window.QMany ? QMany.load() : Promise.resolve(false))
    .then((ok) => { if (!ok) console.warn('many-body kernel unavailable'); })
    .catch((e) => console.warn('many-body load failed', e));
  await Promise.all([qsimTask, groverTask, qmanyTask]);
  try { if (window.QGates) QGates.listen(); } catch (e) { /* no channel */ }
  bootMark('kernels');
  setBoot(0.58, OS.qsimEx && OS.groverEx ? 'kernels online' : 'kernels partially online',
    OS.qsimEx && OS.groverEx ? `${QSIM_PAGES}/${G_PAGES} wasm pages ready` : 'one kernel unavailable');
  setBoot(0.76, 'mounting virtual filesystem…', 'qminsky_os_fs_v1 · localStorage');
  OS.fs = loadFS();
  initFSSync();
  bootMark('fs');
  bootMark('desktop-before');
  setBoot(0.86, 'starting scheduler and control plane…', '4 registers · 6 steps · 8-way batched');
  registerInstalledSites();
  buildDesktopIcons();
  buildStartMenu();
  wireChrome();
  wireShellPanel();
  wireQuickLaunch();
  wireSiteInstall();
  applyTheme(currentTheme);
  applyLanguage(currentLang, { notify: false });
  startClock();
  bootMark('chrome');

  const desktop = $('#desktop');
  if (desktop) desktop.hidden = false;

  const shell = new Shell({ cwd: '/' });
  shell.name = 'shell';
  shell.label = 'Terminal';
  shell.icon = '»';
  const proc = makeProcess({ name: 'shell', kind: 'shell', app: shell, priority: 0, mem: 900 });
  shell.proc = proc;
  shell.pid = proc.pid;
  OS.shells.push(shell);
  const win = new Window(shell, { width: 840, height: 560, left: 160, top: 80 }).open({});
  proc.windowId = win.id;
  shell.win = win;

  installGlobalShortcuts();
  bootMark('before-restore');
  window.addEventListener('beforeunload', saveWorkspace);
  restoreWorkspace();
  loadIdentityChip();
  checkAuthGate();

  OS.ready = true;
  OS.running = true;
  OS.startedAt = Date.now();
  startScheduler();
  renderTaskbar();
  updateTaskMetrics();
  bootMark('ready');
  bootEl.classList.add('gone');
  bootEl.inert = true;
  bootEl.setAttribute('aria-hidden', 'true');
  setStatus('running', 'ok');
  // Live qsim wallpaper: the scheduler's own amplitudes drive the desktop.
  try { if (window.QMSField) window.QMSField.init(document.getElementById('osField')); } catch (e) { console.warn('field init failed', e); }
  try { if (window.QMS3D) window.QMS3D.init(); } catch (e) { console.warn('3d init failed', e); }
  // Desktop background: Nebula by default, fed by the live qsim amplitudes.
  try { setDesktopBackground(localStorage.getItem(DESKTOP_BG_KEY) || 'nebula', { silent: true }); }
  catch (e) { console.warn('desktop background init failed', e); }
  shell.printLine('');
  shell.printLine(`QMinSky OS booted in ${(performance.now() - t0).toFixed(0)} ms. Type help, qgrep quantum, qsim, or open an app from the Start menu.`, 'ok');
  notify(t('notify.boot'), t('notify.bootBody'), 'ok');
  console.log('QMinSky OS booted', { ms: performance.now() - t0, processes: OS.processes.length, wasm: { qsim: !!OS.qsimEx, grover: !!OS.groverEx } });

  // Tanakh is 2.66 MB; fetching it on the critical path held the main thread
  // for ~1s before the desktop appeared. Start it after boot so
  // `llm train tanakh` still works a few seconds later.
  setTimeout(() => {
    fetch('tanakh.txt', { cache: 'no-store' }).then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    }).then((t) => { OS.llmTanakh = t; })
      .catch((e) => { console.warn('tanakh preload failed', e); OS.llmTanakh = null; });
  }, 2500);
}

// Register the offline app shell. The worker precaches the boot, editor and
// browser assets so a cold boot and cached browsing work with the network down.
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => {
    if (!/[?&]nosw=1/.test(location.search)) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        reg.addEventListener('updatefound', () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              // A new worker is ready; let the next navigation/claim take over.
              console.info('QMinSky: new service worker ready');
            }
          });
        });
      })
      .catch((err) => console.warn('QMinSky: service worker registration failed', err));
  });
}


/* ------------------------------------------------------ shell toolset (v2)
 * Text tools, hashing, diff, jobs and shell state.  These handlers take the
 * pipeline stdin as a fifth argument; sync tools return lines, async ones
 * return a marker with a `done` promise so the pipeline can wait.
 */
function shellReadArg(arg, sh) {
  const p = normalizePath(arg, sh.cwd);
  const text = readFile(p);
  if (text == null) throw new Error(`${arg}: no such file or directory`);
  return text;
}

function shellFiles(tokens, from = 1) {
  return tokens.slice(from).filter((a) => !a.startsWith('-'));
}

function shellInput(tokens, sh, stdin) {
  const files = shellFiles(tokens);
  const text = files.length ? files.map((f) => shellReadArg(f, sh)).join('') : (stdin == null ? '' : String(stdin));
  return { text, lines: stdinLines(text), files };
}

function shellTextBytes(text) {
  return new TextEncoder().encode(text).length;
}

Object.assign(OS.commands, {
  history: (tokens, sh) => {
    if (tokens.includes('-c')) {
      sh.history.length = 0;
      sh.historyIdx = 0;
      return [L('history cleared', 'dim')];
    }
    const n = parseInt(tokens.find((t) => /^-\d+$/.test(t)) ? tokens.find((t) => /^-\d+$/.test(t)).slice(1) : '', 10);
    const start = Number.isFinite(n) ? Math.max(0, sh.history.length - n) : 0;
    return sh.history.slice(start).map((h, i) => L(`${String(start + i + 1).padStart(4)}  ${h}`, 'out'));
  },

  alias: (tokens, sh) => {
    const spec = tokens[1];
    if (!spec) {
      const names = Object.keys(sh.aliases).sort();
      if (!names.length) return [L('(no aliases)', 'dim')];
      return names.map((n) => L(`${n}='${sh.aliases[n]}'`, 'out'));
    }
    const eq = spec.indexOf('=');
    if (eq <= 0) return [L('usage: alias name=value', 'warn')];
    const name = spec.slice(0, eq);
    const value = spec.slice(eq + 1);
    if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(name)) return [L(`alias: bad name '${name}'`, 'err')];
    sh.aliases[name] = value;
    shellSaveJSON(SHELL_ALIAS_KEY, sh.aliases);
    return [L(`${name}='${value}'`, 'dim')];
  },

  export: (tokens, sh) => {
    const spec = tokens[1];
    if (!spec) {
      const names = Object.keys(sh.env).sort();
      if (!names.length) return [L('(no variables)', 'dim')];
      return names.map((n) => L(`${n}=${sh.env[n]}`, 'out'));
    }
    const eq = spec.indexOf('=');
    if (eq <= 0) return [L('usage: export NAME=value', 'warn')];
    const name = spec.slice(0, eq);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return [L(`export: bad name '${name}'`, 'err')];
    sh.env[name] = spec.slice(eq + 1);
    shellSaveJSON(SHELL_ENV_KEY, sh.env);
    return [L(`${name}=${sh.env[name]}`, 'dim')];
  },

  env: (tokens, sh) => OS.commands.export([], sh),

  which: (tokens, sh) => {
    const name = tokens[1];
    if (!name) return [L('usage: which <command>', 'warn')];
    if (sh.aliases[name]) return [L(`${name}: aliased to '${sh.aliases[name]}'`, 'out')];
    if (OS.commands[name]) return [L(`${name}: shell builtin`, 'out')];
    if (QMS_consoleScripts[name]) return [L(`${name}: pip console script`, 'out')];
    return [L(`${name}: not found`, 'err')];
  },

  time: (tokens, sh) => {
    const rest = tokens.slice(1).join(' ');
    if (!rest) return [L('usage: time <command>', 'warn')];
    const t0 = performance.now();
    const out = sh.execute(rest);
    const marker = sh.lastMarker;
    if (marker && marker.done) {
      return {
        __timeAsync: true,
        done: Promise.resolve(marker.done).then(() => {
          sh.printLine(`real ${(performance.now() - t0).toFixed(1)} ms`, 'dim');
        }),
      };
    }
    const ms = performance.now() - t0;
    if (isAsyncMarker(out)) return out;
    return [...out, L(`real ${ms.toFixed(1)} ms`, 'dim')];
  },

  sleep: (tokens) => {
    const secs = parseFloat(tokens[1] || '1');
    if (!Number.isFinite(secs) || secs < 0) return [L('usage: sleep <seconds>', 'warn')];
    return { __sleepAsync: true, done: new Promise((resolve) => setTimeout(resolve, Math.round(secs * 1000))) };
  },

  jobs: (tokens, sh) => {
    if (!sh.jobs.length) return [L('(no jobs)', 'dim')];
    return sh.jobs.map((j) => {
      const ms = Date.now() - j.started;
      return L(`[${j.id}] ${j.status.padEnd(9)} ${String(ms).padStart(6)} ms  ${j.cmd}`, j.status === 'done' ? 'out' : 'warn');
    });
  },

  fg: (tokens, sh) => {
    const id = tokens[1] && tokens[1].startsWith('%') ? parseInt(tokens[1].slice(1), 10) : null;
    const job = id != null ? sh.jobs.find((j) => j.id === id) : sh.jobs[sh.jobs.length - 1];
    if (!job) return [L('fg: no such job', 'err')];
    if (job.status !== 'running' || !job.done) {
      job.status = 'done';
      return [L(`[${job.id}] ${job.cmd}`, 'dim')];
    }
    return {
      __fgAsync: true,
      done: Promise.resolve(job.done).then(() => {
        job.status = 'done';
        sh.printLine(`[${job.id}] done  ${job.cmd}`, 'dim');
      }),
    };
  },

  sh: (tokens, sh) => {
    const file = tokens[1];
    if (!file) return [L('usage: sh <script>', 'warn')];
    let text;
    try { text = shellReadArg(file, sh); } catch (err) { return [L(`sh: ${err.message}`, 'err')]; }
    for (const line of text.split('\n')) {
      const cmd = line.trim();
      if (!cmd || cmd.startsWith('#')) continue;
      const out = sh.execute(cmd);
      for (const l of out) sh.printLine(l.text, l.cls || 'out');
    }
    return [];
  },

  head: (tokens, sh, redirectPath, append, stdin) => {
    let n = 10;
    const files = [];
    for (let i = 1; i < tokens.length; i++) {
      if (tokens[i] === '-n') n = parseInt(tokens[++i], 10) || 10;
      else if (/^-\d+$/.test(tokens[i])) n = parseInt(tokens[i].slice(1), 10);
      else if (!tokens[i].startsWith('-')) files.push(tokens[i]);
    }
    const { lines } = commandInput(['head', ...files], sh, stdin);
    return lines.slice(0, Math.max(0, n)).map((l) => L(l, 'out'));
  },

  tail: (tokens, sh, redirectPath, append, stdin) => {
    let n = 10;
    const files = [];
    for (let i = 1; i < tokens.length; i++) {
      if (tokens[i] === '-n') n = parseInt(tokens[++i], 10) || 10;
      else if (/^-\d+$/.test(tokens[i])) n = parseInt(tokens[i].slice(1), 10);
      else if (!tokens[i].startsWith('-')) files.push(tokens[i]);
    }
    const { lines } = commandInput(['tail', ...files], sh, stdin);
    return (n <= 0 ? [] : lines.slice(-n)).map((l) => L(l, 'out'));
  },

  wc: (tokens, sh, redirectPath, append, stdin) => {
    const { text } = shellInput(tokens, sh, stdin);
    const bytes = shellTextBytes(text);
    const lines = text.length ? text.replace(/\n$/, '').split('\n').length : 0;
    const words = (text.match(/\S+/g) || []).length;
    const flags = tokens.filter((t) => /^-[lwc]+$/.test(t));
    if (flags.length) {
      const parts = [];
      for (const f of flags.map((x) => x.slice(1)).join('')) {
        if (f === 'l') parts.push(lines);
        if (f === 'w') parts.push(words);
        if (f === 'c') parts.push(bytes);
      }
      return [L(parts.join(' '), 'out')];
    }
    return [L(`${lines} ${words} ${bytes}`, 'out')];
  },

  sort: (tokens, sh, redirectPath, append, stdin) => {
    const { lines } = shellInput(tokens, sh, stdin);
    const numeric = tokens.includes('-n');
    const reverse = tokens.includes('-r');
    const uniq = tokens.includes('-u');
    let out = lines.slice();
    out.sort((a, b) => (numeric ? (parseFloat(a) || 0) - (parseFloat(b) || 0) : a < b ? -1 : a > b ? 1 : 0));
    if (reverse) out.reverse();
    if (uniq) out = out.filter((v, i) => i === 0 || v !== out[i - 1]);
    return out.map((l) => L(l, 'out'));
  },

  uniq: (tokens, sh, redirectPath, append, stdin) => {
    const { lines } = shellInput(tokens, sh, stdin);
    const counts = tokens.includes('-c');
    const out = [];
    let prev = null;
    let n = 0;
    for (const line of lines) {
      if (line === prev) { n += 1; continue; }
      if (prev != null) out.push(counts ? `${String(n).padStart(4)} ${prev}` : prev);
      prev = line;
      n = 1;
    }
    if (prev != null) out.push(counts ? `${String(n).padStart(4)} ${prev}` : prev);
    return out.map((l) => L(l, 'out'));
  },

  grep: (tokens, sh, redirectPath, append, stdin) => {
    const flags = tokens.filter((t) => t.startsWith('-'));
    const rest = tokens.slice(1).filter((t) => !t.startsWith('-'));
    const pattern = rest.shift();
    if (!pattern) return [L('usage: grep [-n] [-i] [-v] [-c] <pattern> [file...]', 'warn')];
    let re;
    try { re = new RegExp(pattern, flags.includes('-i') ? 'i' : ''); }
    catch (err) { return [L(`grep: bad pattern: ${err.message}`, 'err')]; }
    const showNum = flags.includes('-n');
    const invert = flags.includes('-v');
    const count = flags.includes('-c');
    if (!rest.length) {
      const lines = stdinLines(stdin);
      const hits = [];
      lines.forEach((line, i) => {
        const m = re.test(line);
        if (m !== invert) hits.push(showNum ? `${i + 1}:${line}` : line);
      });
      return [L(count ? String(hits.length) : hits.join('\n'), 'out')].filter((l) => l.text !== '');
    }
    const out = [];
    for (const f of rest) {
      let text;
      try { text = shellReadArg(f, sh); } catch (err) { out.push(L(`grep: ${err.message}`, 'err')); continue; }
      const lines = text.length ? text.replace(/\n$/, '').split('\n') : [];
      let hits = 0;
      lines.forEach((line, i) => {
        const m = re.test(line);
        if (m !== invert) {
          hits += 1;
          if (!count) out.push(L(`${rest.length > 1 ? f + ':' : ''}${showNum ? (i + 1) + ':' : ''}${line}`, 'out'));
        }
      });
      if (count) out.push(L(`${rest.length > 1 ? f + ':' : ''}${hits}`, 'out'));
    }
    return out;
  },

  base64: (tokens, sh, redirectPath, append, stdin) => {
    const dec = tokens.includes('-d') || tokens.includes('--decode');
    const { text } = shellInput(tokens.filter((t) => t !== '-d' && t !== '--decode'), sh, stdin);
    if (!dec) {
      const bytes = new TextEncoder().encode(text);
      let bin = '';
      for (const b of bytes) bin += String.fromCharCode(b);
      return [L(btoa(bin), 'out')];
    }
    try {
      const bin = atob(text.replace(/\s+/g, ''));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return [L(new TextDecoder('utf-8', { fatal: true }).decode(bytes), 'out')];
    } catch (err) {
      return [L('base64: input is not base64-encoded UTF-8 text', 'err')];
    }
  },

  sha1sum: (tokens, sh, redirectPath, append, stdin) => ({
    __hashAsync: true, done: hashSumCommand('sha1', tokens, sh, stdin),
  }),
  sha256sum: (tokens, sh, redirectPath, append, stdin) => ({
    __hashAsync: true, done: hashSumCommand('sha256', tokens, sh, stdin),
  }),
  md5sum: (tokens, sh, redirectPath, append, stdin) => ({
    __hashAsync: true, done: hashSumCommand('md5', tokens, sh, stdin),
  }),

  diff: (tokens, sh, redirectPath, append, stdin) => {
    if (typeof GitSVL === 'undefined' || typeof GitSVL.diffFiles !== 'function') {
      return [L('diff: git_core.js failed to load', 'err')];
    }
    const stat = tokens.includes('--stat');
    const files = tokens.slice(1).filter((t) => !t.startsWith('-'));
    if (files.length !== 2) return [L('usage: diff [--stat] <a> <b>', 'warn')];
    let a;
    let b;
    try { a = shellReadArg(files[0], sh); b = shellReadArg(files[1], sh); }
    catch (err) { return [L(`diff: ${err.message}`, 'err')]; }
    const job = (async () => {
      const lines = await GitSVL.diffFiles(a, b, files[0], files[1], { stat });
      for (const l of lines) sh.printLine(l.text, l.cls || 'out');
    })().catch((err) => sh.printLine(`diff: ${err && err.message ? err.message : err}`, 'err'));
    return { __diffAsync: true, done: job };
  },

  tree: (tokens, sh) => {
    let pathToken = null;
    let depth = Infinity;
    for (let i = 1; i < tokens.length; i++) {
      if (tokens[i] === '-L') { depth = parseInt(tokens[++i], 10) || Infinity; continue; }
      if (!tokens[i].startsWith('-') && !pathToken) pathToken = tokens[i];
    }
    const root = normalizePath(pathToken || sh.cwd, sh.cwd);
    if (!OS.fs.dirs.includes(root) && !OS.fs.files[root]) return [L(`tree: ${pathToken}: no such file or directory`, 'err')];
    const out = [L(root, 'ok')];
    const walk = (dir, prefix, level) => {
      if (level > depth) return;
      const entries = listDir(dir);
      entries.forEach((e, idx) => {
        const last = idx === entries.length - 1;
        out.push(L(`${prefix}${last ? '└── ' : '├── '}${e.name}${e.type === 'dir' ? '/' : ''}`, e.type === 'dir' ? 'ok' : 'out'));
        if (e.type === 'dir') walk(e.path, prefix + (last ? '    ' : '│   '), level + 1);
      });
    };
    if (OS.fs.dirs.includes(root)) walk(root, '', 1);
    const dirs = 0;
    return out;
  },

  du: (tokens, sh) => {
    const summary = tokens.includes('-s');
    const pathToken = tokens.slice(1).find((t) => !t.startsWith('-')) || sh.cwd;
    const root = normalizePath(pathToken, sh.cwd);
    if (!OS.fs.dirs.includes(root) && !OS.fs.files[root]) return [L(`du: ${pathToken}: no such file or directory`, 'err')];
    const sizeOf = (dir) => {
      let total = 0;
      for (const [p, meta] of Object.entries(OS.fs.files)) {
        if (p === dir || p.startsWith(dir === '/' ? '/' : dir + '/')) total += shellTextBytes(meta.content || '');
      }
      return total;
    };
    const out = [];
    if (!summary) {
      for (const d of OS.fs.dirs.filter((d) => d === root || d.startsWith(root === '/' ? '/' : root + '/')).sort()) {
        out.push(L(`${String(sizeOf(d)).padStart(8)}  ${d}`, 'out'));
      }
    }
    if (OS.fs.files[root] != null) out.push(L(`${String(shellTextBytes(OS.fs.files[root].content || '')).padStart(8)}  ${root}`, 'out'));
    else out.push(L(`${String(sizeOf(root)).padStart(8)}  ${root}`, 'ok'));
    return out;
  },

  file: (tokens, sh) => {
    const files = shellFiles(tokens);
    if (!files.length) return [L('usage: file <path>...', 'warn')];
    const out = [];
    for (const f of files) {
      const p = normalizePath(f, sh.cwd);
      const text = readFile(p);
      if (text == null) {
        if (OS.fs.dirs.includes(p)) out.push(L(`${p}: directory`, 'dim'));
        else out.push(L(`${p}: cannot open`, 'err'));
        continue;
      }
      const binary = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text);
      const bytes = new TextEncoder().encode(text).length;
      const lines = text.length ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0;
      out.push(L(`${p}: ${binary ? 'contains control bytes (the OS VFS is text-only)' : 'UTF-8 text'}, ${bytes} bytes, ${lines} lines`, binary ? 'warn' : 'out'));
    }
    return out;
  },

  open: (tokens, sh) => {
    const p = normalizePath(tokens[1] || sh.cwd, sh.cwd);
    if (OS.fs.dirs.includes(p)) {
      const w = launch('files', { path: p });
      return [L(w ? `open ${p} (files)` : 'open: file manager unavailable', w ? 'dim' : 'err')];
    }
    if (OS.fs.files[p] != null) return OS.commands.editor(['editor', p], sh);
    return [L(`open: ${tokens[1] || p}: no such file or directory`, 'err')];
  },

  verify: (tokens, sh) => {
    const p = normalizePath(tokens[1] || '', sh.cwd);
    if (!tokens[1]) return [L('usage: verify <path>', 'warn')];
    const A = window.QMSAudit;
    if (!A) return [L('verify: audit core not loaded', 'err')];
    const binding = A.fileBinding(p);
    if (binding.missing) return [L(`verify: ${p}: no such file`, 'err')];
    let entries = [];
    try {
      const data = JSON.parse(A.exportJson() || '{}');
      entries = Array.isArray(data.entries) ? data.entries : [];
    } catch (err) { return [L('verify: audit log unreadable', 'err')]; }
    let last = null;
    let lastSeq = null;
    let fallback = null;
    let fallbackSeq = null;
    for (const e of entries) {
      for (const o of (e.outputs || [])) {
        if (!o || o.path !== p || !o.sha256) continue;
        if (e.action === 'terminal.bind') { last = o; lastSeq = e.seq; }
        else if (!fallback) { fallback = o; fallbackSeq = e.seq; }
      }
    }
    if (!last && fallback) { last = fallback; lastSeq = fallbackSeq; }
    if (!last) {
      return [L(`verify: ${p}: no audit binding`, 'warn'),
        L(`  current sha256 ${binding.sha256}`, 'dim'),
        L(`  bind it with: audit bind ${p}`, 'dim')];
    }
    const ok = last.sha256 === binding.sha256;
    return [
      L(`verify: ${p}: ${ok ? 'MATCH' : 'CHANGED'}`, ok ? 'ok' : 'err'),
      L(`  current  ${binding.sha256}`, 'dim'),
      L(`  bound    ${last.sha256}  (seq ${lastSeq != null ? lastSeq : '?'})`, 'dim'),
    ];
  },
});

async function hashSumCommand(algo, tokens, sh, stdin) {
  const files = shellFiles(tokens);
  try {
    if (files.length) {
      for (const f of files) {
        const text = shellReadArg(f, sh);
        const hex = await HashSVL.hex(algo, new TextEncoder().encode(text));
        sh.printLine(`${hex}  ${f}`, 'out');
      }
    } else {
      const text = stdin == null ? '' : String(stdin);
      const hex = await HashSVL.hex(algo, new TextEncoder().encode(text));
      sh.printLine(`${hex}  -`, 'out');
    }
  } catch (err) {
    sh.printLine(`${algo}sum: ${err && err.message ? err.message : err}`, 'err');
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

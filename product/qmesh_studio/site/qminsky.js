'use strict';

// QMinSky supercomputer: a register machine whose Q-seeding branches are
// encoded as qubits of one 2^bp statevector.  The qminsky_qsim_batch.wasm
// kernel applies all bp Ry rotations and all bp marginal scans in one call.

const BPS = [4, 8, 12, 16, 18, 20];
const AMPS_BASE = 0x100000;
const OUT_BASE = 0x900000;
const MEM_PAGES = 230;
const M31 = 0x7fffffff;
const PROGRAM = [
  { n: '01', title: 'Q-seed', body: 'one wasm call' },
  { n: '02', title: 'Marginals', body: 'nmeas=bp' },
  { n: '03', title: 'Threshold', body: '4096 levels' },
  { n: '04', title: 'Bits', body: 'bitQ vs bitT' },
  { n: '05', title: 'Update', body: 'ctr += ones' },
  { n: '06', title: 'Advance', body: 'reg, pc' },
];

// 129-entry 0..pi Q10000 table from examples/photonic_qminsky.svl.
const TABLE = [
  10000, 9994, 9976, 9946, 9904, 9850, 9785, 9708, 9619, 9520, 9410, 9289, 9157, 9016, 8865, 8705,
  8536, 8358, 8172, 7978, 7778, 7571, 7357, 7138, 6913, 6684, 6451, 6215, 5975, 5734, 5490, 5245,
  5000, 4755, 4510, 4266, 4025, 3785, 3549, 3316, 3087, 2862, 2643, 2429, 2222, 2022, 1828, 1642,
  1464, 1295, 1135, 984, 843, 711, 590, 480, 381, 292, 215, 150, 96, 54, 24, 6, 0, 6, 24, 54, 96,
  150, 215, 292, 381, 480, 590, 711, 843, 984, 1135, 1295, 1464, 1642, 1828, 2022, 2222, 2429, 2643,
  2862, 3087, 3316, 3549, 3785, 4025, 4266, 4510, 4755, 5000, 5245, 5490, 5734, 5975, 6215, 6451,
  6684, 6913, 7138, 7357, 7571, 7778, 7978, 8172, 8358, 8536, 8705, 8865, 9016, 9157, 9289, 9410,
  9520, 9619, 9708, 9785, 9850, 9904, 9946, 9976, 9994, 10000,
];

// Measured on the SVL harness: ms per candidate, best of reps, nmeas=bp for
// batched and the old per-branch driver for the Q arm.
const HARNESS = [
  { bp: 4, full: 0.17, old: 0.49, ratio: 2.9 },
  { bp: 8, full: 0.27, old: 1.00, ratio: 3.7 },
  { bp: 12, full: 0.47, old: 1.73, ratio: 3.6 },
  { bp: 16, full: 3.22, old: 7.00, ratio: 2.2 },
  { bp: 18, full: 13.03, old: 43.86, ratio: 3.4 },
  { bp: 20, full: 53.82, old: 191.38, ratio: 3.6 },
];

const LUT = (() => {
  const stops = [
    [2, 6, 14], [8, 28, 52], [10, 70, 110], [30, 180, 210],
    [180, 245, 255], [255, 255, 255],
  ];
  const out = [];
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    const pos = t * (stops.length - 1);
    const s = Math.min(stops.length - 2, Math.floor(pos));
    const f = pos - s;
    const a = stops[s];
    const b = stops[s + 1];
    out.push([
      Math.round(a[0] + (b[0] - a[0]) * f),
      Math.round(a[1] + (b[1] - a[1]) * f),
      Math.round(a[2] + (b[2] - a[2]) * f),
    ]);
  }
  return out;
})();

const el = (id) => document.getElementById(id);
const state = {
  bp: 20,
  seed: 42,
  ctr: [0, 0, 5, 0],
  ctl: [0, 0, 2, 0],
  reg: 2,
  pc: 0,
  step: 0,
  running: false,
  paused: false,
  timer: 0,
  target: 0,
  tick: null,
  full: true,
  selectedQ: -1,
  last: null,
  history: [],
  field: null,
  fieldNeedsDraw: true,
  amps: null,
  ready: false,
  loadMs: 0,
};

let ex = null;
let mem = null;

function fmtExact(n) {
  return n.toLocaleString('en-US');
}

function fmtCompact(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + 'G';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  return String(n);
}

function bits(index, n) {
  return (index >>> 0).toString(2).padStart(n, '0');
}

function toast(message) {
  const node = el('toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => node.classList.remove('show'), 3200);
}

function setStatus(text, error) {
  const pill = el('statusPill');
  el('statusText').textContent = text;
  pill.classList.toggle('error', !!error);
}

function xs31(s) {
  let x = s & M31;
  x ^= (x << 13) & M31;
  x ^= x >>> 17;
  x ^= (x << 5) & M31;
  return x & M31;
}

function shift_i(low, ctl) {
  return Math.trunc((173 * low + 419 * ctl) * 128 / 6283);
}

function computeStream(bp, sh, seed) {
  let ps = xs31((seed + 19088743) | 0);
  let ts = xs31((seed + 165559113) | 0);
  const shOff = (sh << 24) & M31;
  const rows = [];
  for (let q = 0; q < bp; q++) {
    ps = xs31(ps);
    ts = xs31(ts);
    const s2 = (ps + shOff) & M31;
    const u = (s2 >>> 14) / 131072.0;
    const i = s2 >>> 24;
    const frac = (s2 >>> 14) & 1023;
    const pTable = TABLE[i] + Math.trunc((TABLE[i + 1] - TABLE[i]) * frac / 1024);
    const thr = (ts >>> 20) & 4095;
    rows.push({
      q, ps, s2, u, i, frac, pTable, thr,
      bitT: thr * 10000 < pTable * 4096 ? 1 : 0,
    });
  }
  return rows;
}

function computeRows(bp, sh, seed, p) {
  const rows = computeStream(bp, sh, seed);
  let maxDevCos2 = 0;
  let maxDev = 0;
  let flips = 0;
  let nearQ = 0;
  let nearT = 0;
  let confidentFlips = 0;
  for (const r of rows) {
    const pQ = p[r.q];
    const pQint = Math.round(pQ * 10000);
    r.pQ = pQ;
    r.pQint = pQint;
    r.dev = pQint - r.pTable;
    r.devCos2 = pQ - Math.cos(Math.PI * r.u) ** 2;
    r.bitQ = r.thr * 10000 < pQint * 4096 ? 1 : 0;
    r.flip = r.bitQ !== r.bitT;
    r.nearQ = Math.abs(r.pQ - (r.thr * 4096 / 10000)) < 0.0004;
    r.nearT = Math.abs(r.pTable - (r.thr * 10000 / 4096)) < 4;
    if (r.nearQ) nearQ++;
    if (r.nearT) nearT++;
    if (r.flip) {
      flips++;
      if (!r.nearQ && !r.nearT) confidentFlips++;
    }
    if (Math.abs(r.devCos2) > maxDevCos2) maxDevCos2 = Math.abs(r.devCos2);
    if (Math.abs(r.dev) > maxDev) maxDev = Math.abs(r.dev);
  }
  return { rows, maxDevCos2, maxDev, flips, nearQ, nearT, confidentFlips };
}

async function loadWasm() {
  const t0 = performance.now();
  const res = await fetch('qminsky_qsim_batch.wasm', { cache: 'no-store' });
  if (!res.ok) throw new Error(`wasm fetch failed: ${res.status} ${res.statusText}`);
  const bytes = await res.arrayBuffer();
  const mod = new WebAssembly.Module(bytes);
  const inst = await WebAssembly.instantiate(mod, {
    env: {
      cos_pi_u: (u) => Math.cos(Math.PI * u / 131072.0),
      sin_pi_u: (u) => Math.sin(Math.PI * u / 131072.0),
    },
  });
  ex = inst.exports;
  mem = ex.memory;
  const pages = mem.buffer.byteLength / 65536;
  if (pages < MEM_PAGES) mem.grow(MEM_PAGES - pages);
  if (typeof ex.qminsky_qsim_batch_qsim_batch !== 'function') {
    throw new Error('qminsky_qsim_batch_qsim_batch export missing');
  }
  state.loadMs = performance.now() - t0;
}

function callQsim(bp, nmeas, sh, seed) {
  const n = 1 << bp;
  const buffer = mem.buffer;
  const dv = new DataView(buffer);
  dv.setInt32(AMPS_BASE, n, true);
  dv.setInt32(OUT_BASE, nmeas, true);
  const t0 = performance.now();
  const ret = ex.qminsky_qsim_batch_qsim_batch(AMPS_BASE, OUT_BASE, bp, nmeas, sh, seed);
  const dt = performance.now() - t0;
  if (ret !== bp) throw new Error(`qsim_batch returned ${ret}, expected ${bp}`);
  const out = mem.buffer;
  return {
    p: new Float32Array(out, OUT_BASE + 4, nmeas),
    amps: new Float32Array(out, AMPS_BASE + 4, n),
    dt,
  };
}

function drawField(amps, bp, full) {
  const w = 1 << Math.floor(bp / 2);
  const h = 1 << Math.ceil(bp / 2);
  const n = w * h;
  let cw = w;
  let ch = h;
  if (!full) {
    const scale = Math.min(1, 512 / Math.max(w, h));
    cw = Math.max(1, Math.round(w * scale));
    ch = Math.max(1, Math.round(h * scale));
  }
  const canvas = el('fieldCanvas');
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(cw, ch);
  const data = img.data;
  let maxV = 0;
  let topIndex = 0;
  let topV = -1;
  let allZero = 0;
  for (let i = 0; i < n; i++) {
    const v = amps[i] * amps[i];
    if (v > maxV) maxV = v;
    if (v > topV) {
      topV = v;
      topIndex = i;
    }
    if (i === 0) allZero = v;
  }
  if (maxV <= 0) maxV = 1;
  let px = 0;
  for (let y = 0; y < ch; y++) {
    const sy = Math.floor((y * h) / ch);
    const rowBase = sy * w;
    for (let x = 0; x < cw; x++) {
      const sx = Math.floor((x * w) / cw);
      const v = amps[rowBase + sx] * amps[rowBase + sx];
      const t = Math.pow(v / maxV, 0.45);
      const c = LUT[(t * 255) | 0];
      data[px++] = c[0];
      data[px++] = c[1];
      data[px++] = c[2];
      data[px++] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const floor = Math.floor(bp / 2);
  const ceil = Math.ceil(bp / 2);
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(160, 225, 245, 0.16)';
  for (let k = 1; k < bp; k++) {
    if (k < floor) {
      const x = Math.round((cw * Math.pow(2, k)) / Math.pow(2, floor));
      if (x > 0 && x < cw - 1) {
        ctx.beginPath();
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, ch);
        ctx.stroke();
      }
    } else {
      const l = k - floor;
      const y = Math.round((ch * Math.pow(2, l)) / Math.pow(2, ceil));
      if (y > 0 && y < ch - 1) {
        ctx.beginPath();
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(cw, y + 0.5);
        ctx.stroke();
      }
    }
  }
  ctx.restore();
  const result = { w, h, n, cw, ch, maxV, topIndex, topV, allZero, full, bp };
  state.field = result;
  state.fieldNeedsDraw = false;
  return result;
}

function fieldQuoteHtml() {
  const rows = state.last.rows;
  if (state.selectedQ >= 0 && rows[state.selectedQ]) {
    const r = rows[state.selectedQ];
    const dev = r.dev >= 0 ? '+' : '';
    return `q<b>${r.q}</b> · p <b>${r.pQ.toFixed(6)}</b> · thr <b>${r.thr}</b><br>` +
      `bit Q/T <b>${r.bitQ}/${r.bitT}</b>` +
      (r.flip ? ' · <span style="color:var(--red)">flip</span>' : '') +
      ` · dev <b>${dev}${r.dev}</b> Q10000`;
  }
  const f = state.field;
  return `top basis <b>${bits(f.topIndex, state.bp)}</b> · p <b>${f.topV.toExponential(2)}</b><br>` +
    `|0..0> p <b>${f.allZero.toExponential(2)}</b>`;
}

function renderField() {
  if (!state.amps || !state.last) return;
  if (state.fieldNeedsDraw || !state.field ||
      state.field.bp !== state.bp || state.field.full !== state.full) {
    drawField(state.amps, state.bp, state.full);
  }
  const f = state.field;
  el('fieldHint').textContent =
    `${f.cw} × ${f.ch} · ${fmtExact(f.n)} amplitudes · normalized |amp|²`;
  el('fieldMeta').textContent =
    `${f.full ? 'full' : 'downsample 512'} · max |amp|² ${f.maxV.toExponential(2)}`;
  el('fieldQuote').innerHTML = fieldQuoteHtml();
  const floor = Math.floor(state.bp / 2);
  el('fieldLegend').innerHTML =
    `<span class="legend-ramp"></span><span>0 → max</span>` +
    `<span>x: q0..q${floor - 1} · y: q${floor}..q${state.bp - 1}</span>`;
  el('fieldNote').textContent = state.full
    ? `Full field: ${fmtExact(f.n)} pixels. Uncheck to downsample to 512 px for speed.`
    : `Downsampled to ${f.cw}×${f.ch}; the wasm still computed all ${fmtExact(f.n)} amplitudes.`;
}

function renderBranchTable() {
  const rows = state.last.rows;
  const h = state.last;
  const head = `<div class="branch-head">
    <span>q</span><span>u</span><span>p_qsim</span><span>p_qsim</span><span>p_table</span><span>Δ Q10000</span>
    <span>thr</span><span>bit Q</span><span>bit T</span><span>flip</span>
  </div>`;
  const body = rows.map((r) => {
    const near = (r.nearQ || r.nearT) ? ' near' : '';
    const dev = r.dev >= 0 ? '+' : '';
    return `<div class="branch-row${r.flip ? ' flip' : ''}${near ? ' near' : ''}${r.q === state.selectedQ ? ' sel' : ''}" data-q="${r.q}">
      <span class="b-q">q${r.q}</span>
      <span class="b-u">${r.u.toFixed(6)}</span>
      <span><i class="b-p" style="display:block;width:${(r.pQ * 100).toFixed(2)}%"></i></span>
      <span class="b-pv">${r.pQ.toFixed(6)}</span>
      <span class="b-t">${r.pTable}</span>
      <span class="b-dev${near ? ' near' : ''}">${dev}${r.dev}</span>
      <span class="b-thr">${r.thr}</span>
      <span class="b-bit ${r.bitQ ? 'one' : 'zero'}">${r.bitQ}</span>
      <span class="b-bit ${r.bitT ? 'one' : 'zero'}">${r.bitT}</span>
      <span class="b-flip${r.flip ? ' flipped' : ''}">${r.flip ? 'flip' : '—'}</span>
    </div>`;
  }).join('');
  el('branchTable').innerHTML = head + body;
  el('branchMeta').textContent =
    `${h.bp} rows · ${h.flips} flips · max Δ ${h.maxDev} Q10000 · wasm |cos²| ≤ ${h.maxDevCos2.toExponential(1)}`;
  el('branchLegend').innerHTML =
    `<span><i class="swatch one"></i>bit Q = qsim marginal</span>` +
    `<span><i class="swatch zero"></i>bit T = 129-point table</span>` +
    `<span><i class="swatch flip"></i>flip only if near threshold</span>` +
    `<span>Δ = p_qsim − p_table, in Q10000</span>`;
}

function renderTrace() {
  const head = `<div class="trace-head">
    <span>step</span><span>pc</span><span>reg</span><span>ctr</span><span>ctl</span>
    <span>sh</span><span>ones</span><span>ms</span><span>Δ</span><span>top p</span>
  </div>`;
  const body = state.history.map((h) => `<div class="trace-row">
    <span>${h.step}</span><span>${h.pc}</span><span>${h.reg}</span>
    <span>${h.ctr}</span><span>${h.ctl}</span><span>${h.sh}</span>
    <span>${h.ones}</span><span class="tr-ms">${(h.dt * 1000).toFixed(2)}</span>
    <span${h.maxDev > 1 ? ' style="color:var(--amber)"' : ''}>${h.maxDev}</span>
    <span>${h.topP.toExponential(1)}</span>
  </div>`).join('');
  el('trace').innerHTML = head + body;
}

function renderMachine() {
  const s = state;
  el('machineState').textContent =
    `pc ${s.pc} · reg ${s.reg} · ctr ${s.ctr[s.reg]} · ctl ${s.ctl[s.reg]}`;
  const cards = [
    ...s.ctr.map((v, i) =>
      `<div class="reg-card${i === s.reg ? ' active' : ''}"><div class="reg-label">ctr[${i}]</div><div class="reg-value">${v}</div></div>`),
    ...s.ctl.map((v, i) =>
      `<div class="reg-card${i === s.reg ? ' active' : ''}"><div class="reg-label">ctl[${i}]</div><div class="reg-value">${v}</div></div>`),
    `<div class="reg-card"><div class="reg-label">reg</div><div class="reg-value">${s.reg}</div></div>`,
    `<div class="reg-card"><div class="reg-label">pc</div><div class="reg-value">${s.pc}</div></div>`,
  ].join('');
  el('registers').innerHTML = cards;
  el('program').innerHTML = PROGRAM.map((step, i) =>
    `<div class="prog-step${i === s.pc ? ' active' : ''}"><b>${step.n}</b>${step.title}<br>${step.body}</div>`
  ).join('');
}

function renderHero() {
  const h = state.last;
  const n = 1 << state.bp;
  const ops = 2 * state.bp * n + Math.floor(state.bp * n / 2);
  el('heroMetrics').innerHTML = `
    <div class="hero-metric"><b>${state.bp}</b><span>qubits / gates</span></div>
    <div class="hero-metric"><b>${fmtExact(n)}</b><span>amplitudes 2^bp</span></div>
    <div class="hero-metric"><b>1</b><span>wasm call / step</span></div>
    <div class="hero-metric"><b>${state.bp}</b><span>marginal scans</span></div>
    <div class="hero-metric"><b>${fmtCompact(ops)}</b><span>≈ gate + scan ops</span></div>
    <div class="hero-metric"><b>${h ? h.dt.toFixed(2) + ' ms' : '—'}</b><span>last wasm call</span></div>
  `;
  el('scaleLadder').innerHTML = BPS.map((bp) =>
    `<button class="scale-btn${bp === state.bp ? ' active' : ''}" data-bp="${bp}" type="button">` +
    `<b>${fmtExact(1 << bp)}</b><span>bp ${bp}</span></button>`
  ).join('');
  el('liveCallout').innerHTML = h
    ? `last wasm call <b>${h.dt.toFixed(2)} ms</b> · ${state.bp} gates · ${state.bp} scans · ` +
      `${fmtExact(n)} amplitudes · 1 call`
    : 'Waiting for the first call…';
}

function renderCost() {
  const h = state.last;
  el('lastCall').textContent = h ? `${h.dt.toFixed(2)} ms` : '—';
  el('lastCallSub').textContent = h
    ? `${h.bp} gates · ${h.bp} marginal scans · 1 wasm call · nmeas=${h.nmeas}`
    : '—';
  el('callsPerStep').textContent = '1';
  el('marginals').textContent = h ? String(h.bp) : '0';
  el('gatesPerStep').textContent = h ? String(h.bp) : '0';
  el('opsPerStep').textContent = h
    ? fmtCompact(2 * h.bp * h.n + Math.floor(h.bp * h.n / 2))
    : '0';
  el('costMeta').textContent = h
    ? `${h.bp} q · ${fmtExact(h.n)} amp · ${h.dt.toFixed(1)} ms`
    : '—';

  const head = `<div class="cost-head"><span>bp</span><span>batched</span><span>old Q</span><span>speedup</span><span>state</span></div>`;
  const body = HARNESS.map((r) =>
    `<div class="cost-row${r.bp === state.bp ? ' active' : ''}">` +
    `<b>${r.bp}</b><b>${r.full.toFixed(2)}</b><b>${r.old.toFixed(2)}</b>` +
    `<b>${r.ratio.toFixed(1)}×</b><span>${fmtExact(1 << r.bp)}</span></div>`
  ).join('');
  el('costTable').innerHTML = head + body;

  const row = HARNESS.find((r) => r.bp === state.bp) || HARNESS[HARNESS.length - 1];
  const max = Math.max(row.full, row.old, 0.01);
  el('costBars').innerHTML =
    `<div class="cost-bar"><span>batched</span>` +
    `<span class="cost-bar-track"><i class="cost-bar-fill" style="width:${(row.full / max * 100).toFixed(1)}%"></i></span>` +
    `<b>${row.full.toFixed(2)} ms</b></div>` +
    `<div class="cost-bar"><span>old per-branch</span>` +
    `<span class="cost-bar-track"><i class="cost-bar-fill old" style="width:${(row.old / max * 100).toFixed(1)}%"></i></span>` +
    `<b>${row.old.toFixed(2)} ms</b></div>`;
  el('costNote').innerHTML =
    `The live number is this page's wasm call. The harness table is from ` +
    `<span class="mono">examples/qminsky_qsim_batch.py</span>: at bp ${state.bp} the batched full path is ` +
    `<b>${row.full.toFixed(2)} ms</b> vs <b>${row.old.toFixed(2)} ms</b> for the old per-branch driver ` +
    `(<b>${row.ratio.toFixed(1)}×</b>). The page measures one wasm call with a persistent buffer; ` +
    `the harness measures best-of-reps with the same buffer.`;
}

function updateStepHint() {
  el('stepHint').textContent =
    `bp ${state.bp} · ${fmtExact(1 << state.bp)} amplitudes · 1 wasm call / step · ` +
    `${state.bp} gates · ${state.bp} marginal scans`;
}

function updateStatus() {
  if (!state.ready) return;
  setStatus(
    `wasm ready · bp ${state.bp} · ${fmtExact(1 << state.bp)} amplitudes` +
    (state.last ? ` · ${state.last.dt.toFixed(1)} ms` : '')
  );
}

function updateRunButtons() {
  const run = el('runBtn');
  run.textContent = state.running ? 'Running…' : 'Run 20 steps';
  run.disabled = false;
  el('stepBtn').disabled = state.running;
  const pause = el('pauseBtn');
  pause.disabled = !state.running;
  pause.textContent = state.paused ? 'Resume' : 'Pause';
}

function renderAll() {
  renderHero();
  renderMachine();
  renderField();
  renderBranchTable();
  renderTrace();
  renderCost();
  updateStepHint();
  updateStatus();
  updateRunButtons();
}

function resetMachine() {
  state.ctr = [0, 0, 5, 0];
  state.ctl = [0, 0, 2, 0];
  state.reg = 2;
  state.pc = 0;
  state.step = 0;
  state.history = [];
  state.last = null;
  state.field = null;
  state.amps = null;
  state.selectedQ = -1;
}

function stopRun() {
  if (state.timer) clearTimeout(state.timer);
  state.timer = 0;
  state.running = false;
  state.paused = false;
}

function runOnce() {
  if (!state.ready || !ex) return;
  const bp = state.bp;
  const n = 1 << bp;
  const sh = shift_i(state.ctr[state.reg], state.ctl[state.reg]);
  const before = {
    pc: state.pc,
    reg: state.reg,
    ctr: state.ctr[state.reg],
    ctl: state.ctl[state.reg],
  };
  const { p, amps, dt } = callQsim(bp, bp, sh, state.seed);
  const computed = computeRows(bp, sh, state.seed, p);
  const ones = computed.rows.reduce((a, r) => a + r.bitQ, 0);
  const field = drawField(amps, bp, state.full);
  state.amps = amps;
  state.ctr[state.reg] = (state.ctr[state.reg] + ones) & 0xffff;
  state.ctl[state.reg] = (state.ctl[state.reg] + 1) & 0xffff;
  state.reg = (state.reg + 1) & 3;
  state.pc = (state.pc + 1) % PROGRAM.length;
  state.step += 1;
  state.last = {
    bp, n, nmeas: bp, sh, seed: state.seed, dt, ones,
    p: Array.from(p),
    rows: computed.rows,
    maxDev: computed.maxDev,
    maxDevCos2: computed.maxDevCos2,
    flips: computed.flips,
    nearQ: computed.nearQ,
    nearT: computed.nearT,
    confidentFlips: computed.confidentFlips,
    topIndex: field.topIndex,
    topP: field.topV,
    allZero: field.allZero,
    field: { w: field.w, h: field.h, cw: field.cw, ch: field.ch, maxV: field.maxV, full: field.full },
  };
  state.history.unshift({
    step: state.step,
    pc: before.pc,
    reg: before.reg,
    ctr: before.ctr,
    ctl: before.ctl,
    sh,
    ones,
    dt,
    bp,
    maxDev: computed.maxDev,
    flips: computed.flips,
    topP: field.topV,
    topIndex: field.topIndex,
  });
  if (state.history.length > 12) state.history.pop();
  renderAll();
}

function runSteps(n) {
  if (state.running) return;
  if (state.step >= 20) resetMachine();
  state.running = true;
  state.paused = false;
  state.target = Math.min(20, state.step + n);
  updateRunButtons();
  state.tick = () => {
    if (state.paused) {
      state.running = false;
      updateRunButtons();
      return;
    }
    runOnce();
    if (state.step < state.target) {
      state.timer = setTimeout(state.tick, 0);
    } else {
      state.running = false;
      updateRunButtons();
      toast(`${state.step} steps complete · last call ${state.last.dt.toFixed(2)} ms`);
    }
  };
  state.tick();
}

function togglePause() {
  if (!state.running) return;
  if (state.paused) {
    state.paused = false;
    state.running = true;
    updateRunButtons();
    state.tick();
  } else {
    state.paused = true;
    state.running = false;
    if (state.timer) clearTimeout(state.timer);
    updateRunButtons();
  }
}

function setBp(bp) {
  if (!state.ready) return;
  bp = Number(bp);
  if (!BPS.includes(bp) || bp === state.bp) return;
  stopRun();
  state.bp = bp;
  if (state.selectedQ >= bp) state.selectedQ = -1;
  resetMachine();
  runOnce();
}

function setSeed(seed) {
  if (!state.ready) return;
  if (!Number.isFinite(seed) || seed < 0 || seed > 0x7fffffff) {
    toast('seed must be 0..2147483647');
    return;
  }
  stopRun();
  state.seed = seed | 0;
  el('seedInput').value = String(state.seed);
  resetMachine();
  runOnce();
}

function buildControls() {
  el('bpGroup').innerHTML = BPS.map((bp) =>
    `<button class="bp-btn${bp === state.bp ? ' active' : ''}" data-bp="${bp}" type="button">` +
    `bp ${bp}<small>${(1 << bp).toLocaleString('en-US')}</small></button>`
  ).join('');
  el('bpGroup').onclick = (e) => {
    const b = e.target.closest('[data-bp]');
    if (b) setBp(Number(b.dataset.bp));
  };
  el('scaleLadder').onclick = (e) => {
    const b = e.target.closest('[data-bp]');
    if (b) setBp(Number(b.dataset.bp));
  };
  el('runBtn').onclick = () => {
    if (state.running) return;
    if (state.step >= 20) resetMachine();
    runSteps(20 - state.step);
  };
  el('stepBtn').onclick = () => {
    if (state.running) return;
    stopRun();
    runOnce();
  };
  el('pauseBtn').onclick = togglePause;
  el('resetBtn').onclick = () => {
    stopRun();
    resetMachine();
    runOnce();
  };
  el('seedInput').addEventListener('change', (e) => {
    const v = Number(e.target.value);
    if (!Number.isFinite(v) || v < 0 || v > 0x7fffffff) {
      toast('seed must be 0..2147483647');
      e.target.value = String(state.seed);
      return;
    }
    setSeed(v);
  });
  el('seedInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') e.target.blur();
  });
  el('fullField').addEventListener('change', (e) => {
    state.full = e.target.checked;
    if (state.last) renderField();
  });
  el('branchTable').onclick = (e) => {
    const row = e.target.closest('.branch-row');
    if (!row) return;
    state.selectedQ = Number(row.dataset.q);
    renderBranchTable();
    renderField();
  };
}

async function init() {
  try {
    setStatus('loading wasm…');
    buildControls();
    await loadWasm();
    state.ready = true;
    resetMachine();
    runOnce();
    setStatus(
      `wasm ready · bp ${state.bp} · ${fmtExact(1 << state.bp)} amplitudes` +
      ` · ${state.last.dt.toFixed(1)} ms`
    );
    console.info(
      `qminsky ready in ${state.loadMs.toFixed(0)} ms · first call ${state.last.dt.toFixed(2)} ms` +
      ` · bp ${state.bp} · ${fmtExact(1 << state.bp)} amplitudes`
    );
  } catch (err) {
    console.error(err);
    setStatus(`wasm failed: ${err.message}`, true);
    toast(`wasm failed: ${err.message}`);
  }
}

window.__qminsky = {
  get ready() { return state.ready; },
  get bp() { return state.bp; },
  get step() { return state.step; },
  get last() {
    if (!state.last) return null;
    const h = state.last;
    return {
      bp: h.bp, n: h.n, nmeas: h.nmeas, sh: h.sh, seed: h.seed, dt: h.dt, ones: h.ones,
      p: h.p,
      rows: h.rows.map((r) => ({
        q: r.q, u: r.u, pQ: r.pQ, pQint: r.pQint, pTable: r.pTable, dev: r.dev,
        thr: r.thr, bitQ: r.bitQ, bitT: r.bitT, flip: r.flip,
        nearQ: r.nearQ, nearT: r.nearT,
      })),
      maxDev: h.maxDev, maxDevCos2: h.maxDevCos2, flips: h.flips,
      nearQ: h.nearQ, nearT: h.nearT, confidentFlips: h.confidentFlips,
      topIndex: h.topIndex, topP: h.topP, allZero: h.allZero,
      field: h.field,
    };
  },
  setBp: (bp) => setBp(Number(bp)),
  setSeed: (seed) => setSeed(Number(seed)),
  runOnce: () => runOnce(),
  runSteps: (n) => runSteps(Number(n)),
  reset: () => {
    stopRun();
    resetMachine();
    runOnce();
  },
  snapshot: () => ({
    bp: state.bp,
    step: state.step,
    ctr: state.ctr.slice(),
    ctl: state.ctl.slice(),
    reg: state.reg,
    pc: state.pc,
    selectedQ: state.selectedQ,
    last: window.__qminsky.last,
  }),
};

init();
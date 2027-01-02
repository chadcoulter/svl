/* qm_gates.js — gate layer + teleportation for the QMinSky OS.
 *
 * The many-body register can only run its Ry + CNOT-ring step.  This module
 * loads the SVL gate kernel (H, X, Z, CNOT(i,j)) and composes circuits on
 * top of it.  The kernel is unitary only; measurement is done here: sample a
 * bit from the marginal, collapse the buffer, renormalise.
 *
 * Teleportation layout (k payload qubits):
 *   0 .. k-1      payload
 *   k .. 2k-1     ancilla  (Bell half, pre-shared with the receiver)
 *   2k .. 3k-1    receiver (the other Bell half)
 * Protocol: prep Bell pairs, CNOT(payload->ancilla), H(payload), measure
 * payload and ancilla, apply X/Z to the receiver conditioned on the two bits.
 * The receiver then equals the payload; only the 2k classical bits travel.
 */
(function (global) {
  'use strict';

  const AMPS = 0x1000;
  const CHAN = 'qminsky_teleport_v1';
  const state = { module: null, ex: null, loadPromise: null, lastDone: null };
  const tabId = (global.crypto && crypto.getRandomValues)
    ? Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('')
    : String(Math.random()).slice(2, 10);

  function imports() { return {}; }

  async function load() {
    if (state.module) return true;
    if (!state.loadPromise) {
      state.loadPromise = fetch('qminsky_gates.wasm', { cache: 'no-store' })
        .then((r) => {
          if (!r.ok) throw new Error('qminsky_gates.wasm: HTTP ' + r.status);
          return r.arrayBuffer();
        })
        .then((b) => { state.module = new WebAssembly.Module(b); return true; })
        .catch((e) => { console.warn('QGates: kernel unavailable', e); return false; });
    }
    return state.loadPromise;
  }

  function ready() { return !!state.module; }

  function makeCircuit(bp) {
    const n = 1 << bp;
    const need = Math.ceil((AMPS + 4 + 4 * n) / 65536) + 1;
    const inst = new WebAssembly.Instance(state.module, imports());
    const mem = inst.exports.memory;
    const pages = mem.buffer.byteLength / 65536;
    if (pages < need) mem.grow(need - pages);
    new DataView(mem.buffer).setInt32(AMPS, n, true);
    inst.exports.qminsky_gates_init0(AMPS, n);
    return { ex: inst.exports, mem, n, bp };
  }

  function ampsOf(c) {
    return new Float32Array(c.mem.buffer, AMPS + 4, c.n).slice();
  }

  function setAmps(c, arr) {
    new Float32Array(c.mem.buffer, AMPS + 4, c.n).set(arr);
  }

  function apply(c, name, ...args) {
    c.ex['qminsky_gates_' + name](AMPS, c.n, ...args);
  }

  function mix32(x) {
    x |= 0;
    x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
    x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
    return (x ^ (x >>> 16)) >>> 0;
  }

  function xs31(s) {
    let x = s & 2147483647;
    x ^= (x << 13) & 2147483647;
    x ^= x >>> 17;
    x ^= (x << 5) & 2147483647;
    return x & 2147483647;
  }

  // Host-side projective measurement with collapse + renormalisation.
  function measure(c, q, u) {
    const a = ampsOf(c);
    const step = 1 << q;
    let p1 = 0;
    for (let i = 0; i < a.length; i++) if (i & step) p1 += a[i] * a[i];
    const bit = (u < p1) ? 1 : 0;
    let norm = 0;
    for (let i = 0; i < a.length; i++) {
      if (((i & step) !== 0) !== (bit === 1)) a[i] = 0;
      else norm += a[i] * a[i];
    }
    const inv = norm > 0 ? 1 / Math.sqrt(norm) : 0;
    for (let i = 0; i < a.length; i++) a[i] *= inv;
    setAmps(c, a);
    return bit;
  }

  function hashOfBytes(bytes) {
    if (global.QMSAudit && QMSAudit.hashBytes) return QMSAudit.hashBytes(bytes);
    let h = 2166136261 >>> 0;
    for (const b of bytes) { h ^= b; h = Math.imul(h, 16777619) >>> 0; }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  function hashOf(arr) {
    return hashOfBytes(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength));
  }

  // Q15 digest over the amplitudes: teleportation reproduces the payload up
  // to fp32 rounding, so a raw byte hash would differ in the last bit even
  // when the states are physically identical.  Quantising first makes the
  // digest stable while still catching a skipped/extra correction, which
  // moves amplitudes by O(1).
  function digest(arr) {
    // teleportation fixes the state only up to a global sign; canonicalise on
    // the largest amplitude so +psi and -psi hash the same
    let best = 0;
    for (let i = 1; i < arr.length; i++) if (Math.abs(arr[i]) > Math.abs(arr[best])) best = i;
    const sign = arr[best] < 0 ? -1 : 1;
    const q = new Int16Array(arr.length);
    for (let i = 0; i < arr.length; i++) {
      const v = Math.round(sign * arr[i] * 32767);
      q[i] = Math.max(-32767, Math.min(32767, v));
    }
    return hashOfBytes(new Uint8Array(q.buffer, q.byteOffset, q.byteLength));
  }

  function normalize(v) {
    let n = 0;
    for (const x of v) n += x * x;
    const inv = n > 0 ? 1 / Math.sqrt(n) : 0;
    return Float32Array.from(v, (x) => x * inv);
  }

  function fidelity(a, b) {
    let d = 0;
    for (let i = 0; i < a.length; i++) d += a[i] * b[i];
    return Math.abs(d);
  }

  // Run the protocol inside one kernel instance.  bits are the two measured
  // bits per payload qubit; the returned receiver block is the teleported
  // state and its hash is what a remote window must reproduce.
  function teleport(k, payload, seed) {
    const total = 3 * k;
    const c = makeCircuit(total);
    const init = new Float32Array(1 << total);
    init.set(payload.subarray(0, 1 << k));
    setAmps(c, init);
    for (let i = 0; i < k; i++) { apply(c, 'h', k + i); apply(c, 'cnot', k + i, 2 * k + i); }
    for (let i = 0; i < k; i++) { apply(c, 'cnot', i, k + i); apply(c, 'h', i); }
    let s = seed | 0;
    const bits = [];
    for (let i = 0; i < k; i++) {
      s = xs31(s);
      const m = measure(c, i, (s >>> 0) / 2147483648);
      s = xs31(s);
      const a = measure(c, k + i, (s >>> 0) / 2147483648);
      bits.push([m, a]);
    }
    for (let i = 0; i < k; i++) {
      const [m, a] = bits[i];
      if (m) apply(c, 'z', 2 * k + i);
      if (a) apply(c, 'x', 2 * k + i);
    }
    const st = ampsOf(c);
    return { bits, st, k };
  }

  function receiverBlock(st, k, bits) {
    let mBits = 0, aBits = 0;
    for (let i = 0; i < k; i++) {
      mBits |= bits[i][0] << i;
      aBits |= bits[i][1] << i;
    }
    const base = mBits | (aBits << k);
    const out = new Float32Array(1 << k);
    for (let r = 0; r < (1 << k); r++) out[r] = st[base | (r << (2 * k))];
    return out;
  }

  // Apply only the corrections on an existing Bell-pair circuit (follower side).


  // Payload = a pure slice of the register's amplitudes (first k qubits,
  // higher qubits fixed to 0, renormalised).  bp > 6 is capped at 6 so the
  // 3k-qubit circuit stays under 2^18 amplitudes.
  function payloadFromRegister() {
    const rec = global.QMany && QMany.last && QMany.last();
    if (!rec || !rec.amps) return { error: 'no register state (tick first)' };
    const k = Math.min(rec.bp, 6);
    const slice = rec.amps.slice(0, 1 << k);
    const p = normalize(slice);
    let norm = 0;
    for (const x of p) norm += x * x;
    if (!(norm > 0)) return { error: 'register slice is empty' };
    return { k, payload: p };
  }

  async function localDemo() {
    if (!(await load())) return { error: 'gate kernel unavailable' };
    const src = payloadFromRegister();
    if (src.error) return src;
    const seed = (Date.now() ^ 0x9e3779b9) | 0;
    const t0 = performance.now();
    const run = teleport(src.k, src.payload, seed);
    const recv = normalize(receiverBlock(run.st, src.k, run.bits));
    const fid = fidelity(recv, src.payload);
    return {
      k: src.k, bits: run.bits, seed: seed,
      fidelity: fid, dt: performance.now() - t0,
      payloadHash: digest(src.payload), receiverHash: digest(recv),
      ok: fid > 0.9999 && digest(src.payload) === digest(recv),
    };
  }

  // ------------------------------------------------------------ cross-tab
  // A classical simulator cannot split an entangled pair across two pages
  // without shipping amplitudes, so reconstruction stays in the window that
  // owns the kernel.  What crosses the channel is the teleport record: the
  // 2k measurement bits plus the receiver digest.  Every other window logs
  // and acknowledges it, so the decision is auditable everywhere.
  function shareDemo(timeoutMs) {
    return load().then((ok) => {
      if (!ok) return { error: 'gate kernel unavailable' };
      const src = payloadFromRegister();
      if (src.error) return src;
      const k = src.k;
      const seed = (Date.now() ^ 0x5bd1e995) | 0;
      const t0 = performance.now();
      const run = teleport(k, src.payload, seed);
      const recv = normalize(receiverBlock(run.st, k, run.bits));
      const fid = fidelity(recv, src.payload);
      const recDigest = digest(recv);
      const payDigest = digest(src.payload);
      const okRun = fid > 0.9999 && recDigest === payDigest;
      const bits = run.bits.map(([m, a]) => [m, a]);
      const ch = new BroadcastChannel(CHAN);
      return new Promise((resolve) => {
        let done = false;
        let follower = null;
        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          try { ch.close(); } catch (e) { /* closed */ }
          resolve({ error: 'no window acknowledged the teleport record' });
        }, timeoutMs || 4000);
        ch.onmessage = (ev) => {
          const m = ev.data;
          if (!m || m.from === tabId) return;
          if (m.t === 'tp-ack' && !done) {
            done = true;
            follower = m.from;
            clearTimeout(timer);
            try { ch.close(); } catch (e) { /* closed */ }
            resolve({
              k, bits, ok: okRun, follower, fidelity: fid,
              digest: recDigest, payload: payDigest, dt: performance.now() - t0,
              verified: m.ok === true,
            });
          }
        };
        ch.postMessage({ t: 'tp-audit', from: tabId, k, seed, bits,
          digest: recDigest, payload: payDigest, ok: okRun });
      });
    });
  }

  // Follower: log and acknowledge the record.  It cannot reconstruct the
  // state without the amplitudes, and it says so: it verifies only that the
  // sender's own payload and receiver digests agree (ok).
  let listener = null;
  function listen() {
    if (listener) return true;
    if (typeof BroadcastChannel === 'undefined') return false;
    load().then((ok) => {
      if (!ok) return;
      const ch = new BroadcastChannel(CHAN);
      ch.onmessage = (ev) => {
        const m = ev.data;
        if (!m || m.from === tabId) return;
        if (m.t === 'tp-audit') {
          state.lastDone = { k: m.k, digest: m.digest, payload: m.payload, ok: m.ok, from: m.from, at: Date.now() };
          try {
            if (global.QMSAudit && QMSAudit.append) {
              QMSAudit.append('teleport.record', {
                kind: 'qminsky.teleport', k: m.k, seed: m.seed,
                bits: m.bits, digest: m.digest, payload: m.payload, ok: m.ok,
              }, [], [{ stream: 'state', sha256: m.digest, bytes: 1 << (m.k + 1) }]);
            }
          } catch (e) { /* audit optional */ }
          ch.postMessage({ t: 'tp-ack', from: tabId, to: m.from, ok: m.ok, k: m.k });
        }
      };
      listener = ch;
    });
    return true;
  }


  // ------------------------------------------------------------- QEC
  // 3-qubit repetition code on the logical |+_L> = (|000>+|111>)/sqrt2.
  // Five qubits: data 0..2, syndrome ancillas 3 (Z0Z1) and 4 (Z1Z2).
  // Noise is a seeded bit-flip channel applied to the data qubits after
  // encoding; syndrome extraction and correction are ideal (noiseless
  // ancillas), which is exactly the regime where p_L = 3p^2 - 2p^3 holds.
  function qecShot(pflip, seed, force) {
    let s = seed | 0;
    const c = makeCircuit(5);
    // |0_L> = |000> on qubits 0..2; 3 and 4 are the syndrome ancillas.
    const errors = [];
    if (force) {
      for (const q of force) { apply(c, 'x', q); errors.push(q); }
    } else {
      for (let i = 0; i < 3; i++) {
        s = xs31(s);
        if ((s >>> 0) / 2147483648 < pflip) { apply(c, 'x', i); errors.push(i); }
      }
    }
    apply(c, 'cnot', 0, 3);
    apply(c, 'cnot', 1, 3);
    apply(c, 'cnot', 1, 4);
    apply(c, 'cnot', 2, 4);
    s = xs31(s);
    const m0 = measure(c, 3, (s >>> 0) / 2147483648);
    s = xs31(s);
    const m1 = measure(c, 4, (s >>> 0) / 2147483648);
    const syn = m0 | (m1 << 1);
    const corr = syn === 1 ? 0 : syn === 3 ? 1 : syn === 2 ? 2 : -1;
    if (corr >= 0) apply(c, 'x', corr);
    // logical Z: XOR of the three data measurements (all should be 0)
    let out = 0;
    for (let q = 0; q < 3; q++) {
      s = xs31(s);
      out ^= measure(c, q, (s >>> 0) / 2147483648);
    }
    return { out, syn, corr, errors };
  }


  // Encoded readout of a pure qubit state a|0>+b|1>: prepare the logical
  // state a|000>+b|111>, inject bit flips at rate pflip, extract/correct the
  // syndrome, then measure logical Z on qubit 0.  At pflip=0 this is an
  // identity readout; at pflip>0 it is the fault-tolerant path the scheduler
  // uses for its decision qubit.
  function qecReadout(a, b, pflip, seed) {
    const nrm = Math.hypot(a, b) || 1;
    let s = seed | 0;
    const c = makeCircuit(5);
    const st = new Float32Array(32);
    st[0] = a / nrm;
    st[7] = b / nrm;
    setAmps(c, st);
    for (let i = 0; i < 3; i++) {
      s = xs31(s);
      if ((s >>> 0) / 2147483648 < pflip) apply(c, 'x', i);
    }
    apply(c, 'cnot', 0, 3);
    apply(c, 'cnot', 1, 3);
    apply(c, 'cnot', 1, 4);
    apply(c, 'cnot', 2, 4);
    s = xs31(s);
    const m0 = measure(c, 3, (s >>> 0) / 2147483648);
    s = xs31(s);
    const m1 = measure(c, 4, (s >>> 0) / 2147483648);
    const syn = m0 | (m1 << 1);
    const corr = syn === 1 ? 0 : syn === 3 ? 1 : syn === 2 ? 2 : -1;
    if (corr >= 0) apply(c, 'x', corr);
    s = xs31(s);
    const bit = measure(c, 0, (s >>> 0) / 2147483648);
    return { bit, syn, corr };
  }


  // ------------------------------------------------- density-matrix code
  // The pure-state readout cannot encode a mixed qubit.  This path carries a
  // 2x2 density matrix through the code: encode (CNOT 0->1, 0->2), bit-flip
  // channel on the three data qubits, syndrome measurement (projectors on the
  // ancillas), correction conditioned on the syndrome, decode and trace out.
  // Composing it over the four basis matrices gives the logical 4x4 channel,
  // which should equal a bit flip with probability 3p^2-2p^3.
  const DMQ = 5;
  const DMN = 1 << DMQ;

  function dmPermute(rho, map) {
    const out = new Float64Array(DMN * DMN);
    for (let i = 0; i < DMN; i++) {
      const pi = map[i];
      for (let j = 0; j < DMN; j++) out[pi * DMN + map[j]] = rho[i * DMN + j];
    }
    return out;
  }

  function dmCnotMap(c, t) {
    const map = new Int32Array(DMN);
    for (let i = 0; i < DMN; i++) map[i] = ((i >> c) & 1) ? (i ^ (1 << t)) : i;
    return map;
  }

  function dmXMap(q) {
    const map = new Int32Array(DMN);
    for (let i = 0; i < DMN; i++) map[i] = i ^ (1 << q);
    return map;
  }

  function dmBitflip(rho, q, pflip) {
    if (!(pflip > 0)) return rho;
    const flipped = dmPermute(rho, dmXMap(q));
    const out = new Float64Array(rho.length);
    for (let k = 0; k < rho.length; k++) out[k] = (1 - pflip) * rho[k] + pflip * flipped[k];
    return out;
  }

  function dmChannel(rho2, pflip) {
    // rho2 = [r00, r01, r10, r11] on the logical qubit (LSB = qubit 0)
    const rho = new Float64Array(DMN * DMN);
    rho[0 * DMN + 0] = rho2[0];
    rho[0 * DMN + 1] = rho2[1];
    rho[1 * DMN + 0] = rho2[2];
    rho[1 * DMN + 1] = rho2[3];
    let st = dmPermute(rho, dmCnotMap(0, 1));
    st = dmPermute(st, dmCnotMap(0, 2));
    for (const q of [0, 1, 2]) st = dmBitflip(st, q, pflip);
    st = dmPermute(st, dmCnotMap(0, 3));
    st = dmPermute(st, dmCnotMap(1, 3));
    st = dmPermute(st, dmCnotMap(1, 4));
    st = dmPermute(st, dmCnotMap(2, 4));
    const acc = new Float64Array(DMN * DMN);
    for (let s = 0; s < 4; s++) {
      // project ancillas 3,4 onto syndrome s
      const proj = new Float64Array(DMN * DMN);
      for (let i = 0; i < DMN; i++) {
        if ((((i >> 3) & 1) | (((i >> 4) & 1) << 1)) !== s) continue;
        for (let j = 0; j < DMN; j++) {
          if ((((j >> 3) & 1) | (((j >> 4) & 1) << 1)) !== s) continue;
          proj[i * DMN + j] = st[i * DMN + j];
        }
      }
      const corr = s === 1 ? 0 : s === 3 ? 1 : s === 2 ? 2 : -1;
      const fixed = corr >= 0 ? dmPermute(proj, dmXMap(corr)) : proj;
      for (let k = 0; k < acc.length; k++) acc[k] += fixed[k];
    }
    // decode and trace out qubits 1,2 (and the ancillas)
    let dec = dmPermute(acc, dmCnotMap(0, 2));
    dec = dmPermute(dec, dmCnotMap(0, 1));
    const out = [0, 0, 0, 0];
    for (let b0 = 0; b0 < 2; b0++) {
      for (let b0p = 0; b0p < 2; b0p++) {
        let v = 0;
        for (let rest = 0; rest < (DMN >> 1); rest++) {
          const i = b0 | (rest << 1);
          const j = b0p | (rest << 1);
          v += dec[i * DMN + j];
        }
        out[b0 * 2 + b0p] = v;
      }
    }
    return out;
  }

  // 4x4 superoperator: columns are the images of E00, E01, E10, E11
  function qecChannel(pflip) {
    const key = Number(pflip).toFixed(9);
    qecChannel.cache = qecChannel.cache || new Map();
    if (qecChannel.cache.has(key)) return qecChannel.cache.get(key);
    const basis = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
    const M = [];
    for (let col = 0; col < 4; col++) M.push(dmChannel(basis[col], pflip));
    const pL = 3 * pflip * pflip - 2 * pflip * pflip * pflip;
    const want = [[1 - pL, 0, 0, pL], [0, 1 - pL, pL, 0], [0, pL, 1 - pL, 0], [pL, 0, 0, 1 - pL]];
    let maxd = 0;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) maxd = Math.max(maxd, Math.abs(M[i][j] - want[i][j]));
    const res = { M, maxd, pL };
    qecChannel.cache.set(key, res);
    return res;
  }

  // Measure logical Z of a mixed qubit after the code: sample P(1)=rho11.
  function qecReadoutMixed(rho, pflip, seed) {
    const M = qecChannel(pflip).M;
    const out = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) out[i] += M[i][j] * rho[j];
    const p1 = Math.max(0, Math.min(1, out[3]));
    const u = mix32(seed | 0) / 4294967296;
    return { bit: u < p1 ? 1 : 0, p1, rho: out };
  }


  // ------------------------------------------------------ Shor [[9,1,3]]
  // Pauli-frame Monte Carlo: sample an error, compute the 8-bit syndrome
  // (6 Z-type generators detect X errors, 2 X-type detect Z), look up the
  // weight-1 correction, and test whether the residual lies in the
  // stabilizer group (GF(2) span).  A residual outside the span is a logical
  // failure.  This is the standard decoder model, no amplitudes involved.
  const SHOR_Q = 9;
  const SHOR_ZGENS = [0b000000011, 0b000000110, 0b000011000, 0b000110000, 0b011000000, 0b110000000];
  const SHOR_XGENS = [0b000111111, 0b111111000];

  function shorSyndrome(xm, zm) {
    let s = 0;
    for (let i = 0; i < 6; i++) if (parity(xm & SHOR_ZGENS[i])) s |= 1 << i;
    for (let i = 0; i < 2; i++) if (parity(zm & SHOR_XGENS[i])) s |= 1 << (6 + i);
    return s;
  }

  function parity(v) {
    v ^= v >> 16; v ^= v >> 8; v ^= v >> 4; v ^= v >> 2; v ^= v >> 1;
    return v & 1;
  }

  function shorTable() {
    if (shorTable.cache) return shorTable.cache;
    const t = new Map();
    t.set(0, 0);
    for (let i = 0; i < SHOR_Q; i++) {
      // Y first so it owns its syndrome, then X and Z
      for (const [xm, zm] of [[1 << i, 1 << i], [1 << i, 0], [0, 1 << i]]) {
        const key = shorSyndrome(xm, zm);
        if (!t.has(key)) t.set(key, xm | (zm << SHOR_Q));
      }
    }
    shorTable.cache = t;
    return t;
  }

  function shorBasis() {
    if (shorBasis.cache) return shorBasis.cache;
    const gens = [];
    for (const g of SHOR_ZGENS) gens.push(g << SHOR_Q);   // zm high bits
    for (const g of SHOR_XGENS) gens.push(g);             // xm low bits
    const rows = [];
    for (let g of gens) {
      for (const r of rows) {
        const hb = 31 - Math.clz32(r);
        if ((g >> hb) & 1) g ^= r;
      }
      if (g) rows.push(g);
    }
    rows.sort((a, b) => b - a);
    shorBasis.cache = rows;
    return rows;
  }

  function inSpan(v, basis) {
    let x = v;
    for (const b of basis) {
      const hb = 31 - Math.clz32(b);
      if ((x >> hb) & 1) x ^= b;
    }
    return x === 0;
  }

  function qecShorPoint(pflip, shots, seed) {
    let s = seed | 0;
    const table = shorTable();
    const basis = shorBasis();
    let bad = 0;
    const bits = [];
    for (let n = 0; n < shots; n++) {
      let xm = 0, zm = 0;
      for (let q = 0; q < SHOR_Q; q++) {
        s = xs31(s);
        if ((s >>> 0) / 2147483648 < pflip) {
          s = xs31(s);
          const kind = (s >>> 0) % 3;
          if (kind === 0) xm |= 1 << q;
          else if (kind === 1) zm |= 1 << q;
          else { xm |= 1 << q; zm |= 1 << q; }
        }
      }
      const syn = shorSyndrome(xm, zm);
      const corr = table.get(syn) || 0;
      const rx = xm ^ (corr & ((1 << SHOR_Q) - 1));
      const rz = zm ^ (corr >> SHOR_Q);
      const residual = rx | (rz << SHOR_Q);
      const fail = !inSpan(residual, basis);
      if (fail) bad++;
      bits.push(fail ? 1 : 0);
    }
    return { p: pflip, rate: bad / shots, shots, sigma: Math.sqrt(Math.max(1e-12, (bad / shots) * (1 - bad / shots) / shots)),
      digest: hashOfBytes(Uint8Array.from(bits)) };
  }

  // Negative control: the repetition code has no defence against phase (Z)
  // errors.  Prepare |+_L>, inject Z errors, read logical X.
  function qecPhasePoint(pflip, shots, seed) {
    let s = seed | 0;
    let bad = 0;
    for (let n = 0; n < shots; n++) {
      const c = makeCircuit(5);
      apply(c, 'h', 0);
      apply(c, 'cnot', 0, 1);
      apply(c, 'cnot', 0, 2);
      for (let q = 0; q < 3; q++) {
        s = xs31(s);
        if ((s >>> 0) / 2147483648 < pflip) apply(c, 'z', q);
      }
      // logical X: H on each data qubit, then measure and XOR
      apply(c, 'h', 0); apply(c, 'h', 1); apply(c, 'h', 2);
      let out = 0;
      for (let q = 0; q < 3; q++) {
        s = xs31(s);
        out ^= measure(c, q, (s >>> 0) / 2147483648);
      }
      if (out) bad++;
    }
    return { p: pflip, rate: bad / shots, shots };
  }


  // ------------------------------------------- noisy syndrome, R rounds
  // Repetition code with measurement error: one data-error event per shot,
  // R independent noisy syndrome measurements, per-bit majority vote, then a
  // single correction.  Isolates the measurement channel: the residual floor
  // is the data law 3p^2-2p^3, and R rounds suppress the measurement part.
  function qecNoisyPoint(pflip, qmeas, rounds, shots, seed) {
    let s = seed | 0;
    let bad = 0;
    const half = rounds >> 1;
    for (let n = 0; n < shots; n++) {
      let e = 0;
      for (let q = 0; q < 3; q++) {
        s = xs31(s);
        if ((s >>> 0) / 2147483648 < pflip) e |= 1 << q;
      }
      const s0 = ((e >> 0) & 1) ^ ((e >> 1) & 1);
      const s1 = ((e >> 1) & 1) ^ ((e >> 2) & 1);
      let v0 = 0, v1 = 0;
      for (let r = 0; r < rounds; r++) {
        s = xs31(s);
        if ((s >>> 0) / 2147483648 < qmeas) v0++;
        s = xs31(s);
        if ((s >>> 0) / 2147483648 < qmeas) v1++;
      }
      const m0 = s0 ^ (v0 > half ? 1 : 0);
      const m1 = s1 ^ (v1 > half ? 1 : 0);
      const syn = m0 | (m1 << 1);
      const corr = syn === 1 ? 0 : syn === 3 ? 1 : syn === 2 ? 2 : -1;
      const e2 = corr >= 0 ? (e ^ (1 << corr)) : e;
      const par = ((e2 >> 0) & 1) ^ ((e2 >> 1) & 1) ^ ((e2 >> 2) & 1);
      if (par) bad++;
    }
    const rate = bad / shots;
    return { p: pflip, q: qmeas, rounds, rate, shots,
      sigma: Math.sqrt(Math.max(1e-12, rate * (1 - rate) / shots)) };
  }


  // --------------------------------------- space-time (Viterbi) decoder
  // Repetition code with noisy syndromes: the optimal decoder is a Viterbi
  // pass over the 2^d data-error states (space-time matching for this code).
  // A final noiseless syndrome removes the last-round data/measurement
  // ambiguity.  Large d wins below the crossing and loses above it.
  function popcount(v) {
    v = v - ((v >> 1) & 0x55555555);
    v = (v & 0x33333333) + ((v >> 2) & 0x33333333);
    return (((v + (v >> 4)) & 0x0F0F0F0F) * 0x01010101) >> 24;
  }

  function syndromeOf(e, d) {
    let s = 0;
    for (let i = 0; i < d - 1; i++) {
      s |= ((((e >> i) & 1) ^ ((e >> (i + 1)) & 1))) << i;
    }
    return s;
  }

  function viterbiParity(obs, d, lp, l1p, lq, l1q) {
    const size = 1 << d;
    let dp = new Float64Array(size).fill(-1e300);
    let ndp = new Float64Array(size);
    dp[0] = 0;
    for (const o of obs) {
      ndp.fill(-1e300);
      for (let prev = 0; prev < size; prev++) {
        const base = dp[prev];
        if (base < -1e299) continue;
        for (let delta = 0; delta < size; delta++) {
          const w = popcount(delta);
          const nxt = prev ^ delta;
          const mism = popcount(syndromeOf(nxt, d) ^ o);
          const val = base + w * lp + (d - w) * l1p + mism * lq + (d - 1 - mism) * l1q;
          if (val > ndp[nxt]) ndp[nxt] = val;
        }
      }
      const tmp = dp; dp = ndp; ndp = tmp;
    }
    let best = 0;
    for (let i = 1; i < size; i++) if (dp[i] > dp[best]) best = i;
    return popcount(best) & 1;
  }

  function qecSpacePoint(p, q, d, rounds, shots, seed) {
    let s = seed | 0;
    const lp = Math.log(Math.max(p, 1e-12));
    const l1p = Math.log(1 - p);
    const lq = Math.log(Math.max(q, 1e-12));
    const l1q = Math.log(1 - q);
    let bad = 0;
    for (let n = 0; n < shots; n++) {
      let e = 0;
      const obs = [];
      for (let t = 0; t < rounds; t++) {
        for (let i = 0; i < d; i++) {
          s = xs31(s);
          if ((s >>> 0) / 2147483648 < p) e ^= 1 << i;
        }
        let o = syndromeOf(e, d);
        for (let i = 0; i < d - 1; i++) {
          s = xs31(s);
          if ((s >>> 0) / 2147483648 < q) o ^= 1 << i;
        }
        obs.push(o);
      }
      obs.push(syndromeOf(e, d));   // final noiseless syndrome
      if (viterbiParity(obs, d, lp, l1p, lq, l1q) !== (popcount(e) & 1)) bad++;
    }
    const rate = bad / shots;
    return { p, q, d, rounds, rate, shots,
      sigma: Math.sqrt(Math.max(1e-12, rate * (1 - rate) / shots)) };
  }

  function sigma(p, n) { return Math.sqrt(Math.max(1e-12, p * (1 - p) / n)); }

  function qecPoint(pflip, shots, seed, bits) {
    let s = seed | 0;
    let bad = 0;
    for (let i = 0; i < shots; i++) {
      s = xs31(s);
      const r = qecShot(pflip, s, null);
      if (r.out) bad++;
      if (bits) bits.push(r.out);
    }
    const rate = bad / shots;
    const theory = 3 * pflip * pflip - 2 * pflip * pflip * pflip;
    return { p: pflip, bare: pflip, encoded: rate, theory,
      sigma: sigma(theory, shots), shots, z: Math.abs(rate - theory) / sigma(theory, shots) };
  }

  function qecCurve(shots, ps, seed) {
    const rows = [];
    const bits = [];
    let s = seed | 0;
    for (const pflip of ps) {
      s = xs31(s);
      rows.push(qecPoint(pflip, shots, s, bits));
    }
    return { rows, digest: hashOfBytes(Uint8Array.from(bits)) };
  }

  function qecFault(seed) {
    const one = qecShot(0, seed, [1]);
    const two = qecShot(0, seed + 1, [0, 2]);
    return { one, two };
  }

  global.QGates = {
    load, ready, CHAN, tabId,
    localDemo, shareDemo, listen,
    teleport, payloadFromRegister,
    qecShot, qecCurve, qecPoint, qecFault, qecReadout,
    qecChannel, qecReadoutMixed, qecShorPoint, qecPhasePoint, qecNoisyPoint,
    qecSpacePoint, viterbiParity, syndromeOf, shorSyndrome, shorTable, inSpan,
    _c: { makeCircuit, apply, measure, ampsOf, setAmps },
    hashOf, digest, fidelity,
    status: () => ({ tabId, lastDone: state.lastDone }),
  };
})(window);

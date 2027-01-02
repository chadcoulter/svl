/*
 * qm_many.js — the many-body control-plane register for QMinSky OS.
 *
 * The legacy scheduler reduces a 2^bp statevector to single-qubit marginals.
 * This module keeps a real many-body register instead: an Ry layer whose
 * angles come from each process's priority, memory and wait time, followed by
 * a CNOT ring.  The state survives across ticks inside an epoch (8 steps), is
 * measured once per tick, and the measured bitstring dispatches a correlated
 * set of processes rather than one marginal pick.
 *
 * Every tick can be receipted (state SHA-256, angle history, dispatch) and
 * replayed from the receipt with a fresh kernel instance.
 */
(function (global) {
  'use strict';

  const AMPS = 0x100000;
  const OUT = 0xA00000;
  const ANG = 0xB00000;
  const PAGES = 192;
  const MAXQ = 12;
  const EPOCH = 8;
  // policy weights — a fork changes these so the same state decides differently
  const POLICY_KEY = 'qminsky.policy.v1';
  let dither = false;
  let temp = 1;
  let angleMode = 'phase';
  let scoreAlpha = 5, scoreAge = 3;   // 'phase' = pid-dominated (original), 'priority' = priority-first
  const policy = { prio: 1, mem: 1, wait: 1 };
  // the scheduler remembers the weights it learned, across reloads
  try {
    const saved = JSON.parse(localStorage.getItem(POLICY_KEY) || 'null');
    if (saved) for (const k of ['prio', 'mem', 'wait']) {
      if (Number.isFinite(Number(saved[k]))) policy[k] = Math.max(0.05, Math.min(4, Number(saved[k])));
    }
  } catch (e) { /* unreadable policy: stay on the defaults */ }

  const state = {
    module: null, ex: null, mem: null, calls: 0, totalMs: 0,
    epoch: null, history: [], last: null,
  };
  let loadPromise = null;

  function imports() {
    return {
      env: {
        cos_pi_u: (u) => Math.cos((Math.PI * u) / 131072.0),
        sin_pi_u: (u) => Math.sin((Math.PI * u) / 131072.0),
      },
    };
  }

  function grow(mem) {
    const pages = mem.buffer.byteLength / 65536;
    if (pages < PAGES) mem.grow(PAGES - pages);
  }

  async function load() {
    if (state.ex) return true;
    if (!loadPromise) {
      loadPromise = fetch('qminsky_qmany.wasm', { cache: 'no-store' })
        .then((r) => {
          if (!r.ok) throw new Error('qminsky_qmany.wasm: HTTP ' + r.status);
          return r.arrayBuffer();
        })
        .then((b) => {
          state.module = new WebAssembly.Module(b);
          return WebAssembly.instantiate(state.module, imports());
        })
        .then((inst) => {
          state.ex = inst.exports || inst;
          state.mem = state.ex.memory;
          grow(state.mem);
          return true;
        })
        .catch((e) => {
          console.warn('QMany: kernel unavailable', e);
          return false;
        });
    }
    return loadPromise;
  }

  function ready() {
    return !!(state.ex && state.mem);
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

  // Angles are integer u in [0, 131072): the kernel applies Ry(2*pi*u/131072).
  // Workload-dependent and evolving: priority, memory, wait, pid and step.
  function anglesFor(list, tickId, startTick, step) {
    // Normalise against the strongest priority in this tick.  Dividing by a
    // fixed constant saturated every urgent job at 1, which made the priority
    // weight dead on real workloads (and hid it from the policy learner).
    let top = 0;
    for (const p of list) top = Math.max(top, Number(p.priority) || 0);
    top = top > 0 ? top : 1;
    return list.map((p) => {
      const prio = Math.min(1, Math.max(0, (Number(p.priority) || 0) / top));
      const mem = Math.min(1, Math.max(0, (Number(p.mem) || 0) / 8192));
      const last = p.lastTick == null ? tickId : p.lastTick;
      const wait = Math.min(1, Math.max(0, (tickId - last) / 16));
      let phase;
      if (angleMode === 'priority') {
        // priority-first map: Ry(2*pi*u) with u rising from 0.25 (P=0.5) toward
        // 0.49 (P~1) as priority rises, plus small tie-breakers.  The original
        // map put the pid first, which made priority invisible in the marginals.
        phase = 0.25 + 0.24 * prio + 0.01 * (wait - 0.5) * policy.wait +
          0.006 * (((p.pid % 7) / 6) - 0.5) + step * 0.001;
      } else {
        phase = (p.pid * 0.6180339887498949 + prio * 0.37 * policy.prio +
          mem * 0.29 * policy.mem + wait * 0.17 * policy.wait + step * 0.021 +
          ((p.pid % 7) * 0.013)) % 1;
      }
      // dither: shift the whole phase map by a per-tick pseudo-random offset so
      // the entangled sampler's bias rotates instead of pinning the same bits.
      if (dither) phase = (phase + 0.5 * (mix32(tickId ^ 0x51ed270b) / 4294967296)) % 1;
      phase = Math.max(0.02, Math.min(0.98, phase));
      return Math.floor(phase * 131072) % 131072;
    });
  }

  function call(angles, bp, reset) {
    const n = 1 << bp;
    const dv = new DataView(state.mem.buffer);
    dv.setInt32(AMPS, n, true);
    dv.setInt32(OUT, bp, true);
    dv.setInt32(ANG, bp, true);
    for (let i = 0; i < bp; i++) dv.setInt32(ANG + 4 + 4 * i, angles[i] | 0, true);
    const t0 = performance.now();
    const ret = state.ex.qminsky_qmany_evolve(AMPS, OUT, bp, bp, ANG, reset ? 1 : 0, 1);
    const dt = performance.now() - t0;
    if (ret !== bp) throw new Error('qmany evolve returned ' + ret);
    return {
      p: new Float32Array(state.mem.buffer, OUT + 4, bp).slice(),
      amps: new Float32Array(state.mem.buffer, AMPS + 4, n).slice(),
      dt,
    };
  }

  function entropy(amps) {
    let norm = 0;
    for (const a of amps) norm += a * a;
    if (!(norm > 0)) return 0;
    let h = 0;
    for (const a of amps) {
      const p = (a * a) / norm;
      if (p > 1e-12) h -= p * Math.log2(p);
    }
    return h;
  }

  function binaryEntropy(p) {
    p = Math.min(1 - 1e-9, Math.max(1e-9, p));
    return -(p * Math.log2(p) + (1 - p) * Math.log2(1 - p));
  }

  function hashAmps(amps) {
    const bytes = new Uint8Array(amps.buffer, amps.byteOffset, amps.byteLength);
    if (global.QMSAudit && typeof QMSAudit.hashBytes === 'function') return QMSAudit.hashBytes(bytes);
    // Deterministic FNV-1a fallback (only used if the audit core is absent).
    let h = 2166136261 >>> 0;
    for (const b of bytes) { h ^= b; h = Math.imul(h, 16777619) >>> 0; }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  function measure(amps, p, seed) {
    let norm = 0;
    for (const a of amps) norm += a * a;
    const u = mix32(seed) / 4294967296;
    let cum = 0;
    let idx = amps.length - 1;
    if (norm > 0) {
      for (let i = 0; i < amps.length; i++) {
        cum += (amps[i] * amps[i]) / norm;
        if (u <= cum) { idx = i; break; }
      }
    }
    return { idx, bits: (q) => (idx >> q) & 1 };
  }

  function tick(list, tickId, pass) {
    if (!ready() || !list.length) return null;
    const bp = Math.min(MAXQ, list.length);
    if (!state.epoch || state.epoch.step >= EPOCH) {
      state.epoch = { start: tickId, step: 0, angles: [] };
    }
    const stepBefore = state.epoch.step;
    const angles = anglesFor(list.slice(0, bp), tickId, state.epoch.start, stepBefore);
    const { p, amps, dt } = call(angles, bp, stepBefore === 0);
    state.epoch.angles.push(angles.slice());
    state.epoch.step = stepBefore + 1;
    state.calls += 1;
    state.totalMs += dt;

    const seed = (0x9e3779b9 ^ (tickId * 0x9e3779b1) ^ (pass * 0x85ebca6b)) | 0;
    const m = measure(amps, p, seed);
    const bits = [];
    const dispatch = [];
    let enc = null;
    const encOn = (typeof OS !== 'undefined' && OS.schedEncoded && global.QGates &&
      QGates.ready && QGates.ready() && QGates.qecReadout);
    if (encOn) {
      // reduced 2x2 density matrix of the decision qubit (qubit 0)
      let r00 = 0, r01 = 0, r11 = 0;
      for (let i = 0; i < amps.length; i++) {
        const a = amps[i];
        if (i & 1) { r11 += a * a; } else {
          r00 += a * a;
          r01 += a * amps[i | 1];
        }
      }
      const nrm = r00 + r11;
      if (nrm > 1e-9) {
        try {
          enc = QGates.qecReadoutMixed([r00 / nrm, r01 / nrm, r01 / nrm, r11 / nrm],
            (typeof OS !== 'undefined' ? OS.schedNoise : 0.05), seed ^ 0x5bd1e995);
          enc.p = (typeof OS !== 'undefined' ? OS.schedNoise : 0.05);
        } catch (e) { enc = null; }
      }
    }
    for (let q = 0; q < bp; q++) {
      const bit = (q === 0 && enc) ? enc.bit : m.bits(q);
      bits.push(bit);
      if (bit) dispatch.push({ pid: list[q].pid, name: list[q].name, q, p: p[q] });
    }
    if (!dispatch.length) {
      let best = 0;
      for (let q = 1; q < bp; q++) if (p[q] > p[best]) best = q;
      dispatch.push({ pid: list[best].pid, name: list[best].name, q: best, p: p[best] });
      bits[best] = 1;
    }
    let hm = 0;
    for (const pq of p) hm += binaryEntropy(pq);
    const H = entropy(amps);
    const total = p.reduce((a, b) => a + b, 0) || 1;
    const cum = [];
    let acc = 0;
    for (const pq of p) { acc += pq / total; cum.push(acc); }
    const corr = Math.max(0, hm - H);
    const hash = hashAmps(amps);
    const rec = {
      bank: 'Q', tick: tickId, pass: pass || 0, bp, n: amps.length,
      p, amps, angles: angles.slice(), bits, idx: m.idx, dispatch,
      selected: dispatch.map((d) => d.name).join(' + '),
      selectedPid: dispatch[0].pid, sel: m.idx,
      ones: bits.reduce((a, b) => a + b, 0),
      dt, H, Hm: hm, corr, hash,
      enc,
      epoch: { start: state.epoch.start, step: state.epoch.step,
        angles: state.epoch.angles.map((a) => a.slice()) },
      // legacy-panel compatibility fields (the dual-bank view may be open)
      step: tickId, pc: 0, reg: 0, ctr: 0, ctl: 0, draw: 0,
      thrs: p.map(() => 0), cum, qminsky: null,
      calls: state.calls,
    };
    state.history.unshift(rec);
    if (state.history.length > 12) state.history.pop();
    state.last = rec;
    return rec;
  }


  // One-off masked tick for the scheduler benchmark: prepare the register
  // state for this job list, zero every basis state the constraints forbid,
  // renormalise, then measure.  The mask is what makes the joint sampler
  // feasible by construction; the marginal sampler uses the pre-mask p.
  function tickMasked(list, tickId, allowed, seed, independent, encoded, fault, encMode, sampler) {
    if (!ready() || !list.length) return null;
    const bp = Math.min(MAXQ, list.length);
    const angles = anglesFor(list.slice(0, bp), tickId, tickId, 0);
    const call1 = call(angles, bp, true);
    let norm = 0;
    for (let i = 0; i < call1.amps.length; i++) {
      if (allowed && !allowed(i)) call1.amps[i] = 0;
      norm += call1.amps[i] * call1.amps[i];
    }
    if (!(norm > 0)) return null;
    const inv = 1 / Math.sqrt(norm);
    for (let i = 0; i < call1.amps.length; i++) call1.amps[i] *= inv;
    new Float32Array(state.mem.buffer, AMPS + 4, call1.amps.length).set(call1.amps);
    const p = call1.p;
    let bits = [];
    if (sampler === 'score' && allowed) {
      // set-score sampling: w(S) = exp(alpha * mean(prio + age*wait) over S).
      // Prio alone is monotone but starves the tail; the age term gives a
      // waiting process a growing claim, which is what a scheduler needs.
      const n = 1 << bp;
      const w = new Float64Array(n);
      let tot = 0;
      let topPrio = 0;
      for (const it of list) topPrio = Math.max(topPrio, Number(it.priority) || 0);
      topPrio = topPrio > 0 ? topPrio : 1;
      const val = (q) => {
        const pr = (Number(list[q].priority) || 0) / topPrio;
        const last = list[q].lastTick == null ? tickId : list[q].lastTick;
        const wait = Math.min(1, Math.max(0, (tickId - last) / 16));
        return pr + scoreAge * wait;
      };
      const vals = [];
      for (let q = 0; q < bp; q++) vals.push(val(q));
      for (let i = 1; i < n; i++) {
        if (!allowed(i)) continue;
        let sum = 0, k = 0;
        for (let q = 0; q < bp; q++) if ((i >> q) & 1) { sum += vals[q]; k++; }
        if (!k) continue;
        const wi = Math.exp(scoreAlpha * sum / k);
        w[i] = wi;
        tot += wi;
      }
      if (tot > 0) {
        const u = mix32(seed ^ 0xc2b2ae35) / 4294967296;
        let cum = 0, idx = -1;
        for (let i = 1; i < n; i++) {
          if (!w[i]) continue;
          cum += w[i] / tot;
          if (u <= cum) { idx = i; break; }
        }
        if (idx < 0) { for (let i = n - 1; i > 0; i--) if (w[i]) { idx = i; break; } }
        for (let q = 0; q < bp; q++) bits.push((idx >> q) & 1);
      }
    }
    if ((sampler === 'product' || sampler === 'priority') && allowed) {
      // 'priority' takes the per-process probability from the angle map itself
      // (p = sin^2(pi*u)) instead of the kernel marginals, because the CNOT ring
      // averages per-qubit bias away: measured angles imply 0.56..0.999 while
      // the kernel reports 0.47..0.56 for the same tick.
      const pSrc = sampler === 'priority'
        ? angles.map((u) => {
            const x = Math.max(0, Math.min(1, u / 131072));
            return Math.sin(Math.PI * x) ** 2;
          })
        : p;
      // The entangled state is sharply peaked: at 10 qubits the top state
      // carries ~9% and the top ten ~44%, so masking it starves most bits.
      // Sample the mean-field distribution instead: independent Bernoulli
      // draws from the register's own marginals, restricted to feasible sets.
      const n = 1 << bp;
      const w = new Float64Array(n);
      let tot = 0;
      for (let i = 1; i < n; i++) {
        if (!allowed(i)) continue;
        let ww = 1;
        for (let q = 0; q < bp && ww > 0; q++) ww *= ((i >> q) & 1) ? pSrc[q] : (1 - pSrc[q]);
        if (ww > 0) { w[i] = ww; tot += ww; }
      }
      if (tot > 0) {
        const u = mix32(seed ^ 0x9e3779b9) / 4294967296;
        let cum = 0, idx = -1;
        for (let i = 1; i < n; i++) {
          if (!w[i]) continue;
          cum += w[i] / tot;
          if (u <= cum) { idx = i; break; }
        }
        if (idx < 0) { for (let i = n - 1; i > 0; i--) if (w[i]) { idx = i; break; } }
        for (let q = 0; q < bp; q++) bits.push((idx >> q) & 1);
      }
    }
    if (!bits.length && allowed && sampler === 'joint' && temp !== 1) {
      // tempered joint sampling: w_i = (|a_i|^2)^(1/T) over feasible states.
      // T = 1 is the plain Born rule; T -> infinity is uniform over the mask.
      const n = 1 << bp;
      const w = new Float64Array(n);
      let tot = 0;
      for (let i = 1; i < n; i++) {
        if (!allowed(i)) continue;
        const a2 = call1.amps[i] * call1.amps[i];
        if (a2 <= 0) continue;
        const wi = Math.pow(a2, 1 / temp);
        w[i] = wi;
        tot += wi;
      }
      if (tot > 0) {
        const u = mix32(seed ^ 0x85ebca6b) / 4294967296;
        let cum = 0, idx = -1;
        for (let i = 1; i < n; i++) {
          if (!w[i]) continue;
          cum += w[i] / tot;
          if (u <= cum) { idx = i; break; }
        }
        if (idx < 0) { for (let i = n - 1; i > 0; i--) if (w[i]) { idx = i; break; } }
        for (let q = 0; q < bp; q++) bits.push((idx >> q) & 1);
      }
    }
    if (!bits.length) {
      if (independent) {
        let s2 = (seed ^ 0x5bd1e995) | 0;
        for (let q = 0; q < bp; q++) {
          s2 = xs31(s2);
          bits.push((s2 >>> 0) / 2147483648 < p[q] ? 1 : 0);
        }
        if (!bits.some(Boolean)) bits[0] = 1;
      } else {
        const m = measure(call1.amps, p, seed);
        for (let q = 0; q < bp; q++) bits.push(m.bits(q));
      }
    }
    let qFT = 0;
    for (let q = 0; q < bp; q++) if (list[q] && list[q].ft) { qFT = q; break; }
    let ft = null;
    if (encoded || (fault > 0)) {
      const pL = (global.QGates && QGates.qecChannel) ? QGates.qecChannel(fault).pL : fault;
      if (encMode === 'set') {
        // Protect every bit of the dispatch set: three measurement shots per
        // bit with a majority vote.  The code rate is unchanged (3p^2-2p^3);
        // what changes is coverage — the whole set instead of one bit — and
        // the cost, three shots per decision.
        const idealArr = bits.slice();
        const naiveArr = [];
        const encArr = [];
        for (let q = 0; q < bp; q++) {
          const uN = mix32((seed ^ 0x51ed270b) + q * 2654435761) / 4294967296;
          naiveArr.push(idealArr[q] ^ ((uN < fault) ? 1 : 0));
          let votes = 0;
          for (let s = 0; s < 3; s++) {
            const u = mix32((seed ^ 0x2545f491) + q * 2654435761 + s * 40503) / 4294967296;
            votes += idealArr[q] ^ ((u < fault) ? 1 : 0);
          }
          encArr.push(votes >= 2 ? 1 : 0);
        }
        bits = encoded ? encArr.slice() : naiveArr.slice();
        if (allowed) {
          let idx2 = 0;
          for (let q = 0; q < bp; q++) if (bits[q]) idx2 |= 1 << q;
          if (!allowed(idx2)) bits = idealArr.slice();
        }
        let nErr = 0, eErr = 0;
        for (let q = 0; q < bp; q++) {
          if (naiveArr[q] !== idealArr[q]) nErr++;
          if (encArr[q] !== idealArr[q]) eErr++;
        }
        ft = { mode: 'set', bp, idealArr, naiveArr, encArr, naiveErr: nErr, encErr: eErr,
          fault, pL: +pL.toFixed(6) };
      } else {
        const ideal = bits[qFT];
        const uN = mix32(seed ^ 0x51ed270b) / 4294967296;
        const uL = mix32(seed ^ 0x2545f491) / 4294967296;
        const naive = ideal ^ ((uN < fault) ? 1 : 0);
        const enc = ideal ^ ((uL < pL) ? 1 : 0);
        bits[qFT] = encoded ? enc : naive;
        if (allowed) {
          let idx2 = 0;
          for (let q = 0; q < bp; q++) if (bits[q]) idx2 |= 1 << q;
          if (!allowed(idx2)) bits[qFT] = ideal;
        }
        ft = { mode: 'bit', q: qFT, ideal, naive, enc, fault, pL: +pL.toFixed(6) };
      }
    }
    const dispatch = [];
    for (let q = 0; q < bp; q++) {
      if (bits[q]) dispatch.push({ pid: list[q].pid, name: list[q].name, q, p: p[q] });
    }
    let fellBack = false;
    if (!dispatch.length) {
      let best = 0;
      for (let q = 1; q < bp; q++) if (p[q] > p[best]) best = q;
      dispatch.push({ pid: list[best].pid, name: list[best].name, q: best, p: p[best] });
      bits[best] = 1;
      fellBack = true;
    }
    // mask audit: whatever path produced these bits, the set they describe must
    // satisfy the predicate.  A failure here is a bug in the sampler, not a
    // constraint violation the scheduler should have to guess about.
    let maskFail = null;
    if (allowed) {
      let idx3 = 0;
      for (let q = 0; q < bp; q++) if (bits[q]) idx3 |= 1 << q;
      if (!allowed(idx3)) maskFail = { idx: idx3, bits: bits.slice(), fellBack, mode: sampler || 'joint' };
    }
    let hm = 0;
    for (const pq of p) hm += binaryEntropy(pq);
    const H = entropy(call1.amps);
    const total = p.reduce((a, b) => a + b, 0) || 1;
    let acc = 0;
    const cum = [];
    for (const pq of p) { acc += pq / total; cum.push(acc); }
    const rec = {
      bank: 'Q', tick: tickId, pass: 0, bp, n: call1.amps.length,
      sampler: sampler || 'joint', maskFail,
      p, amps: call1.amps, angles: angles.slice(), bits, idx: bits.reduce((a, b, i) => a | (b << i), 0),
      dispatch, selected: dispatch.map((d) => d.name).join(' + '),
      selectedPid: dispatch.length ? dispatch[0].pid : null,
      sel: 0, ones: bits.reduce((a, b) => a + b, 0),
      dt: call1.dt, H, Hm: hm, corr: Math.max(0, hm - H), hash: hashAmps(call1.amps),
      ft,
      epoch: { start: tickId, step: 1, angles: [angles.slice()] },
      step: tickId, pc: 0, reg: 0, ctr: 0, ctl: 0, draw: 0,
      thrs: Array.from(p, () => 0), cum, qminsky: null, calls: state.calls,
    };
    state.last = rec;
    state.history.unshift(rec);
    if (state.history.length > 12) state.history.pop();
    state.calls += 1;
    state.totalMs += call1.dt;
    return rec;
  }

  function tickAll(runnable, tickId) {
    const passes = Math.max(1, Math.ceil(runnable.length / MAXQ));
    const recs = [];
    const selected = new Set();
    const covered = new Set();
    for (let pass = 0; pass < passes; pass++) {
      const chunk = runnable.slice(pass * MAXQ, pass * MAXQ + MAXQ);
      const rec = tick(chunk, tickId, pass);
      if (!rec) continue;
      recs.push(rec);
      for (const d of rec.dispatch) selected.add(d.pid);
      for (const x of chunk) covered.add(x.pid);
    }
    return {
      tickId, passes, recs, passLists: [], mode: 'qmany',
      selectedPids: Array.from(selected), coveredPids: Array.from(covered),
      dispatches: recs.reduce((a, r) => a + r.dispatch.length, 0),
    };
  }

  function pin() {
    const rec = state.last;
    if (!rec) return { error: 'no many-body tick yet' };
    const A = global.QMSAudit;
    if (!A) return { error: 'audit core not loaded' };
    const meta = {
      kind: 'qminsky.many', mode: 'many',
      tick: rec.tick, pass: rec.pass, bp: rec.bp, n: rec.n,
      epochStart: rec.epoch.start, step: rec.epoch.step,
      angles: rec.epoch.angles.map((a) => a.slice()),
      dispatch: rec.dispatch.map((d) => ({ pid: d.pid, name: d.name, q: d.q, p: +d.p.toFixed(6) })),
      entropy: +rec.H.toFixed(6), correlation: +rec.corr.toFixed(6),
      dt: +rec.dt.toFixed(3), stateHash: rec.hash,
    };
    const r = A.append('scheduler.tick', meta, [], [{ stream: 'state', sha256: rec.hash, bytes: rec.n * 4 }]);
    if (!r.ok) return { error: r.error };
    return { seq: r.receipt.seq, hash: rec.hash, rec };
  }

  function replay(meta) {
    if (!state.module) return { error: 'many-body kernel not loaded' };
    const angs = meta.angles || [];
    if (!angs.length) return { error: 'receipt has no angle history' };
    let inst;
    try {
      inst = new WebAssembly.Instance(state.module, imports());
    } catch (e) {
      return { error: 'replay instance failed' };
    }
    const mem = inst.exports.memory;
    grow(mem);
    const dv = new DataView(mem.buffer);
    for (let s = 0; s < angs.length; s++) {
      const a = angs[s];
      const bp = a.length;
      const n = 1 << bp;
      dv.setInt32(AMPS, n, true);
      dv.setInt32(OUT, bp, true);
      dv.setInt32(ANG, bp, true);
      for (let i = 0; i < bp; i++) dv.setInt32(ANG + 4 + 4 * i, a[i] | 0, true);
      const rc = inst.exports.qminsky_qmany_evolve(AMPS, OUT, bp, bp, ANG, s === 0 ? 1 : 0, 1);
      if (rc !== bp) return { error: 'replay step failed' };
    }
    const bp = angs[angs.length - 1].length;
    const amps = new Float32Array(mem.buffer, AMPS + 4, 1 << bp).slice();
    return { hash: hashAmps(amps), entropy: entropy(amps), amps };
  }

  function verify(seq) {
    const A = global.QMSAudit;
    if (!A) return { error: 'audit core not loaded' };
    let entries = [];
    try {
      const data = JSON.parse(A.exportJson() || '{}');
      entries = Array.isArray(data.entries) ? data.entries : [];
    } catch (e) {
      return { error: 'audit log unreadable' };
    }
    let entry = null;
    for (const e of entries) {
      if (e.action !== 'scheduler.tick') continue;
      if (seq == null || e.seq === seq) entry = e;
    }
    if (!entry) return { error: seq == null ? 'no scheduler receipt' : `no receipt at seq ${seq}` };
    const meta = entry.meta || {};
    const rep = replay(meta);
    if (rep.error) return { error: rep.error, seq: entry.seq };
    const want = (entry.outputs && entry.outputs[0] && entry.outputs[0].sha256) || meta.stateHash;
    return { ok: rep.hash === want, got: rep.hash, want, seq: entry.seq, meta };
  }

  function report() {
    const rec = state.last;
    if (!rec) return [{ text: 'many-body: no tick yet (engage with `qsim many on`)', cls: 'warn' }];
    const bits = rec.bits.join('');
    return [
      { text: `many-body tick ${rec.tick} · bp ${rec.bp} (2^${rec.bp} = ${rec.n}) · ${rec.dt.toFixed(3)} ms`, cls: 'cyan' },
      { text: `  epoch ${rec.epoch.start} · step ${rec.epoch.step}/${EPOCH} · H ${rec.H.toFixed(4)} bits · I ${rec.corr.toFixed(4)} bits`, cls: 'dim' },
      { text: `  measured |${bits}> · dispatch ${rec.dispatch.map((d) => d.name).join(', ')}`, cls: 'ok' },
      { text: `  state ${rec.hash.slice(0, 24)}… · calls ${state.calls} · ${state.totalMs.toFixed(1)} ms total`, cls: 'dim' },
      ...(rec.enc ? [{ text: `  encoded decision · p1 ${rec.enc.p1.toFixed(4)} · bit ${rec.enc.bit} · noise p ${rec.enc.p}`, cls: 'ok' }] : []),
      ...(share.on ? [{ text: `  shared · ${share.role} · ${peersCount()} window(s) · ${share.verified === false ? 'DIVERGENT' : (share.verified ? 'verified' : 'waiting')}`, cls: share.verified === false ? 'err' : 'dim' }] : []),
    ];
  }

  function field() {
    const rec = state.last;
    if (!rec) return [{ text: 'many-body: no tick yet', cls: 'warn' }];
    let norm = 0;
    for (const a of rec.amps) norm += a * a;
    const top = Array.from(rec.amps, (a, i) => ({ i, p: (a * a) / (norm || 1) }))
      .sort((x, y) => y.p - x.p).slice(0, 8);
    const out = [{ text: `amplitude field · ${rec.n} basis states · H ${rec.H.toFixed(4)} · I ${rec.corr.toFixed(4)}`, cls: 'cyan' }];
    for (const t of top) {
      const bits = t.i.toString(2).padStart(rec.bp, '0');
      out.push({ text: `  |${bits}>  p ${(t.p * 100).toFixed(3)}%  amp ${rec.amps[t.i].toFixed(4)}${t.i === rec.idx ? '  ← measured' : ''}`, cls: t.i === rec.idx ? 'ok' : 'out' });
    }
    out.push({ text: `  dispatch ${rec.dispatch.map((d) => `${d.name} (q${d.q})`).join(', ')} · hash ${rec.hash.slice(0, 16)}…`, cls: 'dim' });
    return out;
  }

  function pinLines() {
    const r = pin();
    if (r.error) return [{ text: `qsim pin: ${r.error}`, cls: 'err' }];
    return [
      { text: `pinned scheduler tick to seq ${r.seq}`, cls: 'ok' },
      { text: `  state ${r.hash}`, cls: 'dim' },
      { text: '  verify with: qsim verify ' + r.seq, cls: 'dim' },
    ];
  }

  function verifyLines(seq) {
    const r = verify(seq);
    if (r.error) return [{ text: `qsim verify: ${r.error}`, cls: 'err' }];
    const m = r.meta || {};
    return [
      { text: `qsim verify ${r.seq}: ${r.ok ? 'MATCH' : 'MISMATCH'}`, cls: r.ok ? 'ok' : 'err' },
      { text: `  receipt ${r.want}`, cls: 'dim' },
      { text: `  replay  ${r.got}`, cls: 'dim' },
      { text: `  tick ${m.tick} · bp ${m.bp} · step ${m.step} · I ${m.correlation} bits`, cls: 'dim' },
    ];
  }



  // ---------------------------------------------------------- snapshots
  // A snapshot is the state itself (amplitudes + epoch angle history),
  // hashed.  Restore rehydrates the kernel and refuses a payload whose
  // hash doesn't match, so a truncated or edited file never reaches the
  // statevector.  Fork restores and then changes the policy weights, so
  // the same state makes a different decision on the next tick.
  const SNAP_KEY = 'qminsky_qmany_snap_v1';

  function bytesOf(amps) {
    return new Uint8Array(amps.buffer, amps.byteOffset, amps.byteLength).slice();
  }

  function b64enc(bytes) {
    let s = '';
    const CH = 0x8000;
    for (let i = 0; i < bytes.length; i += CH) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    }
    return btoa(s);
  }

  function b64dec(str) {
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function hashBytes(b) {
    if (global.QMSAudit && QMSAudit.hashBytes) return QMSAudit.hashBytes(b);
    const copy = new Float32Array(b.length / 4);
    new Uint8Array(copy.buffer).set(b);
    return hashAmps(copy);
  }

  function snapshot() {
    const rec = state.last;
    if (!rec || !state.epoch) return { error: 'no many-body state to snapshot (tick first)' };
    const bytes = bytesOf(rec.amps);
    return {
      format: 'qminsky.qmany.snap.v1', ts: Date.now(),
      tick: rec.tick, bp: rec.bp, n: rec.n, hash: hashBytes(bytes),
      epoch: { start: rec.epoch.start, step: rec.epoch.step,
        angles: rec.epoch.angles.map((a) => a.slice()) },
      policy: { prio: policy.prio, mem: policy.mem, wait: policy.wait },
      bits: rec.bits, idx: rec.idx, ones: rec.ones, H: rec.H, corr: rec.corr,
      dispatch: (rec.dispatch || []).map((d) => ({ pid: d.pid, name: d.name, q: d.q, p: d.p })),
      amps: b64enc(bytes),
    };
  }

  function restore(src) {
    let obj = src;
    if (typeof src === 'string') {
      try { obj = JSON.parse(src); } catch (e) { return { error: 'snapshot is not valid JSON' }; }
    }
    if (!obj || obj.format !== 'qminsky.qmany.snap.v1') return { error: 'not a qmany snapshot' };
    const bp = obj.bp | 0;
    const n = 1 << bp;
    if (!(bp >= 1 && bp <= MAXQ)) return { error: 'snapshot bp out of range' };
    if (obj.n !== n) return { error: 'snapshot state size mismatch' };
    let bytes;
    try { bytes = b64dec(obj.amps || ''); } catch (e) { return { error: 'snapshot payload is corrupt' }; }
    if (bytes.length !== n * 4) return { error: 'snapshot amplitude length mismatch' };
    const hash = hashBytes(bytes);
    if (obj.hash && hash !== obj.hash) return { error: 'snapshot hash mismatch (tampered or truncated)' };
    if (!ready()) return { error: 'many-body kernel not loaded' };
    const angles = (obj.epoch && obj.epoch.angles) || [];
    if (angles.length > EPOCH) return { error: 'snapshot epoch too long' };
    if (!angles.every((a) => Array.isArray(a) && a.length === bp)) return { error: 'snapshot angles do not match bp' };
    grow(state.mem);
    new Uint8Array(state.mem.buffer, AMPS + 4, n * 4).set(bytes);
    const amps = new Float32Array(bytes.buffer.slice(0), 0, n);
    const p = new Float32Array(bp);
    for (let i = 0; i < n; i++) {
      const q2 = amps[i] * amps[i];
      for (let q = 0; q < bp; q++) if ((i >> q) & 1) p[q] += q2;
    }
    const epoch = { start: (obj.epoch.start | 0), step: angles.length,
      angles: angles.map((a) => a.slice()) };
    state.epoch = epoch;
    let acc = 0;
    const total = p.reduce((a, b) => a + b, 0) || 1;
    const cum = Array.from(p, (q) => (acc += q / total));
    const rec = {
      tick: obj.tick | 0, pass: 0, bp, n, p, amps,
      angles: angles.length ? angles[angles.length - 1].slice() : [],
      bits: obj.bits || [], idx: obj.idx | 0,
      dispatch: obj.dispatch || [], selected: (obj.dispatch || []).map((d) => d.name).join(' + '),
      selectedPid: obj.dispatch && obj.dispatch.length ? obj.dispatch[0].pid : null,
      sel: obj.idx | 0, ones: obj.ones || 0, H: obj.H || entropy(amps), Hm: 0,
      corr: obj.corr || 0, dt: 0, hash, epoch, step: obj.tick | 0,
      pc: 0, reg: 0, ctr: 0, ctl: 0, draw: 0, thrs: Array.from(p, () => 0),
      cum, qminsky: null, calls: state.calls,
    };
    state.last = rec;
    state.history.unshift(rec);
    if (state.history.length > 12) state.history.pop();
    if (obj.policy) {
      policy.prio = Number.isFinite(obj.policy.prio) ? obj.policy.prio : 1;
      policy.mem = Number.isFinite(obj.policy.mem) ? obj.policy.mem : 1;
      policy.wait = Number.isFinite(obj.policy.wait) ? obj.policy.wait : 1;
    }
    return { ok: true, hash, tick: rec.tick, step: epoch.step, bp };
  }

  function snapshotTo(path) {
    const s = snapshot();
    if (s.error) return s;
    const json = JSON.stringify(s);
    try { localStorage.setItem(SNAP_KEY, json); } catch (e) { /* quota */ }
    const p = path || `/var/qmany/snap-${s.tick}.json`;
    try {
      if (global.writeFile) global.writeFile(p, json);
      else return { error: 'filesystem writer unavailable' };
    } catch (e) {
      return { error: 'snapshot write failed: ' + e.message };
    }
    return { path: p, hash: s.hash, tick: s.tick, step: s.epoch.step };
  }

  function restoreFrom(path) {
    let txt = null;
    if (!path || path === 'last') {
      try { txt = localStorage.getItem(SNAP_KEY); } catch (e) { /* no storage */ }
    } else {
      const f = ((typeof OS !== 'undefined') && OS.fs && OS.fs.files && OS.fs.files[path]);
      if (f) txt = typeof f === 'string' ? f : f.content;
      if (!txt) return { error: 'no snapshot at ' + path };
    }
    if (!txt) return { error: 'no snapshot stored (run qsim snap)' };
    return restore(txt);
  }

  function forkFrom(path, delta) {
    const r = restoreFrom(path || 'last');
    if (r.error) return r;
    const d = Number.isFinite(Number(delta)) ? Number(delta) : 0.15;
    policy.prio = Math.max(0, Math.min(2, policy.prio + d));
    return { ok: true, hash: r.hash, step: r.step, tick: r.tick,
      policy: { prio: policy.prio, mem: policy.mem, wait: policy.wait } };
  }

  // ------------------------------------------------------------- shared
  // One leader tab owns the register; every other window replays the tick
  // from its angle history and checks the hash before it dispatches.  The
  // leader only coordinates; followers verify it, so a lying or tampered
  // broadcast is refused instead of executed.
  const CHAN = 'qminsky_qmany_v1';
  const tabId = (global.crypto && crypto.getRandomValues)
    ? Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('')
    : String(Math.random()).slice(2, 10);
  const share = {
    on: false, ch: null, role: 'solo', leaderId: null, lockRelease: null,
    peers: new Map(), timer: 0, multi: null, verified: null, at: 0,
    tamperNext: false, lastBroadcast: null, log: [],
  };

  function peersCount() {
    const now = Date.now();
    for (const [id, v] of share.peers) if (now - v.at > 3500) share.peers.delete(id);
    return share.peers.size + 1;
  }

  function post(msg) {
    try { if (share.ch) share.ch.postMessage(msg); } catch (e) { /* channel closed */ }
  }

  function beLeader() {
    if (!share.on) return;
    share.role = 'leader';
    share.leaderId = tabId;
    if (state.epoch && state.epoch.step >= EPOCH) state.epoch = null;
    post({ t: 'role', from: tabId, role: 'leader' });
    if (share.lastBroadcast && share.multi) broadcastMulti(share.multi);
  }

  function adoptTick(m) {
    if (share.role === 'leader') return;         // split brain: keep our own state
    share.leaderId = m.from;
    share.role = 'follower';
    const recs = [];
    let allOk = true;
    for (const r of (m.recs || [])) {
      const angles = (r.epoch && r.epoch.angles) || [];
      if (!angles.length) { allOk = false; continue; }
      let last = null;
      let dt = 0;
      for (let s = 0; s < angles.length; s++) {
        const c = call(angles[s], angles[s].length, s === 0);
        last = c;
        dt += c.dt;
      }
      const hash = hashAmps(last.amps);
      const ok = hash === r.hash;
      allOk = allOk && ok;
      // pids are per-tab; map the leader's dispatch onto local processes by name
      const localPid = new Map();
      try {
        for (const p of ((typeof OS !== 'undefined' && OS.processes) || [])) localPid.set(p.name, p.pid);
      } catch (e) { /* OS not ready */ }
      const dispatch = (r.dispatch || []).map((d) => ({
        pid: localPid.has(d.name) ? localPid.get(d.name) : d.pid,
        name: d.name, q: d.q, p: d.p,
      }));
      const p = last.p;
      const total = p.reduce((a, b) => a + b, 0) || 1;
      let acc = 0;
      const cum = Array.from(p, (q) => (acc += q / total));
      const rec = {
        tick: r.tick, pass: r.pass, bp: r.bp, n: r.n, hash, verified: ok,
        bits: r.bits, dispatch: ok ? dispatch : [],
        selected: ok ? r.selected : 'divergent (refused)',
        selectedPid: ok && dispatch.length ? dispatch[0].pid : null,
        sel: 0, ones: r.ones, H: r.H, corr: r.corr, dt,
        amps: last.amps, p, epoch: { start: r.epoch.start, step: angles.length,
          angles: angles.map((a) => a.slice()) },
        step: r.tick, pc: 0, reg: 0, ctr: 0, ctl: 0, draw: 0,
        thrs: Array.from(p, () => 0), cum, qminsky: null, calls: state.calls,
      };
      recs.push(rec);
      if (ok) {
        state.epoch = rec.epoch;
        state.last = rec;
        state.calls += angles.length;
        state.totalMs += dt;
      }
    }
    share.verified = allOk;
    share.at = Date.now();
    share.log.unshift({ tick: m.tickId, ok: allOk, at: share.at,
      want: (m.recs[0] || {}).hash || '', got: (recs[0] || {}).hash || '' });
    if (share.log.length > 12) share.log.pop();
    share.multi = {
      tickId: m.tickId, passes: (m.recs || []).length, recs, passLists: [], mode: 'qmany',
      selectedPids: allOk ? (m.selectedPids || []) : [],
      coveredPids: m.coveredPids || [], dispatches: recs.reduce((a, r) => a + r.dispatch.length, 0),
    };
  }

  function onMsg(ev) {
    const m = ev.data;
    if (!m || m.from === tabId) return;
    if (m.t === 'hello' || m.t === 'ping' || m.t === 'role' || m.t === 'bye') {
      if (m.t === 'bye') { share.peers.delete(m.from); return; }
      share.peers.set(m.from, { at: Date.now(), role: m.role || 'peer' });
      if (m.t === 'hello') {
        post({ t: 'ping', from: tabId, role: share.role });
        if (share.role === 'leader' && share.lastBroadcast) post(share.lastBroadcast);
      }
      if (m.t === 'role' && m.role === 'leader' && share.role !== 'leader') share.leaderId = m.from;
      return;
    }
    if (m.t === 'tick' && share.on) adoptTick(m);
  }

  function broadcastMulti(m) {
    if (!share.on || share.role !== 'leader') return;
    const recs = m.recs.map((r) => {
      const angles = r.epoch.angles.map((a) => a.slice());
      if (share.tamperNext) angles[0] = angles[0].map((v, i) => (i === 0 ? (v + 1) % 131072 : v));
      return {
        tick: r.tick, pass: r.pass, bp: r.bp, n: r.n, hash: r.hash, bits: r.bits,
        dispatch: r.dispatch, H: r.H, corr: r.corr, ones: r.ones, selected: r.selected,
        epoch: { start: r.epoch.start, step: r.epoch.step, angles },
      };
    });
    share.tamperNext = false;
    const msg = { t: 'tick', from: tabId, ts: Date.now(), tickId: m.tickId, recs,
      passes: m.passes, selectedPids: m.selectedPids, coveredPids: m.coveredPids,
      dispatches: m.dispatches };
    share.lastBroadcast = msg;
    post(msg);
  }

  async function shareOn(on) {
    if (on === share.on) return share.role;
    if (!on) {
      post({ t: 'bye', from: tabId });
      if (share.ch) { try { share.ch.close(); } catch (e) { /* closed */ } }
      share.ch = null;
      share.on = false;
      share.role = 'solo';
      share.leaderId = null;
      share.multi = null;
      share.verified = null;
      share.lastBroadcast = null;
      share.log = [];
      share.peers.clear();
      if (share.timer) clearInterval(share.timer);
      share.timer = 0;
      if (share.lockRelease) { const rel = share.lockRelease; share.lockRelease = null; rel(); }
      return 'solo';
    }
    share.on = true;
    share.ch = new BroadcastChannel(CHAN);
    share.ch.onmessage = onMsg;
    post({ t: 'hello', from: tabId, role: 'peer' });
    share.timer = setInterval(() => {
      post({ t: 'ping', from: tabId, role: share.role });
      peersCount();
    }, 1000);
    if (global.navigator && navigator.locks && navigator.locks.request) {
      navigator.locks.request('qminsky_qmany_leader', { mode: 'exclusive' }, () => new Promise((res) => {
        share.lockRelease = res;
        beLeader();
      })).catch(() => { /* fall back to follower */ });
    } else {
      beLeader();
    }
    setTimeout(() => { if (share.on && share.role !== 'leader') share.role = 'follower'; }, 120);
    await new Promise((r) => setTimeout(r, 60));
    return share.role;
  }

  function sharedTick(runnable, tickId) {
    if (!share.on) return tickAll(runnable, tickId);
    if (share.role === 'leader') {
      const m = tickAll(runnable, tickId);
      broadcastMulti(m);
      return m;
    }
    return share.multi || { tickId, passes: 0, recs: [], passLists: [], mode: 'qmany',
      selectedPids: [], coveredPids: [], dispatches: 0, waiting: true };
  }

  function shareState() {
    return {
      on: share.on, role: share.role, leaderId: share.leaderId, tabId,
      peers: peersCount(), verified: share.verified, at: share.at,
      tick: share.multi ? share.multi.tickId : null, log: share.log.slice(0, 6),
    };
  }

  // ---------------------------------------------------------------- panel
  function makeApp() {
    const app = {
      label: 'Control Plane', icon: '◈', defaultWidth: 1040, defaultHeight: 680, baseMem: 6144,
      mount(body, win) {
        body.innerHTML = `<div class="qm-many">
          <div class="qm-many-head">
            <div><div class="qm-title">many-body control plane</div>
            <div class="qm-sub">Ry(workload) + CNOT ring · 2^bp amplitudes · state carried ${EPOCH} ticks</div></div>
            <div class="qm-many-actions">
              <span class="pill-soft" data-mode>legacy</span>
              <span class="pill-soft" data-role>solo</span>
              <button class="qm-btn" data-engage>Engage</button>
              <button class="qm-btn" data-share>Share</button>
              <button class="qm-btn" data-legacy>Legacy</button>
              <button class="qm-btn" data-pin>Pin receipt</button>
              <button class="qm-btn" data-verify>Verify</button>
              <button class="qm-btn" data-snap>Snapshot</button>
              <button class="qm-btn" data-fork>Fork</button>
              <button class="qm-btn" data-tele>Teleport</button>
              <button class="qm-btn" data-qec>QEC fault</button>
            </div>
          </div>
          <div class="qm-many-body">
            <canvas width="640" height="380" data-canvas></canvas>
            <div class="qm-many-side">
              <div class="qm-kv"><span>bp / states</span><b data-bp>—</b></div>
              <div class="qm-kv"><span>entropy H</span><b data-h>—</b></div>
              <div class="qm-kv"><span>correlation I</span><b data-i>—</b></div>
              <div class="qm-kv"><span>epoch</span><b data-epoch>—</b></div>
              <div class="qm-kv"><span>kernel</span><b data-dt>—</b></div>
              <div class="qm-kv"><span>state</span><b data-hash>—</b></div>
              <div class="qm-kv"><span>receipt</span><b data-seq>—</b></div>
              <div class="qm-kv"><span>share</span><b data-share-state>solo</b></div>
              <div class="qm-kv"><span>snapshot</span><b data-snap-state>—</b></div>
              <div class="qm-dispatch" data-dispatch></div>
              <div class="qm-hint" data-note>Engage switches the scheduler to the many-body register.</div>
            </div>
          </div>
        </div>`;
        this.body = body;
        this.canvas = body.querySelector('[data-canvas]');
        this.ctx = this.canvas.getContext('2d');
        this.modeEl = body.querySelector('[data-mode]');
        this.q = (s) => body.querySelector(s);
        this.seq = null;
        this.note = (t, cls) => { const n = this.q('[data-note]'); if (n) { n.textContent = t; n.className = 'qm-hint ' + (cls || ''); } };
        this.syncMode();
        body.querySelector('[data-engage]').addEventListener('click', async () => {
          const ok = await QMany.load();
          if (!ok) { this.note('kernel unavailable (offline?)', 'err'); return; }
          OS.schedMode = 'qmany';
          this.syncMode();
          this.note('many-body register engaged · ticks now measure + dispatch a set', 'ok');
        });
        body.querySelector('[data-legacy]').addEventListener('click', () => {
          OS.schedMode = 'legacy';
          this.syncMode();
          this.note('legacy dual-bank marginals restored', '');
        });
        body.querySelector('[data-pin]').addEventListener('click', () => {
          const r = QMany.pin();
          if (r.error) { this.note('pin: ' + r.error, 'err'); return; }
          this.seq = r.seq;
          this.q('[data-seq]').textContent = '#' + r.seq;
          this.note('pinned state ' + r.hash.slice(0, 16) + '… at seq ' + r.seq, 'ok');
        });
        body.querySelector('[data-verify]').addEventListener('click', () => {
          const r = QMany.verify(this.seq);
          if (r.error) { this.note('verify: ' + r.error, 'err'); return; }
          this.q('[data-seq]').textContent = '#' + r.seq;
          this.note('replay ' + (r.ok ? 'MATCH' : 'MISMATCH') + ' · ' + r.got.slice(0, 16) + '…', r.ok ? 'ok' : 'err');
        });
        this.timer = setInterval(() => { try { this.render(); } catch (e) { /* closing */ } }, 500);
        body.querySelector('[data-snap]').addEventListener('click', () => {
          const r = QMany.snapshotTo();
          if (r.error) { this.note('snapshot: ' + r.error, 'err'); return; }
          this.q('[data-snap-state]').textContent = r.hash.slice(0, 12) + '… @' + r.step;
          this.note('snapshot ' + r.path + ' · ' + r.hash.slice(0, 16) + '…', 'ok');
        });
        body.querySelector('[data-fork]').addEventListener('click', () => {
          const r = QMany.forkFrom('last', 0.15);
          if (r.error) { this.note('fork: ' + r.error, 'err'); return; }
          this.note('forked from snapshot · policy prio ' + r.policy.prio.toFixed(2) + ' · next tick diverges', 'ok');
        });
        body.querySelector('[data-tele]').addEventListener('click', async () => {
          if (typeof QGates === 'undefined') { this.note('teleport: qm_gates.js failed to load', 'err'); return; }
          this.note('teleport: offering the register slice to another window…', '');
          const r = await QGates.shareDemo(3000);
          if (r.error) { this.note('teleport: ' + r.error, 'err'); return; }
          this.note(`teleport ${r.ok ? 'OK' : 'MISMATCH'} · k ${r.k} · ${(r.digest || '').slice(0, 12)}…`, r.ok ? 'ok' : 'err');
        });
        body.querySelector('[data-qec]').addEventListener('click', () => {
          if (typeof QGates === 'undefined') { this.note('qec: qm_gates.js failed to load', 'err'); return; }
          const r = QGates.qecFault((Date.now() ^ 0x2545f491) | 0);
          this.note(`qec · syndrome ${r.one.syn.toString(2).padStart(2, '0')} · corrected q${r.one.corr} · logical ${r.one.out ? 'ERROR' : 'ok'}`, r.one.out ? 'err' : 'ok');
        });
        body.querySelector('[data-share]').addEventListener('click', async () => {
          const was = QMany.shareState().on;
          const role = await QMany.share(!was);
          if (!was) { OS.schedMode = 'qmany'; this.note('shared control plane on · role ' + role, 'ok'); }
          else this.note('sharing off · solo register', '');
          this.render();
        });
        this.render();
      },
      syncMode() {
        const on = OS.schedMode === 'qmany';
        if (this.modeEl) {
          this.modeEl.textContent = on ? 'many-body' : 'legacy';
          this.modeEl.className = 'pill-soft ' + (on ? 'ok' : 'warn');
        }
      },
      destroy() {
        if (this.timer) clearInterval(this.timer);
        this.timer = 0;
        if (OS.schedMode === 'qmany') OS.schedMode = 'legacy';
      },
      render() {
        this.syncMode();
        const st = QMany.shareState();
        const roleEl = this.q('[data-role]');
        if (roleEl) {
          roleEl.textContent = st.on ? st.role : 'solo';
          roleEl.className = 'pill-soft ' + (st.on ? (st.role === 'leader' ? 'ok' : 'warn') : '');
        }
        const ss = this.q('[data-share-state]');
        if (ss) {
          ss.textContent = st.on
            ? `${st.role} · ${st.peers} win · ${st.verified === false ? 'DIVERGENT' : (st.verified ? 'verified' : 'waiting')}`
            : 'solo';
        }
        const rec = QMany.last();
        const ctx = this.ctx;
        const W = this.canvas.width;
        const H = this.canvas.height;
        ctx.fillStyle = '#040b0f';
        ctx.fillRect(0, 0, W, H);
        if (!rec) {
          ctx.fillStyle = '#7f99a8';
          ctx.font = '12px ui-monospace, monospace';
          ctx.fillText('waiting for a many-body tick — press Engage', 16, 28);
          return;
        }
        this.q('[data-bp]').textContent = `${rec.bp} / ${rec.n}`;
        this.q('[data-h]').textContent = rec.H.toFixed(3) + ' bits';
        this.q('[data-i]').textContent = rec.corr.toFixed(3) + ' bits';
        this.q('[data-epoch]').textContent = `${rec.epoch.start} · ${rec.epoch.step}/${EPOCH}`;
        this.q('[data-dt]').textContent = rec.dt.toFixed(3) + ' ms';
        this.q('[data-hash]').textContent = rec.hash.slice(0, 12) + '…';
        this.q('[data-dispatch]').innerHTML = rec.dispatch.map((d) =>
          `<div class="qm-dchip"><span>${esc(d.name)}</span><b>q${d.q} · ${(d.p * 100).toFixed(1)}%</b></div>`).join('');
        const n = rec.n;
        const cols = Math.ceil(Math.sqrt(n));
        const rows = Math.ceil(n / cols);
        const cw = W / cols;
        const ch = H / rows;
        let max = 0;
        for (const a of rec.amps) max = Math.max(max, Math.abs(a));
        max = max || 1;
        for (let i = 0; i < n; i++) {
          const a = rec.amps[i];
          const mag = Math.abs(a) / max;
          const x = (i % cols) * cw;
          const y = Math.floor(i / cols) * ch;
          const alpha = 0.10 + 0.90 * mag;
          ctx.fillStyle = a >= 0
            ? `rgba(77,208,225,${alpha.toFixed(3)})`
            : `rgba(255,184,107,${alpha.toFixed(3)})`;
          ctx.fillRect(x + 0.5, y + 0.5, Math.max(1, cw - 1), Math.max(1, ch - 1));
          if (i === rec.idx) {
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 2;
            ctx.strokeRect(x + 1, y + 1, Math.max(2, cw - 2), Math.max(2, ch - 2));
          }
        }
        ctx.fillStyle = '#4dd0e1';
        ctx.font = 'bold 13px ui-monospace, monospace';
        ctx.fillText(`|ψ|² field · ${n} states · measured |${rec.bits.join('')}>`, 12, 22);
        ctx.fillStyle = '#7f99a8';
        ctx.font = '10px ui-monospace, monospace';
        ctx.fillText(`H ${rec.H.toFixed(3)} bits · I ${rec.corr.toFixed(3)} bits · ${rec.dt.toFixed(3)} ms · ${rec.hash.slice(0, 16)}…`, 12, 40);
      },
    };
    return app;
  }

  global.QMany = {
    MAXQ, EPOCH, load, ready, tick, tickAll, tickMasked, pin, verify, report, field,
    pinLines, verifyLines, makeApp,
    share: shareOn, sharedTick, shareState,
    snapshot, restore, snapshotTo, restoreFrom, forkFrom,
    policy: () => ({ prio: policy.prio, mem: policy.mem, wait: policy.wait }),
    setDither: (on) => { dither = !!on; },
    dither: () => dither,
    setScore: (a, g) => {
      const A = Number(a), G = Number(g);
      if (Number.isFinite(A) && A >= 0) scoreAlpha = Math.min(20, A);
      if (Number.isFinite(G) && G >= 0) scoreAge = Math.min(20, G);
    },
    score: () => ({ alpha: scoreAlpha, age: scoreAge }),
    setAngleMode: (m) => { angleMode = m === 'priority' ? 'priority' : 'phase'; },
    angleMode: () => angleMode,
    setTemp: (t) => { const v = Number(t); if (Number.isFinite(v) && v > 0) temp = Math.min(64, v); },
    temp: () => temp,
    setPolicy: (t) => {
      if (!t) return;
      for (const k of ['prio', 'mem', 'wait']) {
        if (Number.isFinite(Number(t[k]))) policy[k] = Math.max(0.05, Math.min(4, Number(t[k])));
      }
      try { localStorage.setItem(POLICY_KEY, JSON.stringify(policy)); } catch (e) { /* storage full */ }
    },
    tamperNext: () => { share.tamperNext = true; },
    last: () => state.last,
    stats: () => ({ calls: state.calls, totalMs: state.totalMs, epoch: state.epoch, history: state.history.length }),
  };
})(window);

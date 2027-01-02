/*
 * QNNCore — a tiny variational quantum circuit classifier for QMinSky OS.
 *
 * 2 data qubits, an RY/RZ layer stack with a CNOT ring, and exact
 * parameter-shift gradients (no autodiff, no float64 matrix libraries).
 * The same core runs in the browser and under node for tests.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.QNNCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Two-dimensional toy sets. Features are normalised to [-1, 1].
  function makeDataset(kind, n, seed) {
    seed = seed == null ? 1 : seed;
    const rnd = mulberry32(seed);
    const X = new Float64Array(n * 2);
    const y = new Uint8Array(n);
    const put = (i, x0, x1, label) => { X[i * 2] = x0; X[i * 2 + 1] = x1; y[i] = label; };

    if (kind === 'circles') {
      for (let i = 0; i < n; i++) {
        const label = i % 2;
        const r = label === 0 ? 1.0 : 0.55;
        const a = rnd() * Math.PI * 2;
        const rr = r + (rnd() - 0.5) * 0.18;
        put(i, Math.cos(a) * rr, Math.sin(a) * rr, label);
      }
    } else if (kind === 'moons') {
      for (let i = 0; i < n; i++) {
        const label = i % 2;
        const t = rnd() * Math.PI;
        const jitter = (rnd() - 0.5) * 0.25;
        if (label === 0) put(i, Math.cos(t) - 0.5, Math.sin(t) - 0.5 + jitter, 0);
        else put(i, 1 - Math.cos(t), 0.5 - Math.sin(t) + jitter, 1);
      }
    } else if (kind === 'checker') {
      for (let i = 0; i < n; i++) {
        const x0 = (rnd() * 2 - 1) * 1.6;
        const x1 = (rnd() * 2 - 1) * 1.6;
        const label = ((x0 > 0) ? 1 : 0) ^ ((x1 > 0) ? 1 : 0);
        put(i, x0, x1, label);
      }
    } else {
      throw new Error('unknown dataset: ' + kind);
    }

    for (let c = 0; c < 2; c++) {
      let mn = Infinity, mx = -Infinity;
      for (let i = 0; i < n; i++) {
        const v = X[i * 2 + c];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      const scale = Math.max(1e-9, (mx - mn) / 2);
      const mid = (mx + mn) / 2;
      for (let i = 0; i < n; i++) X[i * 2 + c] = (X[i * 2 + c] - mid) / scale;
    }
    return { X, y, n };
  }

  // Train/test split with a deterministic shuffle. Features are normalised
  // on the full pool before splitting (the toy sets are low-dimensional).
  function makeSplit(kind, nTrain, nTest, seed) {
    seed = seed == null ? 1 : seed;
    const all = makeDataset(kind, nTrain + nTest, seed);
    const idx = new Array(nTrain + nTest);
    for (let i = 0; i < idx.length; i++) idx[i] = i;
    const rnd = mulberry32(seed + 7919);
    for (let i = idx.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const t = idx[i]; idx[i] = idx[j]; idx[j] = t;
    }
    const tr = { X: new Float64Array(nTrain * 2), y: new Uint8Array(nTrain), n: nTrain };
    const te = { X: new Float64Array(nTest * 2), y: new Uint8Array(nTest), n: nTest };
    for (let i = 0; i < nTrain; i++) {
      const s = idx[i];
      tr.X[i * 2] = all.X[s * 2]; tr.X[i * 2 + 1] = all.X[s * 2 + 1]; tr.y[i] = all.y[s];
    }
    for (let i = 0; i < nTest; i++) {
      const s = idx[nTrain + i];
      te.X[i * 2] = all.X[s * 2]; te.X[i * 2 + 1] = all.X[s * 2 + 1]; te.y[i] = all.y[s];
    }
    return { train: tr, test: te };
  }

  // Three-way split with a deterministic shuffle: train / validation / test.
  // The validation split drives best-model selection; the test split is only
  // touched for the final report.
  function makeSplit3(kind, nTrain, nVal, nTest, seed) {
    seed = seed == null ? 1 : seed;
    const all = makeDataset(kind, nTrain + nVal + nTest, seed);
    const idx = new Array(nTrain + nVal + nTest);
    for (let i = 0; i < idx.length; i++) idx[i] = i;
    const rnd = mulberry32(seed + 7919);
    for (let i = idx.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const t = idx[i]; idx[i] = idx[j]; idx[j] = t;
    }
    const mk = (ids) => {
      const X = new Float64Array(ids.length * 2);
      const y = new Uint8Array(ids.length);
      for (let i = 0; i < ids.length; i++) {
        const s = ids[i];
        X[i * 2] = all.X[s * 2]; X[i * 2 + 1] = all.X[s * 2 + 1]; y[i] = all.y[s];
      }
      return { X, y, n: ids.length };
    };
    return {
      train: mk(idx.slice(0, nTrain)),
      val: mk(idx.slice(nTrain, nTrain + nVal)),
      test: mk(idx.slice(nTrain + nVal, nTrain + nVal + nTest)),
    };
  }

  function makeState(q) {
    return { q, n: 1 << q, re: new Float64Array(1 << q), im: new Float64Array(1 << q) };
  }

  function initState(s) {
    s.re.fill(0); s.im.fill(0); s.re[0] = 1;
  }

  function applyRY(s, q, theta) {
    const n = s.n, step = 1 << q;
    const c = Math.cos(theta / 2), sn = Math.sin(theta / 2);
    for (let base = 0; base < n; base += 2 * step) {
      for (let i = 0; i < step; i++) {
        const a = base + i, b = a + step;
        const ar = s.re[a], ai = s.im[a], br = s.re[b], bi = s.im[b];
        s.re[a] = c * ar - sn * br; s.im[a] = c * ai - sn * bi;
        s.re[b] = sn * ar + c * br; s.im[b] = sn * ai + c * bi;
      }
    }
  }

  function applyRZ(s, q, phi) {
    const n = s.n, step = 1 << q;
    const c = Math.cos(phi / 2), sn = Math.sin(phi / 2);
    for (let base = 0; base < n; base += 2 * step) {
      for (let i = 0; i < step; i++) {
        const a = base + i, b = a + step;
        const ar = s.re[a], ai = s.im[a], br = s.re[b], bi = s.im[b];
        s.re[a] = c * ar + sn * br; s.im[a] = c * ai + sn * bi;
        s.re[b] = -sn * ar + c * br; s.im[b] = -sn * ai + c * bi;
      }
    }
  }

  function applyCNOT(s, c, t) {
    const n = s.n, step = 1 << t, mask = 1 << c;
    for (let b = 0; b < n; b += 2 * step) {
      for (let i = 0; i < step; i++) {
        const a = b + i;
        if ((a & mask) === 0) {
          const x = a + step;
          const ar = s.re[a], ai = s.im[a], br = s.re[x], bi = s.im[x];
          s.re[a] = br; s.im[a] = bi; s.re[x] = ar; s.im[x] = ai;
        }
      }
    }
  }

  function p1(s, q) {
    let p = 0;
    for (let b = 0; b < s.n; b++) if ((b & 1) === 0) p += s.re[b] * s.re[b] + s.im[b] * s.im[b];
    return p;
  }

  function buildParams(q, layers) {
    return new Float64Array(q * layers * 2);
  }

  // Generic circuit runner: encode angles on the first qubits, then the same
  // RY/RZ + CNOT ansatz. evalP1/evalState use the two-angle path; text models
  // can use evalDistribution with up to q angles (one per qubit).
  function circuitState(params, q, layers, angles) {
    const s = makeState(q);
    initState(s);
    const n = Math.min(q, angles.length);
    for (let i = 0; i < n; i++) applyRY(s, i, angles[i] * Math.PI);
    let k = 0;
    for (let l = 0; l < layers; l++) {
      for (let i = 0; i < q; i++) {
        applyRY(s, i, params[k]);
        applyRZ(s, i, params[k + 1]);
        k += 2;
      }
      for (let i = 0; i < q - 1; i++) applyCNOT(s, i, i + 1);
      // q == 2: the ring closes in both directions, giving the layer a second entangling path.
      applyCNOT(s, q - 1, 0);
    }
    return s;
  }

  function evalDistribution(params, q, layers, angles) {
    const s = circuitState(params, q, layers, angles);
    const probs = new Float64Array(s.n);
    for (let b = 0; b < s.n; b++) probs[b] = s.re[b] * s.re[b] + s.im[b] * s.im[b];
    return probs;
  }

  function evalP1(params, q, layers, x0, x1) {
    const s = circuitState(params, q, layers, [x0, x1]);
    return p1(s, q);
  }

  // Full state plus reduced-qubit observables for the UI readout.
  function evalState(params, q, layers, x0, x1) {
    const s = circuitState(params, q, layers, [x0, x1]);
    const probs = new Float64Array(s.n);
    for (let b = 0; b < s.n; b++) probs[b] = s.re[b] * s.re[b] + s.im[b] * s.im[b];

    let rho00 = 0, rho11 = 0, rho01re = 0, rho01im = 0;
    const halves = s.n >> 1;
    for (let rest = 0; rest < halves; rest++) {
      const a0 = rest * 2, a1 = rest * 2 + 1;
      rho00 += probs[a0]; rho11 += probs[a1];
      rho01re += s.re[a0] * s.re[a1] + s.im[a0] * s.im[a1];
      rho01im += s.re[a0] * s.im[a1] - s.im[a0] * s.re[a1];
    }
    return {
      q, probs, p0: rho00,
      bloch: { x: 2 * rho01re, y: 2 * rho01im, z: rho00 - rho11 },
      amplitudes: { re: s.re.slice(), im: s.im.slice() },
    };
  }

  function evaluate(params, q, layers, dataset) {
    let correct = 0, loss = 0;
    const probs = new Float64Array(dataset.n);
    for (let i = 0; i < dataset.n; i++) {
      const p = evalP1(params, q, layers, dataset.X[i * 2], dataset.X[i * 2 + 1]);
      const pc = Math.min(1 - 1e-9, Math.max(1e-9, p));
      probs[i] = p;
      loss += -(dataset.y[i] * Math.log(pc) + (1 - dataset.y[i]) * Math.log(1 - pc));
      if ((p > 0.5 ? 1 : 0) === dataset.y[i]) correct++;
    }
    return { acc: correct / dataset.n, loss: loss / dataset.n, probs };
  }

  // Ensemble helpers: average the output probabilities of several parameter sets.
  // Selection of the ensemble size uses the validation split only.
  function evalEnsembleP1(ensemble, q, layers, x0, x1) {
    let p = 0;
    for (const params of ensemble) p += evalP1(params, q, layers, x0, x1);
    return p / ensemble.length;
  }

  function evaluateEnsemble(ensemble, q, layers, dataset) {
    let correct = 0, loss = 0;
    const probs = new Float64Array(dataset.n);
    for (let i = 0; i < dataset.n; i++) {
      let p = 0;
      for (const params of ensemble) p += evalP1(params, q, layers, dataset.X[i * 2], dataset.X[i * 2 + 1]);
      p /= ensemble.length;
      const pc = Math.min(1 - 1e-9, Math.max(1e-9, p));
      probs[i] = p;
      loss += -(dataset.y[i] * Math.log(pc) + (1 - dataset.y[i]) * Math.log(1 - pc));
      if ((p > 0.5 ? 1 : 0) === dataset.y[i]) correct++;
    }
    return { acc: correct / dataset.n, loss: loss / dataset.n, probs };
  }

  function evalEnsembleState(ensemble, q, layers, x0, x1) {
    const n = ensemble.length;
    const probs = new Float64Array(1 << q);
    let p0 = 0, x = 0, y = 0, z = 0;
    for (const params of ensemble) {
      const st = evalState(params, q, layers, x0, x1);
      p0 += st.p0; x += st.bloch.x; y += st.bloch.y; z += st.bloch.z;
      for (let b = 0; b < probs.length; b++) probs[b] += st.probs[b];
    }
    return { q, probs: probs.map((v) => v / n), p0: p0 / n, bloch: { x: x / n, y: y / n, z: z / n } };
  }

  // Choose how many of the validation-best models to average (1..kMax) by
  // validation accuracy; ties prefer the smaller ensemble. Returns the
  // ensemble plus its validation accuracy/loss.
  function selectEnsemble(pool, val, q, layers, kMax) {
    if (!pool || pool.length === 0) return null;
    const ranked = pool.slice().sort((a, b) => (b.valAcc - a.valAcc) || (a.valLoss - b.valLoss));
    const maxK = Math.min(kMax == null ? 5 : kMax, ranked.length);
    let best = null;
    for (let k = 1; k <= maxK; k++) {
      const ensemble = ranked.slice(0, k).map((e) => e.params);
      const v = evaluateEnsemble(ensemble, q, layers, val);
      if (!best || v.acc > best.valAcc || (v.acc === best.valAcc && v.loss < best.valLoss)) best = { ensemble, k, valAcc: v.acc, valLoss: v.loss };
    }
    return best;
  }

  function createTrainer(dataset, q, layers, lr, seed) {
    const rnd = mulberry32(seed == null ? 7 : seed);
    const params = buildParams(q, layers);
    for (let i = 0; i < params.length; i++) params[i] = (rnd() * 2 - 1) * 0.5;
    const m = new Float64Array(params.length);
    const v = new Float64Array(params.length);
    const b1 = 0.9, b2 = 0.999, eps = 1e-8;
    let t = 0, stepCount = 0;
    const X = dataset.X, y = dataset.y, n = dataset.n;

    function accuracy() {
      let correct = 0;
      for (let i = 0; i < n; i++) {
        const p = evalP1(params, q, layers, X[i * 2], X[i * 2 + 1]);
        if ((p > 0.5 ? 1 : 0) === y[i]) correct++;
      }
      return correct / n;
    }

    function step() {
      const grad = new Float64Array(params.length);
      let loss = 0;
      for (let i = 0; i < n; i++) {
        const x0 = X[i * 2], x1 = X[i * 2 + 1], yi = y[i];
        const p = evalP1(params, q, layers, x0, x1);
        const pc = Math.min(1 - 1e-9, Math.max(1e-9, p));
        loss += -(yi * Math.log(pc) + (1 - yi) * Math.log(1 - pc));
        const dloss = -(yi / pc - (1 - yi) / (1 - pc));
        for (let k = 0; k < params.length; k++) {
          const old = params[k];
          params[k] = old + Math.PI / 2;
          const pp = evalP1(params, q, layers, x0, x1);
          params[k] = old - Math.PI / 2;
          const pm = evalP1(params, q, layers, x0, x1);
          params[k] = old;
          grad[k] += dloss * (pp - pm) / 2;
        }
      }
      loss /= n;
      for (let k = 0; k < params.length; k++) grad[k] /= n;
      t++;
      for (let k = 0; k < params.length; k++) {
        m[k] = b1 * m[k] + (1 - b1) * grad[k];
        v[k] = b2 * v[k] + (1 - b2) * grad[k] * grad[k];
        const mh = m[k] / (1 - Math.pow(b1, t));
        const vh = v[k] / (1 - Math.pow(b2, t));
        params[k] -= lr * mh / (Math.sqrt(vh) + eps);
      }
      stepCount++;
      return { step: stepCount, loss, acc: accuracy() };
    }

    return {
      q, layers, lr, dataset,
      step,
      params: () => Float64Array.from(params),
      setParams: (arr) => { for (let i = 0; i < params.length; i++) params[i] = arr[i]; },
      accuracy,
      evaluate: () => evaluate(params, q, layers, dataset),
      stateFor: (x0, x1) => evalState(params, q, layers, x0, x1),
      get stepCount() { return stepCount; },
    };
  }

  // Multi-restart training with validation-based selection. Each restart gets a
  // different initialization on the SAME train/val/test split; the returned
  // parameters are the best validation model (ties broken by validation loss).
  // Test accuracy is reported for that model but never used to choose it.
  function trainWithRestarts(train, val, test, q, layers, lr, steps, restarts, baseSeed) {
    const base = baseSeed == null ? 1 : baseSeed;
    let best = null;
    const log = [];
    for (let k = 0; k < restarts; k++) {
      const tr = createTrainer(train, q, layers, lr, base + k * 104729);
      let last = null;
      for (let i = 0; i < steps; i++) last = tr.step();
      const vp = evaluate(tr.params(), q, layers, val);
      const tp = evaluate(tr.params(), q, layers, test);
      log.push({ restart: k + 1, trainLoss: last ? last.loss : 0, trainAcc: last ? last.acc : 0, valAcc: vp.acc, valLoss: vp.loss, testAcc: tp.acc });
      if (!best || vp.acc > best.valAcc || (vp.acc === best.valAcc && vp.loss < best.valLoss)) {
        best = { params: Float64Array.from(tr.params()), valAcc: vp.acc, valLoss: vp.loss, testAcc: tp.acc, restart: k + 1 };
      }
    }
    return { params: best.params, valAcc: best.valAcc, valLoss: best.valLoss, testAcc: best.testAcc, bestRestart: best.restart, log };
  }

  // Train a range of restarts and return the whole pool: validation-selected
  // ensembling needs every model's val score, not just the winner.
  function trainPoolRange(train, val, test, q, layers, lr, steps, from, to, baseSeed) {
    const base = baseSeed == null ? 1 : baseSeed;
    const pool = [];
    for (let idx = from; idx < to; idx++) {
      const tr = createTrainer(train, q, layers, lr, base + idx * 104729);
      let last = null;
      for (let i = 0; i < steps; i++) last = tr.step();
      const vp = evaluate(tr.params(), q, layers, val);
      const tp = evaluate(tr.params(), q, layers, test);
      const trp = evaluate(tr.params(), q, layers, train);
      pool.push({
        params: Float64Array.from(tr.params()),
        valAcc: vp.acc, valLoss: vp.loss,
        testAcc: tp.acc,
        trainAcc: trp.acc, trainLoss: last ? last.loss : 0,
        restart: idx + 1,
      });
    }
    return pool;
  }

  // Staged pool + validation-selected ensemble, the policy the QNN Lab GUI
  // uses: 6 restarts, 10 if best val < 0.8, 16 if best val < 0.7. The
  // ensemble is the top-k by validation accuracy (k<=kMax, ties by val loss);
  // test accuracy is reported but never used for selection.
  function trainWithStagedEnsemble(train, val, test, q, layers, lr, steps, baseSeed, kMax) {
    const seed = baseSeed == null ? 1 : baseSeed;
    let pool = trainPoolRange(train, val, test, q, layers, lr, steps, 0, 6, seed);
    let bestVal = pool.reduce((m, e) => Math.max(m, e.valAcc), -1);
    const target = bestVal < 0.7 ? 16 : bestVal < 0.8 ? 10 : 6;
    if (target > pool.length) {
      pool = pool.concat(trainPoolRange(train, val, test, q, layers, lr, steps, pool.length, target, seed));
    }
    const sel = selectEnsemble(pool, val, q, layers, kMax == null ? 5 : kMax);
    const ranked = pool.slice().sort((a, b) => (b.valAcc - a.valAcc) || (a.valLoss - b.valLoss));
    const ensTrain = evaluateEnsemble(sel.ensemble, q, layers, train);
    const ensTest = evaluateEnsemble(sel.ensemble, q, layers, test);
    return {
      ensemble: sel.ensemble, k: sel.k,
      valAcc: sel.valAcc, valLoss: sel.valLoss,
      trainAcc: ensTrain.acc, trainLoss: ensTrain.loss,
      testAcc: ensTest.acc,
      bestRestart: ranked[0].restart,
      restartsUsed: pool.length,
      pool,
      log: pool.map((e) => ({
        restart: e.restart, trainAcc: e.trainAcc, trainLoss: e.trainLoss,
        valAcc: e.valAcc, valLoss: e.valLoss, testAcc: e.testAcc,
      })),
    };
  }

  // Convenience for tests / node: full-batch train and report.
  function train(dataset, q, layers, steps, lr, seed) {
    const tr = createTrainer(dataset, q, layers, lr, seed);
    let last = null;
    for (let i = 0; i < steps; i++) last = tr.step();
    return { params: tr.params(), acc: tr.accuracy(), loss: last ? last.loss : 0, step: last ? last.step : 0 };
  }

  return {
    mulberry32, makeDataset, makeSplit, makeSplit3, makeState, initState,
    applyRY, applyRZ, applyCNOT, p1, buildParams, evalP1, evalState, evalDistribution,
    evaluate, createTrainer, train, trainWithRestarts,
    trainPoolRange, trainWithStagedEnsemble,
    evalEnsembleP1, evaluateEnsemble, evalEnsembleState, selectEnsemble,
  };
});
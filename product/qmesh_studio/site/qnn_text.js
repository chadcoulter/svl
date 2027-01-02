/*
 * QNNText — a tiny character-level next-character quantum model for QMinSky OS.
 *
 * The circuit is the same RY/RZ + CNOT ansatz as the binary QNN core, but it
 * emits a full probability vector.  A cross-entropy loss on the first V
 * basis states (renormalised when V is not a power of two) is differentiated
 * with exact parameter-shift rules, so no autodiff is needed.  Training uses
 * full-batch Adam and several restarts; the best validation loss is selected.
 * The test split is never used for selection.
 *
 * This is a stepping stone, not an LLM: one character of context, a tiny
 * fixed vocabulary, and a classically simulated circuit.  See the README for
 * the path to token/embedding/attention-scale models.
 */
(function (root, factory) {
  const api = factory(typeof QNNCore !== 'undefined' ? QNNCore : require('./qnn_core.js'));
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.QNNText = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Q) {
  'use strict';

  const DEMO = 'abcd'.repeat(60); // V=4 cyclic; a fast pipeline smoke test.

  function demoCorpus() {
    return DEMO;
  }

  function charTokenizer(corpus) {
    if (typeof corpus !== 'string' || corpus.length === 0) {
      throw new Error('corpus must be a non-empty string');
    }
    const vocab = Array.from(new Set(corpus)).sort();
    const index = new Map(vocab.map((ch, i) => [ch, i]));
    return {
      vocab,
      index,
      size: vocab.length,
      decode: (indices) => Array.from(indices, (i) => vocab[i]).join(''),
    };
  }

  // Smallest power-of-two class count that can hold the vocabulary, at least 2
  // qubits (the core's binary path and the text ansatz both expect q >= 2).
  function planQubits(vocabSize) {
    if (!Number.isInteger(vocabSize) || vocabSize < 2) {
      throw new Error('vocab size must be an integer >= 2');
    }
    let q = 1;
    while ((1 << q) < vocabSize) q++;
    return Math.max(2, q);
  }

  // Flat windows: inputs are angles in [0, 1] (the circuit multiplies by pi),
  // indices are the raw character indices, targets are character indices.
  function makeWindows(text, ctx, tokenizer) {
    if (typeof text !== 'string') throw new Error('text must be a string');
    if (!Number.isInteger(ctx) || ctx < 1) throw new Error('ctx must be an integer >= 1');
    if (!tokenizer || !tokenizer.index) throw new Error('a charTokenizer is required');
    const n = Math.max(0, text.length - ctx);
    const inputs = new Float64Array(n * ctx);
    const indices = new Int32Array(n * ctx);
    const targets = new Uint8Array(n);
    const V = tokenizer.size;
    let w = 0;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < ctx; j++) {
        const idx = tokenizer.index.get(text[i + j]);
        indices[w * ctx + j] = idx;
        inputs[w * ctx + j] = V > 1 ? idx / (V - 1) : 0;
      }
      targets[w] = tokenizer.index.get(text[i + ctx]);
      w++;
    }
    return { inputs, indices, targets, n, ctx, vocabSize: V };
  }

  // Deterministic contiguous split with one window of separation between the
  // segments, so adjacent windows do not leak across train/val/test.
  function splitWindows(data, trainFrac, valFrac) {
    const tf = trainFrac == null ? 0.7 : trainFrac;
    const vf = valFrac == null ? 0.15 : valFrac;
    const n = data.n;
    const gap = Math.min(data.ctx, 2);
    const nTrain = Math.floor(n * tf);
    const nVal = Math.floor(n * vf);
    const nTest = n - nTrain - nVal - 2 * gap;
    if (nTrain - gap < 1 || nVal < 1 || nTest < 1) {
      throw new Error('corpus too small for a train/val/test split');
    }
    const slice = (start, count) => ({
      inputs: data.inputs.slice(start * data.ctx, start * data.ctx + count * data.ctx),
      indices: data.indices.slice(start * data.ctx, start * data.ctx + count * data.ctx),
      targets: data.targets.slice(start, start + count),
      n: count,
      ctx: data.ctx,
      vocabSize: data.vocabSize,
    });
    return {
      train: slice(0, nTrain),
      val: slice(nTrain + gap, nVal),
      test: slice(nTrain + gap + nVal + gap, nTest),
    };
  }

  function normalizeProbs(pb, V) {
    let S = 0;
    for (let c = 0; c < V; c++) S += pb[c];
    const out = new Float64Array(V);
    for (let c = 0; c < V; c++) out[c] = pb[c] / S;
    return out;
  }

  function evaluateText(params, data, q, layers) {
    const V = data.vocabSize;
    const ctx = data.ctx;
    let loss = 0;
    let correct = 0;
    const targetProbs = new Float64Array(data.n);
    for (let s = 0; s < data.n; s++) {
      const angles = data.inputs.subarray(s * ctx, (s + 1) * ctx);
      const pb = Q.evalDistribution(params, q, layers, angles);
      const pr = normalizeProbs(pb, V);
      const y = data.targets[s];
      const p = Math.min(1 - 1e-12, Math.max(1e-12, pr[y]));
      loss += -Math.log(p);
      let pred = 0;
      for (let c = 1; c < V; c++) if (pr[c] > pr[pred]) pred = c;
      if (pred === y) correct++;
      targetProbs[s] = pr[y];
    }
    return {
      loss: loss / data.n,
      acc: correct / data.n,
      ppl: Math.exp(loss / data.n),
      targetProbs,
    };
  }

  // Full-batch normalised cross-entropy and its exact parameter-shift gradient.
  // dL/dp_b = -delta(b,y)/p_y + 1/S for b < V (S is the sum of the first V
  // probabilities); the shift gives dp_b/dtheta directly.
  function batchGradient(params, data, q, layers) {
    const V = data.vocabSize;
    const ctx = data.ctx;
    const n = data.n;
    const grad = new Float64Array(params.length);
    let loss = 0;
    let correct = 0;
    for (let s = 0; s < n; s++) {
      const angles = data.inputs.subarray(s * ctx, (s + 1) * ctx);
      const y = data.targets[s];
      const pb = Q.evalDistribution(params, q, layers, angles);
      let S = 0;
      for (let c = 0; c < V; c++) S += pb[c];
      const py = Math.min(1 - 1e-12, Math.max(1e-12, pb[y] / S));
      loss += -Math.log(py);
      let pred = 0;
      for (let c = 1; c < V; c++) {
        const vc = pb[c] / S;
        const vp = pb[pred] / S;
        if (vc > vp) pred = c;
      }
      if (pred === y) correct++;
      for (let k = 0; k < params.length; k++) {
        const old = params[k];
        params[k] = old + Math.PI / 2;
        const pp = Q.evalDistribution(params, q, layers, angles);
        params[k] = old - Math.PI / 2;
        const pm = Q.evalDistribution(params, q, layers, angles);
        params[k] = old;
        let g = 0;
        for (let b = 0; b < V; b++) {
          const dLdb = (b === y ? -1 / py : 0) + 1 / S;
          g += dLdb * ((pp[b] - pm[b]) / 2);
        }
        grad[k] += g;
      }
    }
    return {
      grad: grad.map((v) => v / n),
      loss: loss / n,
      acc: correct / n,
    };
  }

  function createTextTrainer(options) {
    const { data, q, layers, lr = 0.1, seed = 1 } = options;
    const params = Q.buildParams(q, layers);
    const rnd = Q.mulberry32(seed);
    for (let i = 0; i < params.length; i++) params[i] = (rnd() * 2 - 1) * 0.5;
    const m = new Float64Array(params.length);
    const v = new Float64Array(params.length);
    const b1 = 0.9, b2 = 0.999, eps = 1e-8;
    let t = 0, stepCount = 0;

    function step() {
      const { grad, loss, acc } = batchGradient(params, data, q, layers);
      t++;
      for (let k = 0; k < params.length; k++) {
        m[k] = b1 * m[k] + (1 - b1) * grad[k];
        v[k] = b2 * v[k] + (1 - b2) * grad[k] * grad[k];
        const mh = m[k] / (1 - Math.pow(b1, t));
        const vh = v[k] / (1 - Math.pow(b2, t));
        params[k] -= lr * mh / (Math.sqrt(vh) + eps);
      }
      stepCount++;
      return { step: stepCount, loss, acc };
    }

    return {
      q, layers, lr, data,
      step,
      params: () => Float64Array.from(params),
      setParams: (arr) => { for (let i = 0; i < params.length; i++) params[i] = arr[i]; },
      evaluate: (dataset) => evaluateText(params, dataset, q, layers),
      gradient: () => batchGradient(params, data, q, layers).grad,
      loss: () => batchGradient(params, data, q, layers).loss,
      get stepCount() { return stepCount; },
    };
  }

  // Synchronous multi-restart training for tests/Node. The shell uses the same
  // trainer in an async, yield-per-chunk loop so the OS UI stays responsive.
  function trainText(data, options) {
    const {
      q, layers, lr = 0.1, steps = 400, restarts = 4, baseSeed = 1,
      val = null, test = null, onRestart = null,
    } = options;
    const log = [];
    for (let r = 0; r < restarts; r++) {
      const tr = createTextTrainer({ data, q, layers, lr, seed: baseSeed + r * 104729 });
      for (let s = 0; s < steps; s++) tr.step();
      const train = evaluateText(tr.params(), data, q, layers);
      const valEval = val ? evaluateText(tr.params(), val, q, layers) : null;
      const testEval = test ? evaluateText(tr.params(), test, q, layers) : null;
      const entry = {
        restart: r + 1,
        train, val: valEval, test: testEval,
        params: Float64Array.from(tr.params()),
      };
      log.push(entry);
      if (onRestart) onRestart(entry);
    }
    const score = (e) => (e.val ? e.val.loss : e.train.loss);
    let best = log[0];
    for (const e of log) if (score(e) < score(best)) best = e;
    return {
      params: best.params,
      bestRestart: best.restart,
      restarts: log.length,
      log,
      train: best.train,
      val: best.val,
      test: best.test,
    };
  }

  // Classical order-ctx n-gram with backoff to the last character and then the
  // majority next character, computed from the training split only.
  function baselines(train, val, test, ctx) {
    const countsByOrder = Array.from({ length: ctx + 1 }, () => new Map());
    const majorityCounts = new Map();
    for (let s = 0; s < train.n; s++) {
      const y = train.targets[s];
      majorityCounts.set(y, (majorityCounts.get(y) || 0) + 1);
      for (let order = 1; order <= ctx; order++) {
        const key = [];
        for (let j = ctx - order; j < ctx; j++) key.push(train.indices[s * ctx + j]);
        const k = key.join(',');
        if (!countsByOrder[order].has(k)) countsByOrder[order].set(k, new Map());
        const m = countsByOrder[order].get(k);
        m.set(y, (m.get(y) || 0) + 1);
      }
    }
    let majority = 0;
    let mc = -1;
    for (const [y, c] of majorityCounts) {
      if (c > mc || (c === mc && y < majority)) { mc = c; majority = y; }
    }
    const predict = (row) => {
      for (let order = ctx; order >= 1; order--) {
        const key = [];
        for (let j = ctx - order; j < ctx; j++) key.push(row[j]);
        const m = countsByOrder[order].get(key.join(','));
        if (m) {
          let best = 0, bc = -1;
          for (const [y, c] of m) if (c > bc) { bc = c; best = y; }
          return best;
        }
      }
      return majority;
    };
    const acc = (data) => {
      let correct = 0;
      for (let s = 0; s < data.n; s++) {
        const row = [];
        for (let j = 0; j < ctx; j++) row.push(data.indices[s * ctx + j]);
        if (predict(row) === data.targets[s]) correct++;
      }
      return correct / data.n;
    };
    return {
      majority: { label: majority, valAcc: acc(val), testAcc: acc(test) },
      ngram: { valAcc: acc(val), testAcc: acc(test) },
    };
  }

  return {
    demoCorpus, charTokenizer, planQubits, makeWindows, splitWindows,
    evaluateText, batchGradient, createTextTrainer, trainText, baselines,
  };
});
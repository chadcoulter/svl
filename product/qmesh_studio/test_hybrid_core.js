// Tests for the quantum/classical hybrid embedding in LLMCore.
// The finite-difference gate runs before any learning claim.  The quantum
// circuit is a fixed feature map; qW/qProj are trainable classical projections.
'use strict';

const assert = require('assert');
const L = require('./site/llm_core.js');

function softmaxRows(logits, t, v) {
  const out = new Float64Array(t * v);
  for (let i = 0; i < t; i++) {
    let max = -Infinity;
    for (let j = 0; j < v; j++) max = Math.max(max, logits[i * v + j]);
    let s = 0;
    for (let j = 0; j < v; j++) { out[i * v + j] = Math.exp(logits[i * v + j] - max); s += out[i * v + j]; }
    for (let j = 0; j < v; j++) out[i * v + j] /= s;
  }
  return out;
}

function lossFor(model, tokens, targets) {
  const { logits } = model.forward(tokens);
  const probs = softmaxRows(logits, tokens.length, model.config.vocab);
  let loss = 0;
  for (let i = 0; i < tokens.length; i++) loss -= Math.log(Math.max(1e-12, probs[i * model.config.vocab + targets[i]]));
  return loss / tokens.length;
}

function fdCheck(mode, trainable) {
  const label = mode + (trainable ? '-trainable' : '');
  const cfg = { vocab: 12, block: 8, dModel: 8, heads: 2, layers: 1, embedMode: mode, qDim: 3, quantumTrainable: !!trainable };
  const model = L.createModel(cfg, 3);
  const tokens = [0, 1, 2, 3, 4, 5, 6, 7];
  const targets = [1, 2, 3, 4, 5, 6, 7, 0];
  const r = model.sampleGrads(tokens, targets, 1 / 8);
  const names = ['qW', 'qProj', 'qBias', 'tokEmb', 'posEmb', 'lnf_g', 'l0_Wq', 'l0_W1'];
  if (trainable) names.push('qTheta');
  let worst = 0, which = '';
  for (const name of names) {
    const arr = model.P[name];
    const g = r.grads[name];
    const idxs = name === 'qTheta' ? [0, 1, arr.length - 1]
      : name === 'tokEmb' ? [0, 1, 7, 9]
      : name === 'posEmb' ? [0, 8, 63]
        : name === 'lnf_g' ? [0, 7]
          : name === 'l0_Wq' ? [0, 1, 63]
            : name === 'l0_W1' ? [0, 1, 255]
              : [0, 1, arr.length - 1];
    for (const idx of idxs) {
      const orig = arr[idx];
      arr[idx] = orig + 1e-5; const lp = lossFor(model, tokens, targets);
      arr[idx] = orig - 1e-5; const lm = lossFor(model, tokens, targets);
      arr[idx] = orig;
      const numeric = (lp - lm) / 2e-5;
      const err = Math.abs(numeric - g[idx]);
      if (err > worst) { worst = err; which = name + '[' + idx + ']'; }
    }
  }
  assert.ok(worst < 1e-6, label + ' FD gradient mismatch: ' + worst.toExponential(3) + ' at ' + which);
  console.log('PASS: FD gradients ' + label + ' (max abs ' + worst.toExponential(2) + ')');
}

function paramCounts() {
  const base = { vocab: 20, block: 8, dModel: 16, heads: 4, layers: 1 };
  const configs = [['base', null, false], ['classical', 'classical', false],
    ['quantum', 'quantum', false], ['quantum-trainable', 'quantum', true]];
  for (const [label, mode, trainable] of configs) {
    const cfg = mode ? { ...base, embedMode: mode, qDim: 3, quantumTrainable: trainable } : base;
    const model = L.createModel(cfg, 5);
    let total = 0;
    for (const p of model.params) total += p.data.length;
    assert.strictEqual(L.countParams(cfg), total, 'countParams mismatch for ' + label);
  }
  console.log('PASS: parameter counts match (base/classical/quantum/quantum-trainable)');
}

function determinism(trainable) {
  const cfg = { vocab: 20, block: 8, dModel: 16, heads: 4, layers: 1, embedMode: 'quantum', qDim: 3, quantumTrainable: !!trainable };
  const a = L.createModel(cfg, 11);
  const b = L.createModel(cfg, 11);
  for (const p of a.params) {
    assert.ok(Buffer.compare(Buffer.from(a.P[p.name]), Buffer.from(b.P[p.name])) === 0, 'param mismatch ' + p.name);
  }
  const tokens = [0, 1, 2, 3, 4, 5, 6, 7];
  const la = a.forward(tokens).logits;
  const lb = b.forward(tokens).logits;
  assert.ok(Buffer.compare(Buffer.from(la), Buffer.from(lb)) === 0, 'forward logits differ');
  console.log('PASS: hybrid determinism ' + (trainable ? 'trainable' : 'fixed') + ' (params and logits exact)');
}

function learningSmoke() {
  const text = L.demoCorpus();
  const prep = L.prepare(text, 16, 0.9);
  const base = { vocab: prep.vocabSize, block: 16, dModel: 32, heads: 4, layers: 1 };
  function run(mode, trainable) {
    const cfg = mode ? { ...base, embedMode: mode, qDim: 3, quantumTrainable: !!trainable } : base;
    const trainer = L.createTrainer(prep, cfg, { lr: 0.01, batch: 8, seed: 7 });
    for (let i = 0; i < 120; i++) trainer.step();
    const val = trainer.evaluate(prep.val);
    assert.ok(Number.isFinite(val.loss), 'non-finite val loss for ' + mode);
    assert.ok(val.loss < 6.0, 'val loss did not learn for ' + mode + ': ' + val.loss);
    const sample = trainer.generate('QMinSky', 12, { temperature: 0.8, seed: 1 });
    assert.ok(sample.length > 'QMinSky'.length, 'generation too short for ' + mode);
    return val;
  }
  const gpt = run(null);
  const ctrl = run('classical');
  const quant = run('quantum');
  const qtr = run('quantum', true);
  console.log('  val loss  gpt=' + gpt.loss.toFixed(4) + ' classical=' + ctrl.loss.toFixed(4) +
    ' quantum=' + quant.loss.toFixed(4) + ' quantum-train=' + qtr.loss.toFixed(4));
  console.log('PASS: learning smoke (all finite and below 6.0)');
}

function lrAt(train) { return Number(train.lr); }

function scheduleTest() {
  const prep = L.prepare('abcd'.repeat(80), 8, 0.9);
  const cfg = { vocab: prep.vocabSize, block: 8, dModel: 16, heads: 4, layers: 1 };
  const tr = L.createTrainer(prep, cfg, { lr: 0.1, batch: 8, seed: 1, totalSteps: 100, warmup: 10, minLr: 0.01 });
  const marks = [];
  for (let i = 0; i < 12; i++) { tr.step(); marks.push(lrAt(tr)); }
  assert.ok(marks[0] < 0.03, 'warmup did not start low: ' + marks[0]);
  assert.ok(Math.abs(marks[9] - 0.1) < 0.011, 'warmup did not reach base lr: ' + marks[9]);
  assert.ok(marks[11] < marks[9], 'cosine did not decay: ' + marks.join(','));
  for (let i = 12; i < 100; i++) tr.step();
  assert.ok(Math.abs(lrAt(tr) - 0.01) < 0.002, 'final lr not near minLr: ' + lrAt(tr));
  console.log('PASS: warmup/cosine schedule (' + marks.slice(0, 3).map((x) => x.toFixed(3)).join(',') + ' … final ' + lrAt(tr).toFixed(4) + ')');
}

function bestCheckpointTest() {
  const prep = L.prepare(L.demoCorpus(), 16, 0.9);
  const cfg = { vocab: prep.vocabSize, block: 16, dModel: 32, heads: 4, layers: 1, embedMode: 'quantum', qDim: 3, quantumTrainable: true };
  const tr = L.createTrainer(prep, cfg, { lr: 0.05, batch: 8, seed: 3, evalEvery: 10, totalSteps: 40 });
  for (let i = 0; i < 40; i++) tr.step();
  const b = tr.best;
  assert.ok(b && b.step <= 40, 'no best checkpoint recorded');
  const finalLoss = tr.evaluate(prep.val).loss;
  assert.ok(b.loss <= finalLoss + 1e-12, 'best loss exceeds final loss');
  const snap = Float64Array.from(b.params[0]);
  for (let i = 0; i < 5; i++) tr.step();
  tr.restoreBest();
  for (let i = 0; i < snap.length; i++) assert.ok(tr.params[0].data[i] === snap[i], 'restore mismatch at ' + i);
  console.log('PASS: best-on-val checkpoint (best ' + b.loss.toFixed(4) + ' @ step ' + b.step + ', final ' + finalLoss.toFixed(4) + ')');
}

fdCheck('quantum');
fdCheck('quantum', true);
fdCheck('classical');
paramCounts();
determinism(false);
determinism(true);
scheduleTest();
bestCheckpointTest();
learningSmoke();
console.log('RESULT OK: hybrid embedding gradients, counts, determinism, and learning smoke passed.');
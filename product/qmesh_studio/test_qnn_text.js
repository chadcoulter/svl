// Node assertions for the text next-character model: dataset/split shapes,
// the parameter-shift gradient against finite differences, multi-restart
// learning on the built-in demo, determinism, and the n-gram baseline.
// Run: node test_qnn_text.js
const assert = require('assert');
const T = require('./site/qnn_text.js');

// 1. Tokenizer, windows, and deterministic split.
const corpus = T.demoCorpus();
const tok = T.charTokenizer(corpus);
assert.strictEqual(tok.size, 4, 'demo vocab is 4 characters');
assert.strictEqual(tok.decode([0, 1, 2, 3]), 'abcd', 'tokenizer round-trip');
const data = T.makeWindows(corpus, 2, tok);
assert.strictEqual(data.n, corpus.length - 2, 'window count');
assert.strictEqual(data.inputs.length, data.n * 2, 'flat input count');
assert.strictEqual(data.indices.length, data.n * 2, 'flat index count');
assert.strictEqual(data.targets.length, data.n, 'target count');
const split = T.splitWindows(data, 0.7, 0.15);
assert.ok(split.train.n > 0 && split.val.n > 0 && split.test.n > 0, 'split has all parts');
const gap = Math.min(data.ctx, 2);
assert.strictEqual(split.train.n + split.val.n + split.test.n + 2 * gap, data.n, 'split covers all but two gaps');
for (const name of ['train', 'val', 'test']) {
  const d = split[name];
  assert.strictEqual(d.inputs.length, d.n * d.ctx, name + ' input count');
  assert.strictEqual(d.targets.length, d.n, name + ' target count');
}

// 2. Parameter-shift gradient vs central finite differences on the demo loss.
{
  const rnd = T.mulberry32 ? T.mulberry32(7) : null;
  // The core's RNG is not exported by the text API; use a tiny local LCG.
  let s = 7;
  const rnd2 = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const params = Float64Array.from({ length: 12 }, () => (rnd2() * 2 - 1) * 0.5);
  const analytic = T.batchGradient(params, data, 2, 3).grad;
  const h = 1e-5;
  let maxDiff = 0;
  for (let k = 0; k < params.length; k++) {
    const old = params[k];
    params[k] = old + h;
    const lp = T.evaluateText(params, data, 2, 3).loss;
    params[k] = old - h;
    const lm = T.evaluateText(params, data, 2, 3).loss;
    params[k] = old;
    const fd = (lp - lm) / (2 * h);
    maxDiff = Math.max(maxDiff, Math.abs(analytic[k] - fd));
  }
  assert.ok(maxDiff < 1e-5, 'gradient matches finite differences, max diff ' + maxDiff);
  console.log('PASS: gradient vs finite differences (max diff ' + maxDiff.toExponential(2) + ')');
}

// 3. Multi-restart training learns the demo; validation selects the model and
//    the test split is reported but not used for selection.
const trained = T.trainText(split.train, {
  q: 2, layers: 3, lr: 0.1, steps: 500, restarts: 6, baseSeed: 1,
  val: split.val, test: split.test,
});
assert.strictEqual(trained.log.length, 6, 'one log entry per restart');
assert.strictEqual(trained.bestRestart, trained.log.slice().sort((a, b) => a.val.loss - b.val.loss)[0].restart, 'best is lowest val loss');
assert.ok(trained.val.acc >= 0.95, 'validation accuracy learns the demo, got ' + trained.val.acc);
assert.ok(trained.test.acc >= 0.95, 'test accuracy learns the demo, got ' + trained.test.acc);
assert.ok(trained.val.loss < 0.5, 'validation loss drops below 0.5, got ' + trained.val.loss);
assert.ok(trained.train.acc >= 0.95, 'train accuracy learns the demo, got ' + trained.train.acc);

// 4. Determinism: the same seed/config reproduces the same parameters.
const again = T.trainText(split.train, {
  q: 2, layers: 3, lr: 0.1, steps: 200, restarts: 2, baseSeed: 1,
  val: split.val, test: split.test,
});
const again2 = T.trainText(split.train, {
  q: 2, layers: 3, lr: 0.1, steps: 200, restarts: 2, baseSeed: 1,
  val: split.val, test: split.test,
});
assert.deepStrictEqual(Array.from(again.params), Array.from(again2.params), 'deterministic parameters');
assert.deepStrictEqual(again.val, again2.val, 'deterministic validation metrics');

// 5. Baselines: the order-2 n-gram beats majority on the cyclic demo.
const base = T.baselines(split.train, split.val, split.test, 2);
assert.ok(base.majority.valAcc >= 0 && base.majority.valAcc <= 1, 'majority range');
assert.ok(base.ngram.valAcc >= base.majority.valAcc, 'n-gram beats majority on validation');
assert.ok(base.ngram.testAcc >= base.majority.testAcc, 'n-gram beats majority on test');

// 6. Qubit planning and input validation.
assert.strictEqual(T.planQubits(2), 2);
assert.strictEqual(T.planQubits(4), 2);
assert.strictEqual(T.planQubits(8), 3);
assert.strictEqual(T.planQubits(15), 4);
assert.strictEqual(T.planQubits(16), 4);
assert.throws(() => T.planQubits(1), /vocab size/);
assert.throws(() => T.makeWindows('abc', 0, tok), /ctx/);
assert.throws(() => T.charTokenizer(''), /non-empty/);
assert.throws(() => T.splitWindows(T.makeWindows('ab', 2, tok), 0.7, 0.15), /too small/);

console.log('PASS: text tokenizer/windows/split');
console.log('PASS: demo learning — train ' + (trained.train.acc * 100).toFixed(1) + '%, val ' + (trained.val.acc * 100).toFixed(1) + '%, test ' + (trained.test.acc * 100).toFixed(1) + '%, best restart ' + trained.bestRestart);
console.log('PASS: determinism, n-gram baseline, qubit planning, validation errors');
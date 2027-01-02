// Node assertions for the tiny GPT core: analytic gradients vs finite
// differences, learning a deterministic cycle, generation, determinism,
// parameter counts, and a smoke test of the built-in demo corpus.
// Run: node test_llm_core.js
const assert = require('assert');
const L = require('./site/llm_core.js');

// 1. Every analytic gradient matches central finite differences on a tiny
//    one-layer model.  This catches shape/backward-sign errors before any
//    learning claim is made.
{
  const cfg = { vocab: 7, block: 5, dModel: 8, heads: 2, layers: 2 };
  const model = L.createModel(cfg, 123);
  const tokens = [0, 1, 2, 3, 4];
  const targets = [1, 2, 3, 4, 5];
  const scale = 1 / 5; // mean loss over 5 positions
  const { loss, grads } = model.sampleGrads(tokens, targets, scale);
  const trace = {};
  model.sampleGrads(tokens, targets, scale, trace);
  const norm = (a) => Math.sqrt(a.reduce((s, x) => s + x * x, 0));
  console.log('trace: head norm', norm(trace.head).toFixed(6),
    'layer norms', trace.layers.map(norm).map((x) => x.toFixed(6)),
    'input norm', norm(trace.layers[trace.layers.length - 1] || trace.head).toFixed(6),
    'input[34]', trace.layers[trace.layers.length - 1][34]);
  if (trace.branches) console.log('branch grads', trace.branches.map((b) => ({ l: b.l, g: (b.g ?? 0).toFixed(6), dxh1: (b.dxh1 ?? 0).toFixed(6), dxh2: (b.dxh2 ?? 0).toFixed(6), ln1: (b.ln1 ?? 0).toFixed(6), ln2: (b.ln2 ?? 0).toFixed(6), out: (b.out ?? 0).toFixed(6), m: b.m, h2: (b.h2 ?? 0).toFixed(6), W1: (b.W1 ?? 0).toFixed(6), W2: (b.W2 ?? 0).toFixed(6), da: (b.da ?? 0).toFixed(6), dz: (b.dz ?? 0).toFixed(6), dh2: (b.dh2 ?? 0).toFixed(6) })));
  {
    const L0 = trace.cache.layers[0];
    const n2 = (a) => (a ? Math.sqrt(a.reduce((s, x) => s + x * x, 0)) : -1);
    console.log('train acts h1', n2(L0.h1).toFixed(6), 'h2', n2(L0.h2).toFixed(6), 'z', n2(L0.z).toFixed(6), 'a', n2(L0.a).toFixed(6),
      'q', n2(L0.att.q).toFixed(6), 'k', n2(L0.att.k).toFixed(6), 'v', n2(L0.att.v).toFixed(6),
      'probs', n2(L0.att.probs).toFixed(6), 'concat', n2(L0.att.concat).toFixed(6));
    console.log('LN1 mean/rstd types', L0.ln1mean && L0.ln1mean.constructor && L0.ln1mean.constructor.name, Array.isArray(L0.ln1mean), L0.ln1mean && L0.ln1mean.length,
      '| head meanF/rstdF types', trace.cache.meanF && trace.cache.meanF.constructor && trace.cache.meanF.constructor.name, Array.isArray(trace.cache.meanF), trace.cache.meanF && trace.cache.meanF.length);
  }
  assert.ok(Number.isFinite(loss), 'finite initial loss');
  const h = 1e-6;
  let maxDiff = 0;
  let checked = 0;
  const worst = [];
  const groups = {};
  for (const p of model.params) {
    for (let i = 0; i < p.data.length; i++) {
      const old = p.data[i];
      p.data[i] = old + h;
      const lp = model.sampleGrads(tokens, targets, scale).loss;
      p.data[i] = old - h;
      const lm = model.sampleGrads(tokens, targets, scale).loss;
      p.data[i] = old;
      const fd = (lp - lm) / (2 * h);
      const diff = Math.abs(grads[p.name][i] - fd);
      if (diff > maxDiff) maxDiff = diff;
      worst.push({ name: p.name, i, grad: grads[p.name][i], fd, diff });
      const gname = p.name.startsWith('l') && p.name.includes('_') ? p.name.split('_').slice(0, 2).join('_') : p.name;
      groups[gname] = Math.max(groups[gname] || 0, diff);
      checked++;
    }
  }
  worst.sort((a, b) => b.diff - a.diff);
  console.log('group max diffs', Object.entries(groups).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([n, d]) => n + '=' + d.toExponential(2)).join(' '));
  console.log('worst gradient mismatches:');
  for (const w of worst.slice(0, 8)) console.log('  ' + w.name + '[' + w.i + '] grad=' + w.grad + ' fd=' + w.fd + ' diff=' + w.diff);
  assert.ok(maxDiff < 1e-5, 'gradients match finite differences, max diff ' + maxDiff);
  console.log('PASS: analytic gradients vs finite differences (' + checked + ' params, max diff ' + maxDiff.toExponential(2) + ')');
}

// 2. Parameter count matches the initialized model.
{
  const cfg = { vocab: 23, block: 16, dModel: 32, heads: 4, layers: 3 };
  const model = L.createModel(cfg, 1);
  const total = model.params.reduce((s, p) => s + p.data.length, 0);
  assert.strictEqual(L.countParams(cfg), total, 'countParams matches model');
  console.log('PASS: parameter count (' + L.countParams(cfg) + ')');
}

// 3. Learning a deterministic cycle with the bigger default model (dModel 64,
//    4 layers): the model must beat the uniform baseline and greedy generation
//    must continue the cycle.  (The 8-cycle plateaus near 1.6 for this
//    architecture/budget; the 4-cycle is learned to <1.0.)
{
  const corpus = 'abcd'.repeat(80); // 320 chars, V=4, deterministic cycle
  const block = 16;
  const prepared = L.prepare(corpus, block, 0.9);
  const cfg = { vocab: prepared.vocabSize, block, dModel: 64, heads: 8, layers: 4 };
  const trainer = L.createTrainer(prepared, cfg, { lr: 0.1, batch: 8, seed: 1 });
  const before = trainer.evaluate(prepared.val);
  for (let i = 0; i < 1200; i++) trainer.step();
  const after = trainer.evaluate(prepared.val);
  assert.ok(after.loss < before.loss - 1.0, 'val loss drops sharply: ' + before.loss.toFixed(3) + ' -> ' + after.loss.toFixed(3));
  assert.ok(after.loss < 1.0, 'val loss learns the cycle, got ' + after.loss.toFixed(4));
  const gen = trainer.generate('abc', 12, { temperature: 0, seed: 1 });
  assert.ok(gen.startsWith('abc'), 'generation keeps the prompt: ' + JSON.stringify(gen));
  assert.ok(/bcd/.test(gen.slice(0, 12)), 'generation continues the cycle: ' + JSON.stringify(gen));
  console.log('PASS: learns deterministic cycle (d64 L4) — val ' + before.loss.toFixed(3) + ' -> ' + after.loss.toFixed(3) + ' ppl ' + after.ppl.toFixed(2) + ', gen ' + JSON.stringify(gen));
}

// 3b. Regression for the Adam state indexing bug: with per-parameter state
//     indexed by parameter index instead of element index, only the first
//     ~29 elements of every tensor were updated, so a 16-cycle stalled near
//     chance (~2.6).  This test must fail on the old code and pass now.
{
  const corpus = 'abcdefghijklmnop'.repeat(80); // 1280 chars, V=16 cycle
  const block = 16;
  const prepared = L.prepare(corpus, block, 0.9);
  const cfg = { vocab: prepared.vocabSize, block, dModel: 32, heads: 4, layers: 2 };
  const trainer = L.createTrainer(prepared, cfg, { lr: 0.02, batch: 8, seed: 7 });
  const before = trainer.evaluate(prepared.val);
  for (let i = 0; i < 600; i++) trainer.step();
  const after = trainer.evaluate(prepared.val);
  assert.ok(after.loss < before.loss - 1.0, 'val loss drops sharply: ' + before.loss.toFixed(3) + ' -> ' + after.loss.toFixed(3));
  assert.ok(after.loss < 0.5, '16-cycle learned, got ' + after.loss.toFixed(4));
  assert.ok(after.accuracy > 0.9, '16-cycle accuracy > 0.9, got ' + after.accuracy.toFixed(4));
  const gen = trainer.generate('abcdefghijklmno', 24, { temperature: 0, seed: 1 });
  assert.ok(gen.startsWith('abcdefghijklmnop'), 'generation keeps the prompt: ' + JSON.stringify(gen));
  assert.ok(/pabcdefghijklmnop/.test(gen), 'generation continues the 16-cycle: ' + JSON.stringify(gen));
  console.log('PASS: learns 16-cycle (Adam indexing regression) — val ' + before.loss.toFixed(3) + ' -> ' + after.loss.toFixed(4) + ' acc ' + after.accuracy.toFixed(3) + ', gen ' + JSON.stringify(gen));
}

// 4. Determinism: same seed and data order reproduces the same parameters.
{
  const corpus = 'mnopqrstuvwx'.repeat(20);
  const prepared = L.prepare(corpus, 12, 0.9);
  const cfg = { vocab: prepared.vocabSize, block: 12, dModel: 16, heads: 2, layers: 1 };
  const a = L.createTrainer(prepared, cfg, { lr: 0.03, batch: 4, seed: 7 });
  const b = L.createTrainer(prepared, cfg, { lr: 0.03, batch: 4, seed: 7 });
  for (let i = 0; i < 20; i++) { a.step(); b.step(); }
  let maxDiff = 0;
  for (let i = 0; i < a.params.length; i++) {
    for (let j = 0; j < a.params[i].data.length; j++) {
      maxDiff = Math.max(maxDiff, Math.abs(a.params[i].data[j] - b.params[i].data[j]));
    }
  }
  assert.strictEqual(maxDiff, 0, 'deterministic training');
  console.log('PASS: deterministic training (max diff ' + maxDiff + ')');
}

// 5. Demo corpus smoke: prepare, train a little, generate; the demo is the
//    user-facing text and must not crash or produce NaN.
{
  const text = L.demoCorpus();
  assert.ok(text.length > 200, 'demo corpus is a real paragraph');
  const prepared = L.prepare(text, 32, 0.9);
  const cfg = { vocab: prepared.vocabSize, block: 32, dModel: 32, heads: 4, layers: 2 };
  const trainer = L.createTrainer(prepared, cfg, { lr: 0.02, batch: 8, seed: 3 });
  const first = trainer.evaluate(prepared.val);
  for (let i = 0; i < 30; i++) trainer.step();
  const second = trainer.evaluate(prepared.val);
  assert.ok(Number.isFinite(first.loss) && Number.isFinite(second.loss), 'demo losses finite');
  assert.ok(second.loss < first.loss, 'demo loss decreases: ' + first.loss.toFixed(3) + ' -> ' + second.loss.toFixed(3));
  const gen = trainer.generate('QMin', 24, { temperature: 0.8, topK: 10, seed: 1 });
  assert.ok(gen.startsWith('QMin'), 'demo generation keeps the prompt');
  assert.ok(gen.length > 4 && gen !== 'QMin', 'generation extends past the prompt: ' + JSON.stringify(gen.slice(0, 40)));
  console.log('PASS: demo smoke — val ' + first.loss.toFixed(3) + ' -> ' + second.loss.toFixed(3) + ', gen ' + JSON.stringify(gen.slice(0, 60)));
}

console.log('ALL LLM CORE TESTS PASSED');
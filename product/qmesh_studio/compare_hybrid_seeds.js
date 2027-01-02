// Multi-seed replication of the hybrid embedding comparison on L.demoCorpus().
// Reports per-seed val/test for gpt / classical / quantum plus paired deltas,
// so a small val advantage can be checked for consistency instead of a single run.
'use strict';

const L = require('./site/llm_core.js');

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSplits(text, block) {
  const tok = L.charTokenizer(text);
  const data = L.makeDataset(text, block, tok);
  const n = data.tokens.length;
  const c1 = Math.max(1, Math.floor(n * 0.70));
  const c2 = Math.max(c1 + 1, Math.floor(n * 0.85));
  const part = (a, b) => ({ tokens: data.tokens.slice(a, b), block, vocabSize: tok.size, tokenizer: tok });
  return { train: part(0, c1), val: part(c1, c2), test: part(c2, n), tokenizer: tok, vocabSize: tok.size };
}

function sumParams(model) {
  let n = 0;
  for (const p of model.params) n += p.data.length;
  return n;
}

function trainModel(prep, config, mode, steps, lr, batch, seed) {
  const cfg = { vocab: prep.vocabSize, block: config.block, dModel: config.dModel, heads: config.heads, layers: config.layers };
  if (mode) { cfg.embedMode = mode; cfg.qDim = 3; }
  const trainer = L.createTrainer(prep, cfg, { lr, batch, seed });
  const t0 = performance.now();
  for (let i = 0; i < steps; i++) trainer.step();
  const ms = performance.now() - t0;
  return {
    mode: mode || 'gpt', params: sumParams(trainer.model), ms, model: trainer.model,
    train: trainer.evaluate(prep.train),
    val: trainer.evaluate(prep.val),
    test: trainer.evaluate(prep.test),
  };
}

function fmt(x) { return Number.isFinite(x) ? x.toFixed(4) : 'NaN'; }

const text = L.demoCorpus();
const block = 16;
const steps = parseInt(process.argv[2] || '120', 10);
const seeds = (process.argv[3] || '7,17,27').split(',').map(Number);
const config = { block, dModel: 32, heads: 4, layers: 2 };
const prep = makeSplits(text, block);

console.log('== multi-seed hybrid replication ==');
console.log('corpus ' + text.length + ' chars, vocab ' + prep.vocabSize + ', block ' + block +
  ', dModel ' + config.dModel + ', heads ' + config.heads + ', layers ' + config.layers +
  ', steps ' + steps + ', seeds ' + seeds.join(','));

const rows = [];
for (const seed of seeds) {
  const runs = {};
  for (const mode of [null, 'classical', 'quantum']) {
    const r = trainModel(prep, config, mode, steps, 0.02, 8, seed);
    runs[mode || 'gpt'] = r;
    rows.push({ seed, mode: mode || 'gpt', val: r.val.loss, test: r.test.loss, train: r.train.loss, params: r.params, ms: r.ms });
    console.log('seed ' + seed + ' ' + (mode || 'gpt').padEnd(9) +
      ' params ' + r.params +
      ' train ' + fmt(r.train.loss) +
      ' val ' + fmt(r.val.loss) + ' (ppl ' + fmt(r.val.ppl) + ', acc ' + (100 * r.val.accuracy).toFixed(1) + '%)' +
      ' test ' + fmt(r.test.loss) + ' (ppl ' + fmt(r.test.ppl) + ', acc ' + (100 * r.test.accuracy).toFixed(1) + '%)' +
      ' ' + (r.ms / 1000).toFixed(1) + 's');
  }
  const q = runs.quantum, c = runs.classical, g = runs.gpt;
  console.log('  seed ' + seed + ' best by val: ' +
    [g, c, q].sort((a, b) => a.val.loss - b.val.loss)[0].mode +
    ' (q-c ' + fmt(q.val.loss - c.val.loss) + ', c-g ' + fmt(c.val.loss - g.val.loss) + ')');
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs) => {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / xs.length);
};
console.log('\nSUMMARY (mean +- sd over ' + seeds.length + ' seeds, lower val is better)');
for (const mode of ['gpt', 'classical', 'quantum']) {
  const xs = rows.filter(r => r.mode === mode).map(r => r.val);
  const ts = rows.filter(r => r.mode === mode).map(r => r.test);
  console.log(mode.padEnd(9) + ' val ' + fmt(mean(xs)) + ' +- ' + fmt(sd(xs)) +
    '   test ' + fmt(mean(ts)) + ' +- ' + fmt(sd(ts)));
}
const d = seeds.map(s => {
  const q = rows.find(r => r.seed === s && r.mode === 'quantum').val;
  const c = rows.find(r => r.seed === s && r.mode === 'classical').val;
  return q - c;
});
console.log('paired quantum-classical val delta per seed: ' + d.map(fmt).join(', ') +
  '  mean ' + fmt(mean(d)) + '  wins ' + d.filter(x => x < 0).length + '/' + d.length);
const dg = seeds.map(s => {
  const c = rows.find(r => r.seed === s && r.mode === 'classical').val;
  const g = rows.find(r => r.seed === s && r.mode === 'gpt').val;
  return c - g;
});
console.log('paired classical-gpt val delta per seed: ' + dg.map(fmt).join(', ') +
  '  mean ' + fmt(mean(dg)) + '  wins ' + dg.filter(x => x > 0).length + '/' + dg.length);
console.log('RESULT OK: multi-seed replication completed.');
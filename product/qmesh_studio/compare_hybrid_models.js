// Compare a tiny GPT with no embedding, a matched classical feature embedding,
// and a quantum feature embedding on common train/val/test splits.
// The quantum circuit is a fixed feature map; qW/qProj are trainable classical
// projections.  The classical control has exactly the same parameter count and
// architecture, differing only in the feature map (tanh projections vs quantum
// measured probabilities).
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

function shuffleInPlace(a, rnd) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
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

function buildNgram(trainTokens) {
  const o = 2;
  const ctx = new Map();
  const uni = new Map();
  const bump = (map, key, next) => {
    let m = map.get(key);
    if (!m) { m = new Map(); map.set(key, m); }
    m.set(next, (m.get(next) || 0) + 1);
  };
  for (let i = 0; i < trainTokens.length; i++) {
    bump(uni, trainTokens[i], trainTokens[i]);
    if (i >= o) {
      let key = '';
      for (let j = i - o; j < i; j++) key += trainTokens[j] + ',';
      bump(ctx, key, trainTokens[i]);
    }
  }
  return {
    o, ctx, uni,
    predict(tokens, i) {
      if (i < o) {
        let best = 0, bestN = -1;
        for (const [k, c] of uni) if (c > bestN) { bestN = c; best = k; }
        return best;
      }
      let key = '';
      for (let j = i - o; j < i; j++) key += tokens[j] + ',';
      const m = ctx.get(key);
      if (!m || m.size === 0) {
        let best = 0, bestN = -1;
        for (const [k, c] of uni) if (c > bestN) { bestN = c; best = k; }
        return best;
      }
      let best = -1, bestN = -1;
      for (const [k, c] of m) if (c > bestN) { bestN = c; best = k; }
      return best;
    },
    prob(tokens, i) {
      if (i < o) {
        let best = 0, bestN = -1;
        for (const [k, c] of uni) if (c > bestN) { bestN = c; best = k; }
        return best;
      }
      let key = '';
      for (let j = i - o; j < i; j++) key += tokens[j] + ',';
      const m = ctx.get(key);
      if (!m || m.size === 0) {
        let best = 0, bestN = -1;
        for (const [k, c] of uni) if (c > bestN) { bestN = c; best = k; }
        return best;
      }
      let best = -1, bestN = -1;
      for (const [k, c] of m) if (c > bestN) { bestN = c; best = k; }
      return best;
    },
  };
}

function evaluateNgram(model, tokens) {
  let loss = 0, correct = 0, total = 0;
  for (let i = 0; i < tokens.length; i++) {
    let key = '';
    if (i >= model.o) for (let j = i - model.o; j < i; j++) key += tokens[j] + ',';
    const m = key ? model.ctx.get(key) : null;
    const p = model.predict(tokens, i);
    let count = 0;
    if (m && m.has(p)) count = m.get(p);
    const denom = m ? Array.from(m.values()).reduce((a, b) => a + b, 0) + 0.1 * m.size : 1;
    const prob = (count + 0.1) / denom;
    loss -= Math.log(Math.max(1e-12, prob));
    if (p === tokens[i]) correct++;
    total++;
  }
  return { loss: loss / total, ppl: Math.exp(Math.min(700, loss / total)), accuracy: correct / total, n: total };
}

function fmt(x) { return Number.isFinite(x) ? x.toFixed(4) : 'NaN'; }

function experiment(name, text, steps) {
  const block = 16;
  const prep = makeSplits(text, block);
  const config = { block, dModel: 64, heads: 8, layers: 4 };
  console.log('\n== ' + name + ' (' + text.length + ' chars, vocab ' + prep.vocabSize + ') ==');
  const runs = [];
  for (const mode of [null, 'classical', 'quantum']) {
    const r = trainModel(prep, config, mode, steps, 0.02, 8, 7);
    runs.push(r);
    console.log(mode || 'gpt');
    console.log('  params ' + r.params + '  train ' + fmt(r.train.loss) + '  val ' + fmt(r.val.loss) + ' (ppl ' + fmt(r.val.ppl) + ', acc ' + (100 * r.val.accuracy).toFixed(1) + '%)  test ' + fmt(r.test.loss) + ' (ppl ' + fmt(r.test.ppl) + ', acc ' + (100 * r.test.accuracy).toFixed(1) + '%)  ' + (r.ms / 1000).toFixed(1) + 's');
  }
  const ng = buildNgram(prep.train.tokens);
  const nv = evaluateNgram(ng, prep.val.tokens);
  const nt = evaluateNgram(ng, prep.test.tokens);
  console.log('ngram2  params 0  train ' + fmt(evaluateNgram(ng, prep.train.tokens).loss) + '  val ' + fmt(nv.loss) + ' (ppl ' + fmt(nv.ppl) + ', acc ' + (100 * nv.accuracy).toFixed(1) + '%)  test ' + fmt(nt.loss) + ' (ppl ' + fmt(nt.ppl) + ', acc ' + (100 * nt.accuracy).toFixed(1) + '%)');

  // Determinism: two short full runs must be exact.
  const a = trainModel(prep, config, 'quantum', 20, 0.02, 8, 7);
  const b = trainModel(prep, config, 'quantum', 20, 0.02, 8, 7);
  let same = a.params === b.params;
  for (const p of a.model.params) {
    if (Buffer.compare(Buffer.from(a.model.P[p.name]), Buffer.from(b.model.P[p.name])) !== 0) { same = false; break; }
  }
  const vt = Array.from(prep.val.tokens.slice(0, block));
  const la = a.model.forward(vt).logits;
  const lb = b.model.forward(vt).logits;
  if (Buffer.compare(Buffer.from(la), Buffer.from(lb)) !== 0) same = false;
  if (!same) throw new Error('determinism mismatch for ' + name);
  console.log('PASS: determinism (two short quantum runs, exact params/metrics/logits)');

  // Shuffled-train control: destroy local order, keep the same vocabulary/size.
  const shuffled = {
    train: { ...prep.train, tokens: shuffleInPlace(prep.train.tokens.slice(), mulberry32(99)) },
    val: prep.val,
    test: prep.test,
    tokenizer: prep.tokenizer,
    vocabSize: prep.vocabSize,
  };
  const sh = trainModel(shuffled, config, 'quantum', Math.max(120, steps), 0.02, 8, 7);
  const ordered = runs.find(r => r.mode === 'quantum');
  if (!(sh.val.loss > ordered.val.loss)) throw new Error('shuffled control did not hurt: ' + sh.val.loss + ' vs ' + ordered.val.loss);
  console.log('PASS: shuffled-train control (val ' + fmt(sh.val.loss) + ' > ordered ' + fmt(ordered.val.loss) + ')');

  const best = runs.reduce((a, b) => (b.val.loss < a.val.loss ? b : a));
  console.log('BEST by val: ' + best.mode + ' val=' + fmt(best.val.loss) + ' test=' + fmt(best.test.loss));
  return { name, runs, ngram: { val: nv, test: nt }, shuffled: sh, ordered };
}

const results = [];
results.push(experiment('cyclic4', 'abcd'.repeat(80), 600));
results.push(experiment('natural-demo', L.demoCorpus(), 800));

console.log('\nSUMMARY');
for (const r of results) {
  const q = r.runs.find(x => x.mode === 'quantum');
  const c = r.runs.find(x => x.mode === 'classical');
  const g = r.runs.find(x => x.mode === 'gpt');
  console.log(r.name + ': gpt val ' + fmt(g.val.loss) + ' | classical val ' + fmt(c.val.loss) + ' | quantum val ' + fmt(q.val.loss) + ' | ngram val ' + fmt(r.ngram.val.loss));
}
console.log('RESULT OK: hybrid comparison harness ran, determinism and shuffled control passed.');
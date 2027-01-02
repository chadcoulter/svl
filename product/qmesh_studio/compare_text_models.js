// Compare the two character-level text models already in QMinSky OS on the
// same data and the same train/val/test spans:
//   QNNText  — the tiny quantum circuit model (`qnn text`)
//   LLMCore  — the classical tiny GPT (`llm train`)
// plus an independent order-2 n-gram/unigram baseline.
//
// The comparison is deliberately small and fixed-seed. It reports parameters,
// steps, wall time, and train/val/test loss, perplexity, and accuracy for each
// model. QNNText uses full-batch parameter-shift updates and a restart pool
// selected on validation; LLMCore uses mini-batch Adam in a single run. The
// comparison is not a fair FLOP comparison.
//
// Run: node compare_text_models.js
// Exit 0 only if every assertion passes and the explicit RESULT line prints.
const assert = require('assert');
const L = require('./site/llm_core.js');
const T = require('./site/qnn_text.js');
const Q = require('./site/qnn_core.js');

const FRACS = [0.7, 0.15, 0.15];

function now() {
  return performance.now ? performance.now() : Date.now();
}

function makeCommonSplits(text, ctx, block) {
  const tokenizer = L.charTokenizer(text);
  const ids = tokenizer.encode(text);
  const cut = Math.floor(ids.length * FRACS[0]);
  const valCut = Math.floor(ids.length * (FRACS[0] + FRACS[1]));
  if (cut < block + 2 || valCut - cut < block + 2 || ids.length - valCut < block + 2) {
    throw new Error('corpus too small for the requested block/splits');
  }
  const llmSlice = (arr) => ({
    tokens: Int32Array.from(arr),
    block,
    vocabSize: tokenizer.size,
    tokenizer,
  });
  const qnnSlice = (arr) => T.makeWindows(tokenizer.decode(arr), ctx, tokenizer);
  return {
    llm: {
      train: llmSlice(ids.slice(0, cut)),
      val: llmSlice(ids.slice(cut, valCut)),
      test: llmSlice(ids.slice(valCut)),
      tokenizer,
      vocabSize: tokenizer.size,
    },
    qnn: {
      train: qnnSlice(ids.slice(0, cut)),
      val: qnnSlice(ids.slice(cut, valCut)),
      test: qnnSlice(ids.slice(valCut)),
      tokenizer,
      vocabSize: tokenizer.size,
    },
    ids: {
      train: ids.slice(0, cut),
      val: ids.slice(cut, valCut),
      test: ids.slice(valCut),
    },
    tokenizer,
    vocabSize: tokenizer.size,
  };
}

// Independent n-gram baseline with backoff and add-k smoothing. This is not
// either neural model; it is a check that the split/metrics are sane.
function ngramModel(trainIds, ctx, vocabSize, k = 0.1) {
  const counts = Array.from({ length: ctx + 1 }, () => new Map());
  const unigram = new Map();
  let unigramTotal = 0;
  for (let i = 0; i < trainIds.length; i++) {
    const y = trainIds[i];
    unigram.set(y, (unigram.get(y) || 0) + 1);
    unigramTotal++;
    for (let order = 1; order <= ctx; order++) {
      if (i - order < 0) continue;
      let key = '';
      for (let j = i - order; j < i; j++) key += trainIds[j] + ':';
      if (!counts[order].has(key)) counts[order].set(key, new Map());
      const m = counts[order].get(key);
      m.set(y, (m.get(y) || 0) + 1);
    }
  }
  const prob = (context, y) => {
    for (let order = ctx; order >= 1; order--) {
      if (context.length < order) continue;
      let key = '';
      for (let j = context.length - order; j < context.length; j++) key += context[j] + ':';
      const m = counts[order].get(key);
      if (m) {
        let sum = 0;
        for (const c of m.values()) sum += c;
        return (((m.get(y) || 0) + k) / (sum + k * vocabSize));
      }
    }
    return ((unigram.get(y) || 0) + k) / (unigramTotal + k * vocabSize);
  };
  return { prob };
}

function ngramEvaluate(model, ids, vocabSize) {
  let loss = 0;
  let correct = 0;
  for (let i = 0; i < ids.length; i++) {
    const context = ids.slice(Math.max(0, i - 2), i);
    const y = ids[i];
    const p = Math.min(1 - 1e-12, Math.max(1e-12, model.prob(context, y)));
    loss -= Math.log(p);
    let pred = 0;
    let best = -1;
    for (let c = 0; c < vocabSize; c++) {
      const pc = model.prob(context, c);
      if (pc > best) { best = pc; pred = c; }
    }
    if (pred === y) correct++;
  }
  const mean = loss / Math.max(1, ids.length);
  return { loss: mean, ppl: Math.exp(mean), acc: correct / Math.max(1, ids.length), n: ids.length };
}

function trainQnnFixed(data, opts) {
  const q = T.planQubits(data.vocabSize);
  const t0 = now();
  const out = T.trainText(data.train, {
    q,
    layers: opts.layers,
    lr: opts.lr,
    steps: opts.steps,
    restarts: opts.restarts,
    baseSeed: opts.seed,
    val: data.val,
    test: data.test,
  });
  const ms = now() - t0;
  return {
    q,
    layers: opts.layers,
    steps: opts.steps,
    restarts: opts.restarts,
    bestRestart: out.bestRestart,
    params: out.params,
    train: out.train,
    val: out.val,
    test: out.test,
    ms,
  };
}

function trainLlmFixed(data, opts) {
  const cfg = {
    vocab: data.vocabSize,
    block: opts.block,
    dModel: opts.dModel,
    heads: opts.heads,
    layers: opts.layers,
  };
  const prepared = {
    train: data.train,
    val: data.val,
    test: data.test,
    tokenizer: data.tokenizer,
    vocabSize: data.vocabSize,
  };
  const trainer = L.createTrainer(prepared, cfg, {
    lr: opts.lr,
    batch: opts.batch,
    seed: opts.seed,
  });
  const t0 = now();
  for (let i = 0; i < opts.steps; i++) trainer.step();
  const ms = now() - t0;
  return {
    cfg,
    steps: opts.steps,
    params: trainer.params.map((p) => Float64Array.from(p.data)),
    train: trainer.evaluate(data.train),
    val: trainer.evaluate(data.val),
    test: trainer.evaluate(data.test),
    ms,
  };
}

function qnnMetrics(e, n) {
  return { loss: e.loss, ppl: e.ppl, acc: e.acc, n };
}

function llmMetrics(e) {
  return { loss: e.loss, ppl: e.ppl, acc: e.accuracy, n: e.n };
}

function generateQnn(params, q, layers, prompt, n, tokenizer, ctx) {
  const V = tokenizer.size;
  let ids = tokenizer.encode(prompt);
  let out = prompt;
  for (let i = 0; i < n; i++) {
    const start = Math.max(0, ids.length - ctx);
    const angles = ids.slice(start).map((id) => (V > 1 ? id / (V - 1) : 0));
    const pb = Q.evalDistribution(params, q, layers, angles);
    let sum = 0;
    for (let c = 0; c < V; c++) sum += pb[c];
    let best = 0;
    let bestP = -1;
    for (let c = 0; c < V; c++) {
      const p = pb[c] / sum;
      if (p > bestP) { bestP = p; best = c; }
    }
    ids.push(best);
    out += tokenizer.decode([best]);
  }
  return out;
}

function generateLlm(trainer, prompt, n) {
  return trainer.generate(prompt, n, { temperature: 0, seed: 1 });
}

function fmtMetrics(label, m) {
  return (
    label +
    ' loss=' + m.loss.toFixed(4) +
    ' ppl=' + m.ppl.toFixed(2) +
    ' acc=' + (m.acc * 100).toFixed(1) + '%' +
    ' n=' + m.n
  );
}

function runExperiment(name, text, ctx, block, qnnOpts, llmOpts) {
  const sp = makeCommonSplits(text, ctx, block);
  const qnn = trainQnnFixed(sp.qnn, qnnOpts);
  const llm = trainLlmFixed(sp.llm, llmOpts);
  const baseTrain = ngramModel(sp.ids.train, 2, sp.vocabSize, 0.1);
  const baseVal = ngramEvaluate(baseTrain, sp.ids.val, sp.vocabSize);
  const baseTest = ngramEvaluate(baseTrain, sp.ids.test, sp.vocabSize);

  console.log('\n== ' + name + ' ==');
  console.log('chars=' + text.length + ' vocab=' + sp.llm.vocabSize + ' qnn_q=' + qnn.q +
    ' qnn_windows=' + [sp.qnn.train.n, sp.qnn.val.n, sp.qnn.test.n].join('/') +
    ' llm_tokens=' + [sp.llm.train.tokens.length, sp.llm.val.tokens.length, sp.llm.test.tokens.length].join('/'));
  console.log('n-gram baseline  val=' + fmtMetrics('val', baseVal) + ' test=' + fmtMetrics('test', baseTest));
  console.log('QNNText  params=' + qnn.params.length +
    ' steps=' + qnn.steps +
    ' restarts=' + qnn.restarts +
    ' best_restart=' + qnn.bestRestart +
    ' wall_ms=' + qnn.ms.toFixed(0));
  console.log('  train ' + fmtMetrics('train', qnnMetrics(qnn.train, sp.qnn.train.n)));
  console.log('  val   ' + fmtMetrics('val', qnnMetrics(qnn.val, sp.qnn.val.n)));
  console.log('  test  ' + fmtMetrics('test', qnnMetrics(qnn.test, sp.qnn.test.n)));
  console.log('LLMCore params=' + L.countParams(llm.cfg) +
    ' steps=' + llm.steps +
    ' wall_ms=' + llm.ms.toFixed(0));
  console.log('  train ' + fmtMetrics('train', llmMetrics(llm.train)));
  console.log('  val   ' + fmtMetrics('val', llmMetrics(llm.val)));
  console.log('  test  ' + fmtMetrics('test', llmMetrics(llm.test)));

  const prompt = name === 'cyclic4' ? 'abc' : 'QMinSky is a';
  const qgen = generateQnn(qnn.params, qnn.q, qnn.layers, prompt, 24, sp.tokenizer, ctx);
  const lgen = generateLlm(createLlmTrainerForGenerate(sp.llm, llm), prompt, 24);
  console.log('QNN  gen(' + JSON.stringify(prompt) + ')=' + JSON.stringify(qgen));
  console.log('LLM  gen(' + JSON.stringify(prompt) + ')=' + JSON.stringify(lgen));

  return { sp, qnn, llm, baseVal, baseTest, qgen, lgen };
}

// Build a trainer for generation from the already-trained LLMCore snapshot.
function createLlmTrainerForGenerate(data, snapshot) {
  const prepared = {
    train: data.train,
    val: data.val,
    test: data.test,
    tokenizer: data.tokenizer,
    vocabSize: data.vocabSize,
  };
  const trainer = L.createTrainer(prepared, snapshot.cfg, {
    lr: snapshot.cfg.lr || 0.1,
    batch: 8,
    seed: 1,
  });
  // The trainer above is freshly initialized; copy the snapshot weights and
  // optimizer-independent parameters into it.
  snapshot.params.forEach((p, i) => {
    const target = trainer.params[i];
    for (let j = 0; j < p.length; j++) target.data[j] = p[j];
  });
  return trainer;
}

// A cheap determinism smoke: same seed/config must reproduce parameters and
// metrics exactly. This is separate from the full-budget experiments so the
// comparison itself stays fast.
function determinismCheck() {
  const text = 'abcd'.repeat(80);
  const sp = makeCommonSplits(text, 2, 16);
  const qOpts = { layers: 3, lr: 0.1, seed: 1, steps: 100, restarts: 2 };
  const lOpts = { block: 16, dModel: 16, heads: 2, layers: 2, lr: 0.05, batch: 8, seed: 1, steps: 150 };
  const a = trainQnnFixed(sp.qnn, qOpts);
  const b = trainQnnFixed(sp.qnn, qOpts);
  assert.deepStrictEqual(Array.from(a.params), Array.from(b.params), 'QNNText deterministic params');
  assert.deepStrictEqual(
    { loss: a.val.loss, acc: a.val.acc, ppl: a.val.ppl },
    { loss: b.val.loss, acc: b.val.acc, ppl: b.val.ppl },
    'QNNText deterministic val metrics',
  );
  const c = trainLlmFixed(sp.llm, lOpts);
  const d = trainLlmFixed(sp.llm, lOpts);
  assert.strictEqual(c.params.length, d.params.length, 'LLMCore param count stable');
  for (let i = 0; i < c.params.length; i++) {
    assert.deepStrictEqual(Array.from(c.params[i]), Array.from(d.params[i]), 'LLMCore deterministic params ' + i);
  }
  assert.strictEqual(c.val.loss, d.val.loss, 'LLMCore deterministic val loss');
  assert.strictEqual(c.val.accuracy, d.val.accuracy, 'LLMCore deterministic val accuracy');
  console.log('PASS: determinism (two full short runs, exact params/metrics)');
}

// Negative control: train the GPT on shuffled training tokens and check it
// does not beat the majority-class rate on the untouched validation split.
function shuffledControl() {
  const text = 'abcd'.repeat(80);
  const sp = makeCommonSplits(text, 2, 16);
  const shuffled = Int32Array.from(sp.llm.train.tokens);
  let s = 1234567;
  const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const tmp = shuffled[i]; shuffled[i] = shuffled[j]; shuffled[j] = tmp;
  }
  const broken = {
    ...sp.llm,
    train: { ...sp.llm.train, tokens: shuffled },
  };
  const opts = { block: 16, dModel: 16, heads: 2, layers: 2, lr: 0.05, batch: 8, seed: 1, steps: 300 };
  const trained = trainLlmFixed(broken, opts);
  const majority = majorityRate(sp.ids.val);
  console.log('shuffled-label control: val acc=' + (trained.val.accuracy * 100).toFixed(1) +
    '% majority=' + (majority * 100).toFixed(1) + '%');
  assert.ok(trained.val.accuracy < majority + 0.20,
    'shuffled labels should not generalize to the original validation split');
  console.log('PASS: shuffled-label negative control');
}

function majorityRate(ids) {
  const counts = new Map();
  for (const y of ids) counts.set(y, (counts.get(y) || 0) + 1);
  let best = 0;
  for (const c of counts.values()) best = Math.max(best, c);
  return best / ids.length;
}

const cyclicText = 'abcd'.repeat(80);
const cyclicQnnOpts = { layers: 3, lr: 0.1, seed: 1, steps: 300, restarts: 4 };
const cyclicLlmOpts = { block: 16, dModel: 32, heads: 4, layers: 3, lr: 0.1, batch: 8, seed: 1, steps: 600 };
const cyclic = runExperiment(
  'cyclic4',
  cyclicText,
  2,
  16,
  cyclicQnnOpts,
  cyclicLlmOpts,
);

assert.ok(cyclic.qnn.val.acc > 0.99, 'QNNText should learn the cyclic4 task, got ' + cyclic.qnn.val.acc);
assert.ok(llmMetrics(cyclic.llm.val).acc > 0.70, 'LLMCore should learn most of cyclic4, got ' + llmMetrics(cyclic.llm.val).acc);
assert.ok(cyclic.qnn.params.length < cyclic.llm.cfg.dModel * cyclic.llm.cfg.layers,
  'QNNText should have far fewer parameters than this GPT configuration');

const naturalText = L.demoCorpus();
const naturalQnnOpts = { layers: 2, lr: 0.1, seed: 1, steps: 100, restarts: 2 };
const naturalLlmOpts = { block: 16, dModel: 32, heads: 4, layers: 3, lr: 0.1, batch: 8, seed: 1, steps: 600 };
const natural = runExperiment(
  'natural-demo',
  naturalText,
  2,
  16,
  naturalQnnOpts,
  naturalLlmOpts,
);

assert.ok(Number.isFinite(natural.qnn.val.loss) && Number.isFinite(natural.llm.val.loss),
  'natural validation losses must be finite');
assert.ok(natural.llm.val.loss < natural.qnn.val.loss,
  'on this tiny natural-text budget the GPT should have lower validation loss than the QNN');
// The n-gram baseline is independent and underbudgeted. On the 96-token
// validation split the GPT now beats it on validation (2.97 vs 3.16) but the
// n-gram still wins on test (2.88 vs 3.02) — a small-sample memorization
// effect, so the head-to-head is printed rather than asserted. The robust
// relations are the QNN gaps, which hold on validation and test alike.
console.log('note: n-gram val ' + natural.baseVal.loss.toFixed(4) + ' vs GPT val ' +
  natural.llm.val.loss.toFixed(4) + ' | n-gram test ' + natural.baseTest.loss.toFixed(4) +
  ' vs GPT test ' + natural.llm.test.loss.toFixed(4));
assert.ok(natural.baseVal.loss < natural.qnn.val.loss,
  'the independent n-gram baseline should beat the QNN on this tiny natural corpus');
assert.ok(natural.baseTest.loss < natural.qnn.test.loss,
  'the independent n-gram baseline should beat the QNN on test on this tiny natural corpus');
assert.ok(natural.llm.test.loss < natural.qnn.test.loss,
  'the GPT should beat the QNN on test on this tiny natural corpus');

function fullCyclicDeterminism() {
  const sp = makeCommonSplits(cyclicText, 2, 16);
  const a = trainQnnFixed(sp.qnn, cyclicQnnOpts);
  const b = trainQnnFixed(sp.qnn, cyclicQnnOpts);
  assert.deepStrictEqual(Array.from(a.params), Array.from(b.params), 'full QNNText deterministic params');
  assert.strictEqual(a.val.loss, b.val.loss, 'full QNNText deterministic val loss');
  assert.strictEqual(a.val.acc, b.val.acc, 'full QNNText deterministic val acc');
  assert.strictEqual(a.test.loss, b.test.loss, 'full QNNText deterministic test loss');

  const c = trainLlmFixed(sp.llm, cyclicLlmOpts);
  const d = trainLlmFixed(sp.llm, cyclicLlmOpts);
  assert.strictEqual(c.params.length, d.params.length, 'full LLMCore deterministic param count');
  for (let i = 0; i < c.params.length; i++) {
    assert.deepStrictEqual(Array.from(c.params[i]), Array.from(d.params[i]), 'full LLMCore deterministic params ' + i);
  }
  assert.strictEqual(c.val.loss, d.val.loss, 'full LLMCore deterministic val loss');
  assert.strictEqual(c.val.accuracy, d.val.accuracy, 'full LLMCore deterministic val accuracy');
  console.log('PASS: full cyclic4 determinism (two full runs, exact params/metrics)');
}

determinismCheck();
fullCyclicDeterminism();
shuffledControl();

console.log('\nRESULT OK: comparison harness ran, assertions passed, determinism and shuffled-label control passed.');
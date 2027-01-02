// Node assertions for the QNN core: split sizes, validation-selected restarts,
// determinism, and the 10-restart rescue on a hard moons split.
// Run: node test_qnn_core.js
const assert = require('assert');
const Q = require('./site/qnn_core.js');

// 1. Three-way split sizes used by the lab (15% val, 15% test, min 9 each).
for (const [total, nTrain, nVal, nTest] of [[60, 42, 9, 9], [100, 70, 15, 15], [160, 112, 24, 24]]) {
  const s = Q.makeSplit3('moons', nTrain, nVal, nTest, 11);
  assert.strictEqual(s.train.n, nTrain, 'train size ' + total);
  assert.strictEqual(s.val.n, nVal, 'val size ' + total);
  assert.strictEqual(s.test.n, nTest, 'test size ' + total);
  assert.strictEqual(s.train.n + s.val.n + s.test.n, total);
}

// 2. trainWithRestarts returns the best validation model, reproduces its test
//    accuracy, logs one entry per restart, and is deterministic for a seed.
const split = Q.makeSplit3('moons', 70, 15, 15, 11);
const r = Q.trainWithRestarts(split.train, split.val, split.test, 2, 3, 0.08, 240, 6, 1);
assert.strictEqual(r.log.length, 6, 'log length');
const maxVal = Math.max(...r.log.map((x) => x.valAcc));
assert.ok(Math.abs(r.valAcc - maxVal) < 1e-12, 'selected model is the best validation model');
const check = Q.evaluate(r.params, 2, 3, split.test);
assert.ok(Math.abs(check.acc - r.testAcc) < 1e-12, 'returned params reproduce reported test acc');
const r2 = Q.trainWithRestarts(split.train, split.val, split.test, 2, 3, 0.08, 240, 6, 1);
assert.deepStrictEqual(Array.from(r.params), Array.from(r2.params), 'deterministic for a seed');

// 3. The 10-restart extension rescues a hard split where 6 restarts all fail.
//    Measured: base seed 3 on the 70/15/15 moons split gives 0.533 with 6 and
//    0.800 with 10. If this ever fails, the selection/restarts changed.
const hard = Q.trainWithRestarts(split.train, split.val, split.test, 2, 3, 0.08, 240, 6, 3);
const hard10 = Q.trainWithRestarts(split.train, split.val, split.test, 2, 3, 0.08, 240, 10, 3);
assert.ok(hard10.testAcc > hard.testAcc, '10 restarts beat 6 on the hard split');

// 3b. A 16-restart pool rescues the moons b5 basin that 10 restarts miss.
//     Measured: base 5 on the 70/15/15 moons split gives 0.53 at K=10 and
//     0.80 at K=16. If this fails, the restart/selection behavior changed.
const hard10b = Q.trainWithRestarts(split.train, split.val, split.test, 2, 3, 0.08, 240, 10, 5);
const hard16 = Q.trainWithRestarts(split.train, split.val, split.test, 2, 3, 0.08, 240, 16, 5);
assert.ok(hard16.testAcc > 0.7, '16 restarts rescue the moons b5 basin');
assert.ok(hard16.testAcc > hard10b.testAcc, '16 restarts beat 10 on the moons b5 basin');

// 4. Ensemble helpers: selectEnsemble maximizes validation accuracy over k,
//    the ensemble probability is the mean of its members, and evaluateEnsemble
//    agrees with the per-point mean.
const pool = [];
for (let k = 0; k < 6; k++) {
  const tr = Q.createTrainer(split.train, 2, 3, 0.08, 1 + k * 104729);
  for (let i = 0; i < 240; i++) tr.step();
  const vp = Q.evaluate(tr.params(), 2, 3, split.val);
  pool.push({ params: tr.params(), valAcc: vp.acc, valLoss: vp.loss });
}
const sel = Q.selectEnsemble(pool, split.val, 2, 3, 5);
assert(sel && sel.k >= 1 && sel.k <= 5, 'ensemble size within 1..5');
assert(Math.abs(Q.evaluateEnsemble(sel.ensemble, 2, 3, split.val).acc - sel.valAcc) < 1e-12, 'selected ensemble val acc matches');
const ranked = pool.slice().sort((a, b) => (b.valAcc - a.valAcc) || (a.valLoss - b.valLoss));
let maxV = 0;
for (let k = 1; k <= 5; k++) {
  const ens = ranked.slice(0, k).map((e) => e.params);
  maxV = Math.max(maxV, Q.evaluateEnsemble(ens, 2, 3, split.val).acc);
}
assert(Math.abs(sel.valAcc - maxV) < 1e-12, 'selectEnsemble maximizes validation accuracy over k');
const manualP = sel.ensemble.reduce((a, p) => a + Q.evalP1(p, 2, 3, 0.3, -0.2), 0) / sel.ensemble.length;
assert(Math.abs(Q.evalEnsembleP1(sel.ensemble, 2, 3, 0.3, -0.2) - manualP) < 1e-12, 'ensemble p1 is the mean of its members');
const st = Q.evalEnsembleState(sel.ensemble, 2, 3, 0.2, 0.4);
let p0m = 0;
for (const pz of sel.ensemble) p0m += Q.evalState(pz, 2, 3, 0.2, 0.4).p0;
p0m /= sel.ensemble.length;
assert(Math.abs(st.p0 - p0m) < 1e-12, 'ensemble state p0 is the mean');
assert(Math.abs(st.probs.reduce((a, b) => a + b, 0) - 1) < 1e-9, 'ensemble probabilities sum to 1');

// 5. Staged pool + ensemble selection (the `qnn train` path): the pool grows
//    6→10→16 on validation, and the selected ensemble is at least as good on
//    validation as the best single model.
const staged = Q.trainWithStagedEnsemble(split.train, split.val, split.test, 2, 3, 0.08, 240, 1, 5);
assert.ok([6, 10, 16].includes(staged.restartsUsed), 'staged pool is 6/10/16');
assert.strictEqual(staged.pool.length, staged.restartsUsed, 'pool length matches restarts used');
assert.ok(staged.k >= 1 && staged.k <= 5, 'ensemble size within 1..5');
const bestSingle = Math.max(...staged.pool.map((e) => e.valAcc));
assert.ok(staged.valAcc >= bestSingle - 1e-12, 'ensemble val acc is at least the best single');
const ensTest = Q.evaluateEnsemble(staged.ensemble, 2, 3, split.test);
assert.ok(Math.abs(ensTest.acc - staged.testAcc) < 1e-12, 'ensemble test acc reproduces');
assert.strictEqual(staged.log.length, staged.restartsUsed, 'log covers every restart');

// 5b. Fixed-restart pool used by `qnn train ... restarts N`.
const pool6 = Q.trainPoolRange(split.train, split.val, split.test, 2, 3, 0.08, 240, 0, 6, 1);
assert.strictEqual(pool6.length, 6, 'pool range length');
assert(pool6.every((e) => e.params && Number.isFinite(e.valAcc) && Number.isFinite(e.testAcc)), 'pool entries complete');
const sel6 = Q.selectEnsemble(pool6, split.val, 2, 3, 5);
assert(sel6 && sel6.k >= 1 && sel6.k <= 5, 'fixed pool selects an ensemble');

console.log('test_qnn_core: OK');
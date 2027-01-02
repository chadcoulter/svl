/* qm_learn.js — policy learning for the register scheduler.
 *
 * The angle weights (priority, memory, wait) were constants tuned by hand.
 * This searches them against measured completion outcomes, then reports the
 * result on seed sets the search never saw:
 *
 *   TRAIN  seeds 101-110   — the only seeds the search may look at
 *   HOLD   seeds 4242-4245, 5001-5004 — accept/reject decision
 *   BLIND  seeds 7001-7008 — printed, never used to choose anything
 *
 * A policy is kept only if it beats the fixed weights on HOLD by >=3%.
 * Every accepted trial is recorded, so the chosen theta can be re-scored.
 */
(function (global) {
  'use strict';

  const BASE = { prio: 1, mem: 1, wait: 1 };
  const TRAIN = [101, 102, 103, 104, 105, 106, 107, 108, 109, 110];
  const HOLD = [4242, 4243, 4244, 4245, 5001, 5002, 5003, 5004];
  const BLIND = [7001, 7002, 7003, 7004, 7005, 7006, 7007, 7008];
  const WORK = { base: 120, step: 10 };
  const TICKS = 220;
  const KEEP_GAIN = 3;          // percent

  function setTheta(t) {
    if (global.QMany && QMany.setPolicy) QMany.setPolicy(t);
  }

  function score(theta, seeds) {
    setTheta(theta);
    let mean = 0;
    let misses = 0;
    const per = [];
    for (const seed of seeds) {
      const r = global.QBench.run('joint', TICKS, seed, WORK);
      mean += r.mean;
      misses += r.misses;
      per.push(+r.mean.toFixed(1));
    }
    mean /= seeds.length;
    misses /= seeds.length;
    return {
      mean: +mean.toFixed(2),
      misses: +misses.toFixed(2),
      objective: +(mean + 20 * misses).toFixed(2),
      per
    };
  }

  function clamp(v) { return Math.max(0.05, Math.min(4, v)); }

  function train() {
    const ledger = [];
    let best = { theta: { ...BASE }, score: score(BASE, TRAIN) };
    const base = { ...best.score };
    const consider = (theta) => {
      const s = score(theta, TRAIN);
      if (s.objective < best.score.objective - 1e-9) {
        best = { theta: { ...theta }, score: s };
        ledger.push({ theta: { ...theta }, objective: s.objective, mean: s.mean, misses: s.misses });
      }
    };
    // coarse grid: the weights interact, so single-coordinate steps get stuck
    for (const prio of [0.25, 0.5, 0.75, 1, 1.5]) {
      for (const mem of [0.5, 1, 2]) {
        for (const wait of [0.5, 1, 2]) consider({ prio, mem, wait });
      }
    }
    // local refinement around the winner
    for (const d of [0.125, -0.125]) {
      for (const key of ['prio', 'mem', 'wait']) {
        const t = { ...best.theta };
        t[key] = clamp(t[key] + d);
        consider(t);
      }
    }
    setTheta(best.theta);
    return { base, theta: best.theta, best: best.score, ledger, seeds: TRAIN };
  }

  function heldOut(theta, seeds) {
    const before = score(BASE, seeds);
    const after = score(theta, seeds);
    const gain = before.mean > 0 ? ((before.mean - after.mean) / before.mean) * 100 : 0;
    let wins = 0;
    for (let i = 0; i < seeds.length; i++) if (after.per[i] < before.per[i]) wins++;
    return { seeds, before, after, gain: +gain.toFixed(1), wins };
  }

  function replay(theta, expected) {
    const s = score(theta, TRAIN);
    return { ok: Math.abs(s.objective - expected) < 1e-9, now: s.objective, expected };
  }

  function run() {
    const t0 = performance.now();
    const result = train();
    const hold = heldOut(result.theta, HOLD);
    const blind = heldOut(result.theta, BLIND);
    const rep = replay(result.theta, result.best.objective);
    const keep = hold.gain >= KEEP_GAIN && result.ledger.length > 0;
    if (!keep) setTheta(BASE);
    return {
      result, hold, blind, replay: rep, keep,
      theta: keep ? result.theta : BASE,
      ms: +(performance.now() - t0).toFixed(0)
    };
  }

  global.QLearn = { run, train, heldOut, replay, BASE, TRAIN, HOLD, BLIND, WORK, TICKS, KEEP_GAIN };
})(window);

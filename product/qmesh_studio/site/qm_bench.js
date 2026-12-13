/* qm_bench.js — workload + comparison for the register scheduler.
 *
 * Eight jobs, one unit of work per dispatch, a CPU budget of 3 slots and two
 * exclusive resources (net, gpu).  Two samplers:
 *
 *   marginal — each process is drawn independently from its register marginal
 *              (what the legacy dual-bank path effectively does)
 *   joint    — the register state is projected onto feasible configurations
 *              (budget + exclusive claims) before measurement
 *
 * An infeasible dispatched set is a collision: that tick does no work.  The
 * benchmark reports collisions, deadline misses and completion times, so the
 * claim "joint sampling schedules better under contention" is measurable.
 */
(function (global) {
  'use strict';

  const BUDGET = 3;
  const MAX_TICKS = 400;

  function jobs(opts) {
    const base = (opts && opts.base) || 120;
    const step = (opts && opts.step) || 10;
    return [
      { name: 'editor', units: 20, cpu: 1, claim: null, deadline: 120 },
      { name: 'build', units: 20, cpu: 2, claim: 'gpu', deadline: 130 },
      { name: 'fetch', units: 20, cpu: 1, claim: 'net', deadline: 120 },
      { name: 'index', units: 20, cpu: 1, claim: null, deadline: 150 },
      { name: 'render', units: 20, cpu: 2, claim: 'gpu', deadline: 140 },
      { name: 'sync', units: 20, cpu: 1, claim: 'net', deadline: 150 },
      { name: 'train', units: 20, cpu: 2, claim: null, deadline: 160 },
      { name: 'audit', units: 20, cpu: 1, claim: null, deadline: 160 },
    ].map((j, i) => ({ ...j, pid: i + 1, left: j.units, done: 0,
      deadline: base + i * step }));
  }

  function rng(seed) {
    let s = seed | 0;
    return () => {
      s ^= (s << 13) & 2147483647;
      s ^= s >>> 17;
      s ^= (s << 5) & 2147483647;
      return (s & 2147483647) / 2147483648;
    };
  }

  function priority(job, tick) {
    const slack = job.deadline - tick;
    const urgency = Math.max(0, Math.min(1, 1 - slack / 60));
    return Math.max(1, Math.min(10, 1 + job.left * 0.3 + urgency * 6));
  }

  // feasibility over a basis index, using the job table
  function allowedFactory(list) {
    return (idx) => {
      if (idx === 0) return false;   // an empty dispatch makes no progress
      let cpu = 0;
      let net = 0;
      let gpu = 0;
      for (let q = 0; q < list.length; q++) {
        if (!((idx >> q) & 1)) continue;
        const j = list[q];
        cpu += j.cpu;
        if (j.claim === 'net') net++;
        if (j.claim === 'gpu') gpu++;
      }
      return cpu <= BUDGET && net <= 1 && gpu <= 1;
    };
  }

  function run(mode, maxTicks, seed, opts) {
    const state = jobs(opts);
    const rand = rng(seed ^ 0x9e3779b9);
    let collisions = 0;
    let wasted = 0;
    let tick = 0;
    const doneAt = {};
    while (tick < (maxTicks || MAX_TICKS)) {
      tick += 1;
      const live = state.filter((j) => j.left > 0);
      if (!live.length) break;
      const list = live.map((j) => ({
        pid: j.pid, name: j.name, priority: priority(j, tick),
        mem: 2048, lastTick: tick,
      }));
      let bits;
      if (mode === 'joint') {
        const r = global.QMany && QMany.tickMasked(list, tick, allowedFactory(live), (seed + tick * 7919) | 0);
        if (!r) break;
        bits = r.bits;
      } else {
        const r = global.QMany && QMany.tickMasked(list, tick, null, (seed + tick * 7919) | 0);
        if (!r) break;
        bits = r.p.map((p) => (rand() < p ? 1 : 0));
        // legacy fallback: never dispatch nothing
        if (!bits.some(Boolean)) bits[Math.floor(rand() * bits.length)] = 1;
      }
      // feasibility of the chosen set
      let cpu = 0;
      let net = 0;
      let gpu = 0;
      for (let q = 0; q < list.length; q++) {
        if (!bits[q]) continue;
        const j = live[q];
        cpu += j.cpu;
        if (j.claim === 'net') net++;
        if (j.claim === 'gpu') gpu++;
      }
      const bad = cpu > BUDGET || net > 1 || gpu > 1;
      if (bad) {
        collisions++;
        wasted += cpu;
        continue;
      }
      for (let q = 0; q < list.length; q++) {
        if (!bits[q]) continue;
        const j = live[q];
        j.left -= 1;
        j.done += 1;
        if (j.left === 0) doneAt[j.name] = tick;
      }
    }
    const misses = state.filter((j) => !doneAt[j.name] || doneAt[j.name] > j.deadline).length;
    const times = state.map((j) => doneAt[j.name] || tick);
    const mean = times.reduce((a, b) => a + b, 0) / times.length;
    const max = Math.max(...times);
    return { mode, seed, ticks: tick, collisions, wasted, misses, mean: +mean.toFixed(1), max,
      completed: Object.keys(doneAt).length, times };
  }

  function compare(seeds, maxTicks) {
    const n = Math.max(1, seeds || 3);
    const rows = { marginal: [], joint: [] };
    for (let i = 0; i < n; i++) {
      const seed = 1000 + i * 977;
      rows.marginal.push(run('marginal', maxTicks, seed));
      const r = run('joint', maxTicks, seed);
      rows.joint.push(r);
    }
    const avg = (xs, k) => +(xs.reduce((a, r) => a + r[k], 0) / xs.length).toFixed(2);
    return {
      seeds: n,
      marginal: { collisions: avg(rows.marginal, 'collisions'), misses: avg(rows.marginal, 'misses'),
        mean: avg(rows.marginal, 'mean'), max: avg(rows.marginal, 'max'), ticks: avg(rows.marginal, 'ticks') },
      joint: { collisions: avg(rows.joint, 'collisions'), misses: avg(rows.joint, 'misses'),
        mean: avg(rows.joint, 'mean'), max: avg(rows.joint, 'max'), ticks: avg(rows.joint, 'ticks') },
      runs: rows,
    };
  }

  global.QBench = { run, compare, jobs };
})(window);

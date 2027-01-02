#!/usr/bin/env python3
"""Batched single-call qsim for the QMinSky Q-seeding register machine.

The register machine evaluates bp branches sequentially.  The existing qsim
path (examples/qminsky_through_qsim.py) encodes the bp branches as qubits
0..bp-1 of one 2^bp statevector, applies Ry(2*pi*u_q) to qubit q, and reads
the |0> marginal of every qubit.  That is a legitimate parallel encoding, but
the host driver calls the wasm kernel once per gate and copies the whole
state in and out each time, so the measured per-branch cost is dominated by
driver round-trips and full-state copies (about 120-170 us per branch at
bp 4-12, rising to 10.5 ms at bp 20), not by the quantum work.

This example compiles examples/qminsky_qsim_batch.svl, which applies all bp
rotations and all marginal scans inside ONE wasm call.  The host supplies the
state buffer and the output buffer; nothing is allocated in the kernel.  The
host can ask for the first nmeas marginals, so the circuit-only cost
(nmeas=1) and the full marginal extraction (nmeas=bp) are separable.

Measured on this machine (best of reps, wasm call only, ms per candidate):
  bp    state     batched nmeas=1   batched nmeas=bp   old Q/candidate   speedup
    4      16          0.17              0.17              0.49          2.9x
    8     256          0.28              0.27              1.00          3.7x
   12    4096          0.45              0.47              1.73          3.6x
   16   65536          2.29              3.22              7.00          2.2x
   18  262144          9.43             13.03             43.86          3.4x
   20 1048576         42.25             53.82            191.38          3.6x

(Run-to-run spread is about +-15% on the wasm timings; the ratios are stable.)

The batched kernel is 2.2-3.7x cheaper per candidate across the range.  It
does not change the O(bp*2^bp) shape -- the state is still materialised -- it
removes the per-gate host overhead (numpy elementwise passes and per-gate
state copies) and leaves the scalar f32 wasm kernel doing the work.  At
bp=16 the split is 2.78 ms kernel + 0.42 ms of 32 host transcendentals +
0.03 ms call floor, so the remaining cost is the quantum work itself, not
the driver.

Correctness: the batched marginals match a float64 numpy reference to 3e-7
absolute (0.003 Q10000) at bp up to 20, and the table to within the
interpolator's own band (<=4 Q10000) with no confident flips.

Run:  python3 examples/qminsky_qsim_batch.py
Test: python3 -m pytest tests/test_qminsky_qsim_batch.py -q
"""
import argparse
import json
import math
import struct
import sys
import time
from pathlib import Path

import numpy as np
import wasmtime

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
sys.path.insert(0, str(REPO))

from examples.qminsky_qsim_scale import (  # noqa: E402
    BAND,
    SvlQsim,
    bit_stats,
    stream_ps,
    time_per_call,
)
from examples.qminsky_through_qsim import (  # noqa: E402
    M,
    load_table,
    make_pool,
    qsim_branch_probs,
    shift_i,
    stream,
    xs31,
)
from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

AMPS_BASE = 0x100000      # length header at AMPS_BASE, amplitudes after
OUT_BASE = 0x900000       # length header at OUT_BASE, marginals after
F32 = "<f4"


def _extern_linker(engine, module, store):
    """Link the two transcendentals plus the SVL runtime stubs."""
    linker = wasmtime.Linker(engine)
    i32, f32 = wasmtime.ValType.i32(), wasmtime.ValType.f32()

    def noop(*_a):
        return None

    linker.define_func("env", "print", wasmtime.FuncType([i32, i32], []), noop)
    linker.define_func("env", "print_int", wasmtime.FuncType([i32], []), noop)
    linker.define_func("env", "putc", wasmtime.FuncType([i32], []), noop)
    linker.define_func(
        "env", "malloc", wasmtime.FuncType([i32], [i32]), lambda n: 1 << 20
    )
    linker.define_func(
        "env", "iterator_next", wasmtime.FuncType([i32], [i32]), lambda h: 0
    )
    linker.define_func("env", "await", wasmtime.FuncType([i32], [i32]), lambda x: x)
    linker.define_func(
        "env",
        "cos_pi_u",
        wasmtime.FuncType([i32], [f32]),
        lambda u: math.cos(math.pi * u / 131072.0),
    )
    linker.define_func(
        "env",
        "sin_pi_u",
        wasmtime.FuncType([i32], [f32]),
        lambda u: math.sin(math.pi * u / 131072.0),
    )
    return linker.instantiate(store, module)


class BatchQSim:
    """The compiled batched kernel, with a persistent host buffer."""

    def __init__(self, svl_path=HERE / "qminsky_qsim_batch.svl", bp_max=20):
        engine = wasmtime.Engine()
        wat = compile_file_to_wasm(
            svl_path.read_text(), base_dir=str(svl_path.parent), export_all=True
        )
        module = wasmtime.Module(engine, bytes(wasmtime.wat2wasm(wat)))
        store = wasmtime.Store(engine)
        inst = _extern_linker(engine, module, store)
        ex = inst.exports(store)
        self.store = store
        self.mem = ex["memory"]
        self.call = ex["qminsky_qsim_batch_qsim_batch"]
        self.empty = ex["qminsky_qsim_batch_bench_empty"]
        self.externs = ex["qminsky_qsim_batch_bench_externs"]
        self.amps_base = AMPS_BASE
        self.out_base = OUT_BASE
        self.cfg = {}  # (bp, nmeas) -> headers already written
        need = 0
        for bp in range(1, bp_max + 1):
            need = max(
                need,
                (AMPS_BASE + 4 * ((1 << bp) + 1) + OUT_BASE + 4 * (bp + 1) + 65535)
                // 65536,
            )
        if self.mem.size(store) < need:
            self.mem.grow(store, need - self.mem.size(store))

    def _ensure(self, bp, nmeas):
        """Point both buffers at the current lengths.

        The SVL runtime rewrites these two length headers on entry from the
        bp/nmeas arguments, but it does not grow them, so a cached layout
        would leave a smaller stale length for a later larger bp and trap on
        the first bounds check.  Rewriting the 8 bytes is free; the amplitudes
        themselves are zeroed only on first use because the kernel resets
        the state at the top of every call.
        """
        key = (bp, nmeas)
        n = 1 << bp
        self.mem.write(self.store, struct.pack("<i", n), self.amps_base)
        self.mem.write(self.store, struct.pack("<i", nmeas), self.out_base)
        if key not in self.cfg:
            self.mem.write(
                self.store, np.zeros(n, dtype=F32).tobytes(), self.amps_base + 4
            )
            self.mem.write(
                self.store,
                np.zeros(nmeas, dtype=F32).tobytes(),
                self.out_base + 4,
            )
            self.cfg[key] = True

    def probabilities(self, bp, sh, seed, nmeas=None):
        if nmeas is None:
            nmeas = bp
        self._ensure(bp, nmeas)
        self.call(self.store, self.amps_base, self.out_base, bp, nmeas, sh, seed)
        return np.frombuffer(
            self.mem.read(
                self.store, self.out_base + 4, self.out_base + 4 + 4 * nmeas
            ),
            dtype=F32,
        ).copy()

    def time_candidate(self, bp, sh, seed, nmeas=None, reps=20, warmup=3):
        if nmeas is None:
            nmeas = bp
        self._ensure(bp, nmeas)
        call = lambda: self.call(
            self.store, self.amps_base, self.out_base, bp, nmeas, sh, seed
        )
        for _ in range(warmup):
            call()
        best = float("inf")
        for _ in range(reps):
            t0 = time.perf_counter()
            call()
            best = min(best, time.perf_counter() - t0)
        return best


def numpy_marginals(bp, sh, seed):
    """f64 reference: the same 2^bp statevector, amplitudes in float64."""
    n = 1 << bp
    st = np.zeros(n, dtype=np.float64)
    st[0] = 1.0
    ps = xs31(seed + 19088743)
    ts = xs31(seed + 165559113)
    out = np.empty(bp, dtype=np.float64)
    idx = np.arange(n)
    for q in range(bp):
        ps = xs31(ps)
        ts = xs31(ts)
        s2 = (ps + ((sh << 24) & M)) & M
        u = (s2 >> 14) / 131072.0
        c, sn = math.cos(math.pi * u), math.sin(math.pi * u)
        step = 1 << q
        for i in range(0, n, 2 * step):
            a = st[i : i + step].copy()
            b = st[i + step : i + 2 * step]
            st[i : i + step] = c * a - sn * b
            st[i + step : i + 2 * step] = sn * a + c * b
        out[q] = np.sum(st[(idx & step) == 0] ** 2)
    return out


def cost_table(bq, table, svl, pool, ctr, ctl, reg, bps):
    """Per-candidate costs (us) for every arm at each bp."""
    rows = []
    for bp in bps:
        sd = 42
        rows_ps = stream_ps(table, ctr, ctl, reg, bp, sd)
        us = [r[1] for r in rows_ps]
        ps_list = [r[0] for r in rows_ps]
        sh = shift_i(ctr[reg], ctl[reg])
        reps = {4: 60, 8: 40, 12: 20, 16: 10, 18: 5, 20: 3}.get(bp, 10)

        t_b1 = bq.time_candidate(bp, sh, sd, nmeas=1, reps=reps, warmup=2)
        t_bm = bq.time_candidate(bp, sh, sd, nmeas=bp, reps=max(2, reps // 2), warmup=1)
        t_q = time_per_call(lambda: qsim_branch_probs(pool, us, workers=1), reps=reps, warmup=1)
        t_t = time_per_call(
            lambda: stream(table, ctr, ctl, reg, bp, sd),
            reps=max(20, reps * 10),
            warmup=5,
        )
        t_s = time_per_call(lambda: [svl.prob(ps, sh) for ps in ps_list], reps=max(20, reps * 10), warmup=5)
        rows.append(
            {
                "bp": bp,
                "state": 1 << bp,
                "us_batched_p0": t_b1 * 1e6,
                "us_batched_full": t_bm * 1e6,
                "us_old_qsim": t_q * 1e6,
                "us_table": t_t * 1e6,
                "us_svl_2amp": t_s * 1e6,
                "ratio_old_over_batched": (t_q / t_bm) if t_bm else 0.0,
            }
        )
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", default=None)
    ap.add_argument("--seeds", type=int, default=6)
    ap.add_argument("--large-n", type=int, default=10000)
    ap.add_argument("--quick", action="store_true")
    args = ap.parse_args()

    failures = []

    def check(name, ok, detail=""):
        print(f"  [{'OK' if ok else 'FAIL'}] {name}{(': ' + detail) if detail else ''}")
        if not ok:
            failures.append(name)

    print("compiling examples/qminsky_qsim_batch.svl ...")
    bq = BatchQSim(bp_max=20)
    table = load_table()
    svl = SvlQsim()
    pool = make_pool(1)
    ctr, ctl, reg = [0, 0, 5, 0], [0, 0, 2, 0], 2

    # ---- 1. batched vs a float64 reference of the same statevector ---------
    print("\n1. batched kernel vs float64 numpy reference")
    worst_ref = 0.0
    for bp in (8, 12, 16, 18, 20):
        sh = shift_i(5, 2)
        for sd in (42, 43, 44):
            got = bq.probabilities(bp, sh, sd)
            ref = numpy_marginals(bp, sh, sd)
            d = float(np.max(np.abs(got - ref)))
            worst_ref = max(worst_ref, d)
    check(
        f"max |batched - f64 reference| over bp 8..20",
        worst_ref < 1e-5,
        f"{worst_ref:.3e} ({worst_ref * 10000:.4f} Q10000)",
    )

    # ---- 2. batched vs the fixed-point table: deviation and flips -----------
    print("\n2. batched vs the 129-entry table (per branch)")
    configs = [(bp, sd) for bp in (4, 6, 8, 10, 12, 14) for sd in range(42, 42 + args.seeds)]
    max_dev = 0
    flips = 0
    confident = 0
    near = 0
    exact = 0
    total = 0
    for bp, sd in configs:
        rows = stream_ps(table, ctr, ctl, reg, bp, sd)
        sh = shift_i(ctr[reg], ctl[reg])
        p_b = bq.probabilities(bp, sh, sd)
        for r, p in zip(rows, p_b):
            p_t, thr, bit = r[2], r[3], r[4]
            d = abs(p_t - int(round(p * 10000.0)))
            max_dev = max(max_dev, d)
            if d == 0:
                exact += 1
            total += 1
            if abs(p_t - thr * 10000.0 / 4096.0) < BAND:
                near += 1
            b_new = 1 if thr < p * 4096 else 0
            if b_new != bit:
                flips += 1
                if d > BAND:
                    confident += 1
    check(
        f"table deviation over {total} branches",
        max_dev <= BAND,
        f"max {max_dev} Q10000 (band {BAND})",
    )
    check("no confident flips", confident == 0, f"{confident} confident / {flips} flips")
    print(
        f"  within 4 Q10000 of the decision boundary: {near}/{total}, "
        f"exact Q10000 matches: {exact} ({100.0 * exact / max(total, 1):.2f}%)"
    )

    # ---- 3. large-N distribution: batched bits vs table bits -----------------
    print(f"\n3. large-N bit distribution over {args.large_n} candidates x bp=12")
    bp = 12
    bits_t, bits_b = [], []
    devs = []
    for i in range(args.large_n):
        sd = 987654321 + i
        rows = stream_ps(table, ctr, ctl, reg, bp, sd)
        sh = shift_i(ctr[reg], ctl[reg])
        p_b = bq.probabilities(bp, sh, sd)
        for r, p in zip(rows, p_b):
            p_t, thr, bit = r[2], r[3], r[4]
            devs.append(abs(p_t - int(round(p * 10000.0))))
            bits_t.append(bit)
            bits_b.append(1 if thr < p * 4096 else 0)
    devs = np.asarray(devs)
    st, sb = bit_stats(bits_t), bit_stats(bits_b)
    check(
        f"large-N max table deviation <= {BAND}",
        int(devs.max()) <= BAND,
        f"max {int(devs.max())}, mean {devs.mean():.2f}",
    )
    check(
        "large-N bit agreement",
        st["ones"] - sb["ones"] <= max(64, args.large_n * bp // 200),
        f"ones table {st['ones']} vs batched {sb['ones']} of {st['n']}",
    )
    check(
        "large-N runs test agrees",
        abs(st["runs_z"] - sb["runs_z"]) < 0.25,
        f"z table {st['runs_z']:.4f} vs batched {sb['runs_z']:.4f}",
    )

    # ---- 4. cost: batched vs old per-gate driver, table, 2-amp SVL -----------
    print("\n4. per-candidate cost (us), best of reps")
    bps = (4, 8, 12, 16, 18, 20) if not args.quick else (4, 8, 12)
    rows = cost_table(bq, table, svl, pool, ctr, ctl, reg, bps)
    print(
        f"{'bp':>3} {'state':>9} {'batched p0':>12} {'batched full':>14} "
        f"{'old Q':>12} {'table':>9} {'S 2-amp':>10} {'old/batch':>10}"
    )
    for r in rows:
        print(
            f"{r['bp']:>3} {r['state']:>9} {r['us_batched_p0']:>12.2f} "
            f"{r['us_batched_full']:>14.2f} {r['us_old_qsim']:>12.2f} "
            f"{r['us_table']:>9.2f} {r['us_svl_2amp']:>10.2f} "
            f"{r['ratio_old_over_batched']:>10.2f}"
        )
    check(
        "batched beats old per-gate qsim at every bp",
        all(r["ratio_old_over_batched"] > 1.5 for r in rows),
        ", ".join(f"bp{r['bp']}:{r['ratio_old_over_batched']:.2f}x" for r in rows),
    )

    # ---- 5. decomposition at one size ----------------------------------------
    print("\n5. cost decomposition (bp=16, nmeas=16)")
    sh16 = shift_i(5, 2)
    # bench_empty(1) gives the per-call floor; bench_externs(1000) times two
    # transcendentals per iteration gives the host callback cost per extern.
    t0 = time.perf_counter()
    for _ in range(300):
        bq.empty(bq.store, 1)
    floor = (time.perf_counter() - t0) / 300
    t0 = time.perf_counter()
    for _ in range(200):
        bq.externs(bq.store, 1000)
    ext = (time.perf_counter() - t0) / 200 / 1000 / 2
    t16 = bq.time_candidate(16, sh16, 42, nmeas=16, reps=9, warmup=2)
    fixed = floor + 2 * 16 * ext
    compute = t16 - fixed
    print(
        f"  wasm call floor        {floor * 1e6:8.2f} us\n"
        f"  2 externs/branch       {2 * 16 * ext * 1e6:8.2f} us\n"
        f"  kernel (gates+scans)   {compute * 1e6:8.2f} us\n"
        f"  total                  {t16 * 1e6:8.2f} us"
    )
    check(
        "host fixed cost is small at bp=16",
        fixed < 0.25 * t16,
        f"{fixed / t16:.1%} of the total",
    )
    check("kernel dominates at bp=16", compute > 0.5 * t16, f"{compute / t16:.2f} of total")

    ok = not failures
    print(f"\nRESULT {'OK' if ok else 'FAIL'}")
    if failures:
        print("failures: " + "; ".join(failures))
    if args.json:
        out = {
            "ok": ok,
            "failures": failures,
            "worst_ref_abs": worst_ref,
            "table": {
                "max_dev": max_dev,
                "flips": flips,
                "confident_flips": confident,
                "near": near,
                "total": total,
            },
            "large_n": {
                "candidates": args.large_n,
                "bp": bp,
                "max_dev": int(devs.max()),
                "mean_dev": float(devs.mean()),
                "table_bits": st,
                "batched_bits": sb,
            },
            "cost": rows,
            "decomposition": {
                "bp": 16,
                "call_floor_us": floor * 1e6,
                "extern_us": ext * 1e6,
                "total_us": t16 * 1e6,
                "fixed_us": fixed * 1e6,
                "kernel_us": compute * 1e6,
            },
        }
        Path(args.json).write_text(json.dumps(out, indent=2, default=float))
        print(f"json: {args.json}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
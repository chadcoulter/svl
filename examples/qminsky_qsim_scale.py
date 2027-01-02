#!/usr/bin/env python3
"""Scale and equivalence study of the qminsky Q-seeding qsim path.

Three implementations of the same Q-seeding branch probability p(u) = cos^2(pi*u):

  T  table  -- the 129-entry fixed-point table plus linear interpolation that
               the compiled photonic_qminsky.svl uses (the ground truth for
               the register machine's own numbers).
  S  svl    -- the compiled photonic_qminsky_qsim.svl kernel: the same branch
               driven through a real f32 Ry(2*pi*u) rotation, with only the
               two transcendentals supplied by the host.
  Q  qsim   -- the Python driver qminsky_through_qsim.py: a real qsim
               statevector of 2^bp qubits with one Ry per branch, i.e. the
               full multi-qubit path.

What is measured
  1. Equivalence at the machine level: for a sweep of branch counts bp and
     seeds, the per-branch table / svl / qsim probabilities and the resulting
     threshold bits are compared.  The expected deviation is the table's
     piecewise-linear interpolation error (documented <= ~2.6 Q10000, ~0.00026
     in probability) plus f32 rounding; a branch bit may differ only where the
     table sits inside that band (near-threshold).
  2. The equivalence class at scale: a large sweep of (ps, sh) pairs counts how
     many branches land in the near-threshold band and how often the three
     paths disagree there, while confident branches must never disagree.
  3. Cost: per-branch wall time for T, S and Q, and how Q scales with bp.
     Q evaluates a 2^bp statevector to extract bp independent one-qubit
     marginals, so its cost grows like bp * 2^bp while T is O(1).  The
     measured per-call path has a large fixed overhead, so the script pushes
     the state to 2^20 and reports the log-log slope of per-branch time vs
     2^bp: a slope near 1 means the state dominates, near 0 means the path is
     overhead-bound and the scaling claim does not hold at the measured sizes.
     The run reports which it is; it does not assume either.

Run:  python3 examples/qminsky_qsim_scale.py [--json /tmp/qminsky_qsim_scale.json]
"""
import argparse
import json
import math
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
sys.path.insert(0, str(REPO))
sys.path.insert(0, str(HERE))

import wasmtime  # noqa: E402

from examples import qminsky_through_qsim as qm  # noqa: E402

M = (1 << 31) - 1
BAND = 4.0  # Q10000; the documented table interpolation bound is ~2.6


def xs31(s: int) -> int:
    return qm.xs31(s)


def sdiv(a: int, b: int) -> int:
    return qm.sdiv(a, b)


def shift_i(low: int, ctl: int) -> int:
    return qm.shift_i(low, ctl)


class SvlQsim:
    """The compiled SVL qsim kernel, callable per branch."""

    def __init__(self, path: Path = HERE / "photonic_qminsky_qsim.svl"):
        wat = qm.compile_file_to_wasm(path.read_text(), base_dir=str(HERE),
                                     export_all=True)
        engine = wasmtime.Engine()
        module = wasmtime.Module(engine, bytes(wasmtime.wat2wasm(wat)))
        store = wasmtime.Store(engine)
        linker = wasmtime.Linker(engine)
        i32 = wasmtime.ValType.i32()
        f32 = wasmtime.ValType.f32()

        def noop(_p, _n):
            return None

        linker.define_func("env", "print", wasmtime.FuncType([i32, i32], []), noop)
        linker.define_func("env", "print_int", wasmtime.FuncType([i32], []), noop)
        linker.define_func("env", "putc", wasmtime.FuncType([i32], []), noop)
        linker.define_func("env", "malloc", wasmtime.FuncType([i32], [i32]),
                           lambda n: 1 << 20)
        linker.define_func("env", "iterator_next", wasmtime.FuncType([i32], [i32]),
                           lambda h: 0)
        linker.define_func("env", "await", wasmtime.FuncType([i32], [i32]),
                           lambda x: x)
        # Only the transcendentals are host-side; the Ry itself is SVL.
        linker.define_func("env", "cos_pi_u", wasmtime.FuncType([i32], [f32]),
                           lambda u: math.cos(math.pi * u / 131072.0))
        linker.define_func("env", "sin_pi_u", wasmtime.FuncType([i32], [f32]),
                           lambda u: math.sin(math.pi * u / 131072.0))

        inst = linker.instantiate(store, module)
        ex = inst.exports(store)
        self.p = ex["photonic_qminsky_qsim_qsim_p"]
        self.norm = ex["photonic_qminsky_qsim_qsim_norm_dev"]
        self.store = store

    def prob(self, ps: int, sh: int) -> int:
        return self.p(self.store, ps, sh)

    def norm_dev(self, ps: int, sh: int) -> int:
        return self.norm(self.store, ps, sh)


def stream_ps(table, ctr, ctl, reg, bp, seed):
    """Per-branch (ps, u, p_table, thr, bit) with the xorshift inputs exposed."""
    sh = shift_i(ctr[reg], ctl[reg])
    ps = xs31(seed + 19088743)
    ts = xs31(seed + 165559113)
    out = []
    for _ in range(bp):
        ps = xs31(ps)
        ts = xs31(ts)
        s2 = (ps + ((sh << 24) & M)) & M
        u = (s2 >> 14) / 131072.0
        p_t = qm.gate(table, ps, sh)
        thr = (ts >> 20) & 4095
        bit = 1 if thr * 10000 < p_t * 4096 else 0
        out.append((ps, u, p_t, thr, bit))
    return out


def time_per_call(fn, reps=200, warmup=20):
    for _ in range(warmup):
        fn()
    best = float("inf")
    for _ in range(reps):
        t0 = time.perf_counter()
        fn()
        best = min(best, time.perf_counter() - t0)
    return best


def bit_stats(bits):
    n = len(bits)
    ones = sum(bits)
    zeros = n - ones
    chi2 = 0.0 if n == 0 else (ones - n / 2) ** 2 / (n / 2) + (zeros - n / 2) ** 2 / (n / 2)
    # runs test
    runs = 1 + sum(1 for a, b in zip(bits, bits[1:]) if a != b)
    exp_runs = 2 * ones * zeros / n + 1 if n else 0.0
    var = (exp_runs - 1) * (exp_runs - 2) / (n - 1) if n > 1 and exp_runs > 1 else 0.0
    z = (runs - exp_runs) / math.sqrt(var) if var > 0 else 0.0
    # lag-1 serial correlation
    if n > 2:
        x = np.asarray(bits[:-1], dtype=float)
        y = np.asarray(bits[1:], dtype=float)
        r = float(np.corrcoef(x, y)[0, 1]) if x.std() > 0 and y.std() > 0 else 0.0
    else:
        r = 0.0
    return {"n": n, "ones": ones, "zeros": zeros, "chi2": chi2,
            "runs": runs, "runs_expected": exp_runs, "runs_z": z,
            "lag1_corr": r}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", default="/tmp/qminsky_qsim_scale.json")
    ap.add_argument("--seeds", type=int, default=6)
    ap.add_argument("--large-n", type=int, default=200000)
    ap.add_argument("--reps", type=int, default=150)
    args = ap.parse_args()

    table = qm.load_table()
    svl = SvlQsim()
    pool = qm.make_pool(1)
    ctr, ctl, reg = [0, 0, 5, 0], [0, 0, 2, 0], 2

    configs = []
    for bp in (4, 6, 8, 10, 12, 14):
        for sd in range(42, 42 + args.seeds):
            configs.append((bp, sd))

    rows_out = []
    for bp, sd in configs:
        rows = stream_ps(table, ctr, ctl, reg, bp, sd)
        us = [r[1] for r in rows]
        ps_list = [r[0] for r in rows]
        sh = shift_i(ctr[reg], ctl[reg])

        t_tab = time_per_call(lambda: qm.stream(table, ctr, ctl, reg, bp, sd),
                              reps=max(5, args.reps // 10), warmup=3)
        t_svl = time_per_call(lambda: [svl.prob(ps, sh) for ps in ps_list],
                              reps=max(5, args.reps // 10), warmup=3)
        t_q = time_per_call(lambda: qm.qsim_branch_probs(pool, us, workers=1),
                            reps=max(3, args.reps // 20), warmup=2)

        p_svl = [svl.prob(ps, sh) for ps in ps_list]
        p_q = [int(round(p * 10000.0)) for p in qm.qsim_branch_probs(pool, us)]
        norm_dev = max(svl.norm_dev(ps, sh) for ps in ps_list)

        dev_ts = max(abs(r[2] - s) for r, s in zip(rows, p_svl))
        dev_tq = max(abs(r[2] - q) for r, q in zip(rows, p_q))
        flips_ts = sum(1 for r, s in zip(rows, p_svl)
                       if r[4] != (1 if r[3] * 10000 < s * 4096 else 0))
        flips_tq = sum(1 for r, q in zip(rows, p_q)
                       if r[4] != (1 if r[3] * 10000 < q * 4096 else 0))
        near_ts = sum(1 for r, s in zip(rows, p_svl)
                      if abs(r[2] - s) <= BAND)
        near_tq = sum(1 for r, q in zip(rows, p_q)
                      if abs(r[2] - q) <= BAND)

        rows_out.append({
            "bp": bp, "seed": sd, "branches": bp,
            "dev_table_svl": dev_ts, "dev_table_qsim": dev_tq,
            "flips_table_svl": flips_ts, "flips_table_qsim": flips_tq,
            "near_band_svl": near_ts, "near_band_qsim": near_tq,
            "max_norm_dev": norm_dev,
            "us_table": t_tab / bp * 1e6, "us_svl": t_svl / bp * 1e6,
            "us_qsim": t_q / bp * 1e6,
        })

    # ---- Large-N equivalence sweep: the table's error band vs the SVL kernel.
    sh = shift_i(5, 2)
    n = args.large_n
    ps = xs31(987654321)
    ts = xs31(555555555)
    exact = 0
    flips = 0
    near = 0
    near_flips = 0
    safe_flips = 0
    max_dev = 0
    devs = []
    bits_t = []
    bits_s = []
    for _ in range(n):
        ps = xs31(ps)
        ts = xs31(ts)
        p_t = qm.gate(table, ps, sh)
        p_s = svl.prob(ps, sh)
        thr = (ts >> 20) & 4095
        b_t = 1 if thr * 10000 < p_t * 4096 else 0
        b_s = 1 if thr * 10000 < p_s * 4096 else 0
        d = abs(p_t - p_s)
        max_dev = max(max_dev, d)
        devs.append(d)
        bits_t.append(b_t)
        bits_s.append(b_s)
        if d == 0:
            exact += 1
        if b_t != b_s:
            flips += 1
            if abs(p_t - thr * 10000 / 4096.0) <= BAND:
                near_flips += 1
            else:
                safe_flips += 1
        if abs(p_t - thr * 10000 / 4096.0) <= BAND:
            near += 1
    devs_sorted = np.sort(np.asarray(devs))
    large = {
        "n": n, "sh": sh, "exact": exact, "exact_frac": exact / n,
        "max_dev": max_dev,
        "p50": float(np.percentile(devs_sorted, 50)),
        "p99": float(np.percentile(devs_sorted, 99)),
        "flips": flips, "near_band": near, "near_band_flips": near_flips,
        "confident_flips": safe_flips,
        "bit_stats_table": bit_stats(bits_t),
        "bit_stats_svl": bit_stats(bits_s),
    }

    # ---- Cost scaling: the qsim path pays for a 2^bp statevector.
    # The per-call path has a large fixed overhead, so the table starts at
    # bp 4 and the state is pushed to 2^20 to see whether the asymptotic
    # term ever dominates the measured time.
    scaling = []
    for bp in (4, 8, 12, 16, 18, 20):
        rows = stream_ps(table, ctr, ctl, reg, bp, 42)
        us = [r[1] for r in rows]
        t_q = time_per_call(lambda: qm.qsim_branch_probs(pool, us, workers=1),
                            reps=3, warmup=1)
        t_t = time_per_call(lambda: qm.stream(table, ctr, ctl, reg, bp, 42),
                            reps=20, warmup=3)
        scaling.append({"bp": bp, "state": 1 << bp, "branches": bp,
                        "us_table": t_t / bp * 1e6,
                        "us_qsim": t_q / bp * 1e6,
                        "ratio": (t_q / bp) / (t_t / bp),
                        "work_units": bp * (1 << bp)})

    import math as _m
    if len(scaling) >= 3:
        x = [_m.log2(r["state"]) for r in scaling]
        y = [_m.log(r["us_qsim"]) for r in scaling]
        k = len(x)
        mx, my = sum(x) / k, sum(y) / k
        slope = sum((a - mx) * (b - my) for a, b in zip(x, y)) / max(
            1e-12, sum((a - mx) ** 2 for a in x))
        intercept = my - slope * mx
        # The first points sit on a fixed per-call cost; the regime where the
        # state size dominates is the high end.  Report that slope too.
        hi = [(_m.log2(r["state"]), _m.log(r["us_qsim"])) for r in scaling
              if r["state"] >= 1 << 16]
        if len(hi) >= 2:
            hx, hy = zip(*hi)
            hmx, hmy = sum(hx) / len(hx), sum(hy) / len(hy)
            hi_slope = sum((a - hmx) * (b - hmy) for a, b in zip(hx, hy)) / max(
                1e-12, sum((a - hmx) ** 2 for a in hx))
        else:
            hi_slope = None
        fit = {"exponent_vs_state": slope, "intercept": intercept,
               "exponent_vs_state_high": hi_slope}
    else:
        fit = None

    print(f"configs: {len(rows_out)}  (bp x {args.seeds} seeds)   "
          f"large sweep n={n}   sh={sh}")
    print(f"\n{'bp':>3} {'seed':>4} {'max|T-S|':>9} {'max|T-Q|':>9} "
          f"{'flip S':>7} {'flip Q':>7} {'near S':>7} {'near Q':>7} "
          f"{'us/T':>8} {'us/S':>8} {'us/Q':>9}")
    for r in rows_out:
        print(f"{r['bp']:>3} {r['seed']:>4} {r['dev_table_svl']:>9.2f} "
              f"{r['dev_table_qsim']:>9.2f} {r['flips_table_svl']:>7} "
              f"{r['flips_table_qsim']:>7} {r['near_band_svl']:>7} "
              f"{r['near_band_qsim']:>7} {r['us_table']:>8.2f} "
              f"{r['us_svl']:>8.2f} {r['us_qsim']:>9.1f}")

    print(f"\nlarge sweep (sh={sh}, n={n}):")
    print(f"  exact table==svl: {exact}/{n} ({exact / n:.6f})  max|dev|={max_dev}")
    print(f"  p50={large['p50']:.1f}  p99={large['p99']:.1f} Q10000")
    print(f"  bit flips={flips}  (near-band={near}, near-band flips={near_flips}, "
          f"confident flips={safe_flips})")
    print(f"  table bits: {large['bit_stats_table']}")
    print(f"  svl   bits: {large['bit_stats_svl']}")
    print("  (P(bit=1) = E[p]/10000 by construction, so the bit rate is not 0.5;")
    print("   chi2 there is a structural imbalance, not a fairness test)")

    print("\ncost scaling (per branch, best of reps):")
    print(f"{'bp':>3} {'2^bp':>8} {'us/table':>10} {'us/qsim':>10} "
          f"{'ratio':>9} {'bp*2^bp':>10}")
    for r in scaling:
        print(f"{r['bp']:>3} {r['state']:>8} {r['us_table']:>10.2f} "
              f"{r['us_qsim']:>10.1f} {r['ratio']:>9.1f} {r['work_units']:>10}")
    if fit:
        hi = fit["exponent_vs_state_high"]
        print(f"\n  per-branch qsim time vs state size 2^bp, "
              f"log-log slope={fit['exponent_vs_state']:.2f} "
              f"(0 = fixed per-call cost, 1 = one pass over the state)")
        if hi is not None:
            print(f"  high regime (2^bp >= 2^16) only: slope={hi:.2f} "
                  + ("-- the state dominates there"
                     if hi > 0.7 else "-- still fixed-cost there"))
        else:
            print("  high regime not sampled")

    ok = (max(r["dev_table_svl"] for r in rows_out) <= 3.0
          and max(r["dev_table_qsim"] for r in rows_out) <= 3.0
          and max(r["flips_table_svl"] for r in rows_out) == 0
          and max(r["flips_table_qsim"] for r in rows_out) == 0
          and large["confident_flips"] == 0
          and large["max_dev"] <= 3.0
          and max(r["max_norm_dev"] for r in rows_out) == 0)
    print(f"\nQMINSKY_QSIM_SCALE {'OK' if ok else 'FAIL'}")
    print(f"report: {args.json}")
    Path(args.json).write_text(json.dumps(
        {"configs": rows_out, "large": large, "scaling": scaling,
         "ok": ok}, indent=2))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())

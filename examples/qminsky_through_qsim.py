#!/usr/bin/env python3
"""Drive the QMinSky register machine's Q-seeding through the qsim statevector.

The photonic_qminsky example evaluates cos^2(pi*u) for each Q-seeding branch
with a 129-entry fixed-point table plus linear interpolation.  This example
replaces that table with a real quantum rotation: each branch's u becomes an
Ry(2*pi*u) on a qsim statevector and the |0> probability, read back from the
amplitude array, is the branch probability.  The register/xorshift/threshold
logic is untouched.

Why this is faithful: the table equals round(10000*cos^2(pi*j/128)) on a 1/128
grid, and the branch evaluates it at u=(s2>>14)/2^17.  So the table is the
exact cosine piecewise-linear-interpolated, and the qsim Ry gives the exact
cosine -- they differ only by the table's interpolation error (<=~2.6 Q10000,
~0.00026 in probability, matching the example's stated bound).

The C section of the compiled SVL is the ground-truth table version; this
script recomputes it through the qsim and checks the branch statistics agree.

Run:  python3 examples/qminsky_through_qsim.py
"""
import math
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
import wasmtime

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
sys.path.insert(0, str(REPO))

from examples.qsim_parallel import (  # noqa: E402
    WorkerPool,
    compile_file_to_wasm,
    run_ry,
)

M = (1 << 31) - 1


def xs31(s: int) -> int:
    x = s & M
    x ^= (x << 13) & M
    x ^= x >> 17
    x ^= (x << 5) & M
    return x & M


def sdiv(a: int, b: int) -> int:
    q = abs(a) // abs(b)
    return -q if (a < 0) != (b < 0) else q


def shift_i(low: int, ctl: int) -> int:
    return (173 * low + 419 * ctl) * 128 // 6283


def load_table(path: Path = HERE / "photonic_qminsky.svl") -> list:
    text = path.read_text()
    m = re.search(r"let table: int = \[(.*?)\]", text, re.S)
    assert m, "table not found"
    return [int(x) for x in m.group(1).split(",")]


def gate(table: list, ps: int, sh: int) -> int:
    """The SVL q_seed table lookup (interp on the 1/128 grid)."""
    s2 = (ps + ((sh << 24) & M)) & M
    i = s2 >> 24
    frac = (s2 >> 14) & 1023
    return table[i] + sdiv((table[i + 1] - table[i]) * frac, 1024)


def stream(table: list, ctr, ctl, reg: int, bp: int, seed: int):
    """Per-branch (u, p_table Q10000, thr, bit_table) for the q_seed logic."""
    sh = shift_i(ctr[reg], ctl[reg])
    ps = xs31(seed + 19088743)
    ts = xs31(seed + 165559113)
    rows = []
    for _ in range(bp):
        ps = xs31(ps)
        ts = xs31(ts)
        s2 = (ps + ((sh << 24) & M)) & M
        u = (s2 >> 14) / 131072.0
        p_t = gate(table, ps, sh)
        thr = (ts >> 20) & 4095
        bit = 1 if thr * 10000 < p_t * 4096 else 0
        rows.append((u, p_t, thr, bit))
    return rows


def qsim_branch_probs(pool, us, workers=1, complex64=False):
    """One qsim statevector of 2^bp qubits; apply Ry(2*pi*u_i) to qubit i.

    Returns the per-qubit |0> marginals read back from the amplitude array.
    """
    bp = len(us)
    size = 1 << bp
    st = np.zeros(size, dtype=np.float32)
    st[0] = 1.0
    for i, u in enumerate(us):
        st = run_ry(st, i, math.cos(math.pi * u), math.sin(math.pi * u),
                    workers, pool, complex64=complex64)
    idx = np.arange(size)
    return [float(np.sum(st[idx & (1 << i) == 0].astype(np.float64) ** 2))
            for i in range(bp)]


def aggregate(rows, p_qsim):
    """Stats from the table rows and from the qsim probabilities (Q10000 ints)."""
    p_q = [int(round(p * 10000.0)) for p in p_qsim]
    bit_q = [1 if thr * 10000 < p * 4096 else 0
             for (_, _, thr, _), p in zip(rows, p_q)]
    t = (sum(r[3] for r in rows), sum(r[1] for r in rows),
         min(r[1] for r in rows), max(r[1] for r in rows))
    q = (sum(bit_q), sum(p_q), min(p_q), max(p_q))
    dev = max(abs(r[1] - p) for r, p in zip(rows, p_q))
    flips = sum(1 for a, b in zip([r[3] for r in rows], bit_q) if a != b)
    return t, q, dev, flips


def _parse_svl_c(out: str) -> dict:
    def g(k):
        m = re.search(rf"^{k}=(-?\d+)", out, re.M)
        return int(m.group(1)) if m else None
    return {"count": g("C_count"), "ones": g("C_ones"),
            "mean": g("C_mean"), "min": g("C_min"), "max": g("C_max")}


def make_pool(workers: int = 1) -> WorkerPool:
    wasm_mod = compile_file_to_wasm(
        (HERE / "qsim_parallel.svl").read_text(),
        base_dir=str(HERE), export_all=True)
    engine = wasmtime.Engine()
    module = wasmtime.Module(engine, bytes(wasmtime.wat2wasm(wasm_mod)))
    return WorkerPool(module, engine, max(1, workers))


def main(workers: int = 1, verbose: bool = True) -> int:
    table = load_table()
    pool = make_pool(workers)

    # Ground truth: the compiled SVL's own C section (the table version).
    proc = subprocess.run(
        [sys.executable, str(HERE / "run_example.py"), str(HERE / "photonic_qminsky.svl")],
        capture_output=True, text=True, check=True)
    svl = _parse_svl_c(proc.stdout)
    if verbose:
        print("compiled SVL table version (C section):", svl)

    # The C config: ctr[2]=5, ctl[2]=2, reg 2, bp 8, seed 42.
    ctr, ctl, reg, bp, seed = [0, 0, 5, 0], [0, 0, 2, 0], 2, 8, 42
    rows = stream(table, ctr, ctl, reg, bp, seed)
    us = [r[0] for r in rows]
    p_qsim = qsim_branch_probs(pool, us, workers=workers)
    t, q, dev, flips = aggregate(rows, p_qsim)
    if verbose:
        print(f"\n{'u':>10} {'p_table':>8} {'p_qsim':>10} {'dev':>6} "
              f"{'bitT':>4} {'bitQ':>4} {'thr':>5}")
        bit_q = [1 if thr * 10000 < int(round(p * 10000)) * 4096 else 0
                 for (_, _, thr, _), p in zip(rows, p_qsim)]
        for (u, p_t, thr, bit_t), p, bq in zip(rows, p_qsim, bit_q):
            print(f"{u:10.6f} {p_t:8d} {p * 10000:10.2f} "
                  f"{p_t - round(p * 10000):6d} {bit_t:>4} {bq:>4} {thr:>5}")
        print(f"\ntable stats  (ones,sump,minp,maxp) = {t}")
        print(f"qsim  stats  (ones,sump,minp,maxp) = {q}")
        print(f"max per-branch |p_table - p_qsim| = {dev:.2f} Q10000 "
              f"({dev / 10000:.6f})   branch-bit flips = {flips}")

    ok = True
    # The qsim aggregate must match the compiled SVL table stats.
    if svl["ones"] is not None:
        ok &= (q[0] == svl["ones"])
        ok &= (abs(q[1] - svl["mean"] * svl["count"]) <= 2 * svl["count"])
        ok &= (abs(q[2] - svl["min"]) <= 3 and abs(q[3] - svl["max"]) <= 3)
    ok &= (dev < 3.0)
    ok &= (flips == 0)

    # A few more configs: mirror-table vs qsim (mirror validated on C above).
    if verbose:
        print("\nsweep (mirror table vs qsim):")
    for (c, l, r, b, sd) in [
        ([0, 0, 5, 0], [0, 0, 2, 0], 2, 8, 42),
        ([0, 0, 3, 0], [0, 0, 1, 0], 2, 8, 7),
        ([0, 0, 6, 0], [0, 0, 3, 0], 2, 16, 99),
        ([0, 0, 2, 0], [0, 0, 0, 0], 2, 12, 123),
        ([0, 0, 0, 0], [0, 0, 5, 0], 3, 10, 2024),
    ]:
        rows = stream(table, c, l, r, b, sd)
        p_qsim = qsim_branch_probs(pool, [x[0] for x in rows], workers=workers)
        t, q, dev, flips = aggregate(rows, p_qsim)
        if verbose:
            print(f"  ctr={c[r]:>2} ctl={l[r]:>2} "
                  f"bp={b:>2} seed={sd:>4}: table={t} qsim={q} "
                  f"maxdev={dev:.2f} flips={flips}")
        ok &= (dev < 3.0)

    if verbose:
        print("\nQMINSKY_THROUGH_QSIM " + ("OK" if ok else "FAIL"))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main(workers=int(sys.argv[1]) if len(sys.argv) > 1 else 1))
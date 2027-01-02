#!/usr/bin/env python3
"""Independent oracle for examples/qminsky_qsim_many.svl.

Builds the same Ry + CNOT-ring circuit in Python (numpy), then compares the
kernel's amplitudes, marginals, state carry and entropy over random angles and
bp 1..12.  Also checks that ring=0 is a product state (correlation ~0) while
ring=1 produces correlation > 0.
"""

from __future__ import annotations

import math
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, REPO)

import wasmtime  # noqa: E402
from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

SOURCE = os.path.join(HERE, "qminsky_qsim_many.svl")
AMPS = 0x100000
OUT = 0xA00000
ANG = 0xB00000
PAGES = 192


def ref_step(state: np.ndarray, bp: int, us: list[int], ring: bool) -> np.ndarray:
    st = state.reshape(-1).copy()
    n = 1 << bp
    for q, u in enumerate(us):
        th = 2 * math.pi * u / 131072.0
        c, s = math.cos(th / 2), math.sin(th / 2)
        for i in range(n):
            if i < (i ^ (1 << q)):
                j = i ^ (1 << q)
                a, b = st[i], st[j]
                st[i] = c * a - s * b
                st[j] = s * a + c * b
    if ring and bp > 1:
        for q in range(bp):
            t = (q + 1) % bp
            if q == t:
                continue
            for i in range(n):
                if i < (i ^ (1 << t)) and (i & (1 << q)):
                    j = i ^ (1 << t)
                    st[i], st[j] = st[j], st[i]
    return st


def marginals(state: np.ndarray, bp: int) -> np.ndarray:
    ps = np.abs(state) ** 2
    out = []
    for q in range(bp):
        mask = np.arange(1 << bp) & (1 << q)
        out.append(float(ps[mask == 0].sum()))
    return np.array(out)


def entropy(ps: np.ndarray) -> float:
    ps = ps / max(1e-12, ps.sum())
    ps = ps[ps > 1e-12]
    return float(-(ps * np.log2(ps)).sum())


def corr_of(state: np.ndarray, bp: int) -> float:
    ps = np.abs(state) ** 2
    hj = entropy(ps)
    hm = 0.0
    for p in marginals(state, bp):
        p = min(max(p, 1e-9), 1 - 1e-9)
        hm += -(p * math.log2(p) + (1 - p) * math.log2(1 - p))
    return max(0.0, hm - hj)


class Kernel:
    def __init__(self) -> None:
        wat = compile_file_to_wasm(open(SOURCE).read(), base_dir=HERE, export_all=True)
        self.engine = wasmtime.Engine()
        self.module = wasmtime.Module(self.engine, wasmtime.wat2wasm(wat))

    def step(self, state: np.ndarray | None, bp: int, us: list[int], ring: bool = True,
             reset: bool = True) -> tuple[np.ndarray, np.ndarray]:
        store = wasmtime.Store(self.engine)
        linker = wasmtime.Linker(self.engine)
        f32 = wasmtime.ValType.f32()
        i32 = wasmtime.ValType.i32()
        linker.define_func("env", "cos_pi_u", wasmtime.FuncType([i32], [f32]),
                           lambda u: math.cos(math.pi * u / 131072.0))
        linker.define_func("env", "sin_pi_u", wasmtime.FuncType([i32], [f32]),
                           lambda u: math.sin(math.pi * u / 131072.0))
        inst = linker.instantiate(store, self.module)
        mem = inst.exports(store)["memory"]
        pages = mem.data_len(store) // 65536
        if pages < PAGES:
            mem.grow(store, PAGES - pages)
        n = 1 << bp
        mem.write(store, (n).to_bytes(4, "little", signed=True), AMPS)
        if state is not None and not reset:
            mem.write(store, np.asarray(state, dtype=np.float32).tobytes(), AMPS + 4)
        mem.write(store, (bp).to_bytes(4, "little", signed=True), OUT)
        mem.write(store, (bp).to_bytes(4, "little", signed=True), ANG)
        mem.write(store, np.asarray(us, dtype=np.int32).tobytes(), ANG + 4)
        fn = inst.exports(store)["qminsky_qmany_evolve"]
        rc = fn(store, AMPS, OUT, bp, bp, ANG, 1 if reset else 0, 1 if ring else 0)
        if rc != bp:
            raise RuntimeError(f"evolve returned {rc}")
        amps = np.frombuffer(mem.read(store, AMPS + 4, AMPS + 4 + 4 * n), dtype=np.float32).copy()
        p = np.frombuffer(mem.read(store, OUT + 4, OUT + 4 + 4 * bp), dtype=np.float32).copy()
        return amps, p


def main() -> int:
    k = Kernel()
    rng = np.random.default_rng(20261212)
    failures = 0
    checks = 0

    def check(name, ok, detail=""):
        nonlocal failures, checks
        checks += 1
        if not ok:
            failures += 1
            print(f"  FAIL {name}  {detail}")

    for bp in range(1, 13):
        for trial in range(2):
            us = [int(x) for x in rng.integers(0, 131072, size=bp)]
            amps, p = k.step(None, bp, us, ring=True, reset=True)
            init = np.zeros(1 << bp)
            init[0] = 1.0
            want = ref_step(init, bp, us, ring=True)
            check(f"amps bp={bp} t={trial}", np.allclose(amps, want, atol=2e-5),
                  f"max diff {np.max(np.abs(amps - want))}")
            check(f"marginals bp={bp} t={trial}", np.allclose(p, marginals(want, bp), atol=2e-5),
                  f"{p} vs {marginals(want, bp)}")
            check(f"norm bp={bp}", abs(float((amps.astype(np.float64) ** 2).sum()) - 1) < 1e-4)
            # carry: second step without reset
            us2 = [int(x) for x in rng.integers(0, 131072, size=bp)]
            amps2, _ = k.step(amps, bp, us2, ring=True, reset=False)
            want2 = ref_step(want, bp, us2, ring=True)
            check(f"carry bp={bp}", np.allclose(amps2, want2, atol=2e-5),
                  f"max diff {np.max(np.abs(amps2 - want2))}")

    # ring=0 must stay a product state; ring=1 must correlate
    us = [int(x) for x in rng.integers(0, 131072, size=8)]
    flat, _ = k.step(None, 8, us, ring=False)
    ent, _ = k.step(None, 8, us, ring=True)
    c_flat = corr_of(flat.astype(np.float64), 8)
    c_ent = corr_of(ent.astype(np.float64), 8)
    check("ring=0 product correlation ~0", c_flat < 1e-5, f"{c_flat}")
    check("ring=1 correlation > 0.1 bit", c_ent > 0.1, f"{c_ent}")
    print(f"  ring=0 corr {c_flat:.6f} · ring=1 corr {c_ent:.6f} · H {entropy(np.abs(flat) ** 2):.4f} -> {entropy(np.abs(ent) ** 2):.4f}")
    check("ring changes the state", float(np.max(np.abs(flat - ent))) > 1e-3)
    check("ring state has real correlation", c_ent - c_flat > 1.0)

    print(f"{checks - failures}/{checks} checks passed")
    print("RESULT OK" if failures == 0 else "RESULT FAIL")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

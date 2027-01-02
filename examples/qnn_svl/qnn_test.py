#!/usr/bin/env python3
"""Differential test: SVL QNN trainer vs the NumPy reference.

The SVL module (qnn.svl) implements the same wide-angle ansatz and reverse-mode
gradients as qnn_backprop.py.  Every case compares the full loss and gradient
vector, not just a scalar summary.
"""
import math
import os
import struct
import sys
import time

import numpy as np
import wasmtime

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(os.path.dirname(HERE)))

from svl.compiler_wasm import compile_file_to_wasm
import qnn_backprop as ref

SRC = open(os.path.join(HERE, "qnn.svl"), encoding="utf-8").read()
ENGINE = wasmtime.Engine()
F64 = wasmtime.ValType.f64


def _bind(linker):
    for name, ft, fn in [
        ("vnp_sqrt", wasmtime.FuncType([F64()], [F64()]), math.sqrt),
        ("vnp_exp", wasmtime.FuncType([F64()], [F64()]), math.exp),
        ("vnp_log", wasmtime.FuncType([F64()], [F64()]), math.log),
        ("vnp_pow", wasmtime.FuncType([F64(), F64()], [F64()]), math.pow),
    ]:
        linker.define_func("env", name, ft, fn)


def _instance():
    wat = compile_file_to_wasm(SRC, export_all=True)
    mod = wasmtime.Module(ENGINE, wasmtime.wat2wasm(wat))
    store = wasmtime.Store(ENGINE)
    linker = wasmtime.Linker(ENGINE)
    _bind(linker)
    inst = linker.instantiate(store, mod)
    return inst.exports(store), store


def _call(exports, store, name, args):
    ptr = exports[name](store, *args)
    mem = exports["memory"]
    n = struct.unpack("<i", bytes(mem.read(store, ptr, ptr + 4)))[0]
    raw = bytes(mem.read(store, ptr + 4, ptr + 4 + 8 * n))
    return list(struct.unpack(f"<{n}d", raw)), n


def _params(kind, k, seed=None):
    n = 2 * ref.Q * ref.LAYERS * k
    if kind == "sin":
        return np.sin(np.arange(n) * 0.7)
    return np.sin(np.arange(n) * 12.9898 + seed * 78.233)


def main():
    exports, store = _instance()
    cases = []
    for k in [1, 2, 4, 8, 16, 32, 64, 100]:
        for y in [0.0, 1.0]:
            cases.append((k, y, "sin", None))
    for k in [1, 2, 4, 8, 16]:
        for seed in [0.0, 1.3, -2.2, 7.7]:
            cases.append((k, 1.0, "rand", seed))
    cases.append((4, 0.5, "rand", 3.3))

    failures = 0
    worst_loss = 0.0
    worst_grad = 0.0
    t0 = time.perf_counter()
    for k, y, kind, seed in cases:
        params = _params(kind, k, seed)
        loss, grad = ref.train_step(params, k, 0.3, -0.4, y)
        if kind == "sin":
            out, n = _call(exports, store, "qnn_run_train", [k, y])
        else:
            out, n = _call(exports, store, "qnn_run_train_r", [k, y, seed])
        expected_len = 2 * ref.Q * ref.LAYERS * k + 1
        if n != expected_len:
            print(f"FAIL k={k} y={y} {kind} seed={seed}: length {n} != {expected_len}")
            failures += 1
            continue
        dloss = abs(out[0] - loss)
        dgrad = float(np.max(np.abs(np.array(out[1:]) - grad)))
        worst_loss = max(worst_loss, dloss)
        worst_grad = max(worst_grad, dgrad)
        ok = dloss < 1e-10 and dgrad < 1e-9
        if not ok:
            failures += 1
        print(
            f"{'PASS' if ok else 'FAIL'} k={k:3d} y={y:.1f} {kind:4s} "
            f"seed={str(seed):4s} lossdiff={dloss:.2e} graddiff={dgrad:.2e}"
        )

    # Finite-difference check of the NumPy reference itself (k=2, one seed).
    k = 2
    params = np.random.default_rng(0).uniform(-0.5, 0.5, 2 * ref.Q * ref.LAYERS * k)
    loss, grad = ref.train_step(params, k, 0.3, -0.4, 1.0)
    eps = 1e-6
    num = np.zeros_like(params)
    for i in range(len(params)):
        pp = params.copy()
        pm = params.copy()
        pp[i] += eps
        pm[i] -= eps
        lp, _ = ref.train_step(pp, k, 0.3, -0.4, 1.0)
        lm, _ = ref.train_step(pm, k, 0.3, -0.4, 1.0)
        num[i] = (lp - lm) / (2 * eps)
    fd_err = float(np.max(np.abs(grad - num)))
    print(f"FD check k=2: max |analytic - numeric| = {fd_err:.2e}")
    if fd_err > 1e-7:
        failures += 1

    elapsed = time.perf_counter() - t0
    print(
        f"\n{len(cases) + 1} checks, {failures} failure(s), "
        f"worst lossdiff={worst_loss:.2e}, worst graddiff={worst_grad:.2e}, "
        f"{elapsed:.2f}s"
    )
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
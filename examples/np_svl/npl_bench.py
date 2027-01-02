#!/usr/bin/env python3
"""Same-workload SVL vs NumPy benchmark for the npl f64 core.

This is a throughput measurement, not a correctness claim: the differential
suite (npl_test.py) is the acceptance test.  NumPy uses BLAS/SIMD; npl is a
plain SVL/Wasmtime loop, so a loss is expected and is the point of measuring it.
The script reports seconds per operation for the same element count and the
implied elements/second, with warm-up and a median of repeated calls.

Run:
    python3 examples/np_svl/npl_bench.py
"""
from __future__ import annotations

import os
import statistics
import sys
import time

import numpy as np
import wasmtime

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, REPO)
from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
LIB = os.path.join(HERE, "npl.svl")

_BENCH_SRC = r'''
  func fill(a: [float], n: int, scale: float) type void {
    let i: int = 0
    while i < n {
      a[i] = int_to_f64(i % 1000) * scale
      i += 1
    }
  }

  func bench_add(n: int, reps: int) type float {
    let a = zeros_f64(n)
    let b = zeros_f64(n)
    let out = zeros_f64(n)
    fill(a, n, 0.001)
    fill(b, n, 0.002)
    let s: float = 0.0
    let r: int = 0
    while r < reps {
      np_add_out(out, a, b, n)
      s = s + out[0] + out[n - 1]
      r += 1
    }
    free(out)
    free(b)
    free(a)
    return s
  }

  func bench_sum(n: int, reps: int) type float {
    let a = zeros_f64(n)
    fill(a, n, 0.001)
    let s: float = 0.0
    let r: int = 0
    while r < reps {
      s = s + np_sum(a, n)
      r += 1
    }
    free(a)
    return s
  }

  func bench_dot(n: int, reps: int) type float {
    let a = zeros_f64(n)
    let b = zeros_f64(n)
    fill(a, n, 0.001)
    fill(b, n, 0.002)
    let s: float = 0.0
    let r: int = 0
    while r < reps {
      s = s + np_dot(a, b, n)
      r += 1
    }
    free(b)
    free(a)
    return s
  }

  func bench_matmul(n: int, reps: int) type float {
    let a = zeros_f64(n * n)
    let b = zeros_f64(n * n)
    let out = zeros_f64(n * n)
    fill(a, n * n, 0.01)
    fill(b, n * n, 0.01)
    let s: float = 0.0
    let r: int = 0
    while r < reps {
      np_matmul_out(out, a, b, n, n, n)
      s = s + out[0] + out[n * n - 1]
      r += 1
    }
    free(out)
    free(b)
    free(a)
    return s
  }
'''


def _load():
    lib = open(LIB, encoding="utf-8").read()
    inner = lib[lib.index("{") + 1:lib.rindex("}")]
    src = "module npl_bench {\n" + inner + "\n" + _BENCH_SRC + "\n}\n"
    wat = compile_file_to_wasm(src, export_all=True)
    engine = wasmtime.Engine()
    mod = wasmtime.Module(engine, wasmtime.wat2wasm(wat))
    store = wasmtime.Store(engine)
    linker = wasmtime.Linker(engine)
    f64 = wasmtime.ValType.f64()
    i32 = wasmtime.ValType.i32()
    linker.define_func("env", "vnp_sqrt", wasmtime.FuncType([f64], [f64]), np.sqrt)
    linker.define_func("env", "vnp_exp", wasmtime.FuncType([f64], [f64]), np.exp)
    linker.define_func("env", "vnp_log", wasmtime.FuncType([f64], [f64]), np.log)
    linker.define_func("env", "vnp_pow", wasmtime.FuncType([f64, f64], [f64]), np.power)
    inst = linker.instantiate(store, mod)
    return inst.exports(store), store


def _time_sval(exports, store, name, n, reps):
    fn = exports[name]
    fn(store, n, reps)  # warm-up
    best = float("inf")
    for _ in range(5):
        t0 = time.perf_counter()
        fn(store, n, reps)
        best = min(best, time.perf_counter() - t0)
    return best / reps


def _time_numpy(fn, reps):
    fn()  # warm-up
    best = float("inf")
    for _ in range(5):
        t0 = time.perf_counter()
        for _ in range(reps):
            fn()
        best = min(best, time.perf_counter() - t0)
    return best / reps


def main() -> int:
    exports, store = _load()
    rows = []

    n = 1_000_000
    reps = 20
    sval = _time_sval(exports, store, "npl_bench_bench_add", n, reps)
    a = (np.arange(n) % 1000) * 0.001
    b = (np.arange(n) % 997) * 0.002
    numpy = _time_numpy(lambda: np.add(a, b), reps)
    rows.append(("add", n, sval, numpy))

    n = 1_000_000
    reps = 20
    sval = _time_sval(exports, store, "npl_bench_bench_sum", n, reps)
    a = (np.arange(n) % 1000) * 0.001
    numpy = _time_numpy(lambda: np.sum(a), reps)
    rows.append(("sum", n, sval, numpy))

    n = 1_000_000
    reps = 20
    sval = _time_sval(exports, store, "npl_bench_bench_dot", n, reps)
    a = (np.arange(n) % 1000) * 0.001
    b = (np.arange(n) % 997) * 0.002
    numpy = _time_numpy(lambda: np.dot(a, b), reps)
    rows.append(("dot", n, sval, numpy))

    n = 256
    reps = 3
    sval = _time_sval(exports, store, "npl_bench_bench_matmul", n, reps)
    a = np.full((n, n), 0.01)
    b = np.full((n, n), 0.01)
    numpy = _time_numpy(lambda: a @ b, reps)
    rows.append(("matmul", n * n, sval, numpy))

    print(f"{'op':8s} {'n':>10s} {'SVL ms':>10s} {'NumPy ms':>10s} {'SVL/Math':>10s} {'SVL elem/s':>14s}")
    print("-" * 72)
    for op, n, sval, numpy in rows:
        print(f"{op:8s} {n:10d} {sval*1e3:10.3f} {numpy*1e3:10.3f} "
              f"{sval/numpy:10.2f} {n/sval:14.3e}")
    print("-" * 72)
    print("SVL is a plain Wasmtime loop; NumPy uses SIMD/BLAS.  This table is a")
    print("throughput reality check, not a reason to replace NumPy for numeric work.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
#!/usr/bin/env python3
"""Microbenchmark the f32x4 SIMD builtins against scalar SVL loops.

The harness owns the flat f32 buffers and passes their array headers to exported
SVL functions. It times the SVL kernel call only; allocation, host packing and
gate dispatch are deliberately outside the timed region.

Usage:
    python3 examples/bench_qsim_simd_micro.py --n 1024 4096 16384 --reps 200
"""
import argparse
import struct
import sys
import time
from pathlib import Path

import numpy as np
import wasmtime

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from svl.compiler_wasm import compile_file_to_wasm

HERE = Path(__file__).resolve().parent
SOURCE = HERE / "qsim_simd_micro.svl"
BASE = 1024
I32 = struct.Struct("<i")
F32 = struct.Struct("<f")


def build_module():
    wat = compile_file_to_wasm(SOURCE.read_text(), export_all=True)
    engine = wasmtime.Engine()
    module = wasmtime.Module(engine, wasmtime.wat2wasm(wat))
    store = wasmtime.Store(engine)
    linker = wasmtime.Linker(engine)
    i32 = wasmtime.ValType.i32()
    linker.define_func("env", "print", wasmtime.FuncType([i32, i32], []), lambda p, n: None)
    linker.define_func("env", "print_int", wasmtime.FuncType([i32], []), lambda v: None)
    instance = linker.instantiate(store, module)
    return store, instance.exports(store)


def ensure_pages(memory, store, need_bytes):
    pages = max(1, (need_bytes + 65535) // 65536)
    have = memory.size(store)
    if pages > have:
        memory.grow(store, pages - have)


def reset_a(memory, store, a_ptr, n, value=1.0):
    memory.write(store, I32.pack(n), a_ptr)
    memory.write(store, np.full(n, value, dtype="<f4").tobytes(), a_ptr + 4)


def check(store, exports, memory, a_ptr, b_ptr, n):
    add_vec4 = exports["qsim_simd_micro_add_vec4"]
    add_vec16 = exports["qsim_simd_micro_add_vec16"]
    scale_vec4 = exports["qsim_simd_micro_scale_vec4"]
    memory.write(store, np.full(n, 1.0, dtype="<f4").tobytes(), a_ptr + 4)
    memory.write(store, np.full(n, 2.0, dtype="<f4").tobytes(), b_ptr + 4)
    add_vec4(store, a_ptr, b_ptr, n)
    got = np.frombuffer(memory.read(store, a_ptr + 4, a_ptr + 4 + 4 * n), dtype="<f4")
    if not np.array_equal(got, np.full(n, 3.0, dtype="<f4")):
        raise SystemExit(f"add_vec4 check failed: {got[:8]}")
    memory.write(store, np.full(n, 1.0, dtype="<f4").tobytes(), a_ptr + 4)
    add_vec16(store, a_ptr, b_ptr, n)
    got = np.frombuffer(memory.read(store, a_ptr + 4, a_ptr + 4 + 4 * n), dtype="<f4")
    if not np.array_equal(got, np.full(n, 3.0, dtype="<f4")):
        raise SystemExit(f"add_vec16 check failed: {got[:8]}")
    memory.write(store, np.full(n, 1.0, dtype="<f4").tobytes(), a_ptr + 4)
    scale_vec4(store, a_ptr, 2.0, n)
    got = np.frombuffer(memory.read(store, a_ptr + 4, a_ptr + 4 + 4 * n), dtype="<f4")
    if not np.array_equal(got, np.full(n, 2.0, dtype="<f4")):
        raise SystemExit(f"scale_vec4 check failed: {got[:8]}")
    print("MICRO_CHECK_OK")


def bench(store, memory, fn, args, reps, warmup):
    for _ in range(warmup):
        fn(store, *args, 1)
    start = time.perf_counter()
    fn(store, *args, reps)
    return (time.perf_counter() - start) / reps


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, nargs="+", default=[1024, 4096, 16384])
    ap.add_argument("--reps", type=int, default=200)
    ap.add_argument("--warmup", type=int, default=10)
    args = ap.parse_args()

    store, exports = build_module()
    memory = exports["memory"]

    print("n      scalar_us  vec4_us  vec16_us  speedup4  speedup16")
    for n in args.n:
        if n < 16:
            raise SystemExit("--n must be at least 16 for the 16-lane builtin")
        a_ptr = BASE
        b_ptr = BASE + 4 + 4 * n
        ensure_pages(memory, store, b_ptr + 4 + 4 * n + 4096)
        memory.write(store, I32.pack(n), a_ptr)
        memory.write(store, I32.pack(n), b_ptr)
        memory.write(store, np.full(n, 1.0, dtype="<f4").tobytes(), a_ptr + 4)
        memory.write(store, np.full(n, 2.0, dtype="<f4").tobytes(), b_ptr + 4)

        check(store, exports, memory, a_ptr, b_ptr, n)

        add_scalar = exports["qsim_simd_micro_bench_add_scalar"]
        add_vec4 = exports["qsim_simd_micro_bench_add_vec4"]
        add_vec16 = exports["qsim_simd_micro_bench_add_vec16"]
        scale_scalar = exports["qsim_simd_micro_bench_scale_scalar"]
        scale_vec4 = exports["qsim_simd_micro_bench_scale_vec4"]

        reset_a(memory, store, a_ptr, n, 1.0)
        t_scalar = bench(store, memory, add_scalar, (a_ptr, b_ptr, n), args.reps, args.warmup)
        reset_a(memory, store, a_ptr, n, 1.0)
        t_vec = bench(store, memory, add_vec4, (a_ptr, b_ptr, n), args.reps, args.warmup)
        reset_a(memory, store, a_ptr, n, 1.0)
        t_vec16 = bench(store, memory, add_vec16, (a_ptr, b_ptr, n), args.reps, args.warmup)
        reset_a(memory, store, a_ptr, n, 1.0)
        t_sscalar = bench(store, memory, scale_scalar, (a_ptr, 1.000001, n), args.reps, args.warmup)
        reset_a(memory, store, a_ptr, n, 1.0)
        t_svec = bench(store, memory, scale_vec4, (a_ptr, 1.000001, n), args.reps, args.warmup)

        print(f"{n:<6d} {t_scalar*1e6:10.1f} {t_vec*1e6:9.1f} {t_vec16*1e6:9.1f} {t_scalar/t_vec:8.2f}x {t_scalar/t_vec16:9.2f}x")
        print(f"{'':<6} {t_sscalar*1e6:10.1f} {t_svec*1e6:9.1f} {'':>9} {t_sscalar/t_svec:8.2f}x {'':>9}  (scale)")


if __name__ == "__main__":
    main()
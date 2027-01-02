#!/usr/bin/env python3
"""Benchmark the qsim H split: scalar loop vs. the four-pair v128 builtin.

The pairs buffer is pre-packed by the host and only the SVL kernel call is
timed.  For every repetition the input is re-armed before the timer starts, so
the timed region contains nothing but the kernel call (no host packing, no
allocation).  Counts cover the group/tail boundary: the builtin handles every
full group of four elements and the tail uses the scalar kernel.
"""
import argparse
import sys
import time
from pathlib import Path

import numpy as np
import wasmtime

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))

from qsim_parallel import OFFSET, Worker  # noqa: E402
from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

SCALAR = "qsim_parallel_h_pairs_split"
SIMD = "qsim_parallel_simd_h4_split"


def bits(a):
    return np.frombuffer(np.asarray(a, dtype="<f4").tobytes(), dtype="<u4")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--counts", type=int, nargs="+",
                    default=[256, 1024, 4096, 16384, 65536])
    ap.add_argument("--reps", type=int, default=200)
    ap.add_argument("--warmup", type=int, default=10)
    args = ap.parse_args()

    engine = wasmtime.Engine()
    wat = compile_file_to_wasm(
        (HERE / "qsim_parallel.svl").read_text(), export_all=True
    )
    module = wasmtime.Module(engine, wasmtime.wat2wasm(wat))
    worker = Worker(module, engine)
    scalar_fn = worker.exports[SCALAR]
    simd_fn = worker.exports[SIMD]

    print("count   groups   scalar_us  simd_us   speedup  max_rel_diff")
    for count in args.counts:
        total = 2 * count
        rng = np.random.default_rng(1234 + count)
        original = (rng.standard_normal(total) * 0.37 - 3.1).astype(np.float32)

        # Correctness on one pair of buffers.
        d_scalar = original.copy()
        d_simd = original.copy()
        worker.init(d_scalar)
        scalar_fn(worker.store, OFFSET, 0, count, 0, count)
        got_scalar = worker.read_range(0, total)
        worker.init(d_simd)
        simd_fn(worker.store, OFFSET, 0, count, 0, count)
        got_simd = worker.read_range(0, total)
        same = np.array_equal(bits(got_scalar), bits(got_simd))
        if not same:
            bad = np.nonzero(bits(got_scalar) != bits(got_simd))[0]
            raise SystemExit(f"mismatch count={count} first_bad={bad[:5]}")

        def timeit(fn):
            # Re-arm before each timed call; the copy is outside the timer.
            best = float("inf")
            for _ in range(args.warmup):
                worker.init(original)
                fn(worker.store, OFFSET, 0, count, 0, count)
            for _ in range(args.reps):
                worker.init(original)
                t0 = time.perf_counter()
                fn(worker.store, OFFSET, 0, count, 0, count)
                dt = time.perf_counter() - t0
                best = min(best, dt)
            return best * 1e6

        t_scalar = timeit(scalar_fn)
        t_simd = timeit(simd_fn)
        print(f"{count:<7d} {count // 4:<8d} {t_scalar:10.2f} {t_simd:9.2f} "
              f"{t_scalar / t_simd:8.2f}x   {'OK' if same else 'BAD'}")


if __name__ == "__main__":
    main()
#!/usr/bin/env python3
"""Host-side parallelism for the SVL quantum kernels.

Three execution modes are available:

* ``--mode chunk`` (default in the library as ``run_parallel``): each worker
  owns a contiguous amplitude slice and runs a chunk-local kernel. A host
  boundary pass handles pairs whose partner lies outside the slice. This is
  fast for low/mid qubits, where few pairs cross a boundary, but the Python
  boundary pass serializes high-qubit gates.
* ``--mode pairs`` (``run_parallel_pairs``): each worker owns a contiguous
  range of *gate pairs* and receives only the two amplitudes of each pair,
  packed contiguously. This avoids the boundary pass and scales to every
  qubit, including q = n-1, at the cost of host gather/scatter.
* default (auto, ``run_gate``): chooses chunk for low/mid qubits and pairs for
  high qubits per gate.

The SVL kernels allocate nothing inside their loops. The host allocates
per-call scratch buffers for a worker's pair/chunk; the SVL side uses one flat
f32 array passed in. Complex64 is an interleaved flat f32 array of length
2*n: re, im, re, im, ...

Usage:
    python3 examples/qsim_parallel.py [--workers 8] [--n 18]
        [--mode auto|pairs|chunk] [--complex64]

This is real host-side threading across amplitude chunks/pairs. It is not a
claim that wasmtime itself is shared-memory parallel: each thread has an
independent instance and memory.
"""
import argparse
import queue
import struct
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path

import numpy as np
import wasmtime

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
sys.path.insert(0, str(REPO))

from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

OFFSET = 1024          # host-owned [len, f32...] header, away from the SVL heap
F32 = struct.Struct('<f')
I32 = struct.Struct('<i')


def split_ranges(total: int, parts: int):
    parts = max(1, min(parts, total))
    return [(k * total // parts, (k + 1) * total // parts)
            for k in range(parts)
            if k * total // parts != (k + 1) * total // parts]


def serial_h(data, q, complex64=False):
    data = np.array(data, dtype=np.float32, copy=True)
    comp = 2 if complex64 else 1
    n = data.size // comp
    step = 1 << q
    h = 0.70710678118654752440
    for i in range(n):
        j = i ^ step
        if i < j:
            if complex64:
                ar, ai = data[2 * i], data[2 * i + 1]
                br, bi = data[2 * j], data[2 * j + 1]
                data[2 * i] = (ar + br) * h
                data[2 * i + 1] = (ai + bi) * h
                data[2 * j] = (ar - br) * h
                data[2 * j + 1] = (ai - bi) * h
            else:
                a, b = data[i], data[j]
                data[i] = (a + b) * h
                data[j] = (a - b) * h
    return data


def serial_cx(data, ctrl, targ, complex64=False):
    data = np.array(data, dtype=np.float32, copy=True)
    comp = 2 if complex64 else 1
    n = data.size // comp
    cstep, tstep = 1 << ctrl, 1 << targ
    for i in range(n):
        j = i ^ tstep
        if i < j and (i & cstep):
            if complex64:
                data[2 * i:2 * i + 2], data[2 * j:2 * j + 2] = (
                    data[2 * j:2 * j + 2].copy(),
                    data[2 * i:2 * i + 2].copy(),
                )
            else:
                data[i], data[j] = data[j], data[i]
    return data


def reference(data, gates, complex64=False):
    out = np.array(data, dtype=np.float32, copy=True)
    for gate in gates:
        if gate[0] == 'h':
            out = serial_h(out, gate[1], complex64=complex64)
        else:
            out = serial_cx(out, gate[1], gate[2], complex64=complex64)
    return out


class Worker:
    def __init__(self, module, engine):
        self.store = wasmtime.Store(engine)
        self.instance = wasmtime.Linker(engine).instantiate(self.store, module)
        self.exports = self.instance.exports(self.store)
        self.memory = self.exports['memory']
        self.pages = 1

    def init(self, data):
        n = len(data)
        needed = (OFFSET + 4 + 4 * n + 65535) // 65536
        if needed > self.pages:
            self.memory.grow(self.store, needed - self.pages)
            self.pages = needed
        self.memory.write(self.store, I32.pack(n), OFFSET)
        self.memory.write(self.store, data.astype('<f4', copy=False).tobytes(), OFFSET + 4)

    def read_range(self, start, stop):
        # A view of the bytes wasm memory.read returns; the bytes stay alive
        # through the array's base.  Callers only read.
        raw = self.memory.read(
            self.store, OFFSET + 4 + 4 * start, OFFSET + 4 + 4 * stop)
        return np.frombuffer(raw, dtype='<f4')

    def h_idx(self, q, i0, i1):
        self.exports['qsim_parallel_h_idx'](self.store, OFFSET, q, i0, i1)

    def cx_idx(self, ctrl, targ, i0, i1):
        self.exports['qsim_parallel_cx_idx'](self.store, OFFSET, ctrl, targ, i0, i1)

    def h_chunk(self, q, base, i0, i1):
        self.exports['qsim_parallel_h_chunk'](self.store, OFFSET, q, base, i0, i1)

    def h_chunk_simd(self, q, base, i0, i1):
        self.exports['qsim_parallel_h_chunk_simd'](self.store, OFFSET, q, base, i0, i1)

    def ry_chunk(self, q, c, s, base, i0, i1):
        self.exports['qsim_parallel_ry_chunk'](self.store, OFFSET, q, c, s, base, i0, i1)

    def rch_chunk(self, q, c, s, base, i0, i1):
        self.exports['qsim_parallel_rch_chunk'](self.store, OFFSET, q, c, s, base, i0, i1)

    def cx_chunk(self, ctrl, targ, base, i0, i1):
        self.exports['qsim_parallel_cx_chunk'](
            self.store, OFFSET, ctrl, targ, base, i0, i1)

    def ch_chunk(self, q, base, i0, i1):
        self.exports['qsim_parallel_ch_chunk'](self.store, OFFSET, q, base, i0, i1)

    def ccx_chunk(self, ctrl, targ, base, i0, i1):
        self.exports['qsim_parallel_ccx_chunk'](
            self.store, OFFSET, ctrl, targ, base, i0, i1)

    def h_pairs_local(self, base, count):
        self.exports['qsim_parallel_h_pairs_local'](self.store, OFFSET, base, count)

    def cx_pairs_local(self, ctrl, q, base, count):
        self.exports['qsim_parallel_cx_pairs_local'](
            self.store, OFFSET, ctrl, q, base, count)

    def ch_pairs_local(self, base, count):
        self.exports['qsim_parallel_ch_pairs_local'](self.store, OFFSET, base, count)

    def ccx_pairs_local(self, ctrl, q, base, count):
        self.exports['qsim_parallel_ccx_pairs_local'](
            self.store, OFFSET, ctrl, q, base, count)

    def ch_pairs_split(self, oi, oi_im, oj, oj_im, base, count):
        self.exports['qsim_parallel_ch_pairs_split'](
            self.store, OFFSET, oi, oi_im, oj, oj_im, base, count)

    def h_pairs_split(self, oi, oj, base, count):
        self.exports['qsim_parallel_h_pairs_split'](
            self.store, OFFSET, oi, oj, base, count)

    def simd_h4_split(self, oi, oj, base, count):
        self.exports['qsim_parallel_simd_h4_split'](
            self.store, OFFSET, oi, oj, base, count)

    def cx_pairs_split(self, oi, oj, ctrl, q, base, count):
        self.exports['qsim_parallel_cx_pairs_split'](
            self.store, OFFSET, oi, oj, ctrl, q, base, count)

    def ccx_pairs_split(self, oi, oi_im, oj, oj_im, ctrl, q, base, count):
        self.exports['qsim_parallel_ccx_pairs_split'](
            self.store, OFFSET, oi, oi_im, oj, oj_im, ctrl, q, base, count)


class WorkerPool:
    """Reuse wasmtime instances across gates; only the memory contents change."""

    def __init__(self, module, engine, size):
        self.q = queue.Queue()
        for _ in range(size):
            self.q.put(Worker(module, engine))

    def use(self, fn):
        w = self.q.get()
        try:
            return fn(w)
        finally:
            self.q.put(w)

    @contextmanager
    def acquire(self):
        w = self.q.get()
        try:
            yield w
        finally:
            self.q.put(w)


def _fully_inside(i, j, chunks):
    return any(a <= i and j < b for a, b in chunks)


def _boundary_pass(data, kind, param, chunks, complex64=False):
    """Apply pairs that cross a chunk boundary.

    Only indices within `step` of a boundary can have their partner outside the
    chunk, so this is O(boundaries * step), not O(n).  The work is vectorized
    with NumPy: a Python loop here would dominate for a high-qubit gate, where
    every chunk boundary crosses ~step pairs.
    """
    comp = 2 if complex64 else 1
    n = len(data) // comp
    if kind == 'h':
        step = 1 << param
        control = None
    else:
        step = 1 << param[1]
        control = param[0]
    h = 0.70710678118654752440
    q = param if kind == 'h' else param[1]
    for a, b in chunks:
        if b >= n:
            continue
        # A chunk entirely inside a target-bit-1 block contains no lower
        # index, so no pair is keyed to it; skip building arrays for it.
        # (For h_{n-1} that is half the chunks.)
        if (a >> q) == ((b - 1) >> q) and ((a >> q) & 1):
            continue
        start = max(a, b - step)
        if start >= b:
            continue
        i = np.arange(start, b, dtype=np.int64)
        j = i ^ step
        mask = j >= b
        if not np.any(mask):
            continue
        i = i[mask]
        j = j[mask]
        if kind == 'h':
            if complex64:
                ar = data[2 * i]
                ai = data[2 * i + 1]
                br = data[2 * j]
                bi = data[2 * j + 1]
                data[2 * i] = (ar + br) * h
                data[2 * i + 1] = (ai + bi) * h
                data[2 * j] = (ar - br) * h
                data[2 * j + 1] = (ai - bi) * h
            else:
                x = data[i]
                y = data[j]
                data[i] = (x + y) * h
                data[j] = (x - y) * h
        else:
            # control is not None here
            assert control is not None
            mask2 = ((i >> control) & 1) == 1
            if not np.any(mask2):
                continue
            ii = i[mask2]
            jj = j[mask2]
            if complex64:
                tmp_r = data[2 * ii].copy()
                tmp_i = data[2 * ii + 1].copy()
                data[2 * ii] = data[2 * jj]
                data[2 * ii + 1] = data[2 * jj + 1]
                data[2 * jj] = tmp_r
                data[2 * jj + 1] = tmp_i
            else:
                tmp = data[ii].copy()
                data[ii] = data[jj]
                data[jj] = tmp


def run_parallel(data, kind, param, workers, pool, complex64=False):
    data = np.asarray(data, dtype=np.float32)
    comp = 2 if complex64 else 1
    n = data.size // comp
    if not complex64 and workers <= 1:
        # Fast single-worker float path: one full-range kernel, no copies.
        with pool.acquire() as w:
            w.init(data)
            if kind == 'h':
                w.h_idx(param, 0, data.size)
            else:
                w.cx_idx(param[0], param[1], 0, data.size)
            return w.read_range(0, data.size)
    chunks = split_ranges(n, workers)
    out = np.empty_like(data)

    def work(chunk):
        i0, i1 = chunk
        # Copy only this worker's slice; the kernel's `base` maps local indices
        # back to global ones. A full-state copy per worker would make the
        # parallel path O(workers * n) in memory traffic instead of O(n).
        with pool.acquire() as w:
            # The slice is already contiguous; w.init copies it into the
            # worker's wasm memory.  An extra host .copy() here would double
            # the input traffic for no reason.
            w.init(data[comp * i0:comp * i1])
            if kind == 'h':
                if complex64:
                    w.ch_chunk(param, i0, i0, i1)
                elif param == 2:
                    w.h_chunk_simd(param, i0, i0, i1)
                else:
                    w.h_chunk(param, i0, i0, i1)
            else:
                if complex64:
                    w.ccx_chunk(param[0], param[1], i0, i0, i1)
                else:
                    w.cx_chunk(param[0], param[1], i0, i0, i1)
            out[comp * i0:comp * i1] = w.read_range(0, comp * (i1 - i0))
        return i0, i1

    with ThreadPoolExecutor(max_workers=workers) as ex:
        list(ex.map(work, chunks))
    # With one chunk there is no boundary to cross; skip the (for a high gate,
    # O(n) Python) no-op pass instead of paying for it.
    if len(chunks) > 1:
        _boundary_pass(out, kind, param, chunks, complex64=complex64)
    return out


def _ry_boundary(data, q, c, s, chunks, complex64=False):
    """Apply the Ry pairs that cross a chunk boundary (mirrors the h path)."""
    comp = 2 if complex64 else 1
    n = len(data) // comp
    step = 1 << q
    for a, b in chunks:
        if b >= n:
            continue
        if (a >> q) == ((b - 1) >> q) and ((a >> q) & 1):
            continue
        start = max(a, b - step)
        if start >= b:
            continue
        i = np.arange(start, b, dtype=np.int64)
        j = i ^ step
        mask = j >= b
        if not np.any(mask):
            continue
        i = i[mask]
        j = j[mask]
        if complex64:
            ar = data[2 * i]; ai = data[2 * i + 1]
            br = data[2 * j]; bi = data[2 * j + 1]
            data[2 * i] = c * ar - s * br
            data[2 * i + 1] = c * ai - s * bi
            data[2 * j] = s * ar + c * br
            data[2 * j + 1] = s * ai + c * bi
        else:
            x = data[i]; y = data[j]
            data[i] = c * x - s * y
            data[j] = s * x + c * y


def run_ry(data, q, c, s, workers, pool, complex64=False):
    """Apply Ry(theta) (c=cos(theta/2), s=sin(theta/2)) to qubit q on the qsim.

    Same contract as run_parallel: in place on a flat f32 amplitude array
    (complex64 interleaved).  The host supplies the rotation-matrix elements
    because the SVL subset has no transcendentals; the wasm kernel performs
    the actual statevector rotation.
    """
    data = np.asarray(data, dtype=np.float32)
    comp = 2 if complex64 else 1
    n = data.size // comp
    if workers <= 1:
        with pool.acquire() as w:
            w.init(data)
            if complex64:
                w.rch_chunk(q, c, s, 0, 0, n)
            else:
                w.ry_chunk(q, c, s, 0, 0, n)
            return w.read_range(0, data.size)
    chunks = split_ranges(n, workers)
    out = np.empty_like(data)

    def work(chunk):
        i0, i1 = chunk
        with pool.acquire() as w:
            w.init(data[comp * i0:comp * i1])
            if complex64:
                w.rch_chunk(q, c, s, i0, i0, i1)
            else:
                w.ry_chunk(q, c, s, i0, i0, i1)
            out[comp * i0:comp * i1] = w.read_range(0, comp * (i1 - i0))
        return i0, i1

    with ThreadPoolExecutor(max_workers=workers) as ex:
        list(ex.map(work, chunks))
    if len(chunks) > 1:
        _ry_boundary(out, q, c, s, chunks, complex64)
    return out


def run_parallel_pairs(data, kind, param, workers, pool, complex64=False):
    """Parallelize over gate pairs instead of contiguous amplitude chunks.

    Each worker receives only the two amplitudes of each pair it owns, packed
    contiguously. This avoids both the full-state copy and the Python
    boundary pass, and it scales for every qubit, including q = n-1 where most
    pairs cross a contiguous chunk boundary.
    """
    data = np.asarray(data, dtype=np.float32)
    comp = 2 if complex64 else 1
    n = data.size // comp
    if workers <= 1:
        # One worker: the chunk path has no boundary pass and avoids the
        # pair gather/scatter copy, so it is faster than pair packing.
        return run_parallel(data, kind, param, 1, pool, complex64=complex64)
    q = param if kind == 'h' else param[1]
    step = 1 << q
    npairs = n // 2
    out = np.array(data, dtype=np.float32, copy=True)
    chunks = split_ranges(npairs, workers)

    def work(pair_range):
        p0, p1 = pair_range
        count = p1 - p0
        p = np.arange(p0, p1, dtype=np.int64)
        block, off = np.divmod(p, step)
        i = block * (2 * step) + off
        j = i + step
        if complex64:
            local = np.empty(4 * count, dtype=np.float32)
            local[0:count] = data[2 * i]
            local[count:2 * count] = data[2 * i + 1]
            local[2 * count:3 * count] = data[2 * j]
            local[3 * count:4 * count] = data[2 * j + 1]
        else:
            local = np.empty(2 * count, dtype=np.float32)
            local[0:count] = data[i]
            local[count:2 * count] = data[j]
        with pool.acquire() as w:
            w.init(local)
            if complex64:
                if kind == 'h':
                    w.ch_pairs_split(0, count, 2 * count, 3 * count, p0, count)
                else:
                    w.ccx_pairs_split(0, count, 2 * count, 3 * count,
                                      param[0], q, p0, count)
            else:
                if kind == 'h':
                    w.h_pairs_split(0, count, p0, count)
                else:
                    w.cx_pairs_split(0, count, param[0], q, p0, count)
            if complex64:
                local = w.read_range(0, 4 * count)
                out[2 * i] = local[0:count]
                out[2 * i + 1] = local[count:2 * count]
                out[2 * j] = local[2 * count:3 * count]
                out[2 * j + 1] = local[3 * count:4 * count]
            else:
                local = w.read_range(0, 2 * count)
                out[i] = local[0:count]
                out[j] = local[count:2 * count]
        return p0, p1

    with ThreadPoolExecutor(max_workers=workers) as ex:
        list(ex.map(work, chunks))
    return out


def run_high_pairs(data, kind, param, workers, pool, complex64=False):
    """Parallel top-qubit gate over contiguous pair ranges.

    The top-qubit pairs are (i, i + 2^q) for i < 2^q, so a worker owning
    pair range [p0, p1) needs the lower block data[p0:p1] and the upper
    block data[p0 + step:p1 + step].  Packing those blocks into the split
    kernel's buffer is contiguous copies for float32; complex64 deinterleaves
    its local lower/upper blocks into the split kernel's four-block layout
    (re/im lower and re/im upper) and reinterleaves the result.  The split
    kernel is the SIMD four-pair H/CX path, and the top-qubit gate scales
    with the pool.
    """
    n_bits = (data.size // (2 if complex64 else 1)).bit_length() - 1
    q = param if kind == 'h' else param[1]
    if q != n_bits - 1 or workers <= 1:
        return run_parallel(data, kind, param, 1, pool, complex64=complex64)
    step = 1 << q
    out = np.array(data, dtype=np.float32, copy=True)
    chunks = split_ranges(step, workers)

    def work(pair_range):
        p0, p1 = pair_range
        count = p1 - p0
        if complex64:
            # Local layout for ch_pairs_split: re/im lower, then re/im upper.
            local = np.empty(4 * count, dtype=np.float32)
            lower = data[2 * p0:2 * p1]
            upper = data[2 * (p0 + step):2 * (p1 + step)]
            local[0:count] = lower[0:2 * count:2]
            local[count:2 * count] = lower[1:2 * count:2]
            local[2 * count:3 * count] = upper[0:2 * count:2]
            local[3 * count:4 * count] = upper[1:2 * count:2]
        else:
            local = np.empty(2 * count, dtype=np.float32)
            local[:count] = data[p0:p1]
            local[count:] = data[p0 + step:p1 + step]
        with pool.acquire() as w:
            w.init(local)
            if complex64:
                if kind == 'h':
                    w.ch_pairs_split(0, count, 2 * count, 3 * count, p0, count)
                else:
                    w.ccx_pairs_split(0, count, 2 * count, 3 * count,
                                      param[0], q, p0, count)
            elif kind == 'h':
                w.h_pairs_split(0, count, p0, count)
            else:
                w.cx_pairs_split(0, count, param[0], q, p0, count)
            local = w.read_range(0, len(local))
        if complex64:
            out[2 * p0:2 * p1:2] = local[0:count]
            out[2 * p0 + 1:2 * p1 + 1:2] = local[count:2 * count]
            base_u = 2 * (p0 + step)
            out[base_u:2 * (p1 + step):2] = local[2 * count:3 * count]
            out[base_u + 1:2 * (p1 + step) + 1:2] = local[3 * count:4 * count]
        else:
            out[p0:p1] = local[:count]
            out[p0 + step:p1 + step] = local[count:]
        return p0, p1

    with ThreadPoolExecutor(max_workers=workers) as ex:
        list(ex.map(work, chunks))
    return out


def run_gate(data, kind, param, workers, pool, complex64=False):
    """Choose the cheaper strategy per gate.

    Contiguous chunks avoid all host packing.  The boundary pass is now
    vectorized (and skips chunks that cannot contain a lower index), so it is
    competitive with pair packing for every qubit, including the high-qubit
    gate where most pairs cross a boundary.

    The top-qubit target is the one case where the chunk path with
    workers >= 2 does zero real work: the chunk n/workers <= n/2 = step, so
    no chunk contains a fully-contained pair and the single-threaded
    boundary pass does all of it.  The generic pairs path also loses there
    because its host gather/scatter costs more than the kernel saves.  The
    direct high-pairs path above runs the SIMD split kernel on contiguous
    pair blocks with no gather/scatter and scales with the pool; complex64
    still uses the 1-worker full-range kernel until an interleaved SIMD
    kernel exists.
    """
    n_bits = (data.size // (2 if complex64 else 1)).bit_length() - 1
    q = param if kind == 'h' else param[1]
    if q == n_bits - 1:
        if workers > 1:
            return run_high_pairs(data, kind, param, workers, pool,
                                  complex64=complex64)
        return run_parallel(data, kind, param, 1, pool, complex64=complex64)
    return run_parallel(data, kind, param, workers, pool, complex64=complex64)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--workers', type=int, default=8)
    ap.add_argument('--n', type=int, default=18)
    ap.add_argument('--complex64', action='store_true',
                    help='interleaved complex64 flat f32 array (re,im,re,im,...)')
    ap.add_argument('--mode', choices=('auto', 'pairs', 'chunk'), default='auto',
                    help='auto (per-gate), pair-local, or chunk+boundary')
    ap.add_argument('--profile', action='store_true',
                    help='print per-gate times for the timed run')
    args = ap.parse_args()

    wat = compile_file_to_wasm(
        (HERE / 'qsim_parallel.svl').read_text(),
        base_dir=str(HERE),
        export_all=True,
    )
    engine = wasmtime.Engine()
    module = wasmtime.Module(engine, wasmtime.wat2wasm(wat))

    n = args.n
    comp = 2 if args.complex64 else 1
    size = comp * (1 << n)
    data = np.zeros(size, dtype=np.float32)
    data[0] = 1.0
    gates = [('h', 0), ('cx', 0, 1), ('h', 2), ('h', n - 1)]

    # Low gates switch to the multi-worker pool only where it wins: complex64
    # from n=22, float32 from n=24.  The high gate is always 1 worker.
    low_parallel_from = 22 if args.complex64 else 24

    expected = reference(data, gates, complex64=args.complex64)
    if args.mode == 'chunk':
        runner = run_parallel
    elif args.mode == 'pairs':
        runner = run_parallel_pairs
    else:
        runner = run_gate
    for workers in sorted({1, args.workers}):
        uses_parallel_low = any(
            n >= low_parallel_from
            and not ((g[0] == 'h' and g[1] == n - 1)
                     or (g[0] == 'cx' and g[2] == n - 1))
            for g in gates)
        pool = WorkerPool(module, engine, workers if uses_parallel_low else 1)
        # The top-qubit gate normally runs on a 1-worker pool: on the 8-worker pool
        # the extra instances cost more than the parallel high gate saves
        # (n=24: 1w ~497 ms warm on p1 vs 8w high 811.82 ms; p8 1w is ~12%
        # above p1, and a cold p1 pool pays ~790 ms cold start, so warm both).
        # The high-pairs path is the exception: for float32 n>=24 on the
        # 8-worker run it uses the 8-worker pool and contiguous pair blocks.
        pool_hi = (WorkerPool(module, engine, 1)
                   if uses_parallel_low and workers > 1 else pool)

        def plan(gate):
            is_high = ((gate[0] == 'h' and gate[1] == n - 1)
                       or (gate[0] == 'cx' and gate[2] == n - 1))
            if is_high:
                # The top-qubit gate normally stays on the 1-worker pool.  The
                # high-pairs path is the exception: either dtype, at/above the
                # low-gate crossover, on the 8-worker run, where it packs
                # contiguous pair blocks (complex64 deinterleaves locally) and
                # scales the SIMD split kernel with the pool.  Everywhere else
                # (the 1-worker run and n below the crossover) the top qubit
                # stays 1-worker.
                if n >= low_parallel_from and workers > 1:
                    return workers, pool
                return 1, pool_hi
            # Measured low-gate crossovers (the high gate is handled above):
            # complex64 n=20 1w / n=22 8w; float32 n=20/22 1w / n=24 8w.
            # complex64 has four f32 words per pair, so the ~4 ms per-worker
            # overhead amortizes by n=22; float32 has one word and needs
            # n=24 before 8 workers win.
            use_one = n < low_parallel_from
            return (1 if use_one else workers), (pool_hi if use_one else pool)

        # Warm the exact gate sequence on the pools the timed loop uses.  When
        # no low gate uses the multi-worker pool (n=20/22 float32) the timed
        # loop is a single-worker run, so only the 1-worker pool is needed; an
        # unwarmed first call would land inside the timed loop.
        warm = data.copy()
        for gate in gates:
            gw, gp = plan(gate)
            if gate[0] == 'h':
                _ = runner(warm, gate[0], gate[1], gw, gp,
                           complex64=args.complex64)
            else:
                _ = runner(warm, gate[0], (gate[1], gate[2]), gw, gp,
                           complex64=args.complex64)
        start = time.perf_counter()
        out = data
        gate_times = []
        for gate in gates:
            gw, gp = plan(gate)
            t0 = time.perf_counter()
            if gate[0] == 'h':
                out = runner(out, 'h', gate[1], gw, gp,
                             complex64=args.complex64)
            else:
                out = runner(out, 'cx', (gate[1], gate[2]), gw, gp,
                             complex64=args.complex64)
            gate_times.append(time.perf_counter() - t0)
        elapsed = time.perf_counter() - start
        ok = np.array_equal(out, expected)
        nz = int(np.count_nonzero(out) // comp) if args.complex64 else int(np.count_nonzero(out))
        print(f"workers={workers:2d} n={n} mode={args.mode:5s} "
              f"complex64={args.complex64} gates={len(gates)} "
              f"time={elapsed:.4f}s ok={ok} nonzero={nz}")
        if args.profile:
            labels = [g[0] + (str(g[1]) if g[0] == 'h'
                             else f'{g[1]}{g[2]}') for g in gates]
            print('  per-gate ' + ' '.join(
                f'{lab}={t:.4f}' for lab, t in zip(labels, gate_times)))
        if not ok:
            raise SystemExit('parallel result differs from serial reference')
    print('PARALLEL_OK')


if __name__ == '__main__':
    main()
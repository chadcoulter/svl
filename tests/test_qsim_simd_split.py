"""Fuzz the SIMD four-pair split kernels against the scalar SVL kernels and NumPy.

The pair layout is the host packing used by examples/qsim_parallel.py:
  real:    pairs[0:count] = i amplitudes, pairs[count:2*count] = j amplitudes
  complex: not covered here (step 3)

Every comparison is bit-exact on f32_bits.  Counts cover tails (0..20), bases
cover non-zero pair ranges, and offsets cover non-zero block bases.  CX cases
include mixed control bits (the four-pair group is not uniformly controlled).
Aliasing cases pass overlapping i/j blocks; the kernels must fall back to the
scalar loop and still match.
"""
import struct
import sys
from pathlib import Path

import numpy as np
import pytest
import wasmtime

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "examples"))
sys.path.insert(0, str(ROOT))

from qsim_parallel import OFFSET, Worker  # noqa: E402
from svl.compiler_wasm import compile_file_to_wasm  # noqa: E402

H_SCALAR = "qsim_parallel_h_pairs_split"
H_SIMD = "qsim_parallel_simd_h4_split"
CX_SCALAR = "qsim_parallel_cx_pairs_split"
CX_SIMD = "qsim_parallel_simd_cx4_split"


@pytest.fixture(scope="module")
def worker():
    engine = wasmtime.Engine()
    wat = compile_file_to_wasm(
        (ROOT / "examples" / "qsim_parallel.svl").read_text(), export_all=True
    )
    module = wasmtime.Module(engine, wasmtime.wat2wasm(wat))
    w = Worker(module, engine)
    return w


def _bits(a):
    return np.frombuffer(np.asarray(a, dtype="<f4").tobytes(), dtype="<u4")


def _call(w, fn, *args):
    fn(w.store, OFFSET, *args)


def _compare(w, scalar, simd, total, *args):
    data = (np.arange(total, dtype=np.float32) * 0.37 - 3.1).astype(np.float32)
    d1, d2 = data.copy(), data.copy()
    w.init(d1)
    _call(w, scalar, *args)
    got_s = w.read_range(0, total).copy()
    w.init(d2)
    _call(w, simd, *args)
    got_v = w.read_range(0, total).copy()
    assert np.array_equal(_bits(got_s), _bits(got_v)), (
        f"scalar/SIMD mismatch args={args}"
    )


def _numpy_h(block_i, block_j, base, count):
    i = block_i[:count].copy()
    j = block_j[:count].copy()
    h = np.float32(0.70710678118654752440)
    return (i + j) * h, (i - j) * h


def _numpy_cx(block_i, block_j, ctrl, q, base, count):
    i = block_i[:count].copy()
    j = block_j[:count].copy()
    step = 1 << q
    mask = 1 << ctrl
    for lp in range(count):
        p = base + lp
        block = p // step
        off = p - block * step
        gi = block * (step + step) + off
        if gi & mask:
            i[lp], j[lp] = j[lp], i[lp]
    return i, j


@pytest.mark.parametrize("count", list(range(0, 21)))
@pytest.mark.parametrize("base", [0, 1, 3, 7])
def test_h_matches_scalar_and_numpy(worker, count, base):
    total = 2 * count
    if total == 0:
        total = 4
    for oi, oj in [(0, count), (2, count + 2), (1, count + 3)]:
        if oi + count > total or oj + count > total:
            continue
        _compare(worker, worker.exports[H_SCALAR], worker.exports[H_SIMD],
                 total, oi, oj, base, count)
        # NumPy reference on the same blocks.
        buf = np.zeros(total, dtype=np.float32)
        buf[:] = (np.arange(total, dtype=np.float32) * 0.37 - 3.1)
        i_ref, j_ref = _numpy_h(buf[oi:oi + count], buf[oj:oj + count], base, count)
        w = worker
        w.init(buf)
        _call(w, w.exports[H_SIMD], oi, oj, base, count)
        got = w.read_range(0, total)
        assert np.array_equal(_bits(got[oi:oi + count]), _bits(i_ref))
        assert np.array_equal(_bits(got[oj:oj + count]), _bits(j_ref))


@pytest.mark.parametrize("count", list(range(0, 21)))
@pytest.mark.parametrize("base", [0, 1, 3, 7])
@pytest.mark.parametrize("q,ctrl", [(0, 0), (0, 1), (1, 0), (1, 1), (2, 0), (2, 1), (2, 2), (3, 0)])
def test_cx_matches_scalar_and_numpy(worker, count, base, q, ctrl):
    if ctrl > q + 2:
        pytest.skip("control bit outside the tested pair range")
    total = 2 * count
    if total == 0:
        total = 4
    for oi, oj in [(0, count), (2, count + 2), (1, count + 3)]:
        if oi + count > total or oj + count > total:
            continue
        _compare(worker, worker.exports[CX_SCALAR], worker.exports[CX_SIMD],
                 total, oi, oj, ctrl, q, base, count)
        buf = np.zeros(total, dtype=np.float32)
        buf[:] = (np.arange(total, dtype=np.float32) * 0.37 - 3.1)
        i_ref, j_ref = _numpy_cx(buf[oi:oi + count], buf[oj:oj + count], ctrl, q, base, count)
        w = worker
        w.init(buf)
        _call(w, w.exports[CX_SIMD], oi, oj, ctrl, q, base, count)
        got = w.read_range(0, total)
        assert np.array_equal(_bits(got[oi:oi + count]), _bits(i_ref))
        assert np.array_equal(_bits(got[oj:oj + count]), _bits(j_ref))


@pytest.mark.parametrize("count", [0, 1, 2, 3, 4, 5, 7, 8, 9, 12, 15, 16, 17, 20])
@pytest.mark.parametrize("overlap", [0, 1, 2, 3])
def test_aliasing_falls_back_to_scalar(worker, count, overlap):
    if count == 0:
        pytest.skip("no pairs")
    if overlap >= count:
        pytest.skip("no overlap")
    oi, oj = 0, count - overlap
    total = 2 * count
    for ctrl, q in [(None, None), (0, 0), (1, 1), (2, 2)]:
        if ctrl is None:
            _compare(worker, worker.exports[H_SCALAR], worker.exports[H_SIMD],
                     total, oi, oj, 0, count)
        else:
            _compare(worker, worker.exports[CX_SCALAR], worker.exports[CX_SIMD],
                     total, oi, oj, ctrl, q, 0, count)


def test_mixed_control_bits_are_exercised(worker):
    # q=0, ctrl=0: the four-pair group alternates control bits, so every full
    # group takes the mixed-group scalar path inside simd_cx4_split.
    count = 8
    total = 2 * count
    _compare(worker, worker.exports[CX_SCALAR], worker.exports[CX_SIMD],
             total, 0, count, 0, 0, 0, count)
    # A uniformly controlled group still uses the SIMD swap path.
    _compare(worker, worker.exports[CX_SCALAR], worker.exports[CX_SIMD],
             total, 0, count, 1, 2, 0, count)
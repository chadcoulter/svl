"""The batched single-call qsim: one wasm call for bp rotations + marginals.

The batched kernel (examples/qminsky_qsim_batch.svl) applies all bp Ry gates
and all marginal scans inside one wasm call, with the host supplying the
state and output buffers.  It must agree with:

  * a float64 numpy reference for the same 2^bp statevector (bits and values),
  * the 129-entry table that the register machine actually uses (within the
    table's own interpolation band, with no confident bit flips), and
  * the old per-gate driver path, only to be faster, not slower.

The last test pins the layout bug that would otherwise hide: the SVL runtime
rewrites the buffer length headers on entry, so a host that caches a layout
for a smaller bp and later asks for a larger one traps on the bounds check.
"""
import sys
from pathlib import Path

import numpy as np
import pytest

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))
sys.path.insert(0, str(REPO / "examples"))

from examples.qminsky_qsim_batch import BatchQSim, numpy_marginals  # noqa: E402
from examples.qminsky_qsim_scale import (  # noqa: E402
    BAND,
    bit_stats,
    stream_ps,
    time_per_call,
)
from examples.qminsky_through_qsim import make_pool, qsim_branch_probs, shift_i  # noqa: E402

CTR, CTL, REG = [0, 0, 5, 0], [0, 0, 2, 0], 2
SH = shift_i(CTR[REG], CTL[REG])


@pytest.fixture(scope="module")
def batched():
    return BatchQSim(bp_max=20)


@pytest.fixture(scope="module")
def table():
    from examples.qminsky_through_qsim import load_table

    return load_table()


def test_matches_float64_reference(batched):
    worst = 0.0
    for bp in (8, 12, 16, 20):
        for sd in (42, 43, 44):
            got = batched.probabilities(bp, SH, sd)
            ref = numpy_marginals(bp, SH, sd)
            assert len(got) == bp
            worst = max(worst, float(np.max(np.abs(got - ref))))
    assert worst < 1e-5, worst


def test_matches_table_within_band(batched, table):
    total = flips = confident = 0
    for bp in (4, 6, 8, 10, 12, 14):
        for sd in range(42, 48):
            rows = stream_ps(table, CTR, CTL, REG, bp, sd)
            p = batched.probabilities(bp, SH, sd)
            for r, q in zip(rows, p):
                p_t, thr, bit = r[2], r[3], r[4]
                d = abs(p_t - int(round(float(q) * 10000.0)))
                total += 1
                if d > BAND and abs(p_t - thr * 10000.0 / 4096.0) > BAND:
                    confident += 1
                if (1 if thr < float(q) * 4096 else 0) != bit:
                    flips += 1
    assert confident == 0, confident
    assert flips <= total // 100, (flips, total)


def test_large_n_bit_distribution(batched, table):
    n = 1500
    bits_t, bits_b = [], []
    for i in range(n):
        sd = 987654321 + i
        rows = stream_ps(table, CTR, CTL, REG, 12, sd)
        p = batched.probabilities(12, SH, sd)
        for r, q in zip(rows, p):
            bits_t.append(r[4])
            bits_b.append(1 if r[3] < float(q) * 4096 else 0)
    st, sb = bit_stats(bits_t), bit_stats(bits_b)
    assert st["ones"] - sb["ones"] <= max(32, n * 12 // 200)
    assert abs(st["runs_z"] - sb["runs_z"]) < 0.25
    assert sb["lag1_corr"] < 0.02


def test_larger_bp_after_smaller_bp(batched):
    """Regression: the runtime rewrites the length headers; the host must too."""
    small = batched.probabilities(14, SH, 7)
    big = batched.probabilities(20, SH, 7)
    assert len(big) == 20
    # Later qubits cannot change qubit 0's reduced state; fp scan order may
    # differ slightly between 2^14 and 2^19 terms.
    assert abs(float(big[0]) - float(small[0])) < 1e-4
    # A third call at the smaller size must still work and match the first.
    again = batched.probabilities(14, SH, 7)
    assert np.allclose(again, small)


def test_batched_beats_old_per_gate_path(batched, table):
    pool = make_pool(1)
    rows = stream_ps(table, CTR, CTL, REG, 12, 42)
    us = [r[1] for r in rows]

    def old():
        return qsim_branch_probs(pool, us, workers=1)

    t_old = time_per_call(old, reps=5, warmup=2)
    t_new = batched.time_candidate(12, SH, 42, nmeas=12, reps=15, warmup=2)
    assert t_old > 1.5 * t_new, (t_old, t_new)
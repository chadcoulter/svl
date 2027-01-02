"""The qminsky Q-seeding qsim path: table <-> SVL kernel <-> multi-qubit qsim.

Three implementations of p(u) = cos^2(pi*u) must agree:

  T  table   the 129-entry fixed-point table + interpolation (ground truth)
  S  SVL     the compiled photonic_qminsky_qsim.svl kernel (f32 Ry, host sin/cos)
  Q  qsim    the Python driver's multi-qubit statevector (2^bp qubits, one Ry)

The table's piecewise-linear interpolation has a documented bound of ~2.6
Q10000 (~0.00026 in probability), so agreement is asserted to 3 Q10000 and a
branch bit may differ only inside that band.  Confident branches (|p - thr| >
BAND) must never flip.

The cost test pins the scaling claim: Q evaluates a 2^bp statevector for bp
independent marginals, so it is orders of magnitude slower per branch than T.
"""
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))
sys.path.insert(0, str(REPO / "examples"))

import examples.qminsky_qsim_scale as sc  # noqa: E402

BAND = sc.BAND


@pytest.fixture(scope="module")
def table():
    return sc.qm.load_table()


@pytest.fixture(scope="module")
def svl():
    return sc.SvlQsim()


@pytest.fixture(scope="module")
def pool():
    return sc.qm.make_pool(1)


def test_svl_kernel_matches_table(table, svl):
    sh = sc.shift_i(5, 2)
    ps = 987654321
    worst = 0
    for _ in range(3000):
        ps = sc.xs31(ps)
        p_t = sc.qm.gate(table, ps, sh)
        p_s = svl.prob(ps, sh)
        worst = max(worst, abs(p_t - p_s))
    assert worst <= 3, worst
    # The rotation must preserve the norm: this is a valid gate, not a formula.
    assert max(svl.norm_dev(ps, sh) for _ in range(200)) == 0


def test_svl_and_qsim_agree_on_machine_configs(table, svl, pool):
    ctr, ctl, reg = [0, 0, 5, 0], [0, 0, 2, 0], 2
    for bp in (4, 8, 12):
        for sd in (42, 43):
            rows = sc.stream_ps(table, ctr, ctl, reg, bp, sd)
            sh = sc.shift_i(ctr[reg], ctl[reg])
            us = [r[1] for r in rows]
            p_svl = [svl.prob(r[0], sh) for r in rows]
            p_q = [int(round(p * 10000.0))
                   for p in sc.qm.qsim_branch_probs(pool, us, workers=1)]

            for name, p_other in (("svl", p_svl), ("qsim", p_q)):
                dev = max(abs(r[2] - p) for r, p in zip(rows, p_other))
                assert dev <= 3.0, (bp, sd, name, dev)
                for r, p in zip(rows, p_other):
                    confident = abs(r[2] - r[3] * 10000 / 4096.0) > BAND
                    bit_other = 1 if r[3] * 10000 < p * 4096 else 0
                    if confident:
                        assert bit_other == r[4], (bp, sd, name, "confident flip")


def test_qsim_cost_scales_with_state_size(table, pool):
    """Q pays for 2^bp amplitudes per branch; T is O(1) per branch."""
    ctr, ctl, reg = [0, 0, 5, 0], [0, 0, 2, 0], 2
    us = [r[1] for r in sc.stream_ps(table, ctr, ctl, reg, 12, 42)]

    def q_time():
        return sc.time_per_call(lambda: sc.qm.qsim_branch_probs(pool, us, workers=1),
                               reps=5, warmup=2)

    def t_time():
        return sc.time_per_call(
            lambda: sc.qm.stream(table, ctr, ctl, reg, 12, 42), reps=20, warmup=3)

    t_q = q_time() / 12 * 1e6
    t_t = t_time() / 12 * 1e6
    assert t_q > 5.0 * t_t, (t_q, t_t)


def test_large_sweep_equivalence_class(table, svl):
    """At scale, disagreements live only inside the table's own error band."""
    n = 20000
    sh = sc.shift_i(5, 2)
    ps = 987654321
    ts = 555555555
    flips = near_flips = confident_flips = max_dev = 0
    for _ in range(n):
        ps = sc.xs31(ps)
        ts = sc.xs31(ts)
        p_t = sc.qm.gate(table, ps, sh)
        p_s = svl.prob(ps, sh)
        thr = (ts >> 20) & 4095
        b_t = 1 if thr * 10000 < p_t * 4096 else 0
        b_s = 1 if thr * 10000 < p_s * 4096 else 0
        max_dev = max(max_dev, abs(p_t - p_s))
        if b_t != b_s:
            flips += 1
            if abs(p_t - thr * 10000 / 4096.0) <= BAND:
                near_flips += 1
            else:
                confident_flips += 1
    assert max_dev <= 3
    assert confident_flips == 0, (confident_flips, near_flips, flips)
    assert near_flips <= flips

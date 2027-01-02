"""The QMinSky register's Q-seeding through the qsim statevector (no table).

The photonic_qminsky example evaluates cos^2(pi*u) per Q-seeding branch with a
129-entry fixed-point table + linear interpolation.  These tests drive the same
register/xorshift/threshold logic with each branch's u applied as Ry(2*pi*u) on
a real qsim statevector, and check the resulting branch probabilities reproduce
the compiled SVL's table statistics.

The table is round(10000*cos^2(pi*j/128)) on a 1/128 grid; the branch evaluates
it at u=(s2>>14)/2^17, so table-vs-exact differs only by interpolation error
(<=~2.6 Q10000, ~0.00026 probability).  The qsim Ry gives the exact cosine.
"""
import math

import numpy as np
import pytest

import examples.qminsky_through_qsim as q
from examples.qsim_parallel import run_ry


@pytest.fixture(scope="module")
def pool():
    return q.make_pool(1)


@pytest.fixture(scope="module")
def table():
    return q.load_table()


C = ([0, 0, 5, 0], [0, 0, 2, 0], 2, 8, 42)  # ctr, ctl, reg, bp, seed
# (ctr, ctl, reg, bp, seed) sweep; C is first and is the SVL's own config.
SWEEP = [
    ([0, 0, 5, 0], [0, 0, 2, 0], 2, 8, 42),
    ([0, 0, 3, 0], [0, 0, 1, 0], 2, 8, 7),
    ([0, 0, 6, 0], [0, 0, 3, 0], 2, 16, 99),
    ([0, 0, 2, 0], [0, 0, 0, 0], 2, 12, 123),
    ([0, 0, 0, 0], [0, 0, 5, 0], 3, 10, 2024),
]


def run_case(pool, table, ctr, ctl, reg, bp, seed, workers=1):
    rows = q.stream(table, ctr, ctl, reg, bp, seed)
    p_qsim = q.qsim_branch_probs(
        pool, [r[0] for r in rows], workers=workers)
    t, qq, dev, flips = q.aggregate(rows, p_qsim)
    return rows, p_qsim, t, qq, dev, flips


def test_ry_marginal_matches_cos2(pool):
    """Sanity: a qsim Ry(2*pi*u) gives P(0)=cos^2(pi*u) to f32 accuracy."""
    for u in (0.0, 0.25, 0.5, 0.75, 1.0, 1.234567, 0.0625):
        st = np.zeros(2, dtype=np.float32)
        st[0] = 1.0
        st = run_ry(st, 0, math.cos(math.pi * u), math.sin(math.pi * u),
                    1, pool)
        assert abs(float(st[0] ** 2) - math.cos(math.pi * u) ** 2) < 2e-5


def test_table_matches_svl_c(table):
    """The Python mirror reproduces the compiled SVL's C-section table stats."""
    rows = q.stream(table, *C)
    ones, sump, mn, mx = (sum(r[3] for r in rows), sum(r[1] for r in rows),
                          min(r[1] for r in rows), max(r[1] for r in rows))
    assert (ones, sump, mn, mx) == (7, 42817, 318, 9684)


def test_qsim_matches_table_c(pool, table):
    """C config: qsim-Ry branch stats equal the compiled SVL table stats."""
    rows, p_qsim, t, qq, dev, flips = run_case(pool, table, *C)
    # Table (ground truth, compiled SVL) vs qsim.
    assert t == (7, 42817, 318, 9684)
    assert qq[0] == t[0]                       # ones
    assert abs(qq[1] - t[1]) <= 2 * len(rows)  # sump within interp error
    assert abs(qq[2] - t[2]) <= 3 and abs(qq[3] - t[3]) <= 3  # min/max
    assert dev < 3.0
    assert flips == 0


def test_qsim_matches_table_sweep(pool, table):
    """Across several configs, qsim-Ry reproduces the table branch bits."""
    for ctr, ctl, reg, bp, seed in SWEEP:
        rows, p_qsim, t, qq, dev, flips = run_case(
            pool, table, ctr, ctl, reg, bp, seed)
        assert flips == 0, (ctr, ctl, reg, bp, seed, "bit flips")
        assert dev < 3.0, (ctr, ctl, reg, bp, seed, dev)
        assert qq[0] == t[0], (ctr, ctl, reg, bp, seed, "ones")


def test_qsim_multiprocess_matches_table(pool, table):
    """Multi-worker batched readout still reproduces the table bits."""
    rows = q.stream(table, *C)
    p_qsim = q.qsim_branch_probs(pool, [r[0] for r in rows], workers=8)
    t, qq, dev, flips = q.aggregate(rows, p_qsim)
    assert flips == 0
    assert dev < 3.0
    assert qq[0] == t[0]


def test_fuzz_no_flips_on_confident_branches(pool, table):
    """Scale check: across many random configs, the qsim branch bit equals the
    table bit wherever the table is confidently right.

    A branch is "confident" when its threshold margin |p - thr*10000/4096|
    exceeds 4 Q10000 -- i.e. beyond the ~2 Q10000 table-interp + f32 error, so
    the table and the exact cosine must agree on the branch. Near-threshold
    branches (margin <= 4) are where the table itself sits at its
    interpolation-noise limit; they are counted, not required to match.
    """
    import random
    rng = random.Random(20261208)
    safe = near = safe_flips = near_flips = 0
    max_dev_safe = 0.0
    for _ in range(300):
        ctr = [rng.randrange(4) for _ in range(4)]
        ctl = [rng.randrange(4) for _ in range(4)]
        reg = rng.randrange(4)
        bp = rng.randrange(4, 15)
        seed = rng.randrange(1 << 30)
        rows = q.stream(table, ctr, ctl, reg, bp, seed)
        p_qsim = q.qsim_branch_probs(pool, [r[0] for r in rows])
        for (_u, p_t, thr, bit_t), p in zip(rows, p_qsim):
            p_star = thr * 10000.0 / 4096.0
            margin = abs(p_t - p_star)
            p_q = int(round(p * 10000))
            bit_q = 1 if thr * 10000 < p_q * 4096 else 0
            if margin > 4.0:
                safe += 1
                max_dev_safe = max(max_dev_safe, abs(p_t - p_q))
                safe_flips += bit_t != bit_q
            else:
                near += 1
                near_flips += bit_t != bit_q
    assert safe_flips == 0, f"{safe_flips} flips on confident branches"
    assert max_dev_safe < 3.0
    print(f"\nfuzz: 300 configs, {safe + near} branches | "
          f"confident={safe} flips={safe_flips} maxdev={max_dev_safe:.2f} | "
          f"near-threshold={near} flips={near_flips}")
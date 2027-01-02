"""Tests for the Q-Minsky search benchmark and register invariants.

These are regression tests for the experiment, not claims about chemistry:
the route instance is a synthetic 270-node/331-edge stand-in because the
repository contains no retrosynthesis dataset.
"""
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "experiments"))

import qminsky_search_bench as bench  # noqa: E402
import qminsky_register_invariants as reg  # noqa: E402


def test_q_seed_matches_svl_transcript():
    # tests/test_svl_photonic_qminsky.py: C_count=8, C_ones=7,
    # C_sump=42817, C_min=318, C_max=9684 for ctr=5, ctl=2, bp=8, seed=42.
    stats = bench.q_seed(5, 2, 0, 8, 42)
    assert stats["count"] == 8
    assert stats["ones"] == 7
    assert stats["sump"] == 42817
    assert stats["minp"] == 318
    assert stats["maxp"] == 9684


def test_instance_has_requested_shape():
    inst = bench.make_instance(0)
    assert inst["nodes"] == 270
    assert inst["edges"] == 331
    assert len(inst["cheap_path"]) == 6
    assert inst["threshold"] == sum(
        inst["edge_cost"][(inst["cheap_path"][i], inst["cheap_path"][i + 1])]
        for i in range(5)
    )


def test_classical_bb_finds_cheap_route():
    inst = bench.make_instance(0)
    res = bench.classical_branch_and_bound(inst)
    assert res["found"] is True
    assert res["evals"] <= 50
    assert res["cost"] == inst["threshold"]


@pytest.mark.parametrize("seed", range(5))
def test_qminsky_route_finds_within_budget(seed):
    inst = bench.make_instance(0)
    res = bench.qminsky_route_search(inst, budget=bench.BUDGET, seed=seed)
    assert res["found"] is True
    assert res["evals"] <= bench.BUDGET


def test_bound_is_the_active_ingredient():
    """Unbounded stochastic DFS loses to B&B; adding the bound closes it.

    This documents the negative result: Q-seeding alone is not the source
    of the advantage.
    """
    inst = bench.make_instance(0)
    unbounded = bench.qminsky_route_search(inst, seed=0)
    bounded = bench.qminsky_route_bounded(inst, seed=0)
    assert unbounded["found"] and bounded["found"]
    assert bounded["evals"] < unbounded["evals"]


def test_register_invariants_small_grid():
    grid = reg.run_grid(max_dim=512)
    summary = reg.summary(grid)
    assert summary["fp_all_ok"] is True
    assert summary["winding_all_ok"] is True
    assert summary["max_WN_error"] < 1e-10
    assert summary["fp_equals_2powK1_only_when_N_is_2K"] is True


def test_equality_is_special_case():
    # N + 2^K - 1 == 2^(K+1) - 1 only when N == 2^K.
    for k in range(1, 7):
        for n in range(2, 33):
            fp = n + 2 ** k - 1
            assert (fp == 2 ** (k + 1) - 1) == (n == 2 ** k)
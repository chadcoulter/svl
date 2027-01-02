"""Tests for the 4-mode MZI mesh synthesis/validation harness.

The harness synthesizes a real six-angle mesh, emits an SVL module that
runs the shipped table mesh, and checks the SVL output against an
independent integer model and the target.  These tests cover the in-range
path, the exact real synthesis, the non-orthogonal rejection, an SVL
implementation mutation, and determinism.
"""

import sys
import tempfile
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))

import mesh_synth as ms  # noqa: E402


def _in_range_target():
    angles = np.array([0.2, 0.6, 1.0, 1.4, 1.8, 2.2])
    return ms.mesh_real(angles), angles


def test_in_range_target_synthesizes_and_svl_matches_model():
    target, source_angles = _in_range_target()
    result = ms.run_case(target, seed=11, starts=8)
    assert result["ok"], result.get("reason")
    assert result["real_err"] < 1e-10
    assert result["pi_real_err"] < 1e-10
    assert result["table_ok"] is True
    assert result["table_err"] < 0.02
    assert result["svl_model_maxdiff"] < 1e-12
    assert result["unitarity_maxdiff"] < 0.001
    assert len(result["table_idx"]) == 6


def test_random_so4_target_real_synthesis_and_svl_model():
    rng = np.random.default_rng(20261208)
    target = ms.random_so4(rng)
    result = ms.run_case(target, seed=12, starts=8)
    assert result["ok"], result.get("reason")
    assert result["real_err"] < 1e-10
    # The exact solution is real; the table may or may not cover it.
    assert result["svl_model_maxdiff"] < 1e-12
    assert result["unitarity_maxdiff"] < 0.001
    if result["table_ok"]:
        assert result["table_err"] < 0.02


def test_non_orthogonal_target_is_rejected():
    bad = np.eye(4)
    bad[3, 3] = 2.0
    result = ms.run_case(bad, seed=13, starts=4)
    assert result["ok"] is False
    assert "not orthogonal" in result["reason"]


def test_svl_implementation_mutation_is_caught():
    target, _ = _in_range_target()
    result = ms.run_case(target, seed=14, starts=8)
    assert result["ok"]
    idx = result["table_idx"]
    cos_tab, sin_tab = ms.load_tables()

    with tempfile.TemporaryDirectory(prefix=".mesh_synth_test_", dir=ROOT) as td:
        td = Path(td)
        good_path = td / "good.svl"
        ms.generate_svl(idx, cos_tab, sin_tab, good_path)
        good_u, _ = ms.run_svl(good_path)

        # Mutate the SVL implementation: swap the first MZI's c/s.
        src = good_path.read_text()
        old = "apply_rot(amps, 0, 1, c0, s0)"
        assert old in src
        good_path.write_text(src.replace(old, "apply_rot(amps, 0, 1, s0, c0)", 1))
        mutated_u, _ = ms.run_svl(good_path)

    intended = ms.mesh_int(idx, cos_tab, sin_tab) / ms.M10000
    assert np.max(np.abs(good_u - intended)) < 1e-12
    assert np.max(np.abs(mutated_u - intended)) > 0.1


def test_deterministic_for_fixed_seed():
    target, _ = _in_range_target()
    first = ms.run_case(target, seed=21, starts=8)
    second = ms.run_case(target, seed=21, starts=8)
    assert first["ok"] and second["ok"]
    assert first["real_angles"] == pytest.approx(second["real_angles"], abs=1e-12)
    assert first["table_idx"] == second["table_idx"]
    assert first["table_err"] == pytest.approx(second["table_err"], abs=1e-12)
    assert np.max(np.abs(first["svl_u"] - second["svl_u"])) == 0.0
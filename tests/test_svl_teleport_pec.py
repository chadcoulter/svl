"""PEC recovery of the noiseless teleportation fidelity from noisy SVL shots."""

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "tests"))

from teleport_pec import pec_params, run_pec  # noqa: E402
from test_svl_teleport_monte_carlo import run_stats  # noqa: E402


def test_pec_weights_come_from_depolarizing_channel():
    par = pec_params(500)
    assert par["chi"] == pytest.approx(0.25)
    assert par["W_I"] == 32500
    assert par["W_P"] == -7500
    assert par["S"] == 55000
    assert par["overhead"] == pytest.approx(30.25)
    assert pec_params(100)["overhead"] < pec_params(500)["overhead"]


def test_pec_recovers_noiseless_fidelity():
    for p in (100, 300, 500):
        noisy = run_stats(20000, p, 500)
        pec = run_pec(20000, p, 500)
        assert abs(pec["mean"] - 1.0) < 6 * pec["sem"], (p, noisy, pec)
        assert noisy["mean"] < 0.95, (p, noisy)
        assert pec["sem"] > noisy["sem"], (p, noisy, pec)
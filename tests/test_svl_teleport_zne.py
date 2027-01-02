"""Quadratic zero-noise extrapolation recovers the noiseless SVL fidelity."""

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "tests"))

from teleport_zne import zne_estimate  # noqa: E402
from test_svl_teleport_monte_carlo import run_stats  # noqa: E402


def test_zne_weights_and_quadratic_extrapolation():
    points = [
        (500, 0.625, 0.001),
        (250, 0.78125, 0.001),
        (125, 0.8828125, 0.001),
    ]
    quad = zne_estimate(points, 2)
    lin = zne_estimate(points, 1)
    assert quad["estimate"] == pytest.approx(1.0, abs=1e-9)
    assert quad["weights"] == pytest.approx([1.0 / 3.0, -2.0, 8.0 / 3.0])
    assert lin["estimate"] == pytest.approx(0.9375, abs=1e-9)


def test_quadratic_zne_recovers_and_linear_does_not():
    points = []
    for level in (500, 250, 125):
        st = run_stats(20000, level, 1000)
        points.append((level, st["mean"], st["sem"]))
    quad = zne_estimate(points, 2)
    lin = zne_estimate(points, 1)
    assert abs(quad["estimate"] - 1.0) < 6 * quad["sem"]
    assert lin["estimate"] < 0.98
    assert abs(quad["estimate"] - 1.0) < abs(lin["estimate"] - 1.0) / 5
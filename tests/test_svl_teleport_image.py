"""Quantum image transmission: noisy blur vs PEC and ZNE recovery."""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))

from teleport_image import run_image  # noqa: E402


def contrast(image) -> float:
    return max(max(row) for row in image) - min(min(row) for row in image)


def test_image_transmission_recovers_shape():
    res = run_image(500, 2000)
    assert res["mae_noisy"] > 0.25
    assert res["mae_pec"] < 0.10
    assert res["mae_zne"] < 0.05
    assert res["mae_pec"] < 0.25 * res["mae_noisy"]
    assert res["mae_zne"] < 0.10 * res["mae_noisy"]
    assert contrast(res["noisy"]) < 0.6
    assert contrast(res["pec"]) > 0.8
    assert contrast(res["zne"]) > 0.9
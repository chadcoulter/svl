"""Regression test for the multilanguage gematria engine (examples/gematria.svl).

Runs the example through the repo's own harness (examples/run_example.py,
which compiles with the Python backend and executes it in wasmtime) and
asserts every vector passes, including the corrected Greek isopsephy
(zeta=7, psi+omega=1500) and Hebrew final forms (tav+final kaf=900).
"""
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
EXAMPLE = REPO / "examples" / "gematria.svl"
RUNNER = REPO / "examples" / "run_example.py"


@pytest.fixture(scope="module")
def output():
    proc = subprocess.run(
        [sys.executable, str(RUNNER), str(EXAMPLE)],
        capture_output=True,
        text=True,
        timeout=60,
    )
    return proc


def test_example_runs(output):
    assert output.returncode == 0, output.stderr


def test_all_vectors_pass(output):
    out = output.stdout
    assert "ALL PASS" in out, out
    assert " FAIL" not in out, out
    # zero failures reported by the engine's own counter
    assert "0 ALL PASS" in out, out


@pytest.mark.parametrize(
    "line",
    [
        "6 PASS english abc",
        "24 PASS english cat",
        "33 PASS english the",
        "52 PASS english hello",
        "3 PASS hebrew alef-bet",
        "900 PASS hebrew tav-finalkaf",
        "6 PASS hebrew alef-bet-gimel",
        "6 PASS greek alpha-gamma",
        "300 PASS greek rho-sigma",
        "1500 PASS greek psi-omega",
        "7 PASS greek zeta=7",
    ],
)
def test_each_vector(output, line):
    assert line in output.stdout, f"missing: {line}\n{output.stdout}"

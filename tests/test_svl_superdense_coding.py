"""Superdense coding in SVL: two classical bits per qubit.

The noiseless protocol maps 00, 01, 10, 11 to four distinct Bell-measurement
outcomes.  The noisy table applies a Pauli channel to Alice's half; any
non-identity Pauli flips the two-bit outcome, so the error rate tracks p/1000.
"""

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = ROOT / "examples" / "superdense_coding.svl"


def run_example():
    return subprocess.run(
        [sys.executable, "examples/run_example.py", str(EXAMPLE)],
        cwd=ROOT, capture_output=True, text=True,
    )


def test_noiseless_superdense_recovers_all_four_messages():
    proc = run_example()
    assert proc.returncode == 0, proc.stderr
    for msg in range(4):
        assert f"{msg} -> {msg}  ok" in proc.stdout
    assert "noiseless: 4 / 4" in proc.stdout


def test_noisy_superdense_error_rate_tracks_pauli_probability():
    proc = run_example()
    assert proc.returncode == 0, proc.stderr
    assert "p=100/1000 errors: 36 / 400" in proc.stdout
    assert "p=200/1000 errors: 68 / 400" in proc.stdout
    assert "p=300/1000 errors: 104 / 400" in proc.stdout
    assert "p=400/1000 errors: 128 / 400" in proc.stdout
    assert "p=500/1000 errors: 168 / 400" in proc.stdout
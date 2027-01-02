"""BB84 quantum key distribution in SVL.

The example prepares 64 rounds, sifts the matching bases, and prints the
sifted count, error count, QBER per mille, and a key fingerprint.  The
noiseless link is perfect; the QBER crosses the standard 11% one-way BB84
threshold between p=200 and p=300.
"""

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = ROOT / "examples" / "bb84_qkd.svl"


def run_example():
    return subprocess.run(
        [sys.executable, "examples/run_example.py", str(EXAMPLE)],
        cwd=ROOT, capture_output=True, text=True,
    )


def test_bb84_generates_key_and_sifts():
    proc = run_example()
    assert proc.returncode == 0, proc.stderr
    assert "p=0/1000 sifted=32 errors=0 qber=0/1000 threshold_ok=1" in proc.stdout
    assert "key=2071879439" in proc.stdout


def test_bb84_qber_crosses_11_percent_threshold():
    proc = run_example()
    assert proc.returncode == 0, proc.stderr
    assert "p=200/1000 sifted=32 errors=1 qber=31/1000 threshold_ok=1" in proc.stdout
    assert "p=300/1000 sifted=32 errors=4 qber=125/1000 threshold_ok=0" in proc.stdout
    assert "p=400/1000 sifted=32 errors=6 qber=187/1000 threshold_ok=0" in proc.stdout
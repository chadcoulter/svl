"""Shor's algorithm simulation: factor 15 with QFT and continued fractions."""

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / "tools" / "shor.py"


def run(*args):
    return subprocess.run(
        [sys.executable, str(TOOL), *map(str, args)],
        cwd=ROOT, capture_output=True, text=True,
    )


def test_shor_factors_15():
    proc = run(15, 2, "--shots", "200", "--seed", "0")
    assert proc.returncode == 0, proc.stderr
    assert "15 = 3 x 5" in proc.stdout
    assert "r=4" in proc.stdout


def test_shor_factors_15_other_seed():
    proc = run(15, 2, "--shots", "200", "--seed", "1")
    assert proc.returncode == 0, proc.stderr
    assert "15 = 3 x 5" in proc.stdout
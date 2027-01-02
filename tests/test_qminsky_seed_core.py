"""Build and differential tests for the QMinSky seed core (SVL wasm)."""
from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
PRODUCT = ROOT / "product" / "qmesh_studio"


def test_seed_wasm_matches_source():
    """The checked-in wasm must be exactly what build_seed.py produces."""
    r = subprocess.run(
        [sys.executable, str(PRODUCT / "build_seed.py"), "--check"],
        capture_output=True, text=True,
    )
    assert r.returncode == 0, r.stdout + r.stderr


def test_seed_core_node():
    """Run the shipped wasm against Node's SHA-256 oracle."""
    node = shutil.which("node")
    if node is None:
        pytest.skip("node not installed")
    r = subprocess.run(
        [node, str(PRODUCT / "test_seed_core.js")],
        capture_output=True, text=True,
    )
    assert r.returncode == 0, r.stdout + r.stderr
    assert "RESULT OK" in r.stdout
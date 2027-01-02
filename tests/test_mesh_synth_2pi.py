"""Tests for the measured 0..2*pi MZI table extension.

The shipped 129-point table covers MZI angles 0..pi.  The 257-point table
adds the negative-sine half (pi..2*pi).  These tests verify that the new
example produces the same fixed mesh, that the new table is an exact
extension of the shipped prefix, and that the 2pi profile can synthesize a
target the shipped table cannot.
"""

import re
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))

import mesh_synth as ms  # noqa: E402

OUT_OF_RANGE_ANGLES = [3.308889, 5.479349, 4.964191, 1.526909, 4.442005, 3.922994]


def _run_example(path: Path) -> dict[str, int]:
    proc = subprocess.run(
        [sys.executable, str(ROOT / "examples" / "run_example.py"), str(path)],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert proc.returncode == 0, proc.stderr
    assert "RESULT OK" in proc.stdout
    vals = {}
    for line in proc.stdout.splitlines():
        m = re.fullmatch(r"(m\d\d)=(-?\d+)", line.strip())
        if m:
            vals[m.group(1)] = int(m.group(2))
    assert len(vals) == 16
    return vals


def test_2pi_example_matches_shipped_fixed_mesh():
    shipped = _run_example(ROOT / "examples" / "photonic_qminsky_mzi.svl")
    extended = _run_example(ROOT / "examples" / "photonic_qminsky_mzi_2pi.svl")
    assert extended == shipped


def test_2pi_table_contains_129_prefix():
    cos129, sin129 = ms.load_tables()
    cos2pi, sin2pi = ms.load_tables_2pi()
    assert len(cos2pi) == 257 and len(sin2pi) == 257
    assert np.array_equal(cos2pi[:129], cos129)
    assert np.array_equal(sin2pi[:129], sin129)


def test_2pi_table_synthesizes_out_of_range_target():
    target = ms.mesh_real(OUT_OF_RANGE_ANGLES)
    old = ms.run_case(target, seed=0, starts=8, table="129")
    new = ms.run_case(target, seed=0, starts=8, table="2pi")
    assert old["ok"], old.get("reason")
    assert new["ok"], new.get("reason")

    assert old["real_err"] < 1e-10
    assert new["real_err"] < 1e-10
    # The target has no exact 0..pi solution, which is why the shipped
    # table reports out of range.
    assert old["pi_real_err"] > 1e-10
    assert old["table_ok"] is False
    assert old["table_err"] > 0.02

    assert new["table_ok"] is True
    assert new["table_err"] < 0.02
    assert new["svl_model_maxdiff"] < 1e-12
    assert new["unitarity_maxdiff"] < 0.001
    assert all(0 <= i <= 256 for i in new["table_idx"])
    assert any(i > 128 for i in new["table_idx"])


def test_2pi_case_is_deterministic():
    target = ms.mesh_real(OUT_OF_RANGE_ANGLES)
    first = ms.run_case(target, seed=21, starts=8, table="2pi")
    second = ms.run_case(target, seed=21, starts=8, table="2pi")
    assert first["ok"] and second["ok"]
    assert first["table_idx"] == second["table_idx"]
    assert first["table_err"] == pytest.approx(second["table_err"], abs=1e-15)
"""Product-surface tests for MZI Forge (target -> synthesis -> SVL -> report)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[2]
PRODUCT = ROOT / "product"
TOOLS = ROOT / "tools"
sys.path.insert(0, str(PRODUCT))
sys.path.insert(0, str(TOOLS))

import mesh_synth as harness  # noqa: E402
import mzi_forge  # noqa: E402
from mzi_forge import synthesize, validate, write_report  # noqa: E402

EXAMPLE = PRODUCT / "examples" / "target_example.csv"
EXAMPLE_OUT_OF_RANGE = PRODUCT / "examples" / "target_out_of_range.csv"
TOL = 0.02


def run_cli(*args: str | Path, cwd: Path = PRODUCT) -> subprocess.CompletedProcess:
    env = os.environ.copy()
    env["PYTHONPATH"] = str(PRODUCT) + os.pathsep + env.get("PYTHONPATH", "")
    return subprocess.run(
        [sys.executable, "-m", "mzi_forge", *map(str, args)],
        cwd=cwd,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )


def expected_verdict(harness_result: dict) -> str:
    if harness_result["table_ok"] and harness_result["table_err"] < TOL:
        return "TABLE_VALID"
    if harness_result["table_ok"]:
        return "TABLE_APPROXIMATE"
    return "TABLE_OUT_OF_RANGE"


def test_synthesize_example_report():
    report = synthesize(EXAMPLE, seed=0, starts=8)
    assert report.ok
    assert report.verdict == "TABLE_VALID"
    assert report.indices is not None
    assert len(report.indices) == 6
    assert all(0 <= i <= 128 for i in report.indices)
    assert report.real_err is not None
    assert report.real_err < 1e-12
    assert report.pi_real_err is not None
    assert report.pi_real_err < 1e-12
    assert report.table_ok is True
    assert report.table_err is not None
    assert report.table_err < TOL
    assert report.svl_model_maxdiff is not None
    assert report.svl_model_maxdiff < 1e-12
    assert report.unitarity_maxdiff is not None
    assert report.unitarity_maxdiff < 1e-3
    json.dumps(report.to_dict())


def test_validate_valid_and_mismatch():
    base = synthesize(EXAMPLE, seed=0, starts=8)
    assert base.ok
    assert base.indices is not None
    valid = validate(EXAMPLE, base.indices)
    assert valid.ok
    assert valid.verdict == "VALID"
    assert valid.table_err is not None
    assert valid.table_err < TOL
    assert valid.svl_model_maxdiff is not None
    assert valid.svl_model_maxdiff < 1e-12
    assert valid.unitarity_maxdiff is not None
    assert valid.unitarity_maxdiff < 1e-3

    bad_idx = list(base.indices)
    bad_idx[-1] = (bad_idx[-1] + 1) % 129
    bad = validate(EXAMPLE, bad_idx)
    assert not bad.ok
    assert bad.verdict == "TARGET_MISMATCH"
    assert "differs" in bad.reason

    wrong_len = validate(EXAMPLE, "8,25,41,57,73")
    assert not wrong_len.ok
    assert wrong_len.verdict == "INVALID_TARGET"

    bad_so4 = np.eye(4) * 2.0
    non_orth = validate(bad_so4, "0,0,0,0,0,0")
    assert not non_orth.ok
    assert non_orth.verdict == "INVALID_TARGET"
    assert "orthogonal" in non_orth.reason


@pytest.mark.parametrize(
    "angles",
    [
        [0.2, 0.6, 1.0, 1.4, 1.8, 2.2],
        [2.4, 1.1, 3.0, 0.7, 2.9, 1.6],
        [4.0, 2.2, 1.1, 0.8, 3.3, 2.6],
    ],
)
def test_cli_matches_harness_projection(angles, tmp_path):
    target = harness.mesh_real(angles)
    harness_result = harness.run_case(target, seed=0, starts=8)
    assert harness_result["ok"]

    target_path = tmp_path / "target.csv"
    np.savetxt(target_path, target, delimiter=",", fmt="%.18e")
    out_path = tmp_path / "report.json"
    proc = run_cli(
        "synthesize",
        "--target",
        target_path,
        "--out",
        out_path,
        "--format",
        "json",
    )
    assert proc.returncode == 0, proc.stderr
    report = json.loads(out_path.read_text())

    assert report["ok"] is True
    assert report["verdict"] == expected_verdict(harness_result)
    assert report["indices"] == harness_result["table_idx"]
    assert np.allclose(report["real_angles"], harness_result["real_angles"], atol=1e-12)
    assert report["real_err"] == pytest.approx(harness_result["real_err"], abs=1e-18)
    assert report["table_err"] == pytest.approx(harness_result["table_err"], abs=1e-12)
    assert report["svl_model_maxdiff"] == pytest.approx(
        harness_result["svl_model_maxdiff"], abs=1e-15
    )
    assert report["unitarity_maxdiff"] == pytest.approx(
        harness_result["unitarity_maxdiff"], abs=1e-12
    )


def test_invalid_inputs_return_reports(tmp_path):
    bad_shape = synthesize(np.eye(3), seed=0)
    assert not bad_shape.ok
    assert bad_shape.verdict == "INVALID_TARGET"

    missing = synthesize(tmp_path / "definitely_missing.csv", seed=0)
    assert not missing.ok
    assert missing.verdict == "INVALID_TARGET"


def test_synthesize_out_of_range_129_vs_2pi():
    old = synthesize(EXAMPLE_OUT_OF_RANGE, seed=0, starts=8, table="129")
    new = synthesize(EXAMPLE_OUT_OF_RANGE, seed=0, starts=8, table="2pi")
    assert old.ok and new.ok

    assert old.verdict == "TABLE_OUT_OF_RANGE"
    assert old.table_ok is False
    assert old.table_err is not None
    assert old.table_err > TOL

    assert new.verdict == "TABLE_VALID"
    assert new.table_ok is True
    assert new.table_err is not None
    assert new.table_err < TOL
    assert new.svl_model_maxdiff < 1e-12
    assert new.indices is not None
    assert all(0 <= i <= 256 for i in new.indices)
    assert any(i > 128 for i in new.indices)


def test_validate_2pi_indices():
    new = synthesize(EXAMPLE_OUT_OF_RANGE, seed=0, starts=8, table="2pi")
    assert new.indices is not None
    valid = validate(EXAMPLE_OUT_OF_RANGE, new.indices, table="2pi")
    assert valid.ok
    assert valid.verdict == "VALID"
    assert valid.table_err < TOL
    assert valid.svl_model_maxdiff < 1e-12

    # The 129-point table does not accept the 2pi indices.
    bad = validate(EXAMPLE_OUT_OF_RANGE, new.indices, table="129")
    assert not bad.ok
    assert bad.verdict == "INVALID_TARGET"


def test_cli_table_option(tmp_path):
    out = tmp_path / "report2pi.json"
    proc = run_cli(
        "synthesize",
        "--target",
        EXAMPLE_OUT_OF_RANGE,
        "--table",
        "2pi",
        "--out",
        out,
        "--format",
        "json",
    )
    assert proc.returncode == 0, proc.stderr
    report = json.loads(out.read_text())
    assert report["ok"]
    assert report["table"] == "2pi"
    assert report["verdict"] == "TABLE_VALID"
    assert report["table_err"] < TOL

    out129 = tmp_path / "report129.json"
    proc129 = run_cli(
        "synthesize",
        "--target",
        EXAMPLE_OUT_OF_RANGE,
        "--table",
        "129",
        "--out",
        out129,
        "--format",
        "json",
    )
    assert proc129.returncode == 0
    report129 = json.loads(out129.read_text())
    assert report129["verdict"] == "TABLE_OUT_OF_RANGE"
    assert report129["table_ok"] is False


def test_report_json_and_markdown(tmp_path):
    report = synthesize(EXAMPLE, seed=0, starts=8)
    json_path = tmp_path / "report.json"
    md_path = tmp_path / "report.md"
    write_report(report, json_path, "json")
    write_report(report, md_path, "md")

    data = json.loads(json_path.read_text())
    assert data["schema"] == "mzi-forge/report/2"
    assert data["product"] == "mzi-forge"
    assert data["version"] == "0.2.0"
    assert data["verdict"] == "TABLE_VALID"
    assert data["table"] == "129"
    assert data["indices"] == report.indices

    markdown = md_path.read_text()
    assert "MZI Forge report" in markdown
    assert "TABLE_VALID" in markdown
    assert "Table indices:" in markdown

    proc = run_cli(
        "validate",
        "--target",
        EXAMPLE,
        "--indices",
        ",".join(str(i) for i in report.indices),
        "--out",
        tmp_path / "validate.json",
        "--format",
        "json",
    )
    assert proc.returncode == 0, proc.stderr
    validation = json.loads((tmp_path / "validate.json").read_text())
    assert validation["ok"]
    assert validation["verdict"] == "VALID"
    assert validation["indices"] == report.indices
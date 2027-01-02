"""Product-surface tests for MergeGate.

These tests exercise the product, not only the core receipt: the CLI, the
allow/block exit codes, JSON/Markdown reports, the example matrix, the installed
console from outside the source tree, and the 19-edit core-study regression.
"""

from __future__ import annotations

import importlib.util
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PRODUCT = ROOT / "product" / "mergegate"
EXAMPLES = PRODUCT / "mergegate" / "examples"
sys.path.insert(0, str(PRODUCT))

import mergegate  # noqa: E402
from mergegate.core import LIMITS, SCHEMA, check_files, check_source  # noqa: E402

BASE = EXAMPLES / "base.svl"
NOOP = EXAMPLES / "noop_rename.svl"
BEHAVIOR = EXAMPLES / "behavior_change.svl"
TYPE_ERROR = EXAMPLES / "type_error.svl"


def run_module(*args: str | Path, cwd: Path | None = None) -> subprocess.CompletedProcess:
    env = os.environ.copy()
    paths = [str(PRODUCT), str(ROOT)]
    if env.get("PYTHONPATH"):
        paths.append(env["PYTHONPATH"])
    env["PYTHONPATH"] = os.pathsep.join(paths)
    return subprocess.run(
        [sys.executable, "-m", "mergegate", *map(str, args)],
        cwd=cwd or PRODUCT,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )


def test_noop_rename_emits() -> None:
    report, code = check_files(BASE, NOOP)
    assert code == 0
    assert report["verdict"] == "emits"
    assert report["decision"] == "allow"
    assert report["ok"] is True
    assert report["warning"] is False
    assert report["receipt"]["comparison"]["behavior_equal"] is True
    assert report["receipt"]["old"]["gate"]["passed"] is True
    assert report["receipt"]["new"]["gate"]["passed"] is True


def test_behavior_change_blocks_after_gate_passes() -> None:
    report, code = check_files(BASE, BEHAVIOR)
    assert code == 1
    assert report["verdict"] == "refuse_behavior_change"
    assert report["decision"] == "block"
    assert report["ok"] is False
    assert report["receipt"]["new"]["gate"]["passed"] is True
    assert report["receipt"]["comparison"]["behavior_equal"] is False
    assert report["receipt"]["comparison"]["reference_result_equal"] is False
    assert report["receipt"]["comparison"]["reference_output_equal"] is False


def test_type_error_blocks_at_the_gate() -> None:
    report, code = check_files(BASE, TYPE_ERROR)
    assert code == 1
    assert report["verdict"] == "refuse_verification"
    assert report["decision"] == "block"
    assert report["receipt"]["new"]["gate"]["passed"] is False
    assert report["receipt"]["new"]["gate"]["problem_count"] > 0


def test_source_api_matches_files() -> None:
    report, code = check_source(BASE.read_text(), BEHAVIOR.read_text())
    assert code == 1
    assert report["verdict"] == "refuse_behavior_change"


def test_missing_input_is_invalid_not_a_crash(tmp_path: Path) -> None:
    report, code = check_files(tmp_path / "missing.svl", BASE)
    assert code == 2
    assert report["verdict"] == "INVALID_INPUT"
    assert report["decision"] == "error"
    assert report["receipt"] is None
    assert "could not read input" in report["reason"]


def test_json_and_markdown_reports(tmp_path: Path) -> None:
    out = tmp_path / "report.json"
    report, code = check_files(BASE, BEHAVIOR, out=out, fmt="json")
    assert code == 1
    data = json.loads(out.read_text())
    assert data["schema"] == SCHEMA
    assert data["product"] == "mergegate"
    assert data["version"] == "0.1.0"
    assert data["verdict"] == "refuse_behavior_change"
    assert data["exit_code"] == 1
    assert data["limitations"] == list(LIMITS)
    joined = " ".join(data["limitations"]).lower()
    assert "not an equivalence proof" in joined

    md = tmp_path / "report.md"
    report2, code2 = check_files(BASE, NOOP, out=md, fmt="md")
    text = md.read_text()
    assert code2 == 0
    assert "MergeGate receipt" in text
    assert "ALLOW" in text
    assert "Limitations" in text


def test_cli_json_and_exit_codes(tmp_path: Path) -> None:
    out = tmp_path / "behavior.json"
    proc = run_module(
        "check",
        BASE,
        BEHAVIOR,
        "--out",
        out,
        "--format",
        "json",
        cwd=tmp_path,
    )
    assert proc.returncode == 1, proc.stderr
    data = json.loads(out.read_text())
    assert data["verdict"] == "refuse_behavior_change"
    # With --out, stdout carries no report; the summary goes to stderr.
    assert proc.stdout.strip() == ""

    proc2 = run_module("check", BASE, NOOP, cwd=tmp_path)
    assert proc2.returncode == 0, proc2.stderr
    data2 = json.loads(proc2.stdout)
    assert data2["verdict"] == "emits"
    assert data2["decision"] == "allow"


def test_cli_markdown(tmp_path: Path) -> None:
    proc = run_module("check", BASE, NOOP, "--format", "md", cwd=tmp_path)
    assert proc.returncode == 0
    assert "MergeGate receipt" in proc.stdout
    assert "ALLOW" in proc.stdout


def test_demo_matrix(tmp_path: Path) -> None:
    proc = run_module("demo", "--out", tmp_path, "--format", "both", cwd=tmp_path)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    expected = {
        "noop": "emits",
        "behavior": "refuse_behavior_change",
        "type_error": "refuse_verification",
    }
    for name, verdict in expected.items():
        data = json.loads((tmp_path / f"report_{name}.json").read_text())
        assert data["verdict"] == verdict
    md = (tmp_path / "report_behavior.md").read_text()
    assert "BLOCK" in md


def test_version_help_works_without_svl_path(tmp_path: Path) -> None:
    exe = shutil.which("mergegate")
    if exe is None:
        pytest.skip("mergegate console script is not installed")
    env = os.environ.copy()
    env.pop("PYTHONPATH", None)
    proc = subprocess.run(
        [exe, "--version"],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert proc.returncode == 0, proc.stderr
    assert "mergegate 0.1.0" in proc.stdout


def test_installed_console_from_outside_tree(tmp_path: Path) -> None:
    exe = shutil.which("mergegate")
    if exe is None:
        pytest.skip("mergegate console script is not installed")

    base = tmp_path / "base.svl"
    behavior = tmp_path / "behavior.svl"
    base.write_text(BASE.read_text())
    behavior.write_text(BEHAVIOR.read_text())

    env = os.environ.copy()
    env["PYTHONPATH"] = os.pathsep.join(
        str(p) for p in (ROOT, env.get("PYTHONPATH", "")) if p
    )
    proc = subprocess.run(
        [exe, "check", base, behavior],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert proc.returncode == 1, proc.stderr
    data = json.loads(proc.stdout)
    assert data["verdict"] == "refuse_behavior_change"


def test_core_study_regression() -> None:
    spec = importlib.util.spec_from_file_location(
        "semantic_receipt_study",
        ROOT / "tools" / "semantic_receipt_study.py",
    )
    assert spec is not None and spec.loader is not None
    study = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(study)
    report = study.run()
    summary = report["summary"]
    assert summary["edits"] == 19
    assert summary["caught"] == 11
    assert summary["missed"] == 0
    assert summary["false_alarm"] == 0
    assert summary["caught_after_gate_pass"] == 11

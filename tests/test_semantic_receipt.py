"""Semantic edit receipts: the gate misses behaviour changes; the receipt does not."""

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

from svl.semantic_receipt import compare, receipt, _main
from svl.verify_gate import verify_program

ROOT = Path(__file__).resolve().parents[1]
SIEVE = (ROOT / "examples" / "sieve.svl").read_text()

BENIGN = SIEVE.replace("total", "acc")
BEHAVIOR = SIEVE.replace("n += 30", "n += 31")
TYPE_ERROR = SIEVE.replace("func main() type int", "func main() type bool")
OOB = SIEVE.replace(
    "while p <= n {\n      if is_composite[p] == 0 then { count += 1 } else { }",
    "while p <= n {\n      if is_composite[p + 1] == 0 then { count += 1 } else { }",
)


def _assert_pair(old: str, new: str, expected: str) -> dict:
    report = receipt(old, new)
    assert report["verdict"] == expected, report
    assert report["build"] == ("refuses" if expected.startswith("refuse") else "emits")
    if expected == "emits":
        assert report["comparison"]["behavior_equal"] is True
    if expected == "refuse_behavior_change":
        assert report["comparison"]["behavior_equal"] is False
    return report


def _side(result: str, output: str, ok: bool = True) -> dict:
    return {
        "reference": {"ok": ok, "result": result, "output": output},
        "wasm": {"ok": ok, "result": result, "output": output},
    }


def test_compare_requires_native_backend_agreement():
    """A wasm/reference disagreement is incomparable, never a clean equal."""
    old = _side("a", "a")
    new = _side("a", "a")
    new["wasm"]["output"] = "different"
    report = compare(old, new)
    assert report["reference_result_equal"] is True
    assert report["reference_output_equal"] is True
    assert report["native_backend_equal"] is False
    assert report["behavior_equal"] is False


def test_benign_rename_emits():
    """A rename is a real edit: different hashes, same behaviour, gate passes."""
    report = _assert_pair(SIEVE, BENIGN, "emits")
    assert report["old"]["source_sha256"] != report["new"]["source_sha256"]
    assert report["old"]["artifacts"]["wat_sha256"] != report["new"]["artifacts"]["wat_sha256"]
    assert report["old"]["gate"]["passed"] and report["new"]["gate"]["passed"]
    assert report["comparison"]["reference_result_equal"]
    assert report["comparison"]["reference_output_equal"]


def test_behaviour_change_is_refused_even_though_the_gate_passes():
    """The gap this closes: n += 30 -> n += 31 is type-correct and in bounds."""
    new_gate = verify_program(BEHAVIOR)
    assert new_gate == [], f"gate did not pass the behaviour-changing edit: {new_gate[:2]}"
    report = _assert_pair(SIEVE, BEHAVIOR, "refuse_behavior_change")
    assert report["comparison"]["reference_result_equal"] is False
    assert report["comparison"]["reference_output_equal"] is False
    assert "100=25" not in report["new"]["reference"]["output"]
    assert "72)=20" in report["new"]["reference"]["output"]


def test_type_error_is_refused():
    report = _assert_pair(SIEVE, TYPE_ERROR, "refuse_verification")
    assert report["new"]["gate"]["problem_count"] > 0


def test_out_of_bounds_edit_is_refused():
    """Either the gate proves the OOB or the receipt catches the trap; it must not emit."""
    report = receipt(SIEVE, OOB)
    if report["verdict"] in ("refuse_verification", "refuse_execution_error"):
        return
    pytest.fail(f"OOB edit emitted: {report['verdict']}: {report['new']['gate']}")


def test_cli_exit_codes_and_json_schema(tmp_path: Path):
    old = tmp_path / "old.svl"
    new = tmp_path / "new.svl"
    old.write_text(SIEVE)
    new.write_text(BEHAVIOR)
    proc = subprocess.run(
        [sys.executable, "-m", "svl.semantic_receipt", str(old), str(new)],
        cwd=ROOT, capture_output=True, text=True, timeout=120,
    )
    assert proc.returncode == 1, proc.stderr
    report = json.loads(proc.stdout)
    assert report["schema"] == "svl.semantic_receipt/1"
    assert report["verdict"] == "refuse_behavior_change"
    assert report["scope"].startswith("self-contained entry point")

    new.write_text(BENIGN)
    proc = subprocess.run(
        [sys.executable, "-m", "svl.semantic_receipt", str(old), str(new)],
        cwd=ROOT, capture_output=True, text=True, timeout=120,
    )
    assert proc.returncode == 0, proc.stderr
    assert json.loads(proc.stdout)["verdict"] == "emits"


def test_study_measures_the_gate_gap_and_refuses_every_behavior_change():
    """The curated corpus must stay clean: no missed behavior change, no false alarm."""
    spec = importlib.util.spec_from_file_location(
        "semantic_receipt_study", ROOT / "tools" / "semantic_receipt_study.py"
    )
    assert spec is not None and spec.loader is not None
    study = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(study)
    report = study.run()
    summary = report["summary"]

    assert summary["edits"] == 19
    assert summary["gate_passed"] == 18
    assert summary["gate_refused"] == 1
    assert summary["effective_change"] == 11
    assert summary["no_effect"] == 8
    assert summary["caught"] == 11
    assert summary["missed"] == 0
    assert summary["false_alarm"] == 0
    assert summary["gate_refusal"] == 1
    assert summary["caught_after_gate_pass"] == 11
    assert summary["in_scope_missed"] == 0
    assert summary["label_mismatch"] == 0

    # The canonical case: the static gate passes and the receipt still refuses.
    canonical = next(r for r in report["rows"] if r["id"] == "behavior_n_plus_31")
    assert canonical["gate_passed"] is True
    assert canonical["verdict"] == "refuse_behavior_change"

    # Every measured behavior change that the gate lets through is refused.
    for row in report["rows"]:
        if row["gate_passed"] and row["effective_change"]:
            assert row["verdict"] != "emits", row["id"]